"""Track mode: обновления (new/changed) по отслеживаемым вакансиям."""
from datetime import datetime
from typing import Any

from sqlalchemy.orm import Session

from app.db import repo as db_repo
from app.db.base import SessionLocal
from app.db.models import Vacancy
from app.services.job_parser import content_hash, parse_vacancy_text


def get_updates_since(db: Session, since: datetime) -> list[dict[str, Any]]:
    """
    Возвращает события new/changed по вакансиям после since.
    Формат: список { "vacancy_id", "type": "new"|"changed"|"closed", "created_at", "diff_summary", "vacancy": {...} }
    """
    pairs = db_repo.vacancy_list_with_events_since(db, since)
    out: list[dict[str, Any]] = []
    for vacancy, event in pairs:
        out.append({
            "vacancy_id": vacancy.id,
            "type": event.type,
            "created_at": event.created_at.isoformat() if event.created_at else None,
            "diff_summary": event.diff_summary,
            "vacancy": _vacancy_to_dict(vacancy),
        })
    return out


def run_scheduled_track() -> None:
    """
    Job каждые 12 часов: проверяем вакансии с user_state (favorite/viewed)
    и обновляем контент; при изменении content_hash создаём vacancy_event (changed).
    """
    db = SessionLocal()
    try:
        # Упрощённо: все вакансии, у которых есть user_state
        from sqlalchemy import select
        from app.db.models import UserState, Vacancy
        q = select(Vacancy).join(UserState, UserState.vacancy_id == Vacancy.id).distinct()
        vacancies = list(db.execute(q).scalars().all())
        for v in vacancies:
            _check_and_emit_events(db, v)
    finally:
        db.close()


def _check_and_emit_events(db: Session, v: Vacancy) -> None:
    """Проверить вакансию на изменения и записать события."""
    # Заглушка: реально нужно перезапросить источник по v.external_id и v.source
    # и сравнить content_hash. Если изменился — vacancy_event_add(db, v.id, "changed", diff_summary)
    # Здесь только логика: при первом появлении в track можно было бы создать "new"
    pass


def _vacancy_to_dict(v: Vacancy) -> dict:
    return {
        "id": v.id,
        "source": v.source,
        "url": v.url,
        "title": v.title,
        "company": v.company,
        "employment_type": v.employment_type,
        "published_at": v.published_at.isoformat() if v.published_at else None,
    }
