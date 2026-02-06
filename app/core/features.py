from __future__ import annotations

from dataclasses import dataclass, field
import re


@dataclass
class VacancyFeatures:
    roles: set[str] = field(
        default_factory=set
    )  # python_backend, qa, base_frontend, devops, data
    skills: set[str] = field(
        default_factory=set
    )  # python, fastapi, sql, pytest, selenium, docker...
    seniority: str | None = None  # junior|middle|senior|lead
    years_min: int | None = None  # 0..10
    work_format: str | None = None  # remote|hybrid|office
    relocation: bool = False
    languages: set[str] = field(default_factory=set)  # english, russian
    red_signals: set[str] = field(
        default_factory=set
    )  # overtime, no_salary, 6days, huge_test_task...


ROLE_MAP: dict[str, list[str]] = {
    "python_backend": [
        "python backend",
        "backend python",
        "fastapi",
        "django",
        "flask",
    ],
    "qa": ["qa", "quality assurance", "tester", "тестиров", "pytest", "selenium"],
    "base_frontend": [
        "frontend",
        "javascript",
        "typescript",
        "react",
        "vue",
        "html",
        "css",
    ],
    "devops": ["devops", "ci/cd", "docker", "kubernetes", "k8s"],
    "data": ["data analyst", "data engineer", "etl", "spark", "airflow"],
}

SKILL_WORDS: list[str] = [
    "python",
    "fastapi",
    "django",
    "flask",
    "sql",
    "postgres",
    "sqlite",
    "pytest",
    "selenium",
    "playwright",
    "git",
    "linux",
    "docker",
    "kubernetes",
    "k8s",
    "javascript",
    "typescript",
    "react",
    "vue",
    "html",
    "css",
]

SENIORITY_WORDS: dict[str, list[str]] = {
    "junior": ["junior", "trainee", "intern", "стаж", "джун"],
    "middle": ["middle", "mid-level", "мидл"],
    "senior": ["senior", "sr", "сеньор"],
    "lead": ["lead", "team lead", "tech lead"],
}

WORK_FORMAT_WORDS: dict[str, list[str]] = {
    "remote": ["remote", "удал", "work from home", "wfh"],
    "hybrid": ["hybrid", "гибрид"],
    "office": ["office", "onsite", "офис", "на месте"],
}

LANG_WORDS: dict[str, list[str]] = {
    "english": ["english", "англий"],
    "russian": ["russian", "русск"],
}

RED_FLAGS: dict[str, list[str]] = {
    "no_salary": [
        "salary not specified",
        "з/п не указана",
        "без вилки",
        "no salary range",
    ],
    "overtime": ["overtime", "переработ", "ненормир"],
    "6days": ["6/1", "six days", "6 days", "шестиднев"],
    "huge_test_task": ["test task", "тестовое задание"],
    "relocation": ["relocation", "релокац", "переезд"],
}

RE_YEARS = re.compile(r"(\d{1,2})\s*\+?\s*(?:years|yrs|лет|года|год)\b", re.I)


def extract_features(text: str) -> VacancyFeatures:
    """
    Простая эвристическая функция извлечения признаков вакансии из текста.

    Использует словари ключевых слов и regex для стажа.
    """
    t = (text or "").lower()
    f = VacancyFeatures()

    # roles
    for role, needles in ROLE_MAP.items():
        if any(n in t for n in needles):
            f.roles.add(role)

    # skills
    for s in SKILL_WORDS:
        if s in t:
            f.skills.add(s)

    # seniority
    for level, needles in SENIORITY_WORDS.items():
        if any(n in t for n in needles):
            f.seniority = level
            break

    # years
    m = RE_YEARS.search(t)
    if m:
        try:
            f.years_min = int(m.group(1))
        except ValueError:
            pass

    # work format
    for wf, needles in WORK_FORMAT_WORDS.items():
        if any(n in t for n in needles):
            f.work_format = wf
            break

    # languages
    for lang, needles in LANG_WORDS.items():
        if any(n in t for n in needles):
            f.languages.add(lang)

    # red signals
    for key, needles in RED_FLAGS.items():
        if any(n in t for n in needles):
            f.red_signals.add(key)
            if key == "relocation":
                f.relocation = True

    return f
