from __future__ import annotations

from typing import Any, Dict, List
import logging

from app.core.features import extract_features
from app.core.gates import apply_hard_gates
from app.core.personalization import apply_personalization
from app.domain.red_flags import CAP_SCORE_80_VALUES, RedFlagCode

# Семантика score для UI и фильтров:
# 90–100 — идеально, можно откликаться сразу
# 70–89  — стоит рассмотреть
# 50–69  — сомнительно
# <50    — шум

CAP_IF_FLAG = 80
CAP_IF_2PLUS_FLAGS = 70
CAP_IF_95_AND_FLAGS = 85

logger = logging.getLogger(__name__)

# Штрафы по whitelist code (только известные коды)
PENALTY_POINTS: Dict[str, int] = {
    "insufficient_job_details": 15,
    "suspicious_short_text": 12,
    "no_salary": 15,
    "no_tech_stack": 10,
    "junior_but_senior_requirements": 12,
    "enterprise_heavy_process": 8,
    "remote_self_management_risk": 6,
    "limited_experience": 6,
    "basic_skills_only": 4,
}


def _apply_score_caps(score: int, red_flags: List[dict]) -> int:
    """
    Пост-процессинг score:
    - caps по whitelist CAP_SCORE_80_VALUES;
    - сумма штрафов по PENALTY_POINTS;
    - итоговый score в диапазоне [0, 100].
    """
    s = score
    flags = red_flags or []

    # caps (только whitelist)
    if any(
        (f.get("code") or "") in CAP_SCORE_80_VALUES
        for f in flags
        if isinstance(f, dict)
    ):
        s = min(s, CAP_IF_FLAG)
    if len(flags) >= 2:
        s = min(s, CAP_IF_2PLUS_FLAGS)
    if s >= 95 and flags:
        s = CAP_IF_95_AND_FLAGS

    # штрафы (после caps, только whitelist из PENALTY_POINTS)
    penalty = 0
    seen = set()
    for f in flags:
        if not isinstance(f, dict):
            continue
        code = (f.get("code") or "").strip()
        if not code or code in seen:
            continue
        seen.add(code)
        penalty += PENALTY_POINTS.get(code, 0)

    s = s - penalty
    return s


def _apply_profile_fit(score: int, text: str, profile: Dict[str, Any] | None) -> int:
    if not profile:
        return score

    t = (text or "").lower()
    focus = set(profile.get("focus_roles") or [])
    level = (profile.get("level") or "").lower()

    delta = 0

    # 1) Наказание за senior/lead при junior
    if level.startswith("junior") and any(
        k in t for k in ["senior", "lead", "principal", "staff"]
    ):
        delta -= 25

    # 2) Плюс за Python backend
    if "python_backend" in focus:
        if any(k in t for k in ["python", "fastapi", "django", "flask", "sqlalchemy"]):
            delta += 10

    # 3) Плюс за QA
    if "qa" in focus:
        if any(
            k in t
            for k in [
                "qa",
                "testing",
                "pytest",
                "selenium",
                "playwright",
                "test cases",
            ]
        ):
            delta += 5

    # 4) Плюс за vibe-coding
    if "vibe_coding" in focus:
        if any(
            k in t
            for k in [
                "mvp",
                "prototype",
                "quick iterations",
                "ai-assisted",
                "cursor",
                "vibe coding",
            ]
        ):
            delta += 7

    # 5) Минус за явно “чужой” стек (минимально)
    if any(k in t for k in ["java developer", ".net", "c#", "golang senior"]):
        delta -= 15

    return score + delta


def postprocess_analysis(
    result: dict | None, text: str, profile: dict | None = None
) -> dict:
    """
    Бизнес-постпроцессинг результата анализа вакансии.

    Правильный порядок:
    1) короткий текст (fallback) → return;
    2) базовый анализ (LLM / cache);
    3) базовые red_flags;
    4) extract_features;
    5) apply_personalization;
    6) return result.
    """
    # 1) короткий текст: дешёвый, предсказуемый fallback ДО любого LLM/кэша/персонализации
    t = (text or "").strip()
    if len(t) < 30:
        return {
            "score": 0,
            "reason": "Text too short for analysis",
            "red_flags": [
                {
                    "label": "Suspicious short text",
                    "code": "suspicious_short_text",
                    "evidence": None,
                }
            ],
        }

    # 2) hard gates (до clamp / personalization / score-дельт)
    profile = profile or {}
    hard_flags = apply_hard_gates(text, profile)
    if hard_flags:
        return {
            "score": 0,
            "reason": "Rejected by hard gate rules",
            "red_flags": [
                {"code": c, "label": c, "evidence": None} for c in hard_flags
            ],
            "hard_reject": True,
        }

    if result is None:
        result = {"score": 0, "reason": "", "red_flags": []}
    score = int(result.get("score", 0))
    red_flags = result.get("red_flags") or []

    flags = [f for f in red_flags if isinstance(f, dict)]
    codes_before = [f.get("code") for f in flags if isinstance(f, dict)]

    # 1) профильное смещение
    s_after_profile = _apply_profile_fit(score, text, profile)
    # 2) caps и штрафы по red_flags
    s_after_caps = _apply_score_caps(s_after_profile, flags)
    # 3) финальный clamp
    final_score = max(0, min(100, s_after_caps))

    result = {
        "score": final_score,
        "reason": (result.get("reason") or "").strip() or "",
        "red_flags": flags,
    }

    removed_flags = sorted(
        set(codes_before) - {f.get("code") for f in flags if isinstance(f, dict)}
    )
    try:
        logger.info(
            "postprocess_analysis: raw_score=%s -> after_profile=%s -> final_score=%s, "
            "delta_profile=%+d, delta_caps=%+d, removed_flags=%s",
            score,
            s_after_profile,
            final_score,
            s_after_profile - score,
            s_after_caps - s_after_profile,
            removed_flags,
        )
    except Exception:
        pass

    # --- personalization ---
    base_score = final_score
    profile = profile or {}
    features = extract_features(text)
    result = apply_personalization(result, profile, features)

    # debug: разбор персонализации (без изменения контракта)
    try:
        r = result.get("_debug_role", 0)
        s = result.get("_debug_skills", 0)
        sn = result.get("_debug_senior", 0)
        sm = result.get("_debug_sum", 0)
        fb = result.get("_debug_final_before_clamp", result.get("score"))
        fa = result.get("_debug_final_after_clamp", result.get("score"))
        cl = result.get("_debug_clamped", False)
        result["debug"] = (
            f"base={base_score} role={r:+d} skills={s:+d} senior={sn:+d} "
            f"sum={sm:+d} final={fa} clamped={str(cl).lower()}"
        )
        for k in (
            "_debug_role",
            "_debug_skills",
            "_debug_senior",
            "_debug_sum",
            "_debug_final_before_clamp",
            "_debug_final_after_clamp",
            "_debug_clamped",
        ):
            result.pop(k, None)
    except Exception:
        pass

    # hard cleanup: suspicious_short_text must exist ONLY for truly short inputs
    if len((text or "").strip()) >= 30:
        rfs = result.get("red_flags") or []
        result["red_flags"] = [
            rf
            for rf in rfs
            if not (isinstance(rf, dict) and rf.get("code") == "suspicious_short_text")
            and rf != "suspicious_short_text"
        ]

    # hard_cap по флагам seniority / years / senior_only
    rfs = result.get("red_flags") or []

    def _has_code(code: str) -> bool:
        return any(
            (isinstance(rf, dict) and rf.get("code") == code) or rf == code
            for rf in rfs
        )

    has_seniority_mismatch = _has_code("seniority_mismatch")
    has_years_5_plus = _has_code("years_5_plus")
    has_senior_only = _has_code("senior_only")

    count = sum([has_seniority_mismatch, has_years_5_plus, has_senior_only])
    if count >= 2:
        cap = 28
        reasons = [
            c
            for c, v in [
                ("seniority_mismatch", has_seniority_mismatch),
                ("years_5_plus", has_years_5_plus),
                ("senior_only", has_senior_only),
            ]
            if v
        ]
        cap_reason = ", ".join(reasons) + " -> " + str(cap)
    elif has_senior_only:
        cap = 35
        cap_reason = "senior_only -> 35"
    elif has_years_5_plus:
        cap = 40
        cap_reason = "years_5_plus -> 40"
    elif has_seniority_mismatch:
        cap = 45
        cap_reason = "seniority_mismatch -> 45"
    else:
        cap = None
        cap_reason = None

    if cap is not None:
        result["score"] = min(result["score"], cap)
        result["reason"] = (
            (result.get("reason") or "").strip() + " | hard_cap: " + cap_reason
        )

    return result
