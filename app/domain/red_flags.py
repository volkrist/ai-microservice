"""Доменные коды red flags. Не генерируем code из LLM, не храним произвольные строки."""

from enum import Enum
from typing import Any


class RedFlagCode(str, Enum):
    LIMITED_EXPERIENCE = "limited_experience"
    BASIC_SKILLS_ONLY = "basic_skills_only"
    REMOTE_SELF_MANAGEMENT_RISK = "remote_self_management_risk"
    SUSPICIOUS_SHORT_TEXT = "suspicious_short_text"
    INSUFFICIENT_JOB_DETAILS = "insufficient_job_details"
    NO_SALARY = "no_salary"
    NO_TECH_STACK = "no_tech_stack"
    JUNIOR_BUT_SENIOR_REQUIREMENTS = "junior_but_senior_requirements"
    ENTERPRISE_HEAVY_PROCESS = "enterprise_heavy_process"
    SENIOR_ONLY = "senior_only"
    YEARS_5_PLUS = "years_5_plus"
    VAGUE_STACK = "vague_stack"


# Флаги, ограничивающие потолок score до 80
CAP_SCORE_80_CODES = (
    RedFlagCode.INSUFFICIENT_JOB_DETAILS,
    RedFlagCode.SUSPICIOUS_SHORT_TEXT,
    RedFlagCode.NO_SALARY,
    RedFlagCode.NO_TECH_STACK,
    RedFlagCode.JUNIOR_BUT_SENIOR_REQUIREMENTS,
    RedFlagCode.ENTERPRISE_HEAVY_PROCESS,
)

CAP_SCORE_80_VALUES = {c.value for c in CAP_SCORE_80_CODES}

# Маппинг сырых строк (от AI или правил) на известный код. Не храним произвольные code.
MAP_RAW_TO_CODE: dict[str, RedFlagCode] = {
    "insufficient_job_details": RedFlagCode.INSUFFICIENT_JOB_DETAILS,
    "suspicious_short_text": RedFlagCode.SUSPICIOUS_SHORT_TEXT,
    "no_salary": RedFlagCode.NO_SALARY,
    "no_tech_stack": RedFlagCode.NO_TECH_STACK,
    "junior_but_senior_requirements": RedFlagCode.JUNIOR_BUT_SENIOR_REQUIREMENTS,
    "enterprise_heavy_process": RedFlagCode.ENTERPRISE_HEAVY_PROCESS,
    "enterprise_heavy": RedFlagCode.ENTERPRISE_HEAVY_PROCESS,
    "limited_experience": RedFlagCode.LIMITED_EXPERIENCE,
    "basic_skills_only": RedFlagCode.BASIC_SKILLS_ONLY,
    "remote_self_management_risk": RedFlagCode.REMOTE_SELF_MANAGEMENT_RISK,
    "senior_only": RedFlagCode.SENIOR_ONLY,
    "years_5_plus": RedFlagCode.YEARS_5_PLUS,
    "vague_stack": RedFlagCode.VAGUE_STACK,
    # варианты написания
    "no tech stack": RedFlagCode.NO_TECH_STACK,
    "no salary": RedFlagCode.NO_SALARY,
    "enterprise heavy": RedFlagCode.ENTERPRISE_HEAVY_PROCESS,
    "junior but senior": RedFlagCode.JUNIOR_BUT_SENIOR_REQUIREMENTS,
}

HUMAN_LABELS: dict[RedFlagCode, str] = {
    RedFlagCode.LIMITED_EXPERIENCE: "Limited experience",
    RedFlagCode.BASIC_SKILLS_ONLY: "Basic skills only",
    RedFlagCode.REMOTE_SELF_MANAGEMENT_RISK: "Remote self-management risk",
    RedFlagCode.SUSPICIOUS_SHORT_TEXT: "Suspicious short text",
    RedFlagCode.INSUFFICIENT_JOB_DETAILS: "Insufficient job details",
    RedFlagCode.NO_SALARY: "No salary stated",
    RedFlagCode.NO_TECH_STACK: "No tech stack",
    RedFlagCode.JUNIOR_BUT_SENIOR_REQUIREMENTS: "Junior role, senior requirements",
    RedFlagCode.ENTERPRISE_HEAVY_PROCESS: "Enterprise heavy process",
    RedFlagCode.SENIOR_ONLY: "Senior only",
    RedFlagCode.YEARS_5_PLUS: "5+ years required",
    RedFlagCode.VAGUE_STACK: "Vague tech stack",
}


def map_to_known_code(flag: Any) -> RedFlagCode | None:
    """Маппинг сырого флага от модели на известный код. Не используем произвольные строки."""
    if not isinstance(flag, dict):
        raw = str(flag).strip().lower() if flag else ""
    else:
        raw = (flag.get("code") or flag.get("label") or "").strip().lower()
    if not raw:
        return None
    return MAP_RAW_TO_CODE.get(raw) or MAP_RAW_TO_CODE.get(raw.replace(" ", "_"))


def map_to_code(flag: Any) -> RedFlagCode | None:
    """
    Маппинг флага от AI на известный код: сначала точное совпадение code/label,
    затем по подстрокам в label. Только whitelist, произвольные code не возвращаем.
    """
    if isinstance(flag, dict):
        raw = (flag.get("code") or flag.get("label") or "").strip().lower()
        if raw:
            code = MAP_RAW_TO_CODE.get(raw) or MAP_RAW_TO_CODE.get(
                raw.replace(" ", "_")
            )
            if code is not None:
                return code
        text = (flag.get("label") or flag.get("code") or "").lower()
    else:
        text = str(flag).lower() if flag else ""
    # маппинг по подстрокам в label (минимум)
    if "experience" in text:
        return RedFlagCode.LIMITED_EXPERIENCE
    if "qa" in text or "basic" in text:
        return RedFlagCode.BASIC_SKILLS_ONLY
    if "remote" in text:
        return RedFlagCode.REMOTE_SELF_MANAGEMENT_RISK
    if "short" in text:
        return RedFlagCode.SUSPICIOUS_SHORT_TEXT
    if "details" in text:
        return RedFlagCode.INSUFFICIENT_JOB_DETAILS
    if "salary" in text or "pay" in text:
        return RedFlagCode.NO_SALARY
    if "tech" in text or "stack" in text:
        return RedFlagCode.NO_TECH_STACK
    if "junior" in text and ("senior" in text or "year" in text):
        return RedFlagCode.JUNIOR_BUT_SENIOR_REQUIREMENTS
    if "enterprise" in text or "legacy" in text:
        return RedFlagCode.ENTERPRISE_HEAVY_PROCESS
    return None


def human_label(code: RedFlagCode) -> str:
    return HUMAN_LABELS.get(code, code.value.replace("_", " ").title())


def normalize_red_flags(raw_flags: list[Any]) -> list[dict[str, Any]]:
    """Приводит флаги от модели к контракту: только известные code (map_to_code), label из словаря, evidence если есть."""
    flags: list[dict[str, Any]] = []
    for flag in raw_flags or []:
        code = map_to_code(flag)
        if code is None:
            continue
        evidence = None
        if isinstance(flag, dict) and flag.get("evidence"):
            evidence = str(flag.get("evidence", "")).strip() or None
        flags.append(
            {
                "label": human_label(code),
                "code": code.value,
                "evidence": evidence,
            }
        )

    return flags
