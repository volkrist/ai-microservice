"""Detect red flags in vacancy text (rule-based)."""

import re
from typing import Any


def detect_red_flags(text: str | None) -> list[dict[str, Any]]:
    """
    Returns list of {code, label, evidence}.
    Codes: unpaid_test, no_salary, vague_role, urgent, expert_everything.
    """
    if not text or not text.strip():
        return []
    t = text.lower().strip()
    flags = []

    # unpaid_test — бесплатный тестовый период / работа на пробу без оплаты
    m = re.search(
        r".{0,60}(бесплатн[ыая]*\s+тест|тестовый\s+период|пробн[ыая]*\s+работа\s+без\s+оплат|работа\s+на\s+пробу).{0,40}",
        t,
        re.I | re.DOTALL,
    )
    if m:
        flags.append(
            {
                "code": "unpaid_test",
                "label": "Unpaid test period",
                "evidence": m.group(0).strip()[:120],
            }
        )

    # no_salary — зарплата не указана / по результатам собеседования без цифр
    if not re.search(r"\d+\s*[кk]\s*руб|\d+\s*\$|зарплат[ае].{0,30}\d+", t):
        if re.search(r"зарплат|оплат|доход|compensation|salary", t):
            flags.append(
                {
                    "code": "no_salary",
                    "label": "No salary stated",
                    "evidence": "Salary mentioned but no numbers",
                }
            )

    # vague_role — размытая роль / «универсальный специалист»
    if re.search(
        r"универсальн|многозадач|разнообразн[ыая]\s+задач|рутина\s+и\s+не\s+только", t
    ):
        flags.append(
            {
                "code": "vague_role",
                "label": "Vague role",
                "evidence": "Generic/vague role description",
            }
        )

    # urgent — срочно / срочный поиск
    m = re.search(
        r".{0,40}(срочно|срочн[ыая].{0,20}поиск|нужен\s+на\s+вчера).{0,30}", t, re.I
    )
    if m:
        flags.append(
            {
                "code": "urgent",
                "label": "Urgent hire",
                "evidence": m.group(0).strip()[:120],
            }
        )

    # expert_everything — требование знать всё (огромный стек)
    stack_phrases = [
        r"знание\s+всех\s+современных",
        r"от\s+а\s+до\s+я\s+в\s+",
        r"expert\s+in\s+everything",
        r"все\s+технологии\s+подряд",
    ]
    for pat in stack_phrases:
        if re.search(pat, t, re.I):
            flags.append(
                {
                    "code": "expert_everything",
                    "label": "Expert in everything",
                    "evidence": "Unrealistic stack",
                }
            )
            break

    return flags
