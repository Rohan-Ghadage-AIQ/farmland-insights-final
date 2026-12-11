"""POST /api/v1/history/status and /history/build, with and without a database."""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app.db.session import dispose_engines
from app.main import app
from app.services import ndvi_history_service as service
from tests.helpers.history_helpers import configure_database, field_frame, no_database, seed

AUTH = {"Authorization": "Bearer valid-test-token"}
BODY = {
    "farm_geojson": {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {},
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[74.5340, 17.4880], [74.5345, 17.4880], [74.5345, 17.4885], [74.5340, 17.4885], [74.5340, 17.4880]]
                    ],
                },
            }
        ],
    }
}


@pytest.fixture
def uri(monkeypatch: pytest.MonkeyPatch, tmp_path) -> str:
    value = configure_database(monkeypatch, tmp_path)
    yield value
    dispose_engines()


def _post(path: str, body: dict | None = None, headers: dict | None = AUTH):
    with TestClient(app) as client:
        return client.post(f"/api/v1/history/{path}", headers=headers, json=body or BODY)


def test_status_of_an_unknown_field_is_not_started(uri: str) -> None:
    response = _post("status")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "not_started"
    assert body["field_key"] == service.field_key_for(field_frame())


def test_build_queues_a_job_then_status_says_building(uri: str) -> None:
    built = _post("build", {**BODY, "years": 2})
    assert built.status_code == 200
    assert built.json()["status"] == "queued"
    assert built.json()["field_key"] == service.field_key_for(field_frame())

    again = _post("build")
    assert again.json()["status"] == "queued" and "already" in again.json()["message"]
    assert _post("status").json()["status"] == "building"


def _years_earlier(day: date, back: int) -> date:
    """The same calendar day ``back`` years earlier; 29 February in a common year becomes 28 February."""
    try:
        return day.replace(year=day.year - back)
    except ValueError:
        return day.replace(year=day.year - back, day=28)


def _freeze_today(monkeypatch: pytest.MonkeyPatch, day: date) -> None:
    """Make the history service believe it is ``day`` (it reads ``date.today()`` from its own module)."""

    class FrozenDate(date):
        @classmethod
        def today(cls) -> date:
            return day

    monkeypatch.setattr(service, "date", FrozenDate)


# Seeds are placed relative to "today" (3 days either side, in each earlier year), so the result does not depend
# on the day the suite runs. The dates below are the awkward ones: a month end, a leap day and the day after it.
@pytest.mark.parametrize("pretend_today", [None, date(2026, 11, 30), date(2027, 1, 31), date(2028, 2, 29), date(2028, 3, 1)])
def test_status_is_ready_with_a_baseline_for_today_when_history_covers_the_season(
    uri: str, monkeypatch: pytest.MonkeyPatch, pretend_today: date | None
) -> None:
    if pretend_today is not None:
        _freeze_today(monkeypatch, pretend_today)
    today = pretend_today or date.today()
    near = (today - timedelta(days=3), today + timedelta(days=3))
    rows = [(_years_earlier(day, back), 0.4 + 0.05 * back) for back in (1, 2, 3) for day in near]
    seed(uri, service.field_key_for(field_frame()), rows)
    body = _post("status").json()
    assert body["status"] == "ready" and body["years_used"] == 3
    assert body["baseline_ndvi"] == pytest.approx(0.5, abs=1e-3)
    assert body["assumption"] == "Assumes the same crop was grown in earlier years."


def test_build_skips_a_history_that_is_already_current(uri: str) -> None:
    today = date.today()
    seed(uri, service.field_key_for(field_frame()), [(today - timedelta(days=3 * 365), 0.5), (today, 0.5)])
    assert _post("build").json()["status"] == "ready"


def test_status_without_a_database_is_a_clear_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    no_database(monkeypatch)
    response = _post("status")
    assert response.status_code == 200
    assert response.json()["status"] == "unavailable"
    assert "DATABASE_URI" in response.json()["reasons"][0]


def test_build_without_a_database_says_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    no_database(monkeypatch)
    response = _post("build")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "unavailable" and "DATABASE_URI" in body["message"]
    assert body["field_key"] == service.field_key_for(field_frame())


def test_bad_geometry_is_a_bad_request_not_a_server_error(uri: str) -> None:
    bad = {"farm_geojson": {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0], [1, 1]]]}}
    ]}}
    assert _post("status", bad).status_code in (400, 422)


@pytest.mark.parametrize("path", ["status", "build"])
def test_endpoints_require_sign_in(path: str, without_auth_override: None) -> None:
    assert _post(path, headers=None).status_code == 401


def test_request_validation(uri: str) -> None:
    assert _post("build", {**BODY, "years": 0}).status_code == 422
    assert _post("status", {**BODY, "surprise": 1}).status_code == 422
