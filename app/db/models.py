from sqlalchemy import (
    String,
    Integer,
    DateTime,
    Boolean,
    Text,
    ForeignKey,
    UniqueConstraint,
)
from sqlalchemy.types import JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship
from datetime import datetime, timezone
from app.db.base import Base


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


class Vacancy(Base):
    __tablename__ = "vacancy"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    source: Mapped[str] = mapped_column(String(50), index=True)
    external_id: Mapped[str | None] = mapped_column(
        String(100), nullable=True, index=True
    )
    url: Mapped[str] = mapped_column(String(500), unique=True)
    title: Mapped[str] = mapped_column(String(300))
    company: Mapped[str | None] = mapped_column(String(300), nullable=True)
    location: Mapped[str | None] = mapped_column(String(200), nullable=True)
    employment_type: Mapped[str] = mapped_column(
        String(30), default="unknown"
    )  # remote/hybrid/office/unknown
    published_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    fetched_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, index=True)

    text: Mapped[str | None] = mapped_column(Text, nullable=True)
    content_hash: Mapped[str | None] = mapped_column(
        String(64), nullable=True, index=True
    )

    is_suspicious: Mapped[bool] = mapped_column(Boolean, default=False)
    suspicious_reasons: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )  # JSON string or text
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)

    events: Mapped[list["VacancyEvent"]] = relationship(
        back_populates="vacancy", cascade="all, delete-orphan"
    )
    state: Mapped["UserState"] = relationship(
        back_populates="vacancy", cascade="all, delete-orphan", uselist=False
    )
    analysis: Mapped["JobAnalysis"] = relationship(
        back_populates="vacancy", cascade="all, delete-orphan", uselist=False
    )

    __table_args__ = (
        UniqueConstraint("source", "external_id", name="uq_vacancy_source_external_id"),
    )


class VacancyEvent(Base):
    __tablename__ = "vacancy_event"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    vacancy_id: Mapped[int] = mapped_column(ForeignKey("vacancy.id"), index=True)
    type: Mapped[str] = mapped_column(String(20))  # new/changed/closed
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, index=True)
    diff_summary: Mapped[str | None] = mapped_column(Text, nullable=True)

    vacancy: Mapped["Vacancy"] = relationship(back_populates="events")


class Profile(Base):
    __tablename__ = "profile"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)  # будем держать id=1
    skills: Mapped[str] = mapped_column(Text, default="[]")  # JSON string
    level: Mapped[str] = mapped_column(
        String(20), default="junior"
    )  # junior/junior_plus
    work_format: Mapped[str] = mapped_column(
        String(20), default="any"
    )  # remote/office/hybrid/any
    keywords_default: Mapped[str] = mapped_column(Text, default="[]")  # JSON string
    focus_roles: Mapped[str] = mapped_column(Text, default="[]")  # JSON string


class UserState(Base):
    __tablename__ = "user_state"
    vacancy_id: Mapped[int] = mapped_column(ForeignKey("vacancy.id"), primary_key=True)
    viewed: Mapped[bool] = mapped_column(Boolean, default=False)
    favorite: Mapped[bool] = mapped_column(Boolean, default=False)
    tracked: Mapped[bool] = mapped_column(
        Boolean, default=False
    )  # важно: отслеживание только отмеченных
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, index=True)

    vacancy: Mapped["Vacancy"] = relationship(back_populates="state")


class JobAnalysis(Base):
    __tablename__ = "job_analysis"
    job_id: Mapped[int] = mapped_column(
        ForeignKey("vacancy.id"), primary_key=True, unique=True
    )
    score: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(Text)
    red_flags: Mapped[str] = mapped_column(Text)  # JSON array of RedFlag-like dicts
    analyzed_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, index=True)

    vacancy: Mapped["Vacancy"] = relationship(back_populates="analysis")


class AnalysisCache(Base):
    """Cache-first анализ по hash текста (text_hash + model)."""

    __tablename__ = "analysis_cache"
    text_hash: Mapped[str] = mapped_column(String(64), primary_key=True, unique=True)
    text_len: Mapped[int] = mapped_column(Integer, default=0)
    model: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    score: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(Text)
    red_flags: Mapped[str] = mapped_column(Text)  # JSON
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=now_utc, onupdate=now_utc, index=True
    )


class VacancyState(Base):
    """
    Состояние вакансии по text_hash: viewed_at/favorite/note.
    Не влияет на RAW-кэш анализа.
    """

    __tablename__ = "vacancy_state"

    text_hash: Mapped[str] = mapped_column(
        String(64), primary_key=True, unique=True, index=True
    )
    viewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    favorite: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=now_utc, onupdate=now_utc, index=True
    )


class TrackedVacancyVersion(Base):
    """Версии текста tracked-вакансий для детекции изменений по text_only_hash."""

    __tablename__ = "tracked_vacancy_versions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    vacancy_id: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now_utc, nullable=False)

    text_only_hash: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    diff_preview: Mapped[str | None] = mapped_column(Text, nullable=True)
    diff_stats: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    analysis_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    impact: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class Alert(Base):
    """События, требующие внимания: hard_reject, score crossings, new red_flags."""

    __tablename__ = "alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=now_utc, nullable=False, index=True
    )
    vacancy_id: Mapped[int] = mapped_column(
        ForeignKey("vacancy.id", ondelete="CASCADE"), nullable=False, index=True
    )
    event_type: Mapped[str] = mapped_column(
        String(64), nullable=False
    )  # hard_reject_on_tracked, score_cross_up, ...
    severity: Mapped[str] = mapped_column(
        String(16), nullable=False, default="info"
    )  # info/warn/critical
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False, default="")
    is_read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    dedup_key: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    version_id: Mapped[int | None] = mapped_column(
        ForeignKey("tracked_vacancy_versions.id", ondelete="SET NULL"),
        nullable=True,
    )
    score_before: Mapped[int | None] = mapped_column(Integer, nullable=True)
    score_after: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quality_delta_before: Mapped[int | None] = mapped_column(Integer, nullable=True)
    quality_delta_after: Mapped[int | None] = mapped_column(Integer, nullable=True)

    vacancy: Mapped["Vacancy"] = relationship("Vacancy", lazy="joined")
    version: Mapped["TrackedVacancyVersion | None"] = relationship(
        "TrackedVacancyVersion", lazy="joined"
    )
