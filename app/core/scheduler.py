"""Планировщик: job каждые 12 часов (track обновления вакансий)."""
import logging
from datetime import datetime

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger

from app.core.config import settings
from app.services.track_service import run_scheduled_track

logger = logging.getLogger(__name__)

scheduler = BackgroundScheduler()


def _run_track_job() -> None:
    """Периодическая проверка обновлений по отслеживаемым вакансиям."""
    try:
        run_scheduled_track()
        logger.info("Scheduled track job finished at %s", datetime.utcnow().isoformat())
    except Exception as e:
        logger.exception("Scheduled track job failed: %s", e)


def start_scheduler() -> None:
    """Запуск планировщика с интервалом из config."""
    scheduler.add_job(
        _run_track_job,
        trigger=IntervalTrigger(hours=settings.track_interval_hours),
        id="track_updates",
        replace_existing=True,
    )
    scheduler.start()
    logger.info("Scheduler started, track job every %s hours", settings.track_interval_hours)


def stop_scheduler() -> None:
    scheduler.shutdown(wait=False)
