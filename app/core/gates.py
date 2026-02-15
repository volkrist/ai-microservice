# app/core/gates.py

import re

SENIOR_KEYWORDS = [
    r"\bsenior\b",
    r"\blead\b",
    r"\bprincipal\b",
    r"\bstaff\b",
    r"\bhead\b",
]


def detect_seniority(text: str) -> bool:
    t = text.lower()
    for p in SENIOR_KEYWORDS:
        if re.search(p, t):
            return True
    return False


def detect_min_years(text: str) -> int | None:
    # 3+ years, 5 years experience, 4+ yrs
    m = re.findall(r"(\d+)\s*\+?\s*(?:years|yrs)", text.lower())
    if not m:
        return None
    return max(int(x) for x in m)


def apply_hard_gates(text: str, profile: dict) -> list[str]:
    flags: list[str] = []

    level = (profile.get("level") or "").lower() or None  # junior / middle / senior

    # 1) senior keywords
    if detect_seniority(text) and level != "senior":
        flags.append("senior_only")

    # 2) years > level
    min_years = detect_min_years(text)
    if min_years is not None and level:
        allowed = {
            "junior": 1,
            "middle": 3,
            "senior": 5,
        }.get(level)
        if allowed is not None and min_years > allowed:
            flags.append(f"min_experience_{min_years}_years")

    return flags
