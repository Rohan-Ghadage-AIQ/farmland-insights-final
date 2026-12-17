"""NDVI history store: field key, schema, anomaly from seeded rows, status and job transitions."""

from __future__ import annotations

import statistics
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import inspect, select, update
from sqlalchemy.exc import IntegrityError

from app.db.models import FieldHistoryJob
from app.db.session import dispose_engines, get_engine, session_scope
from app.models.responses import HistoryInfo
from app.services import ndvi_history_service as service
from app.services.geometry_service import create_grid
from tests.helpers.history_helpers import configure_database, field_frame, no_database, seed

ON_DATE = date(2026, 11, 24)


@pytest.fixture
def uri(monkeypatch: pytest.MonkeyPatch, tmp_path) -> str:
    value = configure_database(monkeypatch, tmp_path)
    yield value
    dispose_engines()


def _key() -> str:
    return service.field_key_for(field_frame())


async def _anomaly(cells: dict[int, float], on: date | None = ON_DATE):
    return await service.get_anomaly(grid_geo_df=field_frame(), ndvi_by_grid=cells, optical_date=on)


# --- field key ---------------------------------------------------------------------------------------------


def test_field_key_is_16_hex_chars_and_stable() -> None:
    key = service.field_key_for(field_frame())
    assert len(key) == 16 and int(key, 16) >= 0
    assert service.field_key_for(field_frame()) == key


def test_field_key_ignores_vertex_order_start_and_tiny_noise() -> None:
    reference = service.field_key_for(field_frame())
    ring = [(74.5340, 17.4880), (74.5345, 17.4880), (74.5345, 17.4885), (74.5340, 17.4885)]
    rotated = ring[2:] + ring[:2]
    assert service.field_key_for(field_frame(rotated + [rotated[0]])) == reference
    backwards = list(reversed(ring))
    assert service.field_key_for(field_frame(backwards + [backwards[0]])) == reference
    noisy = [(x + 3e-10, y - 2e-10) for x, y in ring]
    assert service.field_key_for(field_frame(noisy + [noisy[0]])) == reference


def test_field_key_changes_with_the_field() -> None:
    other = [(74.5340, 17.4880), (74.5346, 17.4880), (74.5346, 17.4885), (74.5340, 17.4885)]
    assert service.field_key_for(field_frame(other + [other[0]])) != service.field_key_for(field_frame())


def test_field_key_is_the_same_for_the_farm_and_its_grid_cells() -> None:
    farm = field_frame()
    assert service.field_key_for(create_grid(farm, 10)) == service.field_key_for(farm)
    assert service.field_key_for(create_grid(farm, 20)) == service.field_key_for(farm)


# --- schema ------------------------------------------------------------------------------------------------


def test_schema_creation_is_idempotent(uri: str) -> None:
    assert {"field_ndvi_history", "field_history_job"} <= set(inspect(get_engine(uri)).get_table_names())
    dispose_engines()
    columns = {c["name"] for c in inspect(get_engine(uri)).get_columns("field_ndvi_history")}  # second start
    assert columns >= {
        "id", "field_key", "obs_date", "scene_id", "ndvi_median", "ndvi_p10", "ndvi_p90",
        "clean_pixels", "hidden_share", "aot", "processing_baseline", "created_at",
    }
    job_columns = {c["name"] for c in inspect(get_engine(uri)).get_columns("field_history_job")}
    assert job_columns >= {"id", "field_key", "geometry_geojson", "years", "status", "message", "created_at", "updated_at"}


def test_one_row_per_field_and_date(uri: str) -> None:
    seed(uri, "abc", [(date(2025, 11, 20), 0.5)])
    with pytest.raises(IntegrityError):
        seed(uri, "abc", [(date(2025, 11, 20), 0.6)])


# --- anomaly -----------------------------------------------------------------------------------------------

THREE_YEARS = [
    # 2025 -> median 0.55, 2024 -> median 0.45, 2023 -> median 0.35
    (date(2025, 11, 20), 0.50), (date(2025, 11, 28), 0.60),
    (date(2024, 11, 18), 0.40), (date(2024, 11, 24), 0.45), (date(2024, 12, 1), 0.50),
    (date(2023, 11, 22), 0.30), (date(2023, 11, 30), 0.40),
]


async def test_anomaly_exact_baseline_and_z(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS)
    result = await _anomaly({1: 0.40, 2: 0.65})

    assert statistics.stdev([0.55, 0.45, 0.35]) == pytest.approx(0.1)  # sample std across the years
    assert result.metrics_by_grid_id[1] == {"ndvi_anomaly": -0.05, "ndvi_anomaly_z": -0.5}
    assert result.metrics_by_grid_id[2] == {"ndvi_anomaly": 0.2, "ndvi_anomaly_z": 2.0}
    info = result.info
    assert info.status == "ready"
    assert info.field_key == _key()
    assert info.years_used == 3 and info.observations == 7 and info.window_days == 15
    assert info.baseline_ndvi == 0.45 and info.baseline_sd == 0.1
    assert info.assumption == "Assumes the same crop was grown in earlier years."
    assert info.reasons == []


async def test_anomaly_values_are_rounded_to_four_decimals(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS)
    values = (await _anomaly({1: 0.123456})).metrics_by_grid_id[1]
    assert values["ndvi_anomaly"] == round(0.123456 - 0.45, 4)
    assert values["ndvi_anomaly_z"] == round((0.123456 - 0.45) / 0.1, 4)


async def test_window_edges_are_inclusive_at_15_days(uri: str) -> None:
    rows = [
        (date(2025, 11, 9), 0.50), (date(2025, 12, 9), 0.50),  # exactly -15 and +15 days: inside
        (date(2024, 11, 9), 0.40), (date(2024, 12, 9), 0.40),
        (date(2023, 11, 8), 0.30), (date(2023, 12, 9), 0.30),  # -16 days: outside, one observation is left
    ]
    seed(uri, _key(), rows)
    result = await _anomaly({1: 0.4})
    assert result.metrics_by_grid_id == {}
    assert result.info.status == "ready"
    assert result.info.years_used == 2
    assert "only 2 years of history" in result.info.reasons
    assert any("2023" in reason for reason in result.info.reasons)  # the year left out is named


async def test_a_year_with_fewer_than_two_observations_is_left_out(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS[:5] + [(date(2023, 11, 22), 0.30)])  # 2023 has a single pass
    result = await _anomaly({1: 0.4})
    assert result.metrics_by_grid_id == {}
    assert result.info.years_used == 2 and result.info.observations == 5


async def test_fewer_than_three_years_gives_no_metrics(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS[:5])  # 2025 and 2024 only
    result = await _anomaly({1: 0.4})
    assert result.metrics_by_grid_id == {}
    assert result.info.status == "ready"
    assert result.info.reasons[0] == "only 2 years of history"
    assert result.info.baseline_ndvi is None and result.info.baseline_sd is None


async def test_current_year_is_not_part_of_the_baseline(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS + [(date(2026, 11, 20), 0.9), (date(2026, 11, 22), 0.9)])
    assert (await _anomaly({1: 0.45})).info.baseline_ndvi == 0.45


async def test_spread_is_floored_at_0_02(uri: str) -> None:
    seed(uri, _key(), [(date(y, 11, d), 0.5) for y in (2025, 2024, 2023) for d in (20, 28)])  # same every year
    result = await _anomaly({1: 0.52})
    assert result.info.baseline_sd == 0.02
    assert result.metrics_by_grid_id[1] == {"ndvi_anomaly": 0.02, "ndvi_anomaly_z": 1.0}


async def test_optical_date_none_uses_today(uri: str) -> None:
    today = date.today()
    rows = [(date(today.year - back, 6, 15), 0.3 + 0.1 * back) for back in (1, 2, 3)]
    rows += [(date(today.year - back, 6, 16), 0.3 + 0.1 * back) for back in (1, 2, 3)]
    seed(uri, _key(), rows)
    # Only meaningful when today is within the window of 15 June; otherwise nothing is found.
    near = abs((today - date(today.year, 6, 15)).days) <= 15
    result = await _anomaly({1: 0.5}, None)
    assert (result.info.years_used == 3) is near


async def test_29_february_looks_at_28_february_in_common_years(uri: str) -> None:
    seed(uri, _key(), [(date(y, 2, d), 0.4) for y in (2027, 2026, 2025) for d in (26, 28)])
    result = await _anomaly({1: 0.4}, date(2028, 2, 29))  # 2027 is not a leap year
    assert result.info.years_used == 3 and result.info.status == "ready"


async def test_non_finite_cell_values_are_skipped(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS)
    result = await _anomaly({1: float("nan"), 2: 0.45})
    assert set(result.metrics_by_grid_id) == {2}


# --- status ------------------------------------------------------------------------------------------------


async def test_status_not_started_without_history_or_job(uri: str) -> None:
    result = await _anomaly({1: 0.4})
    assert result.metrics_by_grid_id == {}
    assert result.info.status == "not_started"
    assert result.info.field_key == _key()
    assert result.info.reasons


async def test_status_transitions_with_the_job_table(uri: str) -> None:
    frame = field_frame()
    queued = await service.queue_build(frame, 3)
    assert queued.status == "queued" and queued.field_key == _key()
    assert (await service.get_history_info(frame, ON_DATE)).status == "building"

    ticket = service.claim_next_job(uri)
    assert ticket is not None and ticket.field_key == _key() and ticket.years == 3
    assert (await service.queue_build(frame, 3)).status == "building"  # no second job while one runs
    assert (await service.get_history_info(frame, ON_DATE)).status == "building"

    seed(uri, _key(), THREE_YEARS)
    service.finish_job(uri, ticket.id, "done", "ok")
    info = await service.get_history_info(frame, ON_DATE)
    assert info.status == "ready" and info.years_used == 3
    with session_scope(uri) as session:
        assert session.get(FieldHistoryJob, ticket.id).status == "done"


async def test_a_running_job_does_not_hide_a_usable_history(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS)
    await service.queue_build(field_frame(), 3)  # history is old, so a top-up job is queued
    result = await _anomaly({1: 0.4})
    assert result.info.status == "ready"
    assert 1 in result.metrics_by_grid_id


async def test_a_short_history_with_a_running_job_is_building(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS[:5])
    await service.queue_build(field_frame(), 3)
    result = await _anomaly({1: 0.4})
    assert result.info.status == "building" and result.metrics_by_grid_id == {}


async def test_build_request_is_not_queued_twice(uri: str) -> None:
    first = await service.queue_build(field_frame(), 3)
    second = await service.queue_build(field_frame(), 3)
    assert (first.status, second.status) == ("queued", "queued")
    assert "already" in second.message
    with session_scope(uri) as session:
        assert len(session.scalars(select(FieldHistoryJob)).all()) == 1


async def test_build_request_skips_a_current_history(uri: str) -> None:
    today = date.today()
    seed(uri, _key(), [(today - timedelta(days=3 * 365), 0.5), (today - timedelta(days=2), 0.5)])
    result = await service.queue_build(field_frame(), 3)
    assert result.status == "ready"
    with session_scope(uri) as session:
        assert session.scalars(select(FieldHistoryJob)).all() == []


async def test_build_request_queues_when_history_is_old(uri: str) -> None:
    seed(uri, _key(), THREE_YEARS)  # nothing from the last 30 days
    assert (await service.queue_build(field_frame(), 3)).status == "queued"


async def test_stuck_building_jobs_are_requeued(uri: str) -> None:
    await service.queue_build(field_frame(), 3)
    ticket = service.claim_next_job(uri)
    assert service.requeue_stuck_jobs(uri) == 0  # it has only just started
    long_ago = datetime.now(timezone.utc) - timedelta(hours=service.STUCK_JOB_HOURS + 1)
    with session_scope(uri) as session:
        session.execute(update(FieldHistoryJob).where(FieldHistoryJob.id == ticket.id).values(updated_at=long_ago))
    assert service.requeue_stuck_jobs(uri) == 1
    assert service.claim_next_job(uri).id == ticket.id


async def test_top_up_targets_are_done_fields_with_an_old_last_pass(uri: str) -> None:
    await service.queue_build(field_frame(), 3)
    ticket = service.claim_next_job(uri)
    service.finish_job(uri, ticket.id, "done")
    seed(uri, _key(), [(date.today() - timedelta(days=9), 0.5)])
    (target,) = service.fields_to_top_up(uri)
    assert target.field_key == _key() and target.last_date == date.today() - timedelta(days=9)
    assert service.fields_to_top_up(uri, today=date.today() - timedelta(days=9)) == []  # nothing newer can exist


# --- no database -------------------------------------------------------------------------------------------


async def test_without_a_database_everything_reports_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    no_database(monkeypatch)
    result = await _anomaly({1: 0.4})
    assert result.metrics_by_grid_id == {}
    assert isinstance(result.info, HistoryInfo)
    assert result.info.status == "unavailable" and result.info.reasons
    assert (await service.get_history_info(field_frame())).status == "unavailable"


async def test_unreachable_database_is_reported_not_raised(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    uri = configure_database(monkeypatch, tmp_path)
    monkeypatch.setattr(service, "database_uri", lambda: uri.replace("history.db", "missing-dir/none/history.db"))
    result = await _anomaly({1: 0.4})
    assert result.info.status == "unavailable" and result.info.reasons
    dispose_engines()
