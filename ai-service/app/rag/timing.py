"""Aggregate stage durations only. ingest_total includes its child stages."""
import logging
import time
from contextlib import contextmanager

logger = logging.getLogger("ai_service.rag.performance")


@contextmanager
def stage(name: str):
    start = time.perf_counter()
    success = False
    try:
        yield
        success = True
    finally:
        logger.info("rag stage=%s status=%s elapsed_s=%.9f",
                    name, "ok" if success else "failed", time.perf_counter() - start)
