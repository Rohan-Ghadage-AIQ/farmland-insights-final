"""
Background worker for the NDVI history store.

    python -m app.worker [--once] [--interval SECONDS]

Each round the worker (1) builds the histories that were queued through ``POST /api/v1/history/build``
and (2) tops up the histories of known fields with the passes that came after their newest stored one.
Then it sleeps ``HISTORY_WORKER_INTERVAL_S`` (default one hour). Stop it with Ctrl+C or SIGTERM; a job
that was running goes back to the queue after a few hours and, because building skips stored dates,
continues where it stopped.
"""

from __future__ import annotations

import argparse
import signal
import sys
import threading
import time
from collections.abc import Callable, Sequence
from datetime import timedelta

from app.config import get_settings
from app.db.session import dispose_engines
from app.logging import configure_logging, get_logger
from app.services import ndvi_history_service as history

logger = get_logger(__name__)

Builder = Callable[..., history.BuildSummary]


def process_queued_jobs(uri: str, build: Builder, stop: threading.Event | None = None) -> int:
    """Run every queued job (oldest first). A failed build marks only its own job as failed."""
    handled = 0
    while stop is None or not stop.is_set():
        job = history.claim_next_job(uri)
        if job is None:
            break
        logger.info("history_job_started", extra={"job_id": job.id, "field_key": job.field_key})
        try:
            summary = build(job.field_key, job.geometry, job.years)
        except Exception as exc:  # noqa: BLE001 - one bad field must not stop the worker
            logger.exception("history_job_failed", extra={"job_id": job.id, "field_key": job.field_key})
            history.finish_job(uri, job.id, "failed", f"{type(exc).__name__}: {exc}")
        else:
            history.finish_job(
                uri,
                job.id,
                "done",
                f"{summary.stored} stored, {summary.already_stored} already stored, "
                f"{summary.skipped} skipped, {summary.failed} failed in {summary.seconds} s",
            )
        handled += 1
    return handled


def top_up_histories(uri: str, build: Builder, stop: threading.Event | None = None) -> int:
    """Read the passes newer than each known field's last stored one. Returns how many fields were visited."""
    visited = 0
    for target in history.fields_to_top_up(uri):
        if stop is not None and stop.is_set():
            break
        since = target.last_date + timedelta(days=1)
        try:
            build(target.field_key, target.geometry, target.years, since=since)
        except Exception:  # noqa: BLE001 - try again next round
            logger.exception("history_top_up_failed", extra={"field_key": target.field_key})
        visited += 1
    return visited


def run_round(uri: str, build: Builder | None = None, stop: threading.Event | None = None) -> tuple[int, int]:
    """One round: re-queue stuck jobs, run queued jobs, top up known fields."""
    build = build or history.build_history
    history.requeue_stuck_jobs(uri)
    jobs = process_queued_jobs(uri, build, stop)
    topped = top_up_histories(uri, build, stop)
    logger.info("history_round_finished", extra={"jobs": jobs, "topped_up": topped})
    return jobs, topped


def _sleep(stop: threading.Event, seconds: float) -> None:
    """Sleep in one-second slices: on Windows a long wait would not notice Ctrl+C until it ended."""
    deadline = time.monotonic() + seconds
    while not stop.is_set() and time.monotonic() < deadline:
        stop.wait(min(1.0, max(0.0, deadline - time.monotonic())))


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="NDVI history worker")
    parser.add_argument("--once", action="store_true", help="run one round and exit")
    parser.add_argument("--interval", type=int, default=None, help="seconds between rounds (default from settings)")
    args = parser.parse_args(argv)

    configure_logging()
    settings = get_settings()
    uri = settings.database_uri
    if not uri:
        logger.error("history_worker_no_database", extra={"hint": "set DATABASE_URI"})
        print("DATABASE_URI is not set: the history worker needs a database.", file=sys.stderr)
        return 2
    interval = args.interval if args.interval is not None else settings.history_worker_interval_s

    stop = threading.Event()
    previous = {
        name: signal.signal(getattr(signal, name), lambda *_: stop.set()) for name in ("SIGINT", "SIGTERM")
    }

    logger.info("history_worker_started", extra={"once": args.once, "interval_s": interval})
    try:
        while not stop.is_set():
            run_round(uri, stop=stop)
            if args.once:
                break
            _sleep(stop, interval)
    finally:
        for name, handler in previous.items():
            signal.signal(getattr(signal, name), handler)
        dispose_engines()
        logger.info("history_worker_stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
