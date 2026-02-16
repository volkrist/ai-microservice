import json
import hashlib
import os
import re
from datetime import datetime, timedelta, timezone
from difflib import unified_diff
from collections import Counter
from sqlalchemy import select, update, or_, and_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.hashing import sha256_text
from app.db.models import (
    Alert,
    AnalysisCache,
    JobAnalysis,
    Profile,
    TrackedVacancyVersion,
    Vacancy,
    UserState,
    VacancyEvent,
    VacancyState,
)
def make_diff(prev_text: str, new_text: str, max_lines: int = 20) -> dict:
    prev_text = prev_text or ""
    new_text = new_text or ""

    if not prev_text:
        return {"preview": "", "stats": {"added": 0, "removed": 0, "ratio": 1.0}}

    prev = prev_text.splitlines()
    new = new_text.splitlines()

    diff = list(unified_diff(prev, new, lineterm=""))
    added = sum(1 for l in diff if l.startswith("+") and not l.startswith("+++"))
    removed = sum(1 for l in diff if l.startswith("-") and not l.startswith("---"))

    preview = "\n".join(diff[:max_lines])

    ratio = (added + removed) / max(len(prev), 1)
    return {
        "preview": preview,
        "stats": {"added": added, "removed": removed, "ratio": round(ratio, 3)},
    }


def _flags_set(x: dict) -> set:
    flags = x.get("red_flags") or []
    out = set()
    for f in flags:
        if isinstance(f, str):
            out.add(f)
        elif isinstance(f, dict):
            code = f.get("code") or f.get("label") or ""
            if code:
                out.add(str(code))
    return out


def _parse_personalization(reason: str) -> dict:
    m = re.search(r"personalization\s*:\s*([^\n\r]+)", reason or "", flags=re.I)
    if not m:
        return {}
    parts = re.split(r"[;,|]", m.group(1))
    res: dict = {}
    for p in parts:
        p = p.strip()
        if not p:
            continue
        mm = re.match(r"^([a-zA-Z_]+)\s*([+-]?\d+)\b", p)
        if not mm:
            mm = re.match(r"^([a-zA-Z_]+)([+-]?\d+)\b", p)
        if mm:
            k = mm.group(1)
            v = int(mm.group(2))
            res[k] = v
    return res


def _quality_flags_set(x: dict) -> set:
    qf = x.get("quality_flags") or []
    if not isinstance(qf, list):
        return set()
    return set(str(c) for c in qf if c)


def compute_impact(old_a: dict, new_a: dict) -> dict:
    old_score = int(old_a.get("score") or 0)
    new_score = int(new_a.get("score") or 0)

    old_flags = _flags_set(old_a)
    new_flags = _flags_set(new_a)

    old_qf = _quality_flags_set(old_a)
    new_qf = _quality_flags_set(new_a)
    old_qd = int(old_a.get("quality_delta") or 0)
    new_qd = int(new_a.get("quality_delta") or 0)

    old_p = _parse_personalization(str(old_a.get("reason") or ""))
    new_p = _parse_personalization(str(new_a.get("reason") or ""))

    keys = set(old_p.keys()) | set(new_p.keys())
    p_delta = {
        k: new_p.get(k, 0) - old_p.get(k, 0)
        for k in keys
        if (new_p.get(k, 0) - old_p.get(k, 0)) != 0
    }

    return {
        "score_delta": new_score - old_score,
        "red_flags": {
            "added": sorted(list(new_flags - old_flags)),
            "removed": sorted(list(old_flags - new_flags)),
        },
        "quality_delta_delta": new_qd - old_qd,
        "quality_flags": {
            "added": sorted(list(new_qf - old_qf)),
            "removed": sorted(list(old_qf - new_qf)),
        },
        "personalization_delta": p_delta,
    }


VACANCY_ATTRS = {
    "source",
    "external_id",
    "url",
    "title",
    "company",
    "location",
    "employment_type",
    "published_at",
    "fetched_at",
    "text",
    "content_hash",
    "is_suspicious",
    "suspicious_reasons",
    "is_active",
}


ANALYZER_VERSION = "v3_quality"  # bump при изменении LLM промпта/normalize/postprocess


def analysis_cache_key_raw(text: str, model: str, analyzer_version: str | None = None) -> str:
    """
    Ключ RAW-кэша анализа: зависит только от текста, модели и версии анализатора.
    Профили (DB и profile.json) НЕ входят в ключ.
    analyzer_version: из env ANALYZER_VERSION, fallback на константу.
    """
    text_h = sha256_text(text or "")
    model_str = model or ""
    ver = analyzer_version if analyzer_version is not None else os.getenv("ANALYZER_VERSION", ANALYZER_VERSION)
    raw = f"{text_h}|{model_str}|{ver}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def profile_model_to_dict(p) -> dict:
    """Профиль из БД в dict для postprocess_analysis / personalization."""
    if not p:
        return {}
    skills = []
    if getattr(p, "skills", None):
        try:
            skills = (
                json.loads(p.skills) if isinstance(p.skills, str) else list(p.skills)
            )
        except (TypeError, ValueError):
            pass
    focus_roles = []
    if getattr(p, "focus_roles", None):
        try:
            focus_roles = (
                json.loads(p.focus_roles)
                if isinstance(p.focus_roles, str)
                else list(p.focus_roles)
            )
        except (TypeError, ValueError):
            pass
    keywords_default = []
    if getattr(p, "keywords_default", None):
        try:
            keywords_default = (
                json.loads(p.keywords_default)
                if isinstance(p.keywords_default, str)
                else list(p.keywords_default)
            )
        except (TypeError, ValueError):
            pass
    return {
        "skills": skills,
        "level": getattr(p, "level", None) or "junior",
        "work_format": getattr(p, "work_format", None) or "any",
        "focus_roles": focus_roles,
        "keywords_default": keywords_default,
    }


async def get_profile_dict(session: AsyncSession) -> dict:
    """Профиль из БД как dict для analyze_service / postprocess."""
    p = await get_or_create_profile(session)
    return profile_model_to_dict(p) if p else {}


async def get_or_create_profile(session: AsyncSession) -> Profile:
    res = await session.execute(select(Profile).where(Profile.id == 1))
    p = res.scalar_one_or_none()
    if p:
        return p
    p = Profile(id=1)
    session.add(p)
    await session.commit()
    await session.refresh(p)
    return p


async def update_profile(
    session: AsyncSession, skills, level, work_format, keywords_default, focus_roles
) -> Profile:
    p = await get_or_create_profile(session)
    p.skills = json.dumps(skills, ensure_ascii=False)
    p.level = level
    p.work_format = work_format
    p.keywords_default = json.dumps(keywords_default, ensure_ascii=False)
    p.focus_roles = json.dumps(focus_roles, ensure_ascii=False)
    await session.commit()
    await session.refresh(p)
    return p


async def upsert_vacancy(session: AsyncSession, data: dict) -> Vacancy:
    print(f"[upsert_vacancy] START, data keys: {list(data.keys())}")
    try:
        # data must contain: source, url, title; optional external_id, text, published_at, etc.
        text = data.get("text")
        print(f"[upsert_vacancy] text len: {len(text) if text else 0}")
        content_hash = sha256_text(text) if text else None
        print(f"[upsert_vacancy] content_hash: {content_hash}")
        data["content_hash"] = content_hash

        # Логика поиска существующей вакансии:
        # если есть external_id → искать по (source, external_id)
        # иначе → искать по url
        source = data.get("source")
        external_id = data.get("external_id")
        url = data.get("url")
        print(f"[upsert_vacancy] source={source}, external_id={external_id}, url={url}")

        v = None
        if source and external_id:
            print(f"[upsert_vacancy] Searching by (source, external_id)")
            v = await session.scalar(
                select(Vacancy).where(Vacancy.source == source, Vacancy.external_id == external_id)
            )
        elif url:
            print(f"[upsert_vacancy] Searching by url")
            v = await session.scalar(
                select(Vacancy).where(Vacancy.url == url)
            )
        if v is None and content_hash and source:
            print(f"[upsert_vacancy] Searching by (source, content_hash)")
            v = await session.scalar(
                select(Vacancy)
                .where(Vacancy.source == source, Vacancy.content_hash == content_hash)
                .limit(1)
            )
        print(f"[upsert_vacancy] Found existing vacancy: {v is not None}")
    except Exception as e:
        print(f"[upsert_vacancy] ERROR in search: {type(e).__name__}: {e}")
        import traceback
        traceback.print_exc()
        raise

    if v is None:
        payload = {k: data[k] for k in data if k in VACANCY_ATTRS}

        text_to_save = payload.get("text") or ""
        print(f"[CREATE VACANCY] text len = {len(text_to_save)}")
        print(f"[CREATE VACANCY] PREVIEW: {text_to_save[:200]}")
        print(f"[CREATE VACANCY] payload keys: {list(payload.keys())}")
        print(f"[CREATE VACANCY] VACANCY_ATTRS: {VACANCY_ATTRS}")

        try:
            v = Vacancy(**payload)
            session.add(v)
            await session.commit()
            await session.refresh(v)
            return v
        except Exception as e:
            print(f"[CREATE VACANCY] ERROR: {type(e).__name__}: {e}")
            import traceback
            traceback.print_exc()
            raise

    prev_hash = v.content_hash
    # early-exit: если текст и ключевые поля не изменились — не создаём events и не коммитим
    incoming_text = data.get("text")
    incoming_hash = sha256_text(incoming_text) if incoming_text else None
    if (
        incoming_hash == v.content_hash
        and (data.get("title") is None or data.get("title") == v.title)
        and (data.get("company") is None or data.get("company") == v.company)
        and (data.get("location") is None or data.get("location") == v.location)
    ):
        return v

    # ЛОГ ДО обновления: проверяем длину text перед обновлением вакансии
    if "text" in data:
        text_to_update = data.get("text") or ""
        print(f"[UPDATE VACANCY] text len = {len(text_to_update)}")
        print(f"[UPDATE VACANCY] PREVIEW: {text_to_update[:200]}")
    for k in VACANCY_ATTRS:
        if k in data:
            setattr(v, k, data[k])

    await session.flush()

    # Убеждаемся, что UserState существует (если вакансия была создана до автоматического создания UserState)
    st_res = await session.execute(select(UserState).where(UserState.vacancy_id == v.id))
    st = st_res.scalar_one_or_none()
    if st is None:
        session.add(UserState(vacancy_id=v.id))
        await session.flush()
        st_res = await session.execute(select(UserState).where(UserState.vacancy_id == v.id))
        st = st_res.scalar_one()

    # История/события на апдейте: создаем событие "updated" если content_hash изменился
    new_hash = data.get("content_hash")
    if new_hash and prev_hash and new_hash != prev_hash:
        session.add(VacancyEvent(vacancy_id=v.id, type="updated", diff_summary=None))

    # Дополнительная логика для tracked вакансий (если нужна)
    if st.tracked and prev_hash and content_hash and prev_hash != content_hash:
        session.add(
            VacancyEvent(
                vacancy_id=v.id, type="changed", diff_summary="content_hash changed"
            )
        )

    await session.commit()
    await session.refresh(v)
    return v


async def search_vacancies_local(
    session: AsyncSession, keywords: list[str], freshness_days: int
) -> list[Vacancy]:
    since = datetime.utcnow() - timedelta(days=max(1, min(freshness_days, 30)))
    # manual вакансии всегда показываем; остальные — по freshness; только is_active
    q = select(Vacancy).where(
        Vacancy.is_active == True,  # noqa: E712
        or_(
            Vacancy.source == "manual",
            Vacancy.fetched_at >= since,
        ),
    )
    # поиск по title и description (text) — LIKE
    for kw in keywords:
        kw = kw.strip()
        if not kw:
            continue
        like = f"%{kw}%"
        q = q.where(or_(Vacancy.title.like(like), Vacancy.text.like(like)))
    q = q.order_by(Vacancy.fetched_at.desc()).limit(100)
    res = await session.execute(q)
    return list(res.scalars().all())


async def set_tracked(session: AsyncSession, vacancy_id: int, tracked: bool) -> None:
    ok = await ensure_user_state(session, vacancy_id)
    if not ok:
        return  # vacancy не существует

    await session.execute(
        update(UserState)
        .where(UserState.vacancy_id == vacancy_id)
        .values(tracked=tracked, updated_at=datetime.utcnow())
    )
    await session.commit()


async def ensure_user_state(session: AsyncSession, vacancy_id: int) -> bool:
    """Создаёт UserState для vacancy_id, если записи нет. Возвращает True если запись есть или создана."""
    res = await session.execute(select(Vacancy).where(Vacancy.id == vacancy_id))
    if res.scalar_one_or_none() is None:
        return False
    st_res = await session.execute(select(UserState).where(UserState.vacancy_id == vacancy_id))
    if st_res.scalar_one_or_none() is None:
        session.add(UserState(vacancy_id=vacancy_id))
        await session.flush()
    return True


async def set_tracked_bulk(session: AsyncSession, vacancy_ids: list[int], tracked: bool) -> int:
    """Выставляет tracked для всех vacancy_ids. Создаёт UserState при необходимости. Возвращает число обновлённых."""
    for vid in vacancy_ids:
        await ensure_user_state(session, vid)
    r = await session.execute(
        update(UserState)
        .where(UserState.vacancy_id.in_(vacancy_ids))
        .values(tracked=tracked, updated_at=datetime.utcnow())
    )
    await session.commit()
    return r.rowcount or 0


async def get_vacancy_by_id(session: AsyncSession, vacancy_id: int) -> Vacancy | None:
    res = await session.execute(select(Vacancy).where(Vacancy.id == vacancy_id))
    return res.scalar_one_or_none()


async def save_analysis(
    session: AsyncSession,
    job_id: int,
    score: int,
    reason: str,
    red_flags: str,
) -> JobAnalysis:
    """Save or replace analysis for vacancy job_id. red_flags = JSON string."""
    res = await session.execute(select(JobAnalysis).where(JobAnalysis.job_id == job_id))
    row = res.scalar_one_or_none()
    if row:
        row.score = score
        row.reason = reason
        row.red_flags = red_flags
        row.analyzed_at = datetime.utcnow()
        await session.commit()
        await session.refresh(row)
        return row
    row = JobAnalysis(job_id=job_id, score=score, reason=reason, red_flags=red_flags)
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


async def get_analysis_by_job_id(
    session: AsyncSession, job_id: int
) -> JobAnalysis | None:
    res = await session.execute(select(JobAnalysis).where(JobAnalysis.job_id == job_id))
    return res.scalar_one_or_none()


async def get_analysis_cache(session: AsyncSession, text_hash: str) -> dict | None:
    """
    Возвращает RAW-анализ из кэша в виде {score, reason, red_flags} или None.
    Персонализация и постпроцессинг применяются поверх этого результата в роутере.
    """
    res = await session.execute(
        select(AnalysisCache).where(AnalysisCache.text_hash == text_hash)
    )
    row = res.scalar_one_or_none()
    if not row:
        return None
    red_flags = []
    if getattr(row, "red_flags", None):
        try:
            red_flags = (
                json.loads(row.red_flags)
                if isinstance(row.red_flags, str)
                else list(row.red_flags)
            )
        except (TypeError, ValueError):
            pass
    return {
        "score": int(row.score),
        "reason": (row.reason or "").strip() or "",
        "red_flags": red_flags,
    }


async def save_analysis_cache(
    session: AsyncSession,
    text_hash: str,
    text_len: int,
    model: str,
    score: int,
    reason: str,
    red_flags: str,
) -> AnalysisCache:
    res = await session.execute(
        select(AnalysisCache).where(AnalysisCache.text_hash == text_hash)
    )
    row = res.scalar_one_or_none()
    if row:
        row.text_len = text_len
        row.model = model
        row.score = score
        row.reason = reason
        row.red_flags = red_flags
        row.updated_at = datetime.utcnow()
        await session.commit()
        await session.refresh(row)
        return row
    row = AnalysisCache(
        text_hash=text_hash,
        text_len=text_len,
        model=model,
        score=score,
        reason=reason,
        red_flags=red_flags,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


async def get_last_tracked_version(
    session: AsyncSession, vacancy_id: int
) -> TrackedVacancyVersion | None:
    q = (
        select(TrackedVacancyVersion)
        .where(TrackedVacancyVersion.vacancy_id == vacancy_id)
        .order_by(TrackedVacancyVersion.id.desc())
        .limit(1)
    )
    res = await session.execute(q)
    return res.scalars().first()


async def get_prev_tracked_version(
    session: AsyncSession, vacancy_id: int, after_id: int
) -> TrackedVacancyVersion | None:
    """Версия перед last (вторая по порядку). None = у вакансии ровно одна версия."""
    q = (
        select(TrackedVacancyVersion)
        .where(
            TrackedVacancyVersion.vacancy_id == vacancy_id,
            TrackedVacancyVersion.id < after_id,
        )
        .order_by(TrackedVacancyVersion.id.desc())
        .limit(1)
    )
    res = await session.execute(q)
    return res.scalars().first()


async def add_tracked_version(
    session: AsyncSession,
    vacancy_id: int,
    text: str,
    text_only_hash: str,
    diff_preview: str | None = None,
    diff_stats: dict | None = None,
    analysis_snapshot: dict | None = None,
    impact: dict | None = None,
) -> TrackedVacancyVersion:
    v = TrackedVacancyVersion(
        vacancy_id=vacancy_id,
        text=text,
        text_only_hash=text_only_hash,
        diff_preview=diff_preview,
        diff_stats=diff_stats,
        analysis_snapshot=analysis_snapshot,
        impact=impact,
    )
    session.add(v)
    await session.commit()
    await session.refresh(v)
    return v


async def get_updates_for_tracked(
    session: AsyncSession, since_iso: str | None
) -> list[VacancyEvent]:
    q = (
        select(VacancyEvent)
        .join(Vacancy)
        .join(UserState)
        .where(UserState.tracked == True)
    )  # noqa: E712
    if since_iso:
        since = datetime.fromisoformat(since_iso.replace("Z", "+00:00"))
        q = q.where(VacancyEvent.created_at >= since)
    q = q.order_by(VacancyEvent.created_at.desc()).limit(200)
    res = await session.execute(q)
    return list(res.scalars().all())


async def get_track_updates_with_versions(
    session: AsyncSession, since_iso: str | None
) -> list[dict]:
    """
    Для каждой tracked-вакансии: текущий text_only_hash, сравнение с последней версией.
    При отличии hash создаётся новая запись в tracked_vacancy_versions, changed=True.
    Возвращает список dict с полями: vacancy_id, changed, prev_text_only_hash,
    text_only_hash, changed_at, diff_preview.
    """
    q = (
        select(Vacancy, UserState)
        .join(UserState, UserState.vacancy_id == Vacancy.id)
        .where(UserState.tracked == True)  # noqa: E712
    )
    res = await session.execute(q)
    rows = res.all()
    since = None
    if since_iso:
        since = datetime.fromisoformat(since_iso.replace("Z", "+00:00"))

    out: list[dict] = []
    for vac, _state in rows:
        current_text = (vac.text or "").strip()
        current_hash = sha256_text(current_text)

        last = await get_last_tracked_version(session, vac.id)
        prev_hash = last.text_only_hash if last else None

        changed = False
        changed_at: datetime | None = None
        diff_preview: str | None = None
        diff_stats: dict | None = None
        impact: dict | None = None

        version_id: int | None = None
        if last is None:
            new_v = await add_tracked_version(
                session,
                vac.id,
                current_text,
                current_hash,
                diff_preview=None,
                diff_stats=None,
                analysis_snapshot=None,
                impact=None,
            )
            version_id = new_v.id
            changed_at = new_v.created_at
            analysis_snapshot = None
        elif current_hash != last.text_only_hash:
            d = make_diff(last.text, current_text, max_lines=20)

            # old_analysis: из last.analysis_snapshot или считаем и сохраняем в last
            from app.core.analyze_service import analyze_text_cached

            old_a = last.analysis_snapshot
            if old_a is None:
                old_a = await analyze_text_cached(session, last.text)
                last.analysis_snapshot = old_a
                await session.commit()

            new_a = await analyze_text_cached(session, current_text)
            imp = compute_impact(old_a, new_a)

            new_v = await add_tracked_version(
                session,
                vac.id,
                current_text,
                current_hash,
                diff_preview=d["preview"] or None,
                diff_stats=d["stats"],
                analysis_snapshot=new_a,
                impact=imp,
            )
            version_id = new_v.id
            analysis_snapshot = new_a
            changed = True
            changed_at = new_v.created_at
            diff_preview = new_v.diff_preview
            diff_stats = new_v.diff_stats
            impact = new_v.impact
        else:
            if last is not None:
                version_id = last.id
                changed_at = last.created_at
                analysis_snapshot = last.analysis_snapshot
            else:
                analysis_snapshot = None

        prev_version = None
        if last is not None:
            prev_version = await get_prev_tracked_version(session, vac.id, last.id)
        is_first_track = (last is not None and prev_version is None)

        item = {
            "vacancy_id": vac.id,
            "version_id": version_id,
            "changed": changed,
            "is_first_track": is_first_track,
            "prev_text_only_hash": prev_hash,
            "text_only_hash": current_hash,
            "changed_at": changed_at.isoformat() if changed_at else None,
            "diff_preview": diff_preview,
            "diff_stats": diff_stats,
            "impact": impact,
            "title": vac.title,
            "at": changed_at.isoformat() if changed_at else None,
            "type": "changed" if changed else "unchanged",
            "diff_summary": diff_preview,
            "analysis_snapshot": analysis_snapshot,
        }
        if since is not None:
            if changed_at is None or changed_at < since:
                continue
        out.append(item)

    return out


def _state_row_to_dict(row, score: int | None = None) -> dict:
    return {
        "text_hash": row.text_hash,
        "viewed_at": row.viewed_at.isoformat() if row.viewed_at else None,
        "favorite": bool(row.favorite),
        "note": row.note,
        "score": score,
    }


async def get_vacancy_state(session: AsyncSession, text_hash: str) -> dict | None:
    res = await session.execute(
        select(VacancyState).where(VacancyState.text_hash == text_hash)
    )
    row = res.scalar_one_or_none()
    if not row:
        return None
    # подтянем score из AnalysisCache, если есть
    res_score = await session.execute(
        select(AnalysisCache.score).where(AnalysisCache.text_hash == text_hash)
    )
    score_row = res_score.scalar_one_or_none()
    return _state_row_to_dict(row, score_row)


async def upsert_vacancy_state(
    session: AsyncSession,
    *,
    text_hash: str,
    viewed: bool | None = None,
    favorite: bool | None = None,
    note: str | None = None,
) -> dict:
    res = await session.execute(
        select(VacancyState).where(VacancyState.text_hash == text_hash)
    )
    row = res.scalar_one_or_none()

    now = datetime.utcnow()
    if row is None:
        row = VacancyState(
            text_hash=text_hash,
            viewed_at=now if viewed else None,
            favorite=bool(favorite) if favorite is not None else False,
            note=note if note is not None else None,
            created_at=now,
            updated_at=now,
        )
        session.add(row)
    else:
        updated = False
        if viewed is True:
            row.viewed_at = now
            updated = True
        elif viewed is False:
            row.viewed_at = None
            updated = True
        if favorite is not None:
            row.favorite = bool(favorite)
            updated = True
        if note is not None:
            row.note = note
            updated = True
        if updated:
            row.updated_at = now

    await session.commit()
    await session.refresh(row)

    # score для удобства клиента
    res_score = await session.execute(
        select(AnalysisCache.score).where(AnalysisCache.text_hash == text_hash)
    )
    score_row = res_score.scalar_one_or_none()
    return _state_row_to_dict(row, score_row)


async def list_vacancy_states(
    session: AsyncSession,
    *,
    favorite: bool | None = None,
    viewed: bool | None = None,
    min_score: int | None = None,
) -> list[dict]:
    vs = VacancyState
    ac = AnalysisCache

    # LEFT JOIN, чтобы иметь возможность отдавать score
    q = select(vs, ac.score).select_from(vs).outerjoin(ac, vs.text_hash == ac.text_hash)

    conditions = []
    if favorite is not None:
        conditions.append(vs.favorite == favorite)
    if viewed is True:
        conditions.append(vs.viewed_at.is_not(None))
    elif viewed is False:
        conditions.append(vs.viewed_at.is_(None))
    if min_score is not None:
        conditions.append(ac.score >= int(min_score))

    if conditions:
        q = q.where(and_(*conditions))

    res = await session.execute(q)
    out: list[dict] = []
    for row_state, score in res.all():
        out.append(_state_row_to_dict(row_state, score))
    return out


async def vacancy_get_by_url(session: AsyncSession, url: str) -> Vacancy | None:
    if not url:
        return None
    q = select(Vacancy).where(Vacancy.url == url).limit(1)
    r = await session.execute(q)
    return r.scalars().first()


async def vacancy_get_by_text_hash(session: AsyncSession, text_hash: str) -> Vacancy | None:
    if not text_hash:
        return None
    # В модели Vacancy поле называется content_hash
    q = select(Vacancy).where(Vacancy.content_hash == text_hash).limit(1)
    r = await session.execute(q)
    return r.scalars().first()


# --- Alerts CRUD ---

async def create_alert(
    session: AsyncSession,
    *,
    vacancy_id: int,
    event_type: str,
    severity: str = "info",
    title: str,
    body: str = "",
    dedup_key: str,
    version_id: int | None = None,
    score_before: int | None = None,
    score_after: int | None = None,
    quality_delta_before: int | None = None,
    quality_delta_after: int | None = None,
) -> Alert | None:
    """Создаёт алерт, если dedup_key ещё не существует."""
    q = select(Alert).where(Alert.dedup_key == dedup_key)
    r = await session.execute(q)
    if r.scalars().first():
        return None
    a = Alert(
        vacancy_id=vacancy_id,
        event_type=event_type,
        severity=severity,
        title=title,
        body=body,
        dedup_key=dedup_key,
        version_id=version_id,
        score_before=score_before,
        score_after=score_after,
        quality_delta_before=quality_delta_before,
        quality_delta_after=quality_delta_after,
    )
    try:
        session.add(a)
        await session.commit()
        await session.refresh(a)
        return a
    except Exception:
        await session.rollback()
        raise


def _window_to_timedelta(window: str | None) -> timedelta | None:
    if not window:
        return None
    w = (window or "").strip().lower()
    if w == "24h":
        return timedelta(hours=24)
    if w == "3d":
        return timedelta(days=3)
    if w == "7d":
        return timedelta(days=7)
    if w == "30d":
        return timedelta(days=30)
    return None


async def list_alerts(
    session: AsyncSession,
    *,
    limit: int = 50,
    is_read: bool | None = None,
    window: str | None = None,
    tracked_only: bool = True,
) -> list[dict]:
    q = (
        select(Alert)
        .options(selectinload(Alert.vacancy))
        .order_by(Alert.created_at.desc())
        .limit(limit)
    )
    if tracked_only:
        q = q.join(UserState, UserState.vacancy_id == Alert.vacancy_id).where(
            UserState.tracked == True  # noqa: E712
        )
    if is_read is not None:
        q = q.where(Alert.is_read == is_read)
    delta = _window_to_timedelta(window)
    if delta is not None:
        since = datetime.now(timezone.utc) - delta
        q = q.where(Alert.created_at >= since)
    r = await session.execute(q)
    rows = r.scalars().all()
    out = []
    for a in rows:
        out.append({
            "id": a.id,
            "created_at": a.created_at.isoformat() if a.created_at else None,
            "vacancy_id": a.vacancy_id,
            "event_type": a.event_type,
            "severity": a.severity,
            "title": a.title,
            "body": a.body,
            "is_read": a.is_read,
            "version_id": a.version_id,
            "vacancy_title": a.vacancy.title if a.vacancy else None,
            "score_before": a.score_before,
            "score_after": a.score_after,
            "quality_delta_before": a.quality_delta_before,
            "quality_delta_after": a.quality_delta_after,
        })
    return out


async def mark_alert_read(
    session: AsyncSession,
    alert_id: int,
) -> bool:
    q = update(Alert).where(Alert.id == alert_id).values(is_read=True)
    r = await session.execute(q)
    await session.commit()
    return r.rowcount > 0


async def mark_all_alerts_read(session: AsyncSession) -> int:
    res = await session.execute(
        update(Alert)
        .where(Alert.is_read.is_(False))
        .values(is_read=True)
    )
    await session.commit()
    return int(res.rowcount or 0)


# --- Analytics ---

def _window_to_dt(window: str) -> datetime:
    now = datetime.now(timezone.utc)
    if window == "24h":
        return now - timedelta(hours=24)
    if window == "3d":
        return now - timedelta(days=3)
    if window == "7d":
        return now - timedelta(days=7)
    if window == "30d":
        return now - timedelta(days=30)
    return now - timedelta(days=7)

def _flag_codes(red_flags):
    out = []
    if isinstance(red_flags, list):
        for f in red_flags:
            if isinstance(f, str):
                out.append(f)
            elif isinstance(f, dict):
                c = f.get("code") or f.get("label")
                if c:
                    out.append(str(c))
    return out

async def analytics_summary(db: AsyncSession, window: str) -> dict:
    since = _window_to_dt(window)

    # Alerts (только по tracked вакансиям — как в списке Alerts)
    alerts_q = (
        select(Alert)
        .join(UserState, UserState.vacancy_id == Alert.vacancy_id)
        .where(UserState.tracked == True, Alert.created_at >= since)  # noqa: E712
        .order_by(Alert.created_at.desc())
    )
    alerts = (await db.execute(alerts_q)).scalars().all()

    by_type = Counter([a.event_type or "unknown" for a in alerts])

    # Versions (snapshots)
    versions = (await db.execute(
        select(TrackedVacancyVersion).where(TrackedVacancyVersion.created_at >= since)
    )).scalars().all()

    scores = []
    hard_reject_n = 0
    rf_counter = Counter()
    qf_counter = Counter()

    changed_n = 0
    for v in versions:
        # Версия считается changed, если у неё есть impact или diff_stats
        if getattr(v, "impact", None) is not None or getattr(v, "diff_stats", None) is not None:
            changed_n += 1

        snap = getattr(v, "analysis_snapshot", None)
        if not snap:
            continue
        if isinstance(snap, str):
            try:
                snap = json.loads(snap)
            except:
                snap = None
        if not isinstance(snap, dict):
            continue

        sc = snap.get("score")
        if sc is not None:
            try:
                scores.append(int(sc))
            except:
                pass

        if snap.get("hard_reject"):
            hard_reject_n += 1

        for c in _flag_codes(snap.get("red_flags")):
            rf_counter[c] += 1

        qf = snap.get("quality_flags") or []
        if isinstance(qf, list):
            for c in qf:
                if c:
                    qf_counter[str(c)] += 1

    avg_score = round(sum(scores) / len(scores), 2) if scores else None
    hard_reject_rate = round(hard_reject_n / len(scores), 3) if scores else None

    # Fallback по JobAnalysis: та же таблица tracked (UserState), последний анализ на вакансию за окно или вообще последний
    if not scores:
        # 1) id отслеживаемых вакансий из той же таблицы, что обновляет set_tracked (UserState)
        tracked_res = await db.execute(
            select(UserState.vacancy_id).where(UserState.tracked == True)  # noqa: E712
        )
        tracked_ids = [r[0] for r in tracked_res.all()]
        if not tracked_ids:
            pass
        else:
            # 2) анализы за окно по этим вакансиям
            ja_q = (
                select(JobAnalysis)
                .where(
                    JobAnalysis.job_id.in_(tracked_ids),
                    JobAnalysis.analyzed_at >= since,
                )
                .order_by(JobAnalysis.analyzed_at.desc())
            )
            ja_rows = (await db.execute(ja_q)).scalars().all()
            # 3) последний анализ на вакансию (job_id уникален, но на всякий случай оставляем первый по desc)
            latest = {}
            for a in ja_rows:
                if a.job_id not in latest:
                    latest[a.job_id] = a
            # если за окно нет — берём последний по каждой вакансии без фильтра по дате
            if not latest:
                ja_q_all = (
                    select(JobAnalysis)
                    .where(JobAnalysis.job_id.in_(tracked_ids))
                    .order_by(JobAnalysis.analyzed_at.desc())
                )
                all_rows = (await db.execute(ja_q_all)).scalars().all()
                for a in all_rows:
                    if a.job_id not in latest:
                        latest[a.job_id] = a
            job_scores = []
            job_hard_reject_n = 0
            job_rf_counter = Counter()
            for a in latest.values():
                sc = getattr(a, "score", None)
                if sc is not None:
                    try:
                        job_scores.append(int(sc))
                    except (TypeError, ValueError):
                        pass
                reason = (getattr(a, "reason", None) or "") or ""
                if sc is not None and (sc < 60 or "hard gate" in reason.lower() or "rejected by hard gate" in reason.lower()):
                    job_hard_reject_n += 1
                raw_rf = getattr(a, "red_flags", None)
                if raw_rf:
                    rf_list = json.loads(raw_rf) if isinstance(raw_rf, str) else (raw_rf if isinstance(raw_rf, list) else [])
                    for c in _flag_codes(rf_list):
                        job_rf_counter[c] += 1
            if job_scores:
                avg_score = round(sum(job_scores) / len(job_scores), 1)
                hard_reject_rate = round(job_hard_reject_n / len(job_scores), 3)
                if not rf_counter and job_rf_counter:
                    rf_counter = job_rf_counter

    return {
        "window": window,
        "since": since.isoformat(),
        "alerts_total": len(alerts),
        "alerts_by_type": dict(by_type),
        "versions_total": len(versions),
        "changed_versions": changed_n,
        "avg_score": avg_score,
        "hard_reject_rate": hard_reject_rate,
        "top_red_flags": rf_counter.most_common(10),
        "top_quality_flags": qf_counter.most_common(10),
    }
