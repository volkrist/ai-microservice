"""Pydantic-схемы для API."""

from typing import Any, List, Optional

from pydantic import BaseModel, Field, HttpUrl


# --- Health ---
class HealthResponse(BaseModel):
    status: str = "ok"


# --- Legacy (service.predict) ---
class PredictRequest(BaseModel):
    text: str


class PredictResponse(BaseModel):
    result: str


# --- Search v1 ---
class SearchQueryRequest(BaseModel):
    keywords: list[str] = Field(default_factory=list, description="Ключевые слова")
    freshness_days: int = Field(default=7, ge=1, le=90, description="Свежесть в днях")


class ScoreReasonOut(BaseModel):
    kind: str
    text: str
    impact: float


class VacancyOut(BaseModel):
    id: int
    source: str
    external_id: str | None
    url: str
    title: str
    company: str
    location: str
    employment_type: str
    published_at: str | None
    fetched_at: str | None
    is_suspicious: bool
    suspicious_reasons: str | None

    class Config:
        from_attributes = True


class SearchItemResponse(BaseModel):
    vacancy: dict[str, Any]
    score: float
    reasons: list[ScoreReasonOut]


class SearchQueryResponse(BaseModel):
    items: list[SearchItemResponse]


class SearchRedFlagOut(BaseModel):
    code: str
    label: str
    evidence: str


class SearchItemWithScoreOut(BaseModel):
    """Item in POST /v1/search/query response."""

    id: int
    title: str
    source: str
    company: str | None
    url: str
    created: str | None
    fetched_at: str | None
    snippet: str
    is_active: bool
    score: int
    score_reason: str
    red_flags: list[SearchRedFlagOut]


# --- Analyze v1 (POST /v1/analyze/text) ---
# Контракт ответа навсегда: { score, reason, red_flags }.
# Разрешено служебное: cached, text_hash, debug (nullable).
# Не возвращаем: веса, формулы, персональные коэффициенты.
class AnalyzeTextRequest(BaseModel):
    text: str


class RedFlag(BaseModel):
    label: str
    code: Optional[str] = None  # ВАЖНО: именно = None (Pydantic v2)
    evidence: Optional[str] = None


class AnalyzeTextResponse(BaseModel):
    score: int
    reason: str = ""  # всегда строка, по умолчанию ""
    red_flags: List[RedFlag] = Field(default_factory=list)
    quality_flags: List[str] = Field(default_factory=list)
    quality_delta: int = 0
    # опциональные поля для отладки/прозрачности
    cached: Optional[bool] = None
    cache: Optional[str] = None  # "hit" / "miss" для проверки A3.5
    text_hash: Optional[str] = None
    text_only_hash: Optional[str] = None  # sha256(text) для сравнения на клиенте
    debug: Optional[str] = None


# --- Track v1 ---
class TrackUpdateItem(BaseModel):
    vacancy_id: int
    changed: bool
    prev_text_only_hash: str | None = None
    text_only_hash: str
    changed_at: str | None = None
    diff_preview: str | None = None


class TrackUpdatesResponse(BaseModel):
    updates: list[TrackUpdateItem]


# --- Profile v1 ---
class ProfileOut(BaseModel):
    skills: list[str] | None
    level: str
    work_format: str
    keywords_default: list[str] | None
    focus_roles: list[str] | None = None


class ProfileUpdateRequest(BaseModel):
    skills: list[str] | None = None
    level: str | None = None
    work_format: str | None = None
    keywords_default: list[str] | None = None
    focus_roles: list[str] | None = None


# --- Vacancies (manual) ---
class VacancyManualIn(BaseModel):
    source: str = "manual"
    url: HttpUrl
    title: str
    company: Optional[str] = None
    location: Optional[str] = None
    text: Optional[str] = None
