from datetime import datetime
from typing import Optional, List

from fastapi import APIRouter, Depends, Query, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.db.models import Vacancy
from app.db.repo import (
    upsert_vacancy,
    get_vacancy_state,
    upsert_vacancy_state,
    list_vacancy_states,
)
from app.db.repos.job_analysis_repo import job_analysis_repo
from app.schemas import VacancyManualIn

router = APIRouter()


@router.post("/vacancies/manual")
async def add_manual_vacancy(
    payload: VacancyManualIn, db: AsyncSession = Depends(get_db)
):
    try:
        v = await upsert_vacancy(
            db,
            {
                "source": "manual",
                "url": str(payload.url),
                "title": payload.title,
                "company": payload.company,
                "location": payload.location,
                "text": payload.text,
                "fetched_at": datetime.utcnow(),
                "is_active": True,
            },
        )
        return {"id": v.id, "url": v.url}
    except Exception as e:
        import traceback
        tb = traceback.format_exc()
        print("=" * 80)
        print("TRACEBACK IN add_manual_vacancy:")
        print(tb)
        print("=" * 80)
        raise HTTPException(status_code=500, detail={"error": str(e), "traceback": tb})


class VacancyStateIn(BaseModel):
    viewed: Optional[bool] = None
    favorite: Optional[bool] = None
    note: Optional[str] = None


class VacancyStateOut(BaseModel):
    text_hash: str
    viewed_at: Optional[str] = None
    favorite: bool
    note: Optional[str] = None
    score: Optional[int] = None


@router.put("/vacancies/{text_hash}/state", response_model=VacancyStateOut)
async def update_vacancy_state(
    text_hash: str, payload: VacancyStateIn, db: AsyncSession = Depends(get_db)
) -> VacancyStateOut:
    """
    Обновляет состояние вакансии по text_hash: viewed/favorite/note.
    viewed=True -> viewed_at=now; viewed=False -> viewed_at=None.
    """
    state = await upsert_vacancy_state(
        db,
        text_hash=text_hash,
        viewed=payload.viewed,
        favorite=payload.favorite,
        note=payload.note,
    )
    return VacancyStateOut(**state)


@router.get("/vacancies/states", response_model=List[VacancyStateOut])
async def get_vacancy_states(
    favorite: Optional[bool] = Query(None),
    viewed: Optional[bool] = Query(None),
    min_score: Optional[int] = Query(None, ge=0, le=100),
    db: AsyncSession = Depends(get_db),
) -> List[VacancyStateOut]:
    """
    Возвращает список состояний вакансий с опциональными фильтрами:
    - favorite: только избранные;
    - viewed: только просмотренные/непросмотренные;
    - min_score: join с AnalysisCache и фильтр по score>=min_score.
    """
    items = await list_vacancy_states(
        db, favorite=favorite, viewed=viewed, min_score=min_score
    )
    return [VacancyStateOut(**i) for i in items]


@router.get("/vacancies/{vacancy_id}")
async def get_vacancy_by_id(vacancy_id: int, db: AsyncSession = Depends(get_db)):
    """
    Минимальный endpoint для догрузки одной вакансии по id.
    Используется UI для rehydrate Details после F5, если вакансии нет в текущем списке.
    """
    v = await db.get(Vacancy, vacancy_id)
    if not v:
        raise HTTPException(status_code=404, detail="Vacancy not found")

    # базовые поля вакансии
    description = getattr(v, "description", None)
    text_value = v.text or description or ""
    
    result = {
        "id": v.id,
        "title": v.title,
        "source": v.source,
        "company": getattr(v, "company", None),
        "url": v.url,
        "created": v.fetched_at.isoformat() if v.fetched_at else None,
        "fetched_at": v.fetched_at.isoformat() if v.fetched_at else None,
        "snippet": ((v.text or description or "")[:200] if (v.text or description) else ""),
        "text": text_value,
        "is_active": getattr(v, "is_active", True),
    }
    
    # Добавляем description отдельно, если оно есть
    if description:
        result["description"] = description

    # последний анализ (score/reason/red_flags) из job_analysis_repo, если есть
    analysis = await job_analysis_repo.get_by_vacancy_id(db, vacancy_id)
    if analysis:
        if isinstance(analysis, dict):
            score = analysis.get("score")
            reason = analysis.get("reason")
            red_flags = analysis.get("red_flags") or []
        else:
            score = getattr(analysis, "score", None)
            reason = getattr(analysis, "reason", None)
            red_flags = getattr(analysis, "red_flags", None) or []

        result["score"] = score
        result["score_reason"] = reason
        result["red_flags"] = red_flags

    return result
