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

    result_in = {"score": base_score, "reason": "", "red_flags": flags}
    # no-cache сценарий
    out1 = postprocess_analysis(result_in, text, profile=None)
    # cache сценарий (тот же текст/флаги)
    out2 = postprocess_analysis(result_in, text, profile=None)

    # suspicious_short_text должен быть удалён
    assert all(f["code"] != RedFlagCode.SUSPICIOUS_SHORT_TEXT.value for f in out1["red_flags"])
    # скор почти не меняется (никаких других флагов/штрафов нет)
    assert out1["score"] == base_score
    # cache / no-cache дают одинаковый результат
    assert out1["score"] == out2["score"]
    assert out1["red_flags"] == out2["red_flags"]


def test_short_text_suspicious_kept_and_score_lower():
    """B. Короткий текст: suspicious_short_text остаётся, скор заметно ниже, cache/no-cache эквивалентны."""
    text = "Short vacancy text"  # длина < 150
    base_score = 90
    flags = [_flag(RedFlagCode.SUSPICIOUS_SHORT_TEXT)]

    result_in = {"score": base_score, "reason": "", "red_flags": flags}
    out1 = postprocess_analysis(result_in, text, profile=None)
    out2 = postprocess_analysis(result_in, text, profile=None)

    # suspicious_short_text должен остаться
    assert any(f["code"] == RedFlagCode.SUSPICIOUS_SHORT_TEXT.value for f in out1["red_flags"])
    # caps + штрафы должны снизу ограничить скор
    assert out1["score"] < base_score
    # cache / no-cache эквивалентны
    assert out1["score"] == out2["score"]
    assert out1["red_flags"] == out2["red_flags"]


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

    result_in = {"score": base_score, "reason": "", "red_flags": flags}
    out = postprocess_analysis(result_in, text, profile=None)
    out_flags = out["red_flags"]

    codes = {f["code"] for f in out_flags}
    assert RedFlagCode.NO_SALARY.value in codes
    assert RedFlagCode.NO_TECH_STACK.value in codes

    # скор должен сильно просесть (caps по whitelist + сумма штрафов)
    assert out["score"] < base_score
    assert out["score"] <= 50
