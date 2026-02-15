# app/core/analyze_service.py
"""
A3.5 — единый cache-first анализ: /v1/analyze/text, Track/Impact, Alerts.
Один результат, один кэш, один postprocess.
"""

import asyncio
import json
import os
from typing import Any, Dict

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.hashing import sha256_text
from app.db.repo import analysis_cache_key_raw, get_analysis_cache, get_profile_dict, save_analysis_cache
from app.services.analysis_postprocess import postprocess_analysis
from app.services.openai_analyze import analyze_with_ai
from app.services.personalize import personalize_response


def _get_openai_model() -> str:
    return os.getenv("OPENAI_MODEL", "gpt-4.1-mini")


def _get_analyzer_version() -> str:
    return os.getenv("ANALYZER_VERSION", "v2_personal")


def get_openai_model() -> str:
    """Единая точка получения модели LLM (публичный алиас)."""
    return _get_openai_model()


async def analyze_text_cached(
    db: AsyncSession,
    text: str,
    *,
    model: str | None = None,
) -> Dict[str, Any]:
    """
    Cache-first анализ: один результат везде.
    Возвращает dict: score, reason, red_flags, cache ("hit"/"miss"), text_hash, text_only_hash, model, analyzer_version.
    """
    model = model or _get_openai_model()
    analyzer_version = _get_analyzer_version()
    clean = (text or "").strip()

    # 1) ранний fallback для очень коротких текстов
    if len(clean) < 30 and clean.count(" ") < 3:
        flags = [
            {"code": "suspicious_short_text", "label": "suspicious_short_text", "evidence": None}
        ]
        key = analysis_cache_key_raw(clean, model, analyzer_version)
        return {
            "score": 0,
            "reason": "Text too short or not a vacancy description",
            "red_flags": flags,
            "cache": "miss",
            "cached": False,
            "text_hash": key,
            "text_only_hash": sha256_text(clean),
            "model": model,
            "analyzer_version": analyzer_version,
        }

    # 2) cache lookup (key = text_hash из analysis_cache_key_raw, включает ANALYZER_VERSION из env)
    key = analysis_cache_key_raw(clean, model, analyzer_version)
    raw = await get_analysis_cache(db, key)
    cache_hit = raw is not None

    if raw is None:
        # 3) cache miss → LLM → save (с try/except для дедупа)
        loop = asyncio.get_running_loop()
        raw = await loop.run_in_executor(None, analyze_with_ai, clean)
        reason = (raw.get("reason") or "").strip() or ""
        red_flags_json = json.dumps(raw.get("red_flags", []), ensure_ascii=False)
        try:
            await save_analysis_cache(
                db,
                text_hash=key,
                text_len=len(clean),
                model=model,
                score=int(raw.get("score", 0)),
                reason=reason,
                red_flags=red_flags_json,
            )
        except Exception:
            await db.rollback()
            pass

    # 4) personalize + postprocess (единый пайплайн)
    profile = await get_profile_dict(db)
    personalized = await personalize_response(db, clean, raw)
    base_result = {
        "score": int(personalized.get("score", 0)),
        "reason": (personalized.get("reason") or "").strip() or "",
        "red_flags": personalized.get("red_flags") or [],
    }
    out = postprocess_analysis(base_result, clean, profile=profile)

    out["cache"] = "hit" if cache_hit else "miss"
    out["cached"] = cache_hit
    out["text_hash"] = key
    out["text_only_hash"] = sha256_text(clean)
    out["model"] = model
    out["analyzer_version"] = analyzer_version
    return out
