import os

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.db.repo import get_updates_for_tracked, analysis_cache_key_raw
from app.db.models import Vacancy, UserState

router = APIRouter()


def _get_openai_model() -> str:
    """Единая точка получения модели для трекинга, совпадает с анализом."""
    return os.getenv("OPENAI_MODEL", "gpt-4.1-mini")


@router.get("/track/updates")
async def track_updates(since: str | None = None, db: AsyncSession = Depends(get_db)):
    events = await get_updates_for_tracked(db, since)
    return {
        "items": [
            {
                "vacancy_id": e.vacancy_id,
                "type": e.type,
                "created_at": e.created_at.isoformat(),
                "diff_summary": e.diff_summary,
            }
            for e in events
        ]
    }


@router.get("/track/active")
async def track_active(db: AsyncSession = Depends(get_db)):
    """
    Возвращает список активных tracked-вакансий из БД.
    Минимум: text_hash (по полному тексту + модели), vacancy_id, title, created_at.
    """
    model = _get_openai_model()

    q = (
        select(Vacancy, UserState)
        .join(UserState, UserState.vacancy_id == Vacancy.id)
        .where(UserState.tracked == True)  # noqa: E712
    )
    res = await db.execute(q)
    out = []
    for vac, state in res.all():
        text = (
            getattr(vac, "text", None)
            or getattr(vac, "description", None)
            or getattr(vac, "snippet", None)
            or ""
        ).strip()
        text_hash = analysis_cache_key_raw(text, model) if text else None
        out.append(
            {
                "vacancy_id": vac.id,
                "text_hash": text_hash,
                "title": getattr(vac, "title", None),
                "created_at": (
                    getattr(vac, "fetched_at", None)
                    or getattr(vac, "published_at", None)
                ),
            }
        )
    return out
