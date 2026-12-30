"""
Library router — search + per-category library views for the store-style UI.

GET /api/library/search?q=      — fuzzy-search local media files
GET /api/library/movies         — Plex movie library with poster URLs and job status
GET /api/library/tv             — TV shows from /media/tv
GET /api/library/music          — Music artists from /media/music
GET /api/library/audiobooks     — Audiobooks from /media/audiobooks
GET /api/library/games          — Switch games from DB
"""
import json
import logging
import os
import re
import threading
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from fastapi import APIRouter

from ..config import settings
from ..database import SessionLocal
from ..models import Job, MovieMatch, MovieSearch, SwitchTitle

logger = logging.getLogger(__name__)

# ── Background poster cache ───────────────────────────────────────────────────
# Fetches TMDB poster URLs for Plex library items that have no entry in MovieSearch.
# Results persist in-memory; the page returns immediately and posters fill in on
# subsequent loads (or when the frontend auto-refreshes after a few seconds).

_poster_cache:  dict[str, str | None] = {}   # imdb_id → poster_url (or None = no poster)
_tmdbid_cache:  dict[str, int | None] = {}   # imdb_id → tmdb_id
_poster_lock   = threading.Lock()
_poster_queued: set[str] = set()
_poster_pool   = ThreadPoolExecutor(max_workers=8, thread_name_prefix="poster")


def _bg_fetch_poster(imdb_id: str) -> None:
    if not settings.tmdb_api_key:
        return
    try:
        url = (
            f"https://api.themoviedb.org/3/find/{imdb_id}"
            f"?external_source=imdb_id&api_key={settings.tmdb_api_key}"
        )
        with urllib.request.urlopen(url, timeout=5) as resp:  # noqa: S310
            data = json.loads(resp.read())
        results = data.get("movie_results", [])
        poster  = None
        tmdb_id = None
        if results:
            if results[0].get("poster_path"):
                poster = "https://image.tmdb.org/t/p/w300" + results[0]["poster_path"]
            tmdb_id = results[0].get("id")
        with _poster_lock:
            _poster_cache[imdb_id]  = poster
            _tmdbid_cache[imdb_id]  = tmdb_id
    except Exception as exc:
        logger.debug(f"Poster fetch failed for {imdb_id}: {exc}")
        with _poster_lock:
            _poster_cache[imdb_id] = None
            _tmdbid_cache[imdb_id] = None


def _get_poster(imdb_id: str, known_url: str | None = None) -> str | None:
    """Return cached poster URL, or queue a background fetch and return None."""
    if known_url:
        with _poster_lock:
            _poster_cache[imdb_id] = known_url
        return known_url
    with _poster_lock:
        if imdb_id in _poster_cache:
            return _poster_cache[imdb_id]
        if imdb_id not in _poster_queued and settings.tmdb_api_key:
            _poster_queued.add(imdb_id)
            _poster_pool.submit(_bg_fetch_poster, imdb_id)
    return None

router = APIRouter(prefix="/library", tags=["library"])

_VIDEO_EXTS = {".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv"}
_MAX_FILES  = 2000


def _needs_upgrade(plex_rank: int, ipt_best_res: str | None) -> bool:
    """Show upgrade badge only when a genuinely better version exists on IPT."""
    from ..services import plex as plex_svc
    if plex_rank >= plex_svc.TARGET_RANK:
        return False  # already at target
    if ipt_best_res is None:
        return True   # never searched — assume upgrade may exist
    key = ipt_best_res.lower().replace("p", "")  # "2160p" → "2160", "1080p" → "1080"
    ipt_rank = plex_svc.RESOLUTION_RANK.get(key, 0)
    return ipt_rank > plex_rank


def _norm(s: str) -> str:
    s = s.lower()
    s = re.sub(
        r"\b(2160p|1080p|720p|480p|4k|uhd|hdr\w*|web[-.]?dl|webrip|bluray|bdrip|"
        r"hevc|h\.?26[45]|avc|x26[45]|dts|aac|dd[p+]?\d*|atmos|remux|repack|"
        r"proper|extended|directors?\.?cut|\d{4})\b",
        " ",
        s,
    )
    s = re.sub(r"[._\-\[\]()]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


@router.get("/poster/{imdb_id}")
def library_poster(imdb_id: str):
    """
    Return cached TMDB poster URL and tmdb_id for a single movie.
    Called by the IntersectionObserver in the frontend — only for cards that
    are near the viewport.  Returns immediately from the in-memory cache;
    if the background fetch hasn't completed yet, ready=false tells the
    frontend to retry after a short delay.
    """
    with _poster_lock:
        cached      = _poster_cache.get(imdb_id, ...)   # Ellipsis = not in cache at all
        cached_tmdb = _tmdbid_cache.get(imdb_id)
    if cached is ...:
        # Queue fetch if not already running
        _get_poster(imdb_id)
        return {"poster_url": None, "tmdb_id": None, "ready": False}
    return {"poster_url": cached, "tmdb_id": cached_tmdb, "ready": True}


@router.get("/search")
def library_search(q: str = "") -> list[dict]:
    if not q:
        return []
    media_dir = settings.media_dir
    if not os.path.isdir(media_dir):
        return []
    query_words = [w for w in _norm(q).split() if len(w) >= 2]
    if not query_words:
        return []
    matches: list[dict] = []
    files_walked = 0
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for fname in files:
            files_walked += 1
            if files_walked > _MAX_FILES:
                break
            ext = os.path.splitext(fname)[1].lower()
            if ext not in _VIDEO_EXTS:
                continue
            stem = os.path.splitext(fname)[0]
            norm = _norm(stem)
            if not all(w in norm for w in query_words):
                continue
            rel  = os.path.relpath(os.path.join(root, fname), media_dir).replace("\\", "/")
            parts    = rel.split("/")
            category = parts[0] if len(parts) > 1 else ""
            matches.append({"filename": fname, "rel_path": rel, "category": category})
        if files_walked > _MAX_FILES:
            break
    return matches[:10]


# ── Movie library ─────────────────────────────────────────────────────────────

@router.get("/movies")
def library_movies():
    """
    Combined view: Plex library + active download jobs + poster URLs.
    Uses the 60-second Plex library cache so this endpoint is fast.
    """
    from ..services import plex as plex_svc

    db = SessionLocal()
    try:
        # Poster URLs and tmdb_ids from MovieSearch table (populated during movie search/confirm)
        ms_rows = db.query(MovieSearch).all()
        posters: dict[str, str | None] = {
            ms.imdb_id: ms.poster_url for ms in ms_rows if ms.imdb_id
        }
        db_tmdb_ids: dict[str, int | None] = {
            ms.imdb_id: ms.tmdb_id for ms in ms_rows if ms.imdb_id
        }
        ipt_best_res: dict[str, str | None] = {
            ms.imdb_id: ms.ipt_best_res for ms in ms_rows if ms.imdb_id
        }

        # Active jobs for movies
        active_jobs = db.query(Job).filter(
            Job.status.in_(["running", "pending"]),
            Job.category.in_(["movies", "_unsorted"]),
        ).all()
        jobs_by_name: dict[str, dict] = {}
        for j in active_jobs:
            if j.item_name and j.item_name not in jobs_by_name:
                jobs_by_name[j.item_name] = {
                    "id": j.id, "type": j.type, "status": j.status,
                    "progress": j.progress, "message": j.message or "",
                }

        # MovieMatches: item_name → record (for in-progress downloads not yet in Plex)
        matches: dict[str, MovieMatch] = {
            m.item_name: m for m in db.query(MovieMatch).all()
        }

        plex_lib = plex_svc._get_library()
        items: list[dict] = []
        seen_imdb: set[str] = set()

        for imdb_id, entry in plex_lib.items():
            seen_imdb.add(imdb_id)
            resolution = entry.get("resolution")
            res_rank = plex_svc.RESOLUTION_RANK.get(str(resolution).lower(), 0) if resolution else 0
            # Prefer Plex thumbnail (always fresh, no extra fetch needed)
            poster_url = entry.get("thumb_url") or _get_poster(imdb_id, known_url=posters.get(imdb_id))
            with _poster_lock:
                tmdb_id = db_tmdb_ids.get(imdb_id) or _tmdbid_cache.get(imdb_id)
            items.append({
                "imdb_id": imdb_id,
                "tmdb_id": tmdb_id,
                "title": entry.get("title", ""),
                "title_sort": entry.get("title_sort") or entry.get("title", ""),
                "year": entry.get("year"),
                "added_at": entry.get("added_at"),
                "resolution": resolution,
                "resolution_rank": res_rank,
                "poster_url": poster_url,
                "status": "in_library",
                "needs_upgrade": _needs_upgrade(res_rank, ipt_best_res.get(imdb_id)),
                "job": None,
            })

        # Plex movies with no IMDB ID: show them, but with no search/upgrade features
        for entry in plex_svc.get_unlinked():
            resolution = entry.get("resolution")
            items.append({
                "imdb_id": "",
                "tmdb_id": None,
                "title": entry.get("title", ""),
                "title_sort": entry.get("title_sort") or entry.get("title", ""),
                "year": entry.get("year"),
                "added_at": entry.get("added_at"),
                "resolution": resolution,
                "resolution_rank": plex_svc.RESOLUTION_RANK.get(str(resolution).lower(), 0) if resolution else 0,
                "poster_url": entry.get("thumb_url"),
                "status": "in_library",
                "needs_upgrade": False,
                "job": None,
            })

        # Downloading items not yet in Plex
        for item_name, job_info in jobs_by_name.items():
            match = matches.get(item_name)
            if not match:
                continue
            iid = match.imdb_id or ""
            if iid in seen_imdb:
                continue
            poster_url = _get_poster(iid, known_url=posters.get(iid) or match.poster_url)
            with _poster_lock:
                tmdb_id = db_tmdb_ids.get(iid) or _tmdbid_cache.get(iid) or match.tmdb_id
            items.append({
                "imdb_id": iid,
                "tmdb_id": tmdb_id,
                "title": match.formatted_name,
                "title_sort": match.formatted_name,
                "year": match.year,
                "added_at": None,
                "resolution": None,
                "resolution_rank": -1,
                "poster_url": poster_url,
                "status": "downloading" if job_info["status"] == "running" else "queued",
                "needs_upgrade": False,
                "job": job_info,
            })

        def _sort(x):
            order = {"downloading": 0, "queued": 1, "in_library": 2}
            return (order.get(x["status"], 3), (x["title_sort"] or x["title"] or "").lower())

        items.sort(key=_sort)
        return {"items": items, "total": len(items)}
    finally:
        db.close()


# ── TV library ────────────────────────────────────────────────────────────────

@router.get("/tv")
def library_tv():
    tv_dir = os.path.join(settings.media_dir, "tv")
    db = SessionLocal()
    try:
        active_jobs = db.query(Job).filter(
            Job.status.in_(["running", "pending"]),
            Job.category == "tv",
        ).all()
        jobs_by_name: dict[str, dict] = {}
        for j in active_jobs:
            if j.item_name and j.item_name not in jobs_by_name:
                jobs_by_name[j.item_name] = {
                    "id": j.id, "type": j.type, "status": j.status,
                    "progress": j.progress, "message": j.message or "",
                }

        items: list[dict] = []
        if os.path.isdir(tv_dir):
            for entry in sorted(os.scandir(tv_dir), key=lambda e: e.name.lower()):
                if not entry.is_dir():
                    continue
                folder = entry.name
                show_name = re.sub(r"\s*\{tmdb-\d+\}$", "", folder).strip()
                ep_count = sum(
                    1 for _, _, files in os.walk(entry.path)
                    for f in files if f.lower().endswith((".mkv", ".mp4", ".avi", ".m4v"))
                )
                items.append({
                    "folder": folder,
                    "name": show_name,
                    "episode_count": ep_count,
                    "status": "in_library",
                    "job": None,
                })

        for item_name, job_info in jobs_by_name.items():
            show_name = re.sub(r"[\.\s_-]+[Ss]\d+.*$", "", item_name)
            show_name = re.sub(r"[\.\s_-]+\d{4}.*$", "", show_name).replace(".", " ").strip()
            if not any(i["name"].lower() == show_name.lower() for i in items):
                items.append({
                    "folder": None,
                    "name": show_name or item_name,
                    "episode_count": 0,
                    "status": "downloading" if job_info["status"] == "running" else "organizing",
                    "job": job_info,
                })

        return {"items": items, "total": len(items)}
    finally:
        db.close()


# ── Music library ─────────────────────────────────────────────────────────────

@router.get("/music")
def library_music():
    music_dir = os.path.join(settings.media_dir, "music")
    db = SessionLocal()
    try:
        active_jobs = db.query(Job).filter(
            Job.status.in_(["running", "pending"]),
            Job.category == "music",
        ).all()
        jobs_by_name: dict[str, dict] = {
            j.item_name: {"id": j.id, "type": j.type, "status": j.status,
                          "progress": j.progress, "message": j.message or ""}
            for j in active_jobs if j.item_name
        }

        items: list[dict] = []
        if os.path.isdir(music_dir):
            for letter_entry in sorted(os.scandir(music_dir), key=lambda e: e.name):
                if not letter_entry.is_dir():
                    continue
                for artist_entry in sorted(os.scandir(letter_entry.path), key=lambda e: e.name.lower()):
                    if not artist_entry.is_dir():
                        continue
                    albums = [e.name for e in os.scandir(artist_entry.path) if e.is_dir()]
                    items.append({
                        "artist": artist_entry.name,
                        "album_count": len(albums),
                        "status": "in_library",
                        "job": None,
                    })

        for item_name, job_info in jobs_by_name.items():
            items.insert(0, {
                "artist": item_name,
                "album_count": 0,
                "status": "downloading" if job_info["status"] == "running" else "queued",
                "job": job_info,
            })

        return {"items": items, "total": len(items)}
    finally:
        db.close()


# ── Audiobooks library ────────────────────────────────────────────────────────

@router.get("/audiobooks")
def library_audiobooks():
    ab_dir = os.path.join(settings.media_dir, "audiobooks")
    db = SessionLocal()
    try:
        active_jobs = db.query(Job).filter(
            Job.status.in_(["running", "pending"]),
            Job.category == "audiobooks",
        ).all()
        jobs_by_name: dict[str, dict] = {
            j.item_name: {"id": j.id, "type": j.type, "status": j.status,
                          "progress": j.progress, "message": j.message or ""}
            for j in active_jobs if j.item_name
        }

        items: list[dict] = []
        if os.path.isdir(ab_dir):
            for entry in sorted(os.scandir(ab_dir), key=lambda e: e.name.lower()):
                if not entry.is_dir():
                    continue
                items.append({
                    "title": entry.name,
                    "status": "in_library",
                    "job": None,
                })

        for item_name, job_info in jobs_by_name.items():
            items.insert(0, {
                "title": item_name,
                "status": "downloading" if job_info["status"] == "running" else "queued",
                "job": job_info,
            })

        return {"items": items, "total": len(items)}
    finally:
        db.close()


# ── Games library ─────────────────────────────────────────────────────────────

@router.get("/games")
def library_games():
    db = SessionLocal()
    try:
        active_jobs = db.query(Job).filter(
            Job.status.in_(["running", "pending"]),
            Job.category.in_(["switch-games", "switch games"]),
        ).all()
        jobs_by_name: dict[str, dict] = {
            j.item_name: {"id": j.id, "type": j.type, "status": j.status,
                          "progress": j.progress, "message": j.message or ""}
            for j in active_jobs if j.item_name
        }

        titles = db.query(SwitchTitle).order_by(SwitchTitle.title).all()
        items: list[dict] = []
        for t in titles:
            items.append({
                "id": t.id,
                "title": t.title,
                "status": "in_library",
                "job": None,
            })

        for item_name, job_info in jobs_by_name.items():
            items.insert(0, {
                "id": None,
                "title": item_name,
                "status": "downloading" if job_info["status"] == "running" else "queued",
                "job": job_info,
            })

        return {"items": items, "total": len(items)}
    finally:
        db.close()
