# app/core/alerts.py
"""Генерация алертов из track updates."""

import logging
import os
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.analyze_service import analyze_text_cached
from app.db.models import TrackedVacancyVersion
from app.db.repo import create_alert

log = logging.getLogger("alerts")

SCORE_THRESHOLD = 70


async def _ensure_analysis_snapshot(session: AsyncSession, item: dict) -> None:
    """Подставляет analysis_snapshot для changed item, если его нет (cache-first анализ)."""
    if not item.get("changed"):
        return
    if item.get("analysis_snapshot") is not None:
        return
    version_id = item.get("version_id")
    if not version_id:
        return
    r = await session.execute(
        select(TrackedVacancyVersion).where(TrackedVacancyVersion.id == version_id)
    )
    v = r.scalar_one_or_none()
    if not v or not getattr(v, "text", None):
        return
    snap = await analyze_text_cached(session, v.text)
    item["analysis_snapshot"] = snap


async def generate_alerts_from_updates(
    session: AsyncSession,
    items: list[dict],
) -> int:
    """
    Для каждого update item проверяет правила и создаёт Alert при срабатывании.
    Возвращает число созданных алертов.
    """
    created = 0
    for it in items:
        await _ensure_analysis_snapshot(session, it)

        version_id = it.get("version_id")
        vacancy_id = it.get("vacancy_id")
        if it.get("is_first_track") and version_id and vacancy_id:
            if os.getenv("DEBUG", "0") == "1":
                log.warning("ALERT tracking_started firing vacancy_id=%s version_id=%s", vacancy_id, version_id)
            event_type = "tracking_started"
            dedup_key = f"{event_type}:{vacancy_id}:{version_id}"
            a = await create_alert(
                session,
                vacancy_id=vacancy_id,
                event_type=event_type,
                severity="info",
                title=(it.get("title") or "").strip() or f"Vacancy #{vacancy_id}",
                body="Vacancy is now tracked (baseline saved).",
                dedup_key=dedup_key,
                version_id=version_id,
            )
            if a:
                created += 1

        if not it.get("changed"):
            continue
        if not version_id:
            continue
        vid = vacancy_id
        title = (it.get("title") or "").strip() or f"Vacancy #{vid}"
        analysis = it.get("analysis_snapshot") or {}
        impact = it.get("impact") or {}

        score_delta = int(impact.get("score_delta") or 0)
        new_score = int(analysis.get("score", 0))
        old_score = new_score - score_delta
        added_flags = list(impact.get("red_flags", {}).get("added", []) or [])

        # Quality delta calculation
        new_qd = int(analysis.get("quality_delta") or 0)
        qd_delta = int((impact.get("quality_delta_delta") or 0))  # если появится в impact позже
        old_qd = new_qd - qd_delta
        added_qflags = list((impact.get("quality_flags", {}) or {}).get("added", []) or [])

        hard_reject = bool(analysis.get("hard_reject"))

        # 1) hard_reject_on_tracked
        if hard_reject:
            event_type = "hard_reject_on_tracked"
            dedup_key = f"{event_type}:{vid}:{version_id}"
            a = await create_alert(
                session,
                vacancy_id=vid,
                event_type=event_type,
                severity="critical",
                title=title,
                body=analysis.get("reason", "Rejected by hard gate"),
                dedup_key=dedup_key,
                version_id=version_id,
                score_before=old_score,
                score_after=new_score,
                quality_delta_before=old_qd,
                quality_delta_after=new_qd,
            )
            if a:
                created += 1
            continue

        # 2) quality_drop (если качество стало заметно хуже)
        if (added_qflags or new_qd <= -10) and (old_qd > -10) and version_id:
            event_type = "quality_drop"
            dedup_key = f"{event_type}:{vid}:{version_id}"
            a = await create_alert(
                session,
                vacancy_id=vid,
                event_type=event_type,
                severity="warn",
                title=title,
                body=f"Quality Δ {old_qd} → {new_qd}" + (f" (added: {', '.join(added_qflags)})" if added_qflags else ""),
                dedup_key=dedup_key,
                version_id=version_id,
                score_before=old_score,
                score_after=new_score,
                quality_delta_before=old_qd,
                quality_delta_after=new_qd,
            )
            if a:
                created += 1

        # 3) score_cross_up
        if old_score < SCORE_THRESHOLD <= new_score:
            event_type = "score_cross_up"
            dedup_key = f"{event_type}:{vid}:{version_id}"
            a = await create_alert(
                session,
                vacancy_id=vid,
                event_type=event_type,
                severity="info",
                title=title,
                body=f"Score {old_score} → {new_score} (≥{SCORE_THRESHOLD})",
                dedup_key=dedup_key,
                version_id=version_id,
                score_before=old_score,
                score_after=new_score,
                quality_delta_before=old_qd,
                quality_delta_after=new_qd,
            )
            if a:
                created += 1

        # 4) score_cross_down
        elif old_score >= SCORE_THRESHOLD > new_score:
            event_type = "score_cross_down"
            dedup_key = f"{event_type}:{vid}:{version_id}"
            a = await create_alert(
                session,
                vacancy_id=vid,
                event_type=event_type,
                severity="warn",
                title=title,
                body=f"Score {old_score} → {new_score} (below {SCORE_THRESHOLD})",
                dedup_key=dedup_key,
                version_id=version_id,
                score_before=old_score,
                score_after=new_score,
                quality_delta_before=old_qd,
                quality_delta_after=new_qd,
            )
            if a:
                created += 1

        # 5) new_red_flag
        elif added_flags:
            event_type = "new_red_flag"
            dedup_key = f"{event_type}:{vid}:{version_id}"
            a = await create_alert(
                session,
                vacancy_id=vid,
                event_type=event_type,
                severity="warn",
                title=title,
                body=f"New flags: {', '.join(added_flags)}",
                dedup_key=dedup_key,
                version_id=version_id,
                score_before=old_score,
                score_after=new_score,
                quality_delta_before=old_qd,
                quality_delta_after=new_qd,
            )
            if a:
                created += 1

    return created
