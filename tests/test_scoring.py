import pytest
from app.services.scoring import score_vacancy


def test_score_vacancy_skill_match():
    profile = {
        "skills": ["python", "fastapi"],
        "level": "junior",
        "work_format": "remote",
    }

    text = "We need python and fastapi developer"
    role = "Python Backend"

    out_no_skills = score_vacancy(text, role, {**profile, "skills": []})
    out_with_skills = score_vacancy(text, role, profile)

    assert 0 <= out_with_skills["score"] <= 100
    # наличие подходящих skills должно давать заметный бонус
    assert out_with_skills["score"] >= out_no_skills["score"] + 5
    assert (
        "python" in out_with_skills["reason"].lower()
        or "fastapi" in out_with_skills["reason"].lower()
    )


def test_score_vacancy_level_match():
    profile = {"skills": [], "level": "junior", "work_format": "any"}
    out = score_vacancy("Junior developer wanted", "Junior Python", profile)
    assert 0 <= out["score"] <= 100
    assert out["score"] >= 50


def test_score_vacancy_empty_profile():
    profile = {"skills": [], "level": "junior", "work_format": "any"}
    out = score_vacancy("Some text", "Title", profile)
    assert out["score"] in range(0, 101)
    assert isinstance(out["reason"], str)
