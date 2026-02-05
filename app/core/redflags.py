"""Риски по вакансии + объяснения."""
from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass
class RedFlag:
    """Один красный флаг."""
    code: str
    title: str
    explanation: str
    severity: str  # "low" | "medium" | "high"


# Паттерны и правила (упрощённо)
SUSPICIOUS_PATTERNS = [
    (r"заработок\s+без\s+вложений", "no_investment_earn", "Подозрительные обещания заработка", "high"),
    (r"млн\s+руб", "big_money", "Обещание миллионов без опыта", "medium"),
    (r"срочно\s+нужн[оа]", "urgent", "Срочный найм часто связан с мошенничеством", "low"),
    (r"удалённо\s*,\s*оплата\s+по", "remote_pay_later", "Оплата по факту — риск", "medium"),
]


def extract_red_flags(text: str) -> list[RedFlag]:
    """Извлекает красные флаги из текста вакансии."""
    if not text or not text.strip():
        return []
    text_lower = text.lower().strip()
    flags: list[RedFlag] = []
    seen: set[str] = set()
    for pattern, code, title, severity in SUSPICIOUS_PATTERNS:
        if code in seen:
            continue
        if re.search(pattern, text_lower, re.IGNORECASE):
            seen.add(code)
            flags.append(RedFlag(code=code, title=title, explanation=title, severity=severity))
    return flags
