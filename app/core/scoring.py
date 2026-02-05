"""Score вакансии + причины (соответствие профилю)."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class ScoreReason:
    """Одна причина по score."""
    kind: str  # e.g. "skill_match", "level_match", "format_match"
    text: str
    impact: float  # вклад в итоговый score (например -0.1, +0.2)


def compute_score(
    vacancy_skills: list[str],
    vacancy_level: str | None,
    vacancy_employment_type: str,
    profile_skills: list[str],
    profile_level: str,
    profile_work_format: str,
) -> tuple[float, list[ScoreReason]]:
    """
    Считает score 0..1 и список причин.
    Упрощённая логика: совпадение скиллов, уровня, формата работы.
    """
    reasons: list[ScoreReason] = []
    score = 0.5  # база

    # Скиллы
    if profile_skills and vacancy_skills:
        overlap = len(set(profile_skills) & set(vacancy_skills)) / max(len(set(vacancy_skills)), 1)
        s = min(overlap * 0.4, 0.4)
        score += s
        reasons.append(ScoreReason("skill_match", f"Совпадение скиллов: {s:.2f}", s))

    # Уровень (junior/junior_plus и т.д.)
    if vacancy_level and profile_level:
        if vacancy_level.lower() == profile_level.lower():
            score += 0.2
            reasons.append(ScoreReason("level_match", "Уровень совпадает", 0.2))
        else:
            reasons.append(ScoreReason("level_mismatch", f"Уровень вакансии: {vacancy_level}", -0.1))
            score -= 0.1

    # Формат (remote/office/hybrid/any)
    if vacancy_employment_type and profile_work_format and profile_work_format != "any":
        v = vacancy_employment_type.lower()
        p = profile_work_format.lower()
        if p in v or v == "remote" and p == "remote":
            score += 0.1
            reasons.append(ScoreReason("format_match", "Формат подходит", 0.1))
        else:
            reasons.append(ScoreReason("format_mismatch", f"Формат вакансии: {v}", -0.05))
            score -= 0.05

    score = max(0.0, min(1.0, score))
    return round(score, 2), reasons
