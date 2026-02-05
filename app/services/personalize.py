from __future__ import annotations

from typing import Any, Dict, List
import logging

from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.red_flags import human_label, map_to_known_code
from app.services.profile import get_profile
from app.services.scoring import apply_personal_scoring


logger = logging.getLogger(__name__)


async def personalize_response(
    session: AsyncSession, text: str, analysis: Dict[str, Any]
) -> Dict[str, Any]:
    """
    Персонализация результата анализа под профиль из profile.json.

    Входной analysis ожидается в формате:
    { "score": number, "reason": string, "red_flags": [] }.

    Контракт ответа НЕ меняется: на выходе те же поля, но score/red_flags
    подправлены с учётом персонального профиля.
    """
    profile = await get_profile(session)

    base_score = int(analysis.get("score", 0))
    base_reason = str(analysis.get("reason", "") or "")

    base_flags: List[dict] = list(analysis.get("red_flags", []) or [])
    # коды существующих флагов (code или label)
    base_flag_codes: List[str] = []
    for f in base_flags:
        if isinstance(f, dict):
            code = f.get("code") or f.get("label")
            if code:
                base_flag_codes.append(str(code))

    personal = apply_personal_scoring(
        text=text,
        base_score=base_score,
        base_reason=base_reason,
        base_red_flags=base_flag_codes,
        profile=profile,
    )

    out = dict(analysis)
    out["score"] = personal.score
    # reason остаётся только текст от LLM (plain language). Веса/формулы/коэффициенты в ответ не попадают.
    out["reason"] = base_reason.strip() if base_reason else ""

    added_codes: List[str] = []
    if personal.red_flags_addendum:
        # только известные code из enum, не произвольные строки
        existing_codes = set(base_flag_codes)
        extra_flags = []
        for raw_code in personal.red_flags_addendum:
            code = map_to_known_code({"code": raw_code})
            if code is None or code.value in existing_codes:
                continue
            existing_codes.add(code.value)
            added_codes.append(code.value)
            extra_flags.append(
                {
                    "label": human_label(code),
                    "code": code.value,
                    "evidence": None,
                }
            )
        if extra_flags:
            out["red_flags"] = base_flags + extra_flags

    # минимальное логирование пайплайна персонализации
    try:
        logger.info(
            "personalize_response: raw_score=%s -> personalized_score=%s (delta=%+d), "
            "added_flags=%s",
            base_score,
            personal.score,
            personal.score - base_score,
            added_codes,
        )
    except Exception:
        # логирование не должно ломать основной поток
        pass

    return out
