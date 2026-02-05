"""Rule-based scoring 0..100 for vacancy vs profile (no LLM)."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from typing import Dict, List, Tuple

from app.services.profile import Profile


def score_vacancy(
    vacancy_text: str | None,
    vacancy_title: str | None,
    profile: dict,
) -> dict:
    """
    Returns {score: int (0-100), reason: str}.
    Uses profile.skills, profile.level, profile.work_format.
    """
    text = (vacancy_text or "").lower()
    title = (vacancy_title or "").lower()
    combined = f"{title} {text}"

    skills = profile.get("skills") or []
    if isinstance(skills, str):
        skills = [s.strip() for s in skills.split(",") if s.strip()]
    level = (profile.get("level") or "junior").lower()
    work_format = (profile.get("work_format") or "any").lower()

    score = 50
    reasons = []

    # Skills match
    if skills:
        matched = [s for s in skills if s.lower() in combined]
        if matched:
            score += min(30, len(matched) * 10)
            reasons.append(f"skills: {', '.join(matched[:5])}")
        else:
            score -= 15
            reasons.append("no skill match")
    else:
        reasons.append("no profile skills")

    # Level match
    level_keywords = {
        "junior": ["junior", "джуниор", "начинающ"],
        "junior_plus": ["junior", "middle", "джуниор", "мидл"],
    }
    if level in level_keywords:
        if any(k in combined for k in level_keywords[level]):
            score += 15
            reasons.append(f"level '{level}' match")
        else:
            score -= 10
            reasons.append(f"level '{level}' not in text")
    else:
        reasons.append("level not checked")

    # Work format
    if work_format != "any":
        format_ok = work_format in combined or (
            work_format == "remote" and ("удален" in combined or "remote" in combined)
        )
        if format_ok:
            score += 10
            reasons.append(f"format '{work_format}' match")
        else:
            score -= 5
            reasons.append(f"format '{work_format}' not found")

    score = max(0, min(100, score))
    reason = "; ".join(reasons)
    return {"score": score, "reason": reason}


@dataclass
class PersonalScoreResult:
    score: int
    reason_addendum: str
    red_flags_addendum: List[str]
    matched: List[Tuple[str, int]]  # (rule, delta)


def analysis_cache_key(text: str, profile_version: str) -> str:
    # hash(text + profile_version) -> стабильный ключ кэша
    payload = (profile_version + "\n" + text.strip()).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def clamp(n: int, lo: int = 0, hi: int = 100) -> int:
    return max(lo, min(hi, n))


def _has(pattern: str, text: str) -> bool:
    return re.search(pattern, text, flags=re.IGNORECASE | re.MULTILINE) is not None


def apply_personal_scoring(
    *,
    text: str,
    base_score: int,
    base_reason: str,
    base_red_flags: List[str],
    profile: Profile,
) -> PersonalScoreResult:
    t = text

    matched: List[Tuple[str, int]] = []
    add_flags: List[str] = []
    add_reason_bits: List[str] = []

    w = profile.weights

    # ===== positive signals =====
    if _has(r"\bpython\b", t) or _has(r"\bfastapi\b", t) or _has(r"\bflask\b", t):
        matched.append(("python_backend", w.get("python_backend", 0)))

    if (
        _has(r"\bqa\b", t)
        or _has(r"\btest(ing)?\b", t)
        or _has(r"\bselenium\b", t)
        or _has(r"\bpytest\b", t)
    ):
        matched.append(("qa", w.get("qa", 0)))

    if (
        _has(r"\breact\b", t)
        or _has(r"\bhtml\b", t)
        or _has(r"\bcss\b", t)
        or _has(r"\bjavascript\b", t)
    ):
        matched.append(("basic_frontend", w.get("basic_frontend", 0)))

    # junior-целевое
    if _has(r"\bjunior\b", t):
        matched.append(("junior", w.get("junior", 0)))
    if _has(r"\bjunior\+|\bjunior plus\b", t):
        matched.append(("junior_plus", w.get("junior_plus", 0)))

    # vibe-coding (быстро, MVP, итерации)
    vibe_enabled = bool(profile.preferences.get("vibe_coding", False))
    if vibe_enabled and (
        _has(r"\bmvp\b", t)
        or _has(r"\bprototype\b", t)
        or _has(r"\biteration(s)?\b", t)
        or _has(r"\bfast[- ]paced\b", t)
        or _has(r"\bstartup\b", t)
        or _has(r"\bbuild.*from scratch\b", t)
    ):
        matched.append(("vibe_coding", w.get("vibe_coding", 0)))

    if _has(r"\bremote\b|\bhybrid\b", t):
        matched.append(("remote", w.get("remote", 0)))

    if _has(r"\benglish\b", t):
        matched.append(("english_ok", w.get("english_ok", 0)))

    # ===== negative signals / red flags =====
    # "senior only"
    if _has(r"\bsenior\b", t) and not _has(r"\bjunior\b", t):
        add_flags.append("senior_only")
        matched.append(("senior_only", w.get("senior_only", 0)))

    # "5+ years"
    if _has(r"\b5\+?\s*(years|yrs)\b", t) or _has(r"\bmore than 5 years\b", t):
        add_flags.append("years_5_plus")
        matched.append(("years_5_plus", w.get("years_5_plus", 0)))

    # enterprise / heavy process keywords
    if (
        _has(r"\benterprise\b", t)
        or _has(r"\blegacy\b", t)
        or _has(r"\bcompliance\b", t)
    ):
        add_flags.append("enterprise_heavy")
        matched.append(("enterprise_heavy", w.get("enterprise_heavy", 0)))

    # too short / suspicious
    if len(t.strip()) < 600:
        add_flags.append("suspicious_short_text")
        matched.append(("suspicious_short_text", w.get("suspicious_short_text", 0)))

    # vague stack (нет технологий)
    tech_hits = sum(
        1
        for p in [
            r"\bpython\b",
            r"\bfastapi\b",
            r"\bflask\b",
            r"\bdjango\b",
            r"\bpostgres\b",
            r"\bmysql\b",
            r"\bredis\b",
            r"\bdocker\b",
            r"\bkubernetes\b",
            r"\baws\b|\bgcp\b|\bazure\b",
            r"\bpytest\b|\bselenium\b|\bcypress\b",
            r"\breact\b|\bvue\b|\bangular\b",
        ]
        if _has(p, t)
    )
    if tech_hits == 0:
        add_flags.append("vague_stack")
        matched.append(("vague_stack", w.get("vague_stack", 0)))

    # ===== combine =====
    delta = sum(d for _, d in matched)
    final = clamp(int(base_score) + delta)

    # reason addendum (коротко)
    top = sorted(matched, key=lambda x: abs(x[1]), reverse=True)[:6]
    if top:
        add_reason_bits.append("Personal scoring:")
        for rule, d in top:
            sign = "+" if d >= 0 else ""
            add_reason_bits.append(f"- {rule}: {sign}{d}")

    reason_addendum = "\n".join(add_reason_bits).strip()
    red_flags_addendum = [f for f in add_flags if f not in (base_red_flags or [])]

    return PersonalScoreResult(
        score=final,
        reason_addendum=reason_addendum,
        red_flags_addendum=red_flags_addendum,
        matched=matched,
    )
