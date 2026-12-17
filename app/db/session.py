"""Engines and sessions. Any SQLAlchemy URL works: PostgreSQL in production, SQLite in tests."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import Engine, create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.db.models import Base

_lock = threading.Lock()
_engines: dict[str, Engine] = {}
_ready: set[str] = set()


def normalise_uri(uri: str) -> str:
    """
    Make a bare ``postgresql://`` URL use the psycopg 3 driver this project installs.

    SQLAlchemy would otherwise look for psycopg2. Other URLs are left alone.
    """
    url = make_url(uri)
    if url.drivername in ("postgresql", "postgres"):
        url = url.set(drivername="postgresql+psycopg")
        return url.render_as_string(hide_password=False)
    return uri


def get_engine(uri: str) -> Engine:
    """The (cached) engine for ``uri``; the tables are created the first time it is used."""
    with _lock:
        engine = _engines.get(uri)
        if engine is None:
            real_uri = normalise_uri(uri)
            kwargs: dict = {"pool_pre_ping": True}
            if make_url(real_uri).get_backend_name() == "sqlite":
                # Several threads (the API and the worker's readers) may write to one file.
                kwargs["connect_args"] = {"timeout": 30}
            engine = create_engine(real_uri, **kwargs)
            _engines[uri] = engine
        if uri not in _ready:
            # Idempotent: only missing tables are created. No migration tool by decision.
            Base.metadata.create_all(engine)
            _ready.add(uri)
        return engine


@contextmanager
def session_scope(uri: str) -> Iterator[Session]:
    """A session that commits on success and rolls back on error."""
    factory = sessionmaker(get_engine(uri), expire_on_commit=False)
    with factory() as session:
        try:
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise


def dispose_engines() -> None:
    """Close every pooled connection (tests, and a clean worker shutdown)."""
    with _lock:
        for engine in _engines.values():
            engine.dispose()
        _engines.clear()
        _ready.clear()
