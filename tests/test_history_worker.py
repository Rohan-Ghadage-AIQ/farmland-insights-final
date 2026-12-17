"""The history worker: queued jobs, failures, top-up and the command line."""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from shapely.geometry import box

from app import worker
from app.db.models import FieldHistoryJob
from app.db.session import dispose_engines, session_scope
from app.services import ndvi_history_service as service
from tests.helpers.history_helpers import configure_database, field_frame, no_database, seed


@pytest.fixture
def uri(monkeypatch: pytest.MonkeyPatch, tmp_path) -> str:
    value = configure_database(monkeypatch, tmp_path)
    yield value
    dispose_engines()


def _job(uri: str, job_id: int) -> FieldHistoryJob:
    with session_scope(uri) as session:
        return session.get(FieldHistoryJob, job_id)


def _summary(stored: int = 3) -> service.BuildSummary:
    return service.BuildSummary(scenes_found=stored, stored=stored, seconds=1.5)


async def test_once_processes_a_queued_job_with_a_mocked_build(uri: str, monkeypatch: pytest.MonkeyPatch) -> None:
    queued = await service.queue_build(field_frame(), 3)
    calls: list[tuple] = []

    def fake_build(field_key, geometry, years, *, since=None):
        calls.append((field_key, geometry.bounds, years, since))
        return _summary()

    monkeypatch.setattr(service, "build_history", fake_build)
    assert worker.main(["--once"]) == 0

    assert len(calls) == 1
    field_key, bounds, years, since = calls[0]
    assert field_key == queued.field_key and years == 3 and since is None
    assert bounds == pytest.approx(field_frame().total_bounds)
    job = _job(uri, 1)
    assert job.status == "done" and "3 stored" in job.message


async def test_a_failing_build_marks_only_that_job_failed(uri: str) -> None:
    await service.queue_build(field_frame(), 3)
    other = [(74.60, 17.40), (74.601, 17.40), (74.601, 17.401), (74.60, 17.401), (74.60, 17.40)]
    await service.queue_build(field_frame(other), 3)

    def flaky(field_key, geometry, years, *, since=None):
        if geometry.bounds[0] < 74.55:
            raise ConnectionError("catalogue down")
        return _summary()

    assert worker.process_queued_jobs(uri, flaky) == 2
    assert _job(uri, 1).status == "failed" and "catalogue down" in _job(uri, 1).message
    assert _job(uri, 2).status == "done"


async def test_jobs_run_oldest_first_and_only_once(uri: str) -> None:
    await service.queue_build(field_frame(), 3)
    order: list[str] = []
    worker.process_queued_jobs(uri, lambda key, geom, years, **kw: order.append(key) or _summary())
    assert len(order) == 1
    assert worker.process_queued_jobs(uri, lambda *a, **k: pytest.fail("no job is left")) == 0


async def test_top_up_reads_only_the_passes_after_the_last_stored_one(uri: str) -> None:
    await service.queue_build(field_frame(), 3)
    worker.process_queued_jobs(uri, lambda *a, **k: _summary())  # job done
    key = service.field_key_for(field_frame())
    last = date.today() - timedelta(days=8)
    seed(uri, key, [(last - timedelta(days=5), 0.4), (last, 0.5)])

    calls: list[tuple] = []

    def fake_build(field_key, geometry, years, *, since=None):
        calls.append((field_key, years, since))
        return _summary(1)

    assert worker.top_up_histories(uri, fake_build) == 1
    assert calls == [(key, 3, last + timedelta(days=1))]


async def test_top_up_skips_fields_that_were_never_built_or_are_current(uri: str) -> None:
    key = service.field_key_for(field_frame())
    seed(uri, key, [(date.today() - timedelta(days=30), 0.5)])  # history but no finished job: not "known"
    assert worker.top_up_histories(uri, lambda *a, **k: pytest.fail("must not run")) == 0

    await service.queue_build(field_frame(), 3)
    worker.process_queued_jobs(uri, lambda *a, **k: _summary())
    seed(uri, key, [(date.today(), 0.5)])  # newest pass is today
    assert worker.top_up_histories(uri, lambda *a, **k: pytest.fail("must not run")) == 0


async def test_a_failing_top_up_does_not_stop_the_round(uri: str) -> None:
    await service.queue_build(field_frame(), 3)
    worker.process_queued_jobs(uri, lambda *a, **k: _summary())
    seed(uri, service.field_key_for(field_frame()), [(date.today() - timedelta(days=9), 0.5)])

    def boom(*args, **kwargs):
        raise TimeoutError("slow")

    assert worker.run_round(uri, boom) == (0, 1)


def test_worker_without_a_database_exits_with_a_message(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    no_database(monkeypatch)
    assert worker.main(["--once"]) == 2
    assert "DATABASE_URI" in capsys.readouterr().err


def test_a_stop_request_ends_the_loop(uri: str, monkeypatch: pytest.MonkeyPatch) -> None:
    rounds: list[int] = []

    def one_round(uri_, build=None, stop=None):
        rounds.append(1)
        stop.set()  # what Ctrl+C / SIGTERM does
        return 0, 0

    monkeypatch.setattr(worker, "run_round", one_round)
    assert worker.main(["--interval", "3600"]) == 0
    assert rounds == [1]


def test_geometry_round_trips_through_the_job_table(uri: str) -> None:
    import asyncio

    asyncio.run(service.queue_build(field_frame(), 2))
    ticket = service.claim_next_job(uri)
    assert ticket.years == 2
    assert box(*ticket.geometry.bounds).equals_exact(box(*field_frame().total_bounds), 1e-9)
