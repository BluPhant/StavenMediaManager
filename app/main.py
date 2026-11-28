import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

from .database import Base, engine
from .routers import about, audiobooks, btn, categories, iptorrents, jobs, library, movies, music, sources, switch

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

_STATIC = os.path.join(os.path.dirname(os.path.dirname(__file__)), "static")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Creating database tables if needed...")
    Base.metadata.create_all(bind=engine)
    # Mark any jobs left in running/pending state as cancelled (from a previous crash/restart)
    from .database import SessionLocal
    from .models import Job
    db = SessionLocal()
    try:
        stale = db.query(Job).filter(Job.status.in_(["running", "pending"])).all()
        for job in stale:
            job.status = "cancelled"
            job.message = (job.message or "") + " (cancelled: server restarted)"
            logger.warning(f"Marked stale job {job.id} ({job.type}) as cancelled on startup")
        if stale:
            db.commit()
    finally:
        db.close()
    # Start the queue checker scheduler (fires every 4h if movies are queued)
    from .services.job_manager import start_queue_scheduler
    start_queue_scheduler()
    logger.info("Startup complete.")
    yield


app = FastAPI(title="Media Manager", lifespan=lifespan)

app.include_router(about.router, prefix="/api")
app.include_router(audiobooks.router, prefix="/api")
app.include_router(btn.router, prefix="/api")
app.include_router(categories.router, prefix="/api")
app.include_router(iptorrents.router, prefix="/api")
app.include_router(jobs.router, prefix="/api")
app.include_router(library.router, prefix="/api")
app.include_router(movies.router, prefix="/api")
app.include_router(music.router, prefix="/api")
app.include_router(sources.router, prefix="/api")
app.include_router(switch.router, prefix="/api")

app.mount("/static", StaticFiles(directory=_STATIC), name="static")

_INDEX = os.path.join(_STATIC, "index.html")
_APPJS = os.path.join(_STATIC, "js", "store.js")


def _index_html() -> HTMLResponse:
    """Serve index.html with the app.js mtime as a cache-buster query string."""
    try:
        v = int(os.path.getmtime(_APPJS))
    except OSError:
        v = 0
    html = open(_INDEX).read().replace("__APP_VERSION__", str(v))
    return HTMLResponse(html)


@app.get("/")
async def root():
    return _index_html()


@app.get("/{full_path:path}")
async def spa_fallback(full_path: str):
    # API routes are matched first; anything else serves the SPA shell
    return _index_html()
