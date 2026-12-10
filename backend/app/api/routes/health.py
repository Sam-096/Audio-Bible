import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.api.deps import DbSession, Queue, Storage

router = APIRouter(prefix="/health", tags=["health"])
logger = logging.getLogger(__name__)


@router.get("")
@router.get("/live")
def live() -> dict:
    """Process is up (used by container liveness checks)."""
    return {"status": "ok"}


@router.get("/ready")
def ready(db: DbSession, storage: Storage, queue: Queue) -> JSONResponse:
    """All dependencies reachable."""
    checks: dict[str, str] = {}
    probes = {
        "database": lambda: db.execute(text("SELECT 1")),
        "redis": queue.ping,
        "storage": storage.ping,
    }
    if not getattr(queue, "enabled", True):
        del probes["redis"]
        checks["redis"] = "disabled"  # serverless: no queue, batch-generated audio only
    for name, probe in probes.items():
        try:
            probe()
            checks[name] = "ok"
        except Exception as exc:
            logger.warning("Readiness check %s failed: %s", name, exc)
            checks[name] = "error"
    healthy = all(v in ("ok", "disabled") for v in checks.values())
    return JSONResponse(
        status_code=200 if healthy else 503, content={"status": "ok" if healthy else "degraded", "checks": checks}
    )
