import pytest
from app.services.red_flags import detect_red_flags


def test_detect_red_flags_empty():
    assert detect_red_flags("") == []
    assert detect_red_flags(None) == []


def test_detect_red_flags_urgent():
    text = "Срочно нужен разработчик на вчера. Звоните."
    out = detect_red_flags(text)
    codes = [f["code"] for f in out]
    assert "urgent" in codes


def test_detect_red_flags_unpaid_test():
    text = "Бесплатный тестовый период 2 недели, потом обсудим оплату."
    out = detect_red_flags(text)
    codes = [f["code"] for f in out]
    assert "unpaid_test" in codes
    assert all("code" in f and "label" in f and "evidence" in f for f in out)
