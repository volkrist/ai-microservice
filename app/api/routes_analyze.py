import asyncio
import json
import os

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.hashing import sha256_text
from app.db.base import get_db
from app.db.repo import (
    analysis_cache_key_raw,
    get_analysis_cache,
    get_or_create_profile,
    profile_model_to_dict,
    save_analysis_cache,
)
from app.schemas import AnalyzeTextRequest, AnalyzeTextResponse
from app.services.analysis_postprocess import postprocess_analysis
from app.services.openai_analyze import analyze_with_ai
from app.services.personalize import personalize_response

router = APIRouter(prefix="/analyze", tags=["analyze"])


def _get_openai_model() -> str:
    """Единая точка получения модели LLM для анализа вакансий."""
    return os.getenv("OPENAI_MODEL", "gpt-4.1-mini")


async def _normalize_response(
    data: dict,
    *,
    db: AsyncSession,
    cached: bool,
    text: str,
    profile: dict,
    text_hash: str | None = None,
) -> dict:
    """
    Приводит ответ к контракту: score, reason (str), red_flags.

    Пайплайн (общий для cache-hit и fresh):
    raw (LLM или cache) → personalize_response (profile.json) → postprocess_analysis (DB-профиль).
    """
    t = (text or "").strip()

    # 1) ранний fallback только для действительно коротких и «однословных» текстов:
    # дешёвый и предсказуемый ответ независимо от cache/LLM.
    if len(t) < 30 and t.count(" ") < 3:
        flags = [
            {
                "code": "suspicious_short_text",
                "label": "suspicious_short_text",
                "evidence": None,
            }
        ]
        out = {
            "score": 0,
            "reason": "Text too short or not a vacancy description",
            "red_flags": flags,
            "cached": cached,
            "text_only_hash": sha256_text(t),
        }
        if text_hash:
            out["text_hash"] = text_hash
        return out

    # 2) страховка: если RAW-результат неожиданно не dict — возвращаем пустой валидный ответ
    if not isinstance(data, dict):
        flags = [
            {
                "code": "invalid_llm_response",
                "label": "invalid_llm_response",
                "evidence": None,
            }
        ]
        out = {
            "score": 0,
            "reason": "Empty analysis result",
            "red_flags": flags,
            "cached": cached,
            "text_only_hash": sha256_text(t),
        }
        if text_hash:
            out["text_hash"] = text_hash
        return out

    # 3) персонализация под profile.json
    personalized = await personalize_response(db, text, data)

    # 2) постпроцессинг (caps/штрафы/фильтры + profile-fit + personalization)
    base_result = {
        "score": int(personalized.get("score", 0)),
        "reason": (personalized.get("reason") or "").strip() or "",
        "red_flags": personalized.get("red_flags") or [],
    }
    out = postprocess_analysis(base_result, text, profile=profile)
    out["cached"] = cached
    if text_hash:
        out["text_hash"] = text_hash
    out["text_only_hash"] = sha256_text(t)
    return out


@router.post("/text", response_model=AnalyzeTextResponse)
async def analyze_text(payload: AnalyzeTextRequest, db: AsyncSession = Depends(get_db)):
    text = (payload.text or "").strip()

    # модель LLM влияет на RAW-ответ и входит в ключ RAW-кэша
    model = _get_openai_model()

    # профиль из БД для персонализации и постпроцессинга
    profile_model = await get_or_create_profile(db)
    profile_data = profile_model_to_dict(profile_model) if profile_model else {}

    # RAW-кэш зависит только от текста и модели (не от профиля)
    text_hash = analysis_cache_key_raw(text, model)

    # 1) ищем в кэше по text_hash
    cached_result = await get_analysis_cache(db, text_hash)
    if cached_result:
        return await _normalize_response(
            cached_result,
            db=db,
            cached=True,
            text=text,
            profile=profile_data,
            text_hash=text_hash,
        )

    # 2) вызов OpenAI (sync в executor)
    loop = asyncio.get_event_loop()
    raw_result = await loop.run_in_executor(None, analyze_with_ai, text)

    # 3) сохраняем в кэш RAW (модель уже известна)
    # в кэш кладём RAW (до персонализации/постпроцессинга)
    reason = (raw_result.get("reason") or "").strip() or ""
    red_flags_json = json.dumps(raw_result.get("red_flags", []), ensure_ascii=False)
    await save_analysis_cache(
        db,
        text_hash=text_hash,
        text_len=len(text),
        model=model,
        score=int(raw_result.get("score", 0)),
        reason=reason,
        red_flags=red_flags_json,
    )

    # 4) единый пайплайн персонализации и постпроцессинга
    return await _normalize_response(
        raw_result,
        db=db,
        cached=False,
        text=text,
        profile=profile_data,
        text_hash=text_hash,
    )
