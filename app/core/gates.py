# app/core/gates.py

import re

SENIOR_KEYWORDS = [
    r"\bsenior\b",
    r"\blead\b",
    r"\bprincipal\b",
    r"\bstaff\b",
    r"\bhead\b",
]

# Безопасные контексты для "senior" - не считаем требованием к кандидату
# Только явные конструкции про mentorship/work-with/guidance/reporting/growth
SAFE_SENIOR = [
    r"mentorship from senior",
    r"work with senior",
    r"work alongside senior",
    r"pair with senior",
    r"with guidance from senior",
    r"guided by senior",
    r"supported by senior",
    r"reporting to senior",
    r"senior team members",
    r"grow into (a )?(middle|senior)",
    r"opportunity to grow into (a )?(middle|senior)",
    # senior developers/engineers только в связке с mentorship/work-with
    r"(mentorship|guidance|work with|alongside|pair with)\s+senior\s+(developers|engineers|colleagues)",
]

# Опасные паттерны - это требование к кандидату
DANGER_SENIOR = [
    r"^senior\b",  # заголовок/начало (Senior Python Developer)
    r"\bsenior\b\s+(python|backend|frontend|software|data|full.?stack)\s+(developer|engineer)\b",
    r"\b(senior|lead|principal|staff)\b\s+(developer|engineer)\b",
    r"\b(role|position|job|vacancy)\b.*\b(senior|lead|principal|staff)\b",
    r"\bwe (need|want)\b.*\b(senior|lead|principal|staff)\b",
    r"\b(senior|lead|principal|staff)\b.*\b(required|preferred|needed)\b",
    r"\bwe are (hiring|looking for|seeking)\b.*\b(senior|lead|principal|staff)\b",
    r"\bsenior\b.*\b(required|preferred|needed|looking for|seeking|hiring)\b",
    r"\bsenior\b.*\b(engineer|developer)\b.*\b(position|role|job|vacancy)\b",
]


def detect_seniority(text: str) -> bool:
    t = text.lower()
    for p in SENIOR_KEYWORDS:
        if re.search(p, t):
            return True
    return False


def _is_safe_senior_context(tl: str) -> bool:
    """Проверяет, что 'senior' в безопасном контексте (mentorship, team, etc.)."""
    return any(re.search(p, tl, re.IGNORECASE) for p in SAFE_SENIOR)


def _is_senior_requirement(tl: str) -> bool:
    """Проверяет, что 'senior' - это требование к кандидату."""
    return any(re.search(p, tl, re.IGNORECASE | re.MULTILINE) for p in DANGER_SENIOR)


def detect_min_years(text: str) -> int | None:
    # 3+ years, 5 years experience, 4+ yrs
    m = re.findall(r"(\d+)\s*\+?\s*(?:years|yrs)", text.lower())
    if not m:
        return None
    return max(int(x) for x in m)


def apply_hard_gates(text: str, profile: dict) -> list[str]:
    flags: list[str] = []

    level = (profile.get("level") or "").lower() or None  # junior / middle / senior

    # 1) senior keywords - reject только если это требование/роль, а не контекст команды
    if level != "senior":
        tl = text.lower()
        
        # быстрый выход: если вообще нет senior/lead/staff/etc
        has_seniorish = any(re.search(p, tl) for p in SENIOR_KEYWORDS)
        if has_seniorish:
            # 1) если это явная senior-роль/позиция — reject сразу
            if _is_senior_requirement(tl):
                # но разрешаем safe-context только если нет признаков "позиция/роль"
                # (safe должен быть узким: mentorship/work-with/etc)
                if not _is_safe_senior_context(tl):
                    flags.append("senior_only")
            # 2) иначе, если это только безопасный контекст — не reject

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
