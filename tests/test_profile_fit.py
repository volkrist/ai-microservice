import pytest

from app.services.analysis_postprocess import _apply_profile_fit
from app.services.profile import Profile
from app.services.scoring import apply_personal_scoring


def test_profile_fit_senior_lead_penalty_for_junior():
    text = "We are looking for a Senior Python Developer and Tech Lead."
    profile = {"level": "junior", "focus_roles": []}

    base_score = 80
    adjusted = _apply_profile_fit(base_score, text, profile)

    # сильный минус, но не ниже нуля
    assert adjusted < base_score
    assert adjusted == base_score - 25


def test_profile_fit_python_backend_and_fastapi_plus():
    text = "We need a Python backend engineer with FastAPI and SQLAlchemy experience."
    profile = {"level": "junior", "focus_roles": ["python_backend"]}

    base_score = 70
    adjusted = _apply_profile_fit(base_score, text, profile)

    # плюс за python backend стек
    assert adjusted > base_score
    assert adjusted == base_score + 10


def test_profile_fit_qa_and_pytest_plus():
    text = "QA engineer responsible for testing, writing test cases with pytest and selenium."
    profile = {"level": "junior", "focus_roles": ["qa"]}

    base_score = 65
    adjusted = _apply_profile_fit(base_score, text, profile)

    # плюс за QA/pytest
    assert adjusted > base_score
    assert adjusted == base_score + 5


def test_profile_fit_foreign_stack_penalty():
    """
    frontend/чужой стек даёт небольшой минус, но не в ноль.
    Здесь используем текущий foreign-stack триггер (java/.net/c#/golang senior).
    """
    text = "Senior Java developer with Spring and microservices experience."
    profile = {"level": "junior", "focus_roles": ["python_backend"]}

    base_score = 75
    adjusted = _apply_profile_fit(base_score, text, profile)

    # небольшой минус, но score остаётся положительным
    assert adjusted < base_score
    assert adjusted > 0


# ===== Тесты персонального скоринга (apply_personal_scoring) =====


def _make_profile(
    weights: dict | None = None, preferences: dict | None = None
) -> Profile:
    return Profile(
        version="test",
        level="junior",
        focus=[],
        preferences=preferences or {},
        weights=weights or {},
    )


def test_personal_scoring_senior_lead_penalty():
    text = "We are looking for a Senior Python Developer and Tech Lead."
    base_score = 60
    profile = _make_profile(weights={"senior_only": -25})

    res = apply_personal_scoring(
        text=text,
        base_score=base_score,
        base_reason="",
        base_red_flags=[],
        profile=profile,
    )

    # score должен упасть как минимум на 25, но остаться в допустимом диапазоне
    assert 0 <= res.score <= 100
    assert res.score < base_score
    assert base_score - res.score >= 25


def test_personal_scoring_python_backend_fastapi_plus():
    text = "We need a Python backend engineer with FastAPI and SQLAlchemy."
    base_score = 60
    profile = _make_profile(weights={"python_backend": 10})

    res = apply_personal_scoring(
        text=text,
        base_score=base_score,
        base_reason="",
        base_red_flags=[],
        profile=profile,
    )

    # score растёт хотя бы на 10, но остаётся в [0, 100]
    assert 0 <= res.score <= 100
    assert res.score > base_score
    assert res.score - base_score >= 10


def test_personal_scoring_qa_and_pytest_plus():
    text = "QA engineer responsible for testing, writing test cases with pytest."
    base_score = 60
    profile = _make_profile(weights={"qa": 5})

    res = apply_personal_scoring(
        text=text,
        base_score=base_score,
        base_reason="",
        base_red_flags=[],
        profile=profile,
    )

    # score растёт хотя бы на 5, но остаётся в [0, 100]
    assert 0 <= res.score <= 100
    assert res.score > base_score
    assert res.score - base_score >= 5


def test_personal_scoring_java_senior_penalty_but_not_zero():
    text = "Senior Java developer with Spring and microservices experience."
    base_score = 60
    # используем общий negative-сигнал senior_only как суррогат foreign-стека
    profile = _make_profile(weights={"senior_only": -20})

    res = apply_personal_scoring(
        text=text,
        base_score=base_score,
        base_reason="",
        base_red_flags=[],
        profile=profile,
    )

    assert res.score < base_score
    assert res.score > 0
