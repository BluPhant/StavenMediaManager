"""
Plex library service — query the Plex API for movie library status.

Handles:
- Section ID discovery and caching
- Full library scan with resolution and IMDB ID extraction
- 60-second in-memory cache so confirm() calls are fast
- Targeted path refresh after a move (non-blocking)
"""
import json
import logging
import re
import time
import urllib.parse
import urllib.request

from ..config import settings

logger = logging.getLogger(__name__)

# Resolution string → tier rank (higher = better)
RESOLUTION_RANK: dict[str, int] = {
    "4k": 4, "2160": 4,
    "1440": 3,
    "1080": 2,
    "720": 1,
    "480": 0,
}
TARGET_RANK = 4  # 2160p / 4K

_movie_section_id: str | None = None   # cached after first successful lookup
_tv_section_id:    str | None = None   # cached after first successful lookup
_library_cache:   dict | None = None   # {imdb_id: {...}}
_unlinked_cache: list[dict] = []
_library_cache_at: float = 0.0
_CACHE_TTL = 60.0  # seconds


# ── Public helpers ────────────────────────────────────────────────────────────

def check_movie(imdb_id: str) -> dict:
    """
    Return Plex status for a single movie by IMDB ID.
    {found, resolution, resolution_rank, path, size_bytes}
    """
    lib = _get_library()
    entry = lib.get(imdb_id)
    if not entry:
        return {"found": False, "resolution": None, "resolution_rank": -1, "path": None, "size_bytes": None}
    res = entry.get("resolution") or ""
    rank = RESOLUTION_RANK.get(str(res).lower(), 0)
    return {
        "found": True,
        "resolution": res,
        "resolution_rank": rank,
        "path": entry.get("plex_path"),
        "size_bytes": entry.get("size_bytes"),
    }


def needs_upgrade(imdb_id: str) -> bool:
    """True if the movie is in Plex but below 2160p."""
    info = check_movie(imdb_id)
    return info["found"] and info["resolution_rank"] < TARGET_RANK


def refresh_library_path(path: str | None = None) -> None:
    """
    Trigger a Plex movie library scan.  If path is given, uses targeted refresh.
    Non-blocking — caller does not wait for the scan to complete.
    Invalidates the in-memory cache so the next check re-fetches.
    """
    global _library_cache_at
    if not (settings.plex_url and settings.plex_token):
        return
    sid = _get_section_id("movie")
    base  = settings.plex_url.rstrip("/")
    token = settings.plex_token
    plex_path = _local_to_plex_path(path) if path else None
    if plex_path and sid:
        url = f"{base}/library/sections/{sid}/refresh?path={urllib.parse.quote(plex_path)}&X-Plex-Token={token}"
    elif sid:
        url = f"{base}/library/sections/{sid}/refresh?X-Plex-Token={token}"
    else:
        url = f"{base}/library/sections/all/refresh?X-Plex-Token={token}"
    try:
        urllib.request.urlopen(urllib.request.Request(url), timeout=10)  # noqa: S310
        _library_cache_at = 0.0   # force re-fetch on next check
        logger.info(f"Plex refresh triggered (path={plex_path!r})")
    except Exception as exc:
        logger.warning(f"Plex refresh failed (non-fatal): {exc}")


def refresh_tv_library_path(path: str | None = None) -> None:
    """
    Trigger a targeted Plex TV section refresh.  If path is given (the series
    or season folder in the app container), targets just that path so Plex only
    scans the new episodes rather than the whole TV library.
    """
    if not (settings.plex_url and settings.plex_token):
        return
    sid   = _get_section_id("show")
    base  = settings.plex_url.rstrip("/")
    token = settings.plex_token
    plex_path = _local_to_plex_path(path) if path else None
    if plex_path and sid:
        url = f"{base}/library/sections/{sid}/refresh?path={urllib.parse.quote(plex_path)}&X-Plex-Token={token}"
    elif sid:
        url = f"{base}/library/sections/{sid}/refresh?X-Plex-Token={token}"
    else:
        url = f"{base}/library/sections/all/refresh?X-Plex-Token={token}"
    try:
        urllib.request.urlopen(urllib.request.Request(url), timeout=10)  # noqa: S310
        logger.info(f"Plex TV refresh triggered (section={sid or 'all'}, path={plex_path!r})")
    except Exception as exc:
        logger.warning(f"Plex TV refresh failed (non-fatal): {exc}")


def get_section_id_for_movies() -> str | None:
    """Return the cached Plex movie section ID (calls API once if not cached)."""
    return _get_section_id("movie")


def get_section_id_for_tv() -> str | None:
    """Return the cached Plex TV show section ID (calls API once if not cached)."""
    return _get_section_id("show")



# ── Internal ──────────────────────────────────────────────────────────────────

def _get_section_id(plex_type: str) -> str | None:
    global _movie_section_id, _tv_section_id
    cached = _movie_section_id if plex_type == "movie" else _tv_section_id
    if cached is not None:
        return cached
    if not (settings.plex_url and settings.plex_token):
        return None
    try:
        url = f"{settings.plex_url.rstrip('/')}/library/sections?X-Plex-Token={settings.plex_token}"
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as resp:  # noqa: S310
            data = json.loads(resp.read().decode())
        for section in data.get("MediaContainer", {}).get("Directory", []):
            t   = section.get("type")
            key = str(section["key"])
            if t == "movie" and _movie_section_id is None:
                _movie_section_id = key
                logger.info(f"Plex movie section ID cached: {key}")
            if t == "show" and _tv_section_id is None:
                _tv_section_id = key
                logger.info(f"Plex TV section ID cached: {key}")
        return _movie_section_id if plex_type == "movie" else _tv_section_id
    except Exception as exc:
        logger.warning(f"Plex section lookup failed: {exc}")
    return None


def get_unlinked() -> list[dict]:
    """Movies Plex has that carry no IMDB ID (custom cuts, home rips)."""
    _get_library()
    return _unlinked_cache


def _get_library() -> dict[str, dict]:
    """Return full movie library dict (cached 60s).  {imdb_id → metadata}"""
    global _library_cache, _library_cache_at, _unlinked_cache
    now = time.monotonic()
    if _library_cache is not None and (now - _library_cache_at) < _CACHE_TTL:
        return _library_cache

    if not (settings.plex_url and settings.plex_token):
        return {}

    sid = _get_section_id("movie")
    if not sid:
        return {}

    try:
        url = (
            f"{settings.plex_url.rstrip('/')}/library/sections/{sid}/all"
            f"?type=1&includeGuids=1&X-Plex-Token={settings.plex_token}"
        )
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310
            data = json.loads(resp.read().decode())

        lib: dict[str, dict] = {}
        unlinked: list[dict] = []
        for item in data.get("MediaContainer", {}).get("Metadata", []):
            imdb_id = _extract_imdb_id(item)
            resolution = plex_path = size_bytes = None
            for media in item.get("Media", []):
                resolution = media.get("videoResolution")
                for part in media.get("Part", []):
                    plex_path  = part.get("file")
                    size_bytes = part.get("size")
                    break
                break
            rating_key = item.get("ratingKey")
            thumb_url = (
                f"{settings.plex_url}/library/metadata/{rating_key}/thumb"
                f"?X-Plex-Token={settings.plex_token}"
                if rating_key and settings.plex_url and settings.plex_token else None
            )
            entry = {
                "title":       item.get("title", ""),
                "title_sort":  item.get("titleSort") or item.get("title", ""),
                "year":        item.get("year"),
                "resolution":  resolution,
                "plex_path":   plex_path,
                "size_bytes":  size_bytes,
                "rating_key":  rating_key,
                "thumb_url":   thumb_url,
                "added_at":    item.get("addedAt"),
            }
            if imdb_id:
                lib[imdb_id] = entry
            else:
                # Without artwork Plex's thumb URL 404s, so let the UI draw a placeholder
                if not item.get("thumb"):
                    entry["thumb_url"] = None
                unlinked.append(entry)

        _library_cache    = lib
        _unlinked_cache   = unlinked
        _library_cache_at = now
        logger.info(f"Plex library cached: {len(lib)} movies")
        return lib

    except Exception as exc:
        logger.warning(f"Plex library fetch failed: {exc}")
        return _library_cache or {}


_plex_base: str | None = None  # e.g. "/data" — discovered from library cache


def _local_to_plex_path(local_path: str) -> str | None:
    """
    Translate a local path like /media/movies/Title (Year) to Plex's mount
    like /data/movies/Title (Year).  Discovers the Plex prefix from cached
    library entries.
    """
    global _plex_base
    if _plex_base is None:
        lib = _get_library()
        for entry in lib.values():
            pp = entry.get("plex_path") or ""
            if not pp:
                continue
            norm = pp.replace("\\", "/")
            from ..services.mover import DEST_MAP
            for subdir in set(DEST_MAP.values()):
                parts = [p for p in norm.split("/") if p]
                if subdir in parts:
                    idx = parts.index(subdir)
                    _plex_base = "/" + "/".join(parts[:idx])
                    break
            if _plex_base:
                break
        if not _plex_base:
            return None

    media_dir = settings.media_dir.rstrip("/")
    local_norm = local_path.replace("\\", "/").rstrip("/")
    if local_norm.startswith(media_dir):
        return _plex_base + local_norm[len(media_dir):]
    return None


def _extract_imdb_id(item: dict) -> str | None:
    """
    Extract IMDB ID from a Plex metadata item.
    Handles both new-style (Guid array) and old-style (guid attribute) agents.
    """
    # New Plex (Plex Movie agent): Guid is a list of {id: "imdb://ttNNNNNN"}
    for g in item.get("Guid", []):
        gid = g.get("id", "")
        if gid.startswith("imdb://"):
            return gid[7:].split("?")[0]   # strip "imdb://" and any ?lang=... suffix

    # Old Plex agents: guid attribute like "com.plexapp.agents.imdb://tt1234567?lang=en"
    guid = item.get("guid", "")
    if "imdb://" in guid:
        m = re.search(r"imdb://(tt\d+)", guid)
        if m:
            return m.group(1)

    return None
