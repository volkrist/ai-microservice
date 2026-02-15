# app/core/analyze_service.py
"""
Единый cache-first анализ: /v1/analyze/text, Track/Impact, Alerts.
Один результат, один кэш, один postprocess.
"""

import asyncio
import json
import os
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.hashing import sha256_text
from app.db.repo import (
    analysis_cache_key_raw,
    get_analysis_cache,
    get_or_create_profile,
    profile_model_to_dict,
    save_analysis_cache,
)
from app.services.analysis_postprocess import postprocess_analysis
from app.services.openai_analyze import analyze_with_ai
from app.services.personalize import personalize_response


def get_openai_model() -> str:
    """Единая точка получения модели LLM."""
    return os.getenv("OPENAI_MODEL", "gpt-4.1-mini")


async def analyze_text_cached(
    db: AsyncSession,
    text: str,
    *,
    model: str | None = None,
) -> dict[str, Any]:
    """
    Cache-first анализ: один результат везде.
    Возвращает dict с score, reason, red_flags, cached, text_hash, text_only_hash.
    """
    model = model or get_openai_model()
    clean = (text or "").strip()

    # 1) ранний fallback для очень коротких текстов
    if len(clean) < 30 and clean.count(" ") < 3:
        flags = [
            {"code": "suspicious_short_text", "label": "suspicious_short_text", "evidence": None}
        ]
        return {
            "score": 0,
            "reason": "Text too short or not a vacancy description",
            "red_flags": flags,
            "cached": False,
            "text_hash": analysis_cache_key_raw(clean, model),
            "text_only_hash": sha256_text(clean),
        }

    # 2) cache lookup
    text_hash = analysis_cache_key_raw(clean, model)
    raw = await get_analysis_cache(db, text_hash)

    if raw is None:
        loop = asyncio.get_running_loop()
        raw = await loop.run_in_executor(None, analyze_with_ai, clean)
        reason = (raw.get("reason") or "").strip() or ""
        red_flags_json = json.dumps(raw.get("red_flags", []), ensure_ascii=False)
        await save_analysis_cache(
            db,
            text_hash=text_hash,
            text_len=len(clean),
            model=model,
            score=int(raw.get("score", 0)),
            reason=reason,
            red_flags=red_flags_json,
        )
        cached = False
    else:
        cached = True

    # 3) personalize + postprocess (единый пайплайн)
    profile_model = await get_or_create_profile(db)
    profile = profile_model_to_dict(profile_model) if profile_model else {}
    personalized = await personalize_response(db, clean, raw)
    base_result = {
        "score": int(personalized.get("score", 0)),
        "reason": (personalized.get("reason") or "").strip() or "",
        "red_flags": personalized.get("red_flags") or [],
    }
    result = postprocess_analysis(base_result, clean, profile=profile)
    result["cached"] = cached
    result["text_hash"] = text_hash
    result["text_only_hash"] = sha256_text(clean)
    return result
