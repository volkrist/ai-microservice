from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.analyze_service import analyze_text_cached
from app.db.base import get_db
from app.schemas import AnalyzeTextRequest, AnalyzeTextResponse

router = APIRouter(prefix="/analyze", tags=["analyze"])


@router.post("/text", response_model=AnalyzeTextResponse)
async def analyze_text(payload: AnalyzeTextRequest, db: AsyncSession = Depends(get_db)):
    """Единый cache-first анализ через analyze_text_cached."""
    result = await analyze_text_cached(db, payload.text)
    return AnalyzeTextResponse(
        **{k: v for k, v in result.items() if k in ("score", "reason", "red_flags", "quality_flags", "quality_delta", "cached", "cache", "text_hash", "text_only_hash", "debug")}
    )
