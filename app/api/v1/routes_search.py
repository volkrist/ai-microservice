import asyncio
import json
import os

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import get_db
from app.db.repo import (
    analysis_cache_key_raw,
    get_or_create_profile,
    profile_model_to_dict,
    search_vacancies_local,
    set_tracked,
)
from app.db.repos.vacancies_repo import vacancies_repo
from app.db.repos.job_analysis_repo import job_analysis_repo
from app.schemas import AnalyzeTextResponse
from app.services.analysis_postprocess import postprocess_analysis
from app.services.openai_analyze import analyze_with_ai
from app.services.personalize import personalize_response
from app.services.red_flags import detect_red_flags
from app.services.scoring import score_vacancy

router = APIRouter(prefix="/search", tags=["search"])


def _get_openai_model() -> str:
    """Единая точка получения модели для search/analyze; совпадает с routes_analyze."""
    return os.getenv("OPENAI_MODEL", "gpt-4.1-mini")


def make_snippet(text: str | None, limit: int = 200) -> str:
    if not text:
        return ""
    t = " ".join(text.split())
    return t[:limit]


def profile_to_dict(p) -> dict:
    skills = []
    if getattr(p, "skills", None):
        try:
            skills = (
                json.loads(p.skills) if isinstance(p.skills, str) else list(p.skills)
            )
        except (TypeError, ValueError):
            pass
    return {
        "skills": skills,
        "level": getattr(p, "level", None) or "junior",
        "work_format": getattr(p, "work_format", None) or "any",
    }


class SearchIn(BaseModel):
    keywords: list[str] = Field(default_factory=list)
    freshness_days: int = 3


@router.post("/query")
async def search_query(body: SearchIn, db: AsyncSession = Depends(get_db)):
    results = await search_vacancies_local(db, body.keywords, body.freshness_days)
    profile_model = await get_or_create_profile(db)
    profile = profile_to_dict(profile_model)

    items = []
    for v in results:
        full_text = getattr(v, "text", None) or getattr(v, "description", None) or ""
        fetched = v.fetched_at.isoformat() if v.fetched_at else None
        scoring = score_vacancy(full_text, v.title, profile)
        red_flags = detect_red_flags(full_text or v.title)

        items.append(
            {
                "id": v.id,
                "title": v.title,
                "source": v.source,
                "company": getattr(v, "company", None),
                "url": v.url,
                "created": fetched,
                "fetched_at": fetched,
                "snippet": make_snippet(full_text, 200),
                "is_active": getattr(v, "is_active", True),
                "score": scoring["score"],
                "score_reason": scoring["reason"],
                "red_flags": red_flags,
            }
        )
    return {"items": items}


class TrackIn(BaseModel):
    tracked: bool


@router.put("/{vacancy_id}/track")
async def toggle_track(
    vacancy_id: int, body: TrackIn, db: AsyncSession = Depends(get_db)
):
    await set_tracked(db, vacancy_id, body.tracked)
    return {"ok": True}


@router.post("/{vacancy_id}/analyze", response_model=AnalyzeTextResponse)
async def analyze_vacancy(vacancy_id: int, db: AsyncSession = Depends(get_db)):
    # 1) взять вакансию (нужно для text_hash в ЛЮБОМ случае)
    vacancy = await vacancies_repo.get(db, vacancy_id)
    if not vacancy:
        raise HTTPException(status_code=404, detail="Vacancy not found")

    # ВАЖНО: берём полный текст вакансии, а не сниппет.
    text = (
        getattr(vacancy, "text", None) or getattr(vacancy, "description", None) or ""
    ).strip()
    if not text:
        raise HTTPException(status_code=400, detail="Vacancy text is empty")

    # 2) согласованный text_hash для UI/state: только text+model+analyzer_version
    model = _get_openai_model()
    text_hash = analysis_cache_key_raw(text, model)

    # 3) cache-first, но ДОПИСЫВАЕМ text_hash в ответ
    cached = await job_analysis_repo.get_by_vacancy_id(db, vacancy_id)
    if cached:
        if isinstance(cached, dict):
            cached["text_hash"] = text_hash
            return cached
        setattr(cached, "text_hash", text_hash)
        return cached

    # 4) AI анализ (sync — запускаем в executor)
    loop = asyncio.get_event_loop()
    llm_result = await loop.run_in_executor(None, analyze_with_ai, text)

    # 5) персонализация под профиль
    base_result = await personalize_response(db, text, llm_result)
    base_result = {
        "score": int(base_result.get("score", 0)),
        "reason": (base_result.get("reason") or "").strip() or "",
        "red_flags": base_result.get("red_flags") or [],
    }

    # 6) постпроцессинг (caps/штрафы/profile-fit + personalization), профиль из БД
    profile_model = await get_or_create_profile(db)
    profile = profile_model_to_dict(profile_model) if profile_model else {}
    result = postprocess_analysis(base_result, text, profile=profile)

    # 7) сохранить финальный результат
    saved = await job_analysis_repo.save(db, vacancy_id, result)

    # 8) прикрепить text_hash к ответу, чтобы UI мог хранить state по hash
    if isinstance(saved, dict):
        saved["text_hash"] = text_hash
        return saved
    setattr(saved, "text_hash", text_hash)
    return saved
