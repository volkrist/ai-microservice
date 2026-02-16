# app/api/routes_analytics.py
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.db.repo import analytics_summary

router = APIRouter(prefix="/v1/analytics", tags=["analytics"])

@router.get("/summary")
async def get_summary(
    window: str = Query("7d", pattern="^(24h|3d|7d|30d)$"),
    db: AsyncSession = Depends(get_db),
):
    return await analytics_summary(db, window)
