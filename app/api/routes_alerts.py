import os

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.db.models import Alert
from app.db.repo import list_alerts, mark_alert_read, mark_all_alerts_read

router = APIRouter()


@router.get("/alerts/_debug/count")
async def alerts_debug_count(db: AsyncSession = Depends(get_db)):
    if os.getenv("DEBUG", "0") != "1":
        raise HTTPException(status_code=404, detail="Not found")
    n = await db.scalar(select(func.count()).select_from(Alert))
    return {"count": int(n or 0)}


@router.get("/alerts")
async def get_alerts(
    window: str | None = None,
    unread_only: int | None = None,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
):
    is_read = None
    if unread_only == 1:
        is_read = False
    items = await list_alerts(db, limit=limit, is_read=is_read, window=window)
    return {"items": items}


@router.put("/alerts/{alert_id}/read")
async def put_alert_read(
    alert_id: int,
    db: AsyncSession = Depends(get_db),
):
    ok = await mark_alert_read(db, alert_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Alert not found")
    return {"ok": True}


@router.put("/alerts/read_all")
async def alerts_read_all(db: AsyncSession = Depends(get_db)):
    n = await mark_all_alerts_read(db)
    return {"updated": n}
