"""Источник: LinkedIn (заглушка)."""
from app.sources.base import BaseSource, RawVacancy


class LinkedInSource(BaseSource):
    name = "linkedin"

    def search(self, keywords: list[str], freshness_days: int | None = None) -> list[RawVacancy]:
        # TODO: интеграция с LinkedIn API
        return []

    def fetch_by_id(self, external_id: str) -> RawVacancy | None:
        # TODO: получить вакансию по id
        return None
