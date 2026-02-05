"""Analyze mode: временный rule-based; LLM добавим позже."""

from app.service import job_parse


def analyze_job_text(text: str) -> dict:
    return job_parse(text)
