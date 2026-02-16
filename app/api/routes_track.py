import os
from datetime import datetime
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.alerts import generate_alerts_from_updates
from app.db.base import get_db
from app.db.repo import get_track_updates_with_versions, analysis_cache_key_raw, set_tracked_bulk
from app.db.models import Vacancy, UserState, TrackedVacancyVersion

router = APIRouter()


class BulkTrackRequest(BaseModel):
    ids: List[int]
    tracked: bool


def _parse_since(since: str | None) -> str | None:
    if since is None or since == "":
        return None
    try:
        datetime.fromisoformat(since.replace("Z", "+00:00"))
        return since
    except Exception:
        raise HTTPException(
            status_code=400,
            detail="since must be ISO datetime, e.g. 2026-02-14T00:00:00 (not a number)",
        )


def _get_openai_model() -> str:
    """Единая точка получения модели для трекинга, совпадает с анализом."""
    return os.getenv("OPENAI_MODEL", "gpt-4.1-mini")


@router.post("/track/bulk")
async def track_bulk(req: BulkTrackRequest, db: AsyncSession = Depends(get_db)):
    """Массовое включение/выключение трекинга по списку vacancy id."""
    ids = [x for x in req.ids if isinstance(x, int)]
    count = await set_tracked_bulk(db, ids, req.tracked)
    return {"ok": True, "count": count}


@router.get("/track/updates")
async def track_updates(
    since: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    since = _parse_since(since)
    items = await get_track_updates_with_versions(db, since)
    await generate_alerts_from_updates(db, items)
    return {"items": items}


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


def _version_to_item(v: TrackedVacancyVersion) -> dict:
    created = v.created_at.isoformat() if v.created_at else None
    diff_stats = v.diff_stats or {}
    added = diff_stats.get("added", diff_stats.get("plus", 0)) or 0
    removed = diff_stats.get("removed", diff_stats.get("minus", 0)) or 0

    return {
        "version_id": v.id,
        "created_at": created,
        "changed": bool(v.diff_preview and v.diff_preview.strip()),
        "diff_stats": {"added": added, "removed": removed, "plus": added, "minus": removed},
        "impact": v.impact,
        "diff_preview": v.diff_preview,
    }


@router.get("/track/{vacancy_id}/history")
async def track_history(
    vacancy_id: int,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
):
    q = (
        select(TrackedVacancyVersion)
        .where(TrackedVacancyVersion.vacancy_id == vacancy_id)
        .order_by(TrackedVacancyVersion.created_at.desc())
        .limit(limit)
    )
    res = await db.execute(q)
    versions = res.scalars().all()
    return [_version_to_item(v) for v in versions]


@router.get("/track/version/{version_id}")
async def track_version(
    version_id: int,
    db: AsyncSession = Depends(get_db),
):
    q = select(TrackedVacancyVersion).where(TrackedVacancyVersion.id == version_id)
    res = await db.execute(q)
    v = res.scalars().first()
    if not v:
        raise HTTPException(status_code=404, detail="Version not found")

    unified = getattr(v, "unified_diff", None) or v.diff_preview or ""
    return {
        "id": v.id,
        "vacancy_id": v.vacancy_id,
        "created_at": v.created_at.isoformat() if v.created_at else None,
        "text_only_hash": v.text_only_hash,
        "text": v.text,
        "diff_preview": v.diff_preview,
        "unified_diff": unified,
        "diff_unified": unified,
        "diff": unified,
        "diff_stats": v.diff_stats,
        "impact": v.impact,
    }
