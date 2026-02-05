"""Базовый класс источника вакансий."""
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass
class RawVacancy:
    """Сырые данные вакансии из источника."""
    source: str
    external_id: str | None
    url: str
    title: str
    company: str
    location: str = ""
    employment_type: str = "unknown"
    published_at: datetime | None = None
    text: str | None = None
    raw: dict[str, Any] | None = None


class BaseSource(ABC):
    """Абстрактный источник вакансий."""

    name: str = "base"

    @abstractmethod
    def search(self, keywords: list[str], freshness_days: int | None = None) -> list[RawVacancy]:
        """Поиск вакансий по ключевым словам."""
        ...

    @abstractmethod
    def fetch_by_id(self, external_id: str) -> RawVacancy | None:
        """Получить одну вакансию по external_id (для track)."""
        ...
