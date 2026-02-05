import pytest

from app.services.analysis_postprocess import postprocess_analysis
from app.domain.red_flags import RedFlagCode


def _flag(code: RedFlagCode) -> dict:
    return {"code": code.value, "label": "x", "evidence": None}


def test_long_text_suspicious_removed_and_score_high():
    """A. Длинный текст: suspicious_short_text удаляется, скор почти не падает, cache/no-cache эквивалентны."""
    text = "Very good vacancy description. " * 10  # длина явно >= 150
    base_score = 90
    flags = [_flag(RedFlagCode.SUSPICIOUS_SHORT_TEXT)]

    # no-cache сценарий
    score1, flags1 = postprocess_analysis(text, base_score, flags, profile=None)
    # cache сценарий (тот же текст/флаги)
    score2, flags2 = postprocess_analysis(text, base_score, flags, profile=None)

    # suspicious_short_text должен быть удалён
    assert all(f["code"] != RedFlagCode.SUSPICIOUS_SHORT_TEXT.value for f in flags1)
    # скор почти не меняется (никаких других флагов/штрафов нет)
    assert score1 == base_score
    # cache / no-cache дают одинаковый результат
    assert score1 == score2
    assert flags1 == flags2


def test_short_text_suspicious_kept_and_score_lower():
    """B. Короткий текст: suspicious_short_text остаётся, скор заметно ниже, cache/no-cache эквивалентны."""
    text = "Short vacancy text"  # длина < 150
    base_score = 90
    flags = [_flag(RedFlagCode.SUSPICIOUS_SHORT_TEXT)]

    score1, flags1 = postprocess_analysis(text, base_score, flags, profile=None)
    score2, flags2 = postprocess_analysis(text, base_score, flags, profile=None)

    # suspicious_short_text должен остаться
    assert any(f["code"] == RedFlagCode.SUSPICIOUS_SHORT_TEXT.value for f in flags1)
    # caps + штрафы должны снизу ограничить скор
    assert score1 < base_score
    # cache / no-cache эквивалентны
    assert score1 == score2
    assert flags1 == flags2


def test_multiple_real_flags_reduce_score_and_whitelist_caps():
    """
    C. Несколько реальных флагов (например no_salary, no_tech_stack):
    - скор заметно падает;
    - whitelist-кап работает (caps + штрафы).
    """
    text = "Short text about vacancy"  # < 150, чтобы ничего не отфильтровалось по длине
    base_score = 95
    flags = [
        _flag(RedFlagCode.NO_SALARY),
        _flag(RedFlagCode.NO_TECH_STACK),
    ]

    score, out_flags = postprocess_analysis(text, base_score, flags, profile=None)

    codes = {f["code"] for f in out_flags}
    assert RedFlagCode.NO_SALARY.value in codes
    assert RedFlagCode.NO_TECH_STACK.value in codes

    # скор должен сильно просесть (caps по whitelist + сумма штрафов)
    assert score < base_score
    assert score <= 50
