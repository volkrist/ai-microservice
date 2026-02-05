"""Search mode: поиск по ключевым словам + score + reasons."""
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.scoring import compute_score, ScoreReason
from app.db.models import Vacancy
from app.db import repo as db_repo
from app.sources import LinkedInSource, IndeedSource
from app.sources.base import RawVacancy


# Пока используем заглушки источников
_sources = [LinkedInSource(), IndeedSource()]


def _raw_to_vacancy_attrs(raw: RawVacancy) -> dict:
    return {
        "source": raw.source,
        "external_id": raw.external_id,
        "url": raw.url,
        "title": raw.title,
        "company": raw.company,
        "location": raw.location,
        "employment_type": raw.employment_type,
        "published_at": raw.published_at,
        "text": raw.text,
    }


def search(
    db: Session,
    keywords: list[str],
    freshness_days: int = 7,
) -> list[dict]:
    """
    Поиск по ключевым словам: собирает вакансии из источников,
    сохраняет в БД, считает score по профилю, возвращает вакансии + score + reasons.
    """
    profile = db_repo.profile_get_or_create(db)
    profile_skills = (profile.skills or []) if isinstance(profile.skills, list) else []
    profile_level = profile.level or "junior"
    profile_format = profile.work_format or "any"

    # Собираем сырые вакансии из всех источников
    all_raw: list[RawVacancy] = []
    for src in _sources:
        try:
            raw_list = src.search(keywords, freshness_days=freshness_days)
            all_raw.extend(raw_list)
        except Exception:
            continue

    # Сохраняем в БД (upsert по url)
    from app.core.redflags import extract_red_flags
    from app.services.job_parser import content_hash

    result: list[dict] = []
    for raw in all_raw:
        red_flags = extract_red_flags(raw.text or "")
        is_suspicious = len(red_flags) > 0
        suspicious_reasons = None
        if red_flags:
            import json as _json
            suspicious_reasons = _json.dumps([{"code": f.code, "title": f.title} for f in red_flags], ensure_ascii=False)

        v = db_repo.vacancy_upsert(
            db,
            source=raw.source,
            url=raw.url,
            title=raw.title,
            company=raw.company,
            external_id=raw.external_id,
            location=raw.location,
            employment_type=raw.employment_type,
            published_at=raw.published_at,
            text=raw.text,
            content_hash=content_hash(raw.text or raw.title) if raw.text or raw.title else None,
            is_suspicious=is_suspicious,
            suspicious_reasons=suspicious_reasons,
        )
        score, reasons = compute_score(
            vacancy_skills=raw.text and _extract_skills_from_text(raw.text) or [],
            vacancy_level=None,  # можно взять из job_parser.parse_vacancy_text
            vacancy_employment_type=raw.employment_type or "unknown",
            profile_skills=profile_skills,
            profile_level=profile_level,
            profile_work_format=profile_format,
        )
        result.append({
            "vacancy": _vacancy_to_dict(v),
            "score": score,
            "reasons": [{"kind": r.kind, "text": r.text, "impact": r.impact} for r in reasons],
        })
    return result


def _extract_skills_from_text(text: str) -> list[str]:
    from app.services.job_parser import parse_vacancy_text
    p = parse_vacancy_text(text)
    return p.skills or []


def _vacancy_to_dict(v: Vacancy) -> dict:
    return {
        "id": v.id,
        "source": v.source,
        "external_id": v.external_id,
        "url": v.url,
        "title": v.title,
        "company": v.company,
        "location": v.location,
        "employment_type": v.employment_type,
        "published_at": v.published_at.isoformat() if v.published_at else None,
        "fetched_at": v.fetched_at.isoformat() if v.fetched_at else None,
        "is_suspicious": v.is_suspicious,
        "suspicious_reasons": v.suspicious_reasons,
    }
