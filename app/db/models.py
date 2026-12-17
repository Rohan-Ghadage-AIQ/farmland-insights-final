"""Tables of the NDVI history store."""

from __future__ import annotations

from datetime import date, datetime, timezone

from sqlalchemy import Date, DateTime, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class FieldNdviHistory(Base):
    """One clear Sentinel-2 pass over one field: the field's NDVI on that day."""

    __tablename__ = "field_ndvi_history"
    __table_args__ = (UniqueConstraint("field_key", "obs_date", name="uq_field_ndvi_history_field_date"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    field_key: Mapped[str] = mapped_column(String(32), index=True)
    obs_date: Mapped[date] = mapped_column(Date)
    scene_id: Mapped[str] = mapped_column(String(128))
    ndvi_median: Mapped[float] = mapped_column(Float)
    ndvi_p10: Mapped[float | None] = mapped_column(Float, nullable=True)
    ndvi_p90: Mapped[float | None] = mapped_column(Float, nullable=True)
    # 0 when the value comes from the share-weighted fallback (no pixel was at least 75% inside).
    clean_pixels: Mapped[int] = mapped_column(Integer, default=0)
    hidden_share: Mapped[float] = mapped_column(Float, default=0.0)
    aot: Mapped[float | None] = mapped_column(Float, nullable=True)
    processing_baseline: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class FieldHistoryJob(Base):
    """A request to build (or refresh) a field's history, taken by the worker."""

    __tablename__ = "field_history_job"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    field_key: Mapped[str] = mapped_column(String(32), index=True)
    geometry_geojson: Mapped[str] = mapped_column(Text)
    years: Mapped[int] = mapped_column(Integer)
    # queued -> building -> done | failed
    status: Mapped[str] = mapped_column(String(16), index=True, default="queued")
    message: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
