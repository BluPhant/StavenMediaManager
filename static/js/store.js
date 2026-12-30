/* ── Store — single-page media manager frontend ────────────────────────────── */
"use strict";

// ── Helpers ───────────────────────────────────────────────────────────────────

function esc(s) {
  if (!s) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function phClass(title) {
  if (!title) return "ph-0";
  return "ph-" + (title.charCodeAt(0) % 10);
}

function formatRes(r) {
  if (!r) return "";
  const s = String(r).toLowerCase();
  if (s === "2160" || s === "4k") return "4K";
  if (s === "1440") return "1440p";
  if (s === "1080") return "1080p";
  if (s === "720")  return "720p";
  if (s === "480")  return "480p";
  return r;
}

function resClass(r) {
  if (!r) return "";
  const s = String(r).toLowerCase();
  if (s === "2160" || s === "4k") return "q-2160";
  return "q-" + s;
}

function typeLabel(jobType) {
  const labels = {
    sync: "Sync", move: "Move", tv_organize: "TV",
    music_import: "Music", extract: "Extract", import_hash: "Import",
  };
  return labels[jobType] || jobType;
}

function typeIcon(jobType) {
  const icons = {
    sync: "⬇", move: "→", tv_organize: "📺",
    music_import: "🎵", extract: "📦", import_hash: "⬇",
  };
  return icons[jobType] || "●";
}

function toast(msg, kind = "") {
  const el = document.createElement("div");
  el.className = "toast" + (kind ? " " + kind : "");
  el.textContent = msg;
  document.getElementById("toast-container").appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ── Category definitions ──────────────────────────────────────────────────────

const CATS = [
  {
    id: "movies",
    label: "Movies",
    api: "/api/library/movies",
    searchApi: "/api/movies/search",
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="17" y1="7" x2="22" y2="7"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="2" y1="17" x2="7" y2="17"/></svg>`,
    searchPlaceholder: "Search movies to add…",
  },
  {
    id: "tv",
    label: "TV",
    api: "/api/library/tv",
    searchApi: "/api/btn/search",
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/></svg>`,
    searchPlaceholder: "Search TV shows to add…",
  },
  {
    id: "music",
    label: "Music",
    api: "/api/library/music",
    searchApi: null,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
    searchPlaceholder: "Music is added automatically via qBittorrent",
  },
  {
    id: "audiobooks",
    label: "Books",
    api: "/api/library/audiobooks",
    searchApi: null,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
    searchPlaceholder: "Audiobooks are added automatically",
  },
  {
    id: "games",
    label: "Games",
    api: "/api/library/games",
    searchApi: null,
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><circle cx="15" cy="13" r="1"/><circle cx="17" cy="11" r="1"/><path d="M4 8h16l1 10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2L4 8z"/></svg>`,
    searchPlaceholder: "Games are matched automatically",
  },
];

// ── Application state ─────────────────────────────────────────────────────────

const state = {
  cat: "movies",
  searching: false,
  searchQuery: "",
  libCache: {},      // { catId: { items, total } }
  jobs: [],
  activeMovies: [],  // grabbed/upgrading — downloading on seedbox
  drawerOpen: false,
  pollTimer: null,
  searchTimer: null,
  posterRefreshTimer: null,
  posterObserver: null,
};

// ── DOM refs (populated after DOMContentLoaded) ───────────────────────────────

let $content, $searchInput, $searchClear, $activityBtn, $activityDot,
    $activityCount, $drawer, $drawerOverlay, $drawerBody, $toast;

// ── Init ──────────────────────────────────────────────────────────────────────

function init() {
  $content       = document.getElementById("page-content");
  $searchInput   = document.getElementById("search-input");
  $searchClear   = document.getElementById("search-clear");
  $activityBtn   = document.getElementById("activity-btn");
  $activityDot   = document.getElementById("activity-dot");
  $activityCount = document.getElementById("activity-count");
  $drawer        = document.getElementById("activity-drawer");
  $drawerOverlay = document.getElementById("drawer-overlay");
  $drawerBody    = document.getElementById("drawer-body");
  $toast         = document.getElementById("toast-container");

  buildSidebar();
  initSidebar();
  navigate("movies");
  startPoll();
}

// ── Sidebar ───────────────────────────────────────────────────────────────────

function buildSidebar() {
  const nav = document.getElementById("sidebar-nav");
  nav.innerHTML = CATS.map(c => `
    <div class="nav-item" data-cat="${c.id}" onclick="navigate('${c.id}')">
      <span class="nav-icon">${c.icon}</span>
      <span class="nav-label">${c.label}</span>
    </div>
  `).join("");
}

function toggleSidebar() {
  const sidebar = document.querySelector(".sidebar");
  if (window.innerWidth <= 600) {
    sidebar.classList.toggle("mobile-open");
  } else {
    const collapsed = sidebar.classList.toggle("collapsed");
    try { localStorage.setItem("sidebar_collapsed", collapsed ? "1" : "0"); } catch (_) {}
  }
}

function initSidebar() {
  try {
    if (localStorage.getItem("sidebar_collapsed") === "1") {
      document.querySelector(".sidebar").classList.add("collapsed");
    }
  } catch (_) {}
}

// ── Navigation ────────────────────────────────────────────────────────────────

function navigate(catId) {
  state.cat = catId;
  state.searching = false;
  state.searchQuery = "";

  // Update sidebar
  document.querySelectorAll(".nav-item").forEach(el => {
    el.classList.toggle("active", el.dataset.cat === catId);
  });

  // Update search box
  const catDef = CATS.find(c => c.id === catId);
  $searchInput.value = "";
  $searchInput.placeholder = catDef ? catDef.searchPlaceholder : "Search…";
  $searchClear.classList.remove("visible");

  loadCategory(catId);
}

// ── Library loading ───────────────────────────────────────────────────────────

function showSkeletonCards(count = 18) {
  const cards = Array.from({ length: count }, () =>
    `<div class="card-skeleton"><div class="sk-poster"></div><div class="sk-title"></div><div class="sk-year"></div></div>`
  ).join("");
  $content.innerHTML = `<div class="card-grid">${cards}</div>`;
}

async function loadCategory(catId) {
  if (!state.libCache[catId]) {
    if (catId === "movies") showSkeletonCards();
    else showLoading();
  }
  try {
    const res = await fetch(`/api/library/${catId}`);
    if (!res.ok) throw new Error(res.statusText);
    const data = await res.json();
    state.libCache[catId] = data;

  } catch (e) {
    if (!state.searching && state.cat === catId) {
      showError(`Could not load ${catId} library.`);
    }
    return;
  }
  if (!state.searching && state.cat === catId) {
    renderLibrary(catId);
  }
}

function renderLibrary(catId) {
  const data = state.libCache[catId];
  if (!data) { showLoading(); return; }

  if (catId === "movies") renderMovieLibrary(data.items);
  else if (catId === "tv") renderTVLibrary(data.items);
  else if (catId === "music") renderMusicLibrary(data.items);
  else if (catId === "audiobooks") renderAudiobooksLibrary(data.items);
  else if (catId === "games") renderGamesLibrary(data.items);
}

// ── Movies ────────────────────────────────────────────────────────────────────

const SORT_OPTIONS = [
  { value: "plex",       label: "Plex Order" },
  { value: "title",      label: "Title A–Z" },
  { value: "year_desc",  label: "Year ↓" },
  { value: "year_asc",   label: "Year ↑" },
  { value: "res_desc",   label: "Resolution ↓" },
  { value: "added_desc", label: "Recently Added" },
];

function getSortOrder() {
  try { return localStorage.getItem("movie_sort") || "plex"; } catch (_) { return "plex"; }
}
function setSortOrder(val) {
  try { localStorage.setItem("movie_sort", val); } catch (_) {}
}

function sortMovieItems(items, sort) {
  return [...items].sort((a, b) => {
    switch (sort) {
      case "title":
        return (a.title || "").localeCompare(b.title || "");
      case "year_desc":
        return (b.year || 0) - (a.year || 0);
      case "year_asc":
        return (a.year || 0) - (b.year || 0);
      case "res_desc":
        return (b.resolution_rank ?? -1) - (a.resolution_rank ?? -1);
      case "added_desc":
        return (b.added_at || 0) - (a.added_at || 0);
      default: // plex
        return (a.title_sort || a.title || "").toLowerCase()
          .localeCompare((b.title_sort || b.title || "").toLowerCase());
    }
  });
}

function renderMovieLibrary(items) {
  if (!items || items.length === 0) {
    showEmpty("No movies in your library yet.", "Search above to add movies.");
    return;
  }

  const sort        = getSortOrder();
  const downloading = items.filter(m => m.status === "downloading" || m.status === "queued");
  const library     = sortMovieItems(items.filter(m => m.status === "in_library"), sort);

  const sortDropdown = `<div class="sort-wrap">
    <label class="sort-label">Sort</label>
    <select class="sort-select" onchange="onMovieSortChange(this.value)">
      ${SORT_OPTIONS.map(o =>
        `<option value="${o.value}"${sort === o.value ? " selected" : ""}>${o.label}</option>`
      ).join("")}
    </select>
  </div>`;

  let html = "";

  if (downloading.length > 0) {
    html += `<div class="section-heading">In Progress</div>
    <div class="card-grid">
      ${downloading.map(m => movieCard(m)).join("")}
    </div>`;
  }

  if (library.length > 0) {
    html += `<div class="section-heading${downloading.length ? " mt-section" : ""} library-heading">
      Library${sortDropdown}
    </div>
    <div class="card-grid">
      ${library.map(m => movieCard(m)).join("")}
    </div>`;
  }

  $content.innerHTML = html;
  setupPosterObserver();
}

function onMovieSortChange(val) {
  setSortOrder(val);
  const data = state.libCache["movies"];
  if (data) renderMovieLibrary(data.items);
}

// ── Poster lazy-loading via IntersectionObserver ──────────────────────────────

function setupPosterObserver() {
  if (state.posterObserver) state.posterObserver.disconnect();

  // rootMargin: load ~2 rows ahead (400px below viewport); nothing above
  state.posterObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const card = entry.target;
      const imdbId = card.dataset.needsPoster;
      if (!imdbId) return;
      state.posterObserver.unobserve(card);
      delete card.dataset.needsPoster;
      fetchPosterForCard(imdbId, card);
    });
  }, { root: $content, rootMargin: "0px 0px 400px 0px" });

  document.querySelectorAll("[data-needs-poster]").forEach(card => {
    state.posterObserver.observe(card);
  });
}

async function fetchPosterForCard(imdbId, card) {
  try {
    const res = await fetch(`/api/library/poster/${encodeURIComponent(imdbId)}`);
    if (!res.ok) return;
    const data = await res.json();

    // Cache tmdb_id on the card for click-to-open
    if (data.tmdb_id) card.dataset.tmdbId = String(data.tmdb_id);

    if (data.poster_url) {
      card.dataset.poster = data.poster_url;
      const ph = card.querySelector(".poster-placeholder");
      if (!ph) return;
      const img = new Image();
      img.src = data.poster_url;
      img.alt = "";
      img.loading = "lazy";
      img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .3s";
      img.onload = () => {
        ph.replaceWith(img);
        requestAnimationFrame(() => { img.style.opacity = "1"; });
      };
    } else if (!data.ready) {
      // Background fetch still in progress — retry once after 4s if card still in DOM
      setTimeout(() => {
        if (document.contains(card)) {
          card.dataset.needsPoster = imdbId;
          state.posterObserver.observe(card);
        }
      }, 4000);
    }
  } catch (_) {}
}

function movieCard(m) {
  const poster = m.poster_url
    ? `<img src="${esc(m.poster_url)}" alt="${esc(m.title)}" loading="lazy">`
    : `<div class="poster-placeholder ${phClass(m.title)}">${esc((m.title || "?").charAt(0).toUpperCase())}</div>`;

  const qualBadge = m.resolution
    ? `<span class="quality-badge ${resClass(m.resolution)}">${esc(formatRes(m.resolution))}</span>`
    : "";

  const upgradeBadge = m.needs_upgrade
    ? `<span class="upgrade-badge" title="Grab 4K upgrade">↑ 4K</span>`
    : "";

  let overlay = "";
  let progress = "";
  if (m.status === "downloading" && m.job) {
    overlay = `<div class="card-status-overlay">
      <div class="card-status-icon">⬇</div>
      <div>${m.job.progress || 0}%</div>
    </div>`;
    progress = `<div class="card-progress"><div class="card-progress-fill" style="width:${m.job.progress || 0}%"></div></div>`;
  } else if (m.status === "queued") {
    overlay = `<div class="card-status-overlay">
      <div class="card-status-icon">⏳</div>
      <div>Queued</div>
    </div>`;
    progress = `<div class="card-progress"><div class="card-progress-fill" style="width:5%"></div></div>`;
  }

  const statusClass = m.status === "downloading" ? " card-downloading"
                    : m.status === "queued" ? " card-queued" : "";
  const needsPoster = !m.poster_url && m.imdb_id ? ` data-needs-poster="${esc(m.imdb_id)}"` : "";

  return `<div class="media-card${statusClass}"${needsPoster}
    data-imdb-id="${esc(m.imdb_id || "")}"
    data-tmdb-id="${esc(String(m.tmdb_id || ""))}"
    data-title="${esc(m.title || "")}"
    data-poster="${esc(m.poster_url || "")}"
    onclick="openMovieCard(this)">
    <div class="card-poster">
      ${poster}
      ${qualBadge}${upgradeBadge}
      ${overlay}
      ${progress}
    </div>
    <div class="card-info">
      <div class="card-title">${esc(m.title)}</div>
      <div class="card-meta">${m.year || ""}</div>
    </div>
  </div>`;
}

// ── TV ────────────────────────────────────────────────────────────────────────

function renderTVLibrary(items) {
  if (!items || items.length === 0) {
    showEmpty("No TV shows in your library yet.", "Search above to add shows.");
    return;
  }
  const catDef = CATS.find(c => c.id === "tv");
  $content.innerHTML = `<div class="card-grid">${items.map(s => tvCard(s)).join("")}</div>`;
}

function tvCard(s) {
  const letter = (s.name || "?").charAt(0).toUpperCase();
  let overlay = "";
  if (s.status === "downloading" && s.job) {
    overlay = `<div class="card-status-overlay"><div class="card-status-icon">⬇</div><div>${s.job.progress || 0}%</div></div>`;
  } else if (s.status === "organizing") {
    overlay = `<div class="card-status-overlay"><div class="card-status-icon">📂</div><div>Organizing</div></div>`;
  }
  const eps = s.episode_count > 0 ? `${s.episode_count} ep` : (s.status !== "in_library" ? s.status : "");
  return `<div class="generic-card">
    <div class="generic-thumb ${phClass(s.name)}">
      ${overlay || `<span style="color:rgba(255,255,255,.25);font-size:40px;font-weight:800">${esc(letter)}</span>`}
    </div>
    <div class="card-info">
      <div class="card-title">${esc(s.name)}</div>
      <div class="card-meta">${esc(eps)}</div>
    </div>
  </div>`;
}

// ── Music ─────────────────────────────────────────────────────────────────────

function renderMusicLibrary(items) {
  if (!items || items.length === 0) {
    showEmpty("No music in your library yet.", "Music downloads are processed automatically.");
    return;
  }
  $content.innerHTML = `<div class="card-grid">${items.map(a => musicCard(a)).join("")}</div>`;
}

function musicCard(a) {
  const letter = (a.artist || "?").charAt(0).toUpperCase();
  const sub = a.album_count > 0 ? `${a.album_count} album${a.album_count !== 1 ? "s" : ""}` : (a.status !== "in_library" ? a.status : "");
  return `<div class="generic-card">
    <div class="generic-thumb ${phClass(a.artist)}">
      <span style="color:rgba(255,255,255,.25);font-size:40px;font-weight:800">${esc(letter)}</span>
    </div>
    <div class="card-info">
      <div class="card-title">${esc(a.artist)}</div>
      <div class="card-meta">${esc(sub)}</div>
    </div>
  </div>`;
}

// ── Audiobooks ────────────────────────────────────────────────────────────────

function renderAudiobooksLibrary(items) {
  if (!items || items.length === 0) {
    showEmpty("No audiobooks in your library yet.", "Audiobook downloads are processed automatically.");
    return;
  }
  $content.innerHTML = `<div class="card-grid">${items.map(b => bookCard(b)).join("")}</div>`;
}

function bookCard(b) {
  const letter = (b.title || "?").charAt(0).toUpperCase();
  return `<div class="generic-card">
    <div class="generic-thumb ${phClass(b.title)}">
      <span style="color:rgba(255,255,255,.25);font-size:40px;font-weight:800">${esc(letter)}</span>
    </div>
    <div class="card-info">
      <div class="card-title">${esc(b.title)}</div>
      <div class="card-meta">${esc(b.status !== "in_library" ? b.status : "")}</div>
    </div>
  </div>`;
}

// ── Games ─────────────────────────────────────────────────────────────────────

function renderGamesLibrary(items) {
  if (!items || items.length === 0) {
    showEmpty("No Switch games in your library yet.", "Games are matched and moved automatically.");
    return;
  }
  $content.innerHTML = `<div class="card-grid">${items.map(g => gameCard(g)).join("")}</div>`;
}

function gameCard(g) {
  const letter = (g.title || "?").charAt(0).toUpperCase();
  return `<div class="generic-card">
    <div class="generic-thumb ${phClass(g.title)}">
      <span style="color:rgba(255,255,255,.25);font-size:40px;font-weight:800">${esc(letter)}</span>
    </div>
    <div class="card-info">
      <div class="card-title">${esc(g.title)}</div>
      <div class="card-meta">${esc(g.status !== "in_library" ? g.status : "Switch")}</div>
    </div>
  </div>`;
}

// ── Search ────────────────────────────────────────────────────────────────────

function handleSearchInput(e) {
  const q = e.target.value.trim();
  state.searchQuery = q;

  $searchClear.classList.toggle("visible", q.length > 0);

  clearTimeout(state.searchTimer);

  if (!q) {
    state.searching = false;
    renderLibrary(state.cat);
    return;
  }

  state.searching = true;
  showLoading("Searching…");
  state.searchTimer = setTimeout(() => performSearch(q), 400);
}

function clearSearch() {
  $searchInput.value = "";
  $searchClear.classList.remove("visible");
  state.searching = false;
  state.searchQuery = "";
  renderLibrary(state.cat);
  $searchInput.focus();
}

async function performSearch(q) {
  const catDef = CATS.find(c => c.id === state.cat);
  if (!catDef || !catDef.searchApi) {
    showEmpty("Search not available", "This category is managed automatically.");
    return;
  }

  try {
    const res = await fetch(`${catDef.searchApi}?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(res.statusText);
    const data = await res.json();

    if (!state.searching || state.searchQuery !== q) return; // stale

    if (state.cat === "movies") renderMovieSearchResults(data, q);
    else if (state.cat === "tv") renderTVSearchResults(data, q);
    else showEmpty("No results", "");
  } catch (err) {
    if (state.searching) showError("Search failed: " + err.message);
  }
}

// ── Movie search results ──────────────────────────────────────────────────────

function renderMovieSearchResults(results, q) {
  if (!results || results.length === 0) {
    showEmpty(`No results for "${esc(q)}"`, "Try a different title.");
    return;
  }

  const html = results.map(r => {
    const tmdbId  = r.id || r.tmdb_id;
    const title   = r.title || r.name || "";
    const year    = r.release_date ? r.release_date.slice(0, 4) : (r.year || "");
    const posterUrl = r.poster_path ? `https://image.tmdb.org/t/p/w92${r.poster_path}` : "";
    const poster  = posterUrl
      ? `<img src="${esc(posterUrl)}" alt="${esc(title)}" loading="lazy">`
      : `<div class="result-poster-ph ${phClass(title)}">${esc(title.charAt(0).toUpperCase())}</div>`;
    const overview = r.overview ? `<div class="result-overview">${esc(r.overview)}</div>` : "";
    const inLibBadge = r.in_library
      ? `<span class="result-inlib-badge">In Library</span>`
      : "";

    return `<div class="search-result-item" onclick="showMovieDetail(${tmdbId}, { title: '${esc(title)}', posterUrl: '${esc(posterUrl)}', year: '${esc(year)}' })">
      <div class="result-poster">${poster}</div>
      <div class="result-info">
        <div class="result-title">${esc(title)} ${inLibBadge}</div>
        <div class="result-meta">${esc(year)}</div>
        ${overview}
      </div>
      <svg class="result-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="9 18 15 12 9 6"/></svg>
    </div>`;
  }).join("");

  $content.innerHTML = `<div class="search-results">${html}</div>`;
}


// ── Movie detail modal ────────────────────────────────────────────────────────

function showMovieDetail(tmdbId, { title = "", posterUrl = "", year = "" } = {}) {
  closeDetail();

  const posterHtml = posterUrl
    ? `<img class="detail-poster" src="${esc(posterUrl)}" alt="">`
    : `<div class="detail-poster detail-poster-ph ${phClass(title)}">${esc((title || "?").charAt(0).toUpperCase())}</div>`;

  const html = `<div class="detail-overlay" id="detail-overlay" onclick="if(event.target.id==='detail-overlay')closeDetail()">
    <div class="detail-modal" id="detail-modal">
      <button class="detail-close" onclick="closeDetail()">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>

      <div class="detail-hero" id="detail-hero">
        <div class="detail-hero-inner">
          <div id="detail-poster-wrap">${posterHtml}</div>
          <div class="detail-hero-text">
            <h2 class="detail-title">${esc(title)}${year ? ` <span class="detail-year">(${esc(String(year))})</span>` : ""}</h2>
            <div class="detail-attrs" id="detail-attrs">
              <div class="skeleton-line" style="width:180px;height:12px"></div>
            </div>
            <p class="detail-tagline" id="detail-tagline"></p>
          </div>
        </div>
      </div>

      <div class="detail-body">
        <div id="detail-overview-wrap">
          <div class="skeleton-line"></div>
          <div class="skeleton-line" style="width:88%"></div>
          <div class="skeleton-line" style="width:72%"></div>
        </div>
        <div id="detail-versions">
          <div style="padding:24px 0;text-align:center"><div class="spinner"></div></div>
        </div>
      </div>
    </div>
  </div>`;

  document.body.insertAdjacentHTML("beforeend", html);

  // Fire both fetches in parallel
  fetch(`/api/movies/details/${tmdbId}`)
    .then(r => r.ok ? r.json() : null)
    .then(data => { if (data) _fillDetailHero(data); })
    .catch(() => {});

  fetch("/api/movies/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tmdb_id: tmdbId }),
  })
    .then(r => r.ok ? r.json() : r.json().then(d => Promise.reject(d.detail || "Error")))
    .then(data => { state._lastConfirmData = data; _fillDetailVersions(data); })
    .catch(err => {
      const el = document.getElementById("detail-versions");
      if (el) el.innerHTML = `<p style="color:var(--danger);padding:16px 0">${esc(String(err))}</p>`;
    });
}

function _fillDetailHero(data) {
  const hero = document.getElementById("detail-hero");
  if (!hero) return;

  // Backdrop
  if (data.backdrop_url) {
    hero.style.backgroundImage = `url(${data.backdrop_url})`;
    hero.classList.add("has-backdrop");
  }

  // Update poster if we now have a better one
  if (data.poster_url) {
    const wrap = document.getElementById("detail-poster-wrap");
    if (wrap) {
      wrap.innerHTML = `<img class="detail-poster" src="${esc(data.poster_url)}" alt="">`;
    }
  }

  // Title with year
  const titleEl = hero.querySelector(".detail-title");
  if (titleEl && data.title) {
    titleEl.innerHTML = `${esc(data.title)}${data.year ? ` <span class="detail-year">(${data.year})</span>` : ""}`;
  }

  // Attrs: rating · runtime · genres
  const attrsEl = document.getElementById("detail-attrs");
  if (attrsEl) {
    const parts = [];
    if (data.vote_average) parts.push(`<span class="detail-rating">★ ${data.vote_average}</span>`);
    if (data.runtime)      parts.push(`<span>${esc(data.runtime)}</span>`);
    if (data.genres?.length) parts.push(`<span>${data.genres.slice(0,3).map(esc).join(", ")}</span>`);
    attrsEl.innerHTML = parts.join(`<span class="detail-attr-sep"> · </span>`) || "";
  }

  // Tagline
  const taglineEl = document.getElementById("detail-tagline");
  if (taglineEl && data.tagline) taglineEl.textContent = data.tagline;

  // Overview
  const ovWrap = document.getElementById("detail-overview-wrap");
  if (ovWrap) {
    ovWrap.innerHTML = data.overview
      ? `<p class="detail-overview">${esc(data.overview)}</p>`
      : "";
  }
}

function _fillDetailVersions(confirmData) {
  const el = document.getElementById("detail-versions");
  if (!el) return;

  const ipt      = confirmData.ipt || {};
  const plex     = confirmData.plex || {};
  const imdbId   = confirmData.imdb_id || "";
  const allRes   = ipt.all_results || [];
  const filtered = ipt.results || [];
  const best     = ipt.best;
  const inPlex   = plex.found;
  const plexRes  = inPlex ? formatRes(plex.resolution) : null;

  // Plex status badge
  let plexBadge = "";
  if (inPlex) {
    const upgrading = filtered.length > 0;
    plexBadge = `<span class="plex-status-badge${upgrading ? " needs-upgrade" : ""}">
      ${upgrading ? `▲ ${plexRes} in Plex` : `✓ ${plexRes} in Plex`}
    </span>`;
  }

  // Best available resolution from IPT
  const bestIptRes  = best ? (best.resolution || "") : (allRes[0] ? (allRes[0].resolution || "") : "");
  const bestAtPlex  = inPlex && !confirmData.upgrade_available && allRes.length > 0 && !ipt.skipped;

  // Section heading
  let heading = "";
  if (!ipt.configured) {
    heading = "Versions";
  } else if (ipt.skipped) {
    heading = "Versions";
  } else if (bestAtPlex) {
    heading = "Versions";
  } else if (inPlex && filtered.length === 0 && allRes.length > 0) {
    heading = "Available Versions";
  } else if (inPlex && filtered.length > 0) {
    heading = "Upgrade";
  } else {
    heading = "Add to Library";
  }

  // Which rows to show
  const rows = (inPlex && filtered.length > 0) ? filtered : allRes;

  let rowsHtml = "";
  if (!ipt.configured) {
    rowsHtml = `<p class="detail-ipt-note">IPTorrents is not configured.</p>`;
  } else if (ipt.skipped) {
    rowsHtml = `<p class="detail-ipt-note" style="display:flex;align-items:center;gap:10px;margin:0">
      Already at 4K.
      <button class="btn-load-ipt" onclick="loadIptOnDemand('${esc(imdbId)}', this)">Load upgrade options</button>
    </p>`;
  } else if (bestAtPlex) {
    const resLabel = bestIptRes ? ` (best available: ${esc(bestIptRes)})` : "";
    rowsHtml = `<p class="detail-ipt-note">Best available${resLabel} already on Plex.</p>`;
  } else if (rows.length === 0) {
    rowsHtml = `<p class="detail-ipt-note">No results found on IPTorrents.</p>`;
  } else {
    rowsHtml = rows.map(r => {
      const isRec   = best && r.torrent_id === best.torrent_id;
      const res     = r.resolution || "";
      const sizeGb  = r.size_gb ? `${r.size_gb} GB` : "";
      const seeds   = r.seeders != null ? `${r.seeders} seeds` : "";
      const fitness = r.size_fitness && r.size_fitness !== "ideal" ? r.size_fitness : "";
      const dvWarn  = r.dv_only ? `<span class="tag-warn">DV Only</span>` : "";
      const recTag  = isRec ? `<span class="tag-rec">Recommended</span>` : "";
      const tags = [sizeGb, seeds, fitness ? `<span style="color:var(--warning)">${esc(fitness)}</span>` : ""]
        .filter(Boolean)
        .map(t => `<span class="torrent-tag">${typeof t === "string" ? esc(t) : t}</span>`)
        .join(`<span class="tag-sep">·</span>`);

      return `<div class="torrent-row${isRec ? " recommended" : ""}">
        <div class="torrent-res">
          <span class="quality-badge ${resClass(res)}" style="position:static;display:inline-block">${esc(formatRes(res))}</span>
        </div>
        <div class="torrent-info">
          <div class="torrent-title">${esc(r.title)}</div>
          <div class="torrent-tags">${tags}${dvWarn}${recTag}</div>
        </div>
        <button class="btn-grab" onclick="grabTorrent('${esc(r.torrent_url)}','${esc(r.title)}','${esc(imdbId)}',this)">Grab</button>
      </div>`;
    }).join("");
  }

  el.innerHTML = `<div class="detail-section-heading">
    <span>${esc(heading)}</span>
    ${plexBadge}
  </div>
  <div class="detail-torrent-list">${rowsHtml}</div>`;
}

function closeDetail() {
  document.getElementById("detail-overlay")?.remove();
}

async function loadIptOnDemand(imdbId, btn) {
  btn.disabled = true;
  btn.textContent = "Loading…";
  try {
    const res = await fetch(`/api/movies/ipt?imdb_id=${encodeURIComponent(imdbId)}`);
    if (!res.ok) throw new Error(await res.text());
    const iptData = await res.json();
    // Patch the cached confirmData so _fillDetailVersions renders normally
    if (state._lastConfirmData) {
      state._lastConfirmData.ipt = iptData;
      _fillDetailVersions(state._lastConfirmData);
    }
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Load upgrade options";
    toast("Failed to load IPT: " + err.message, "error");
  }
}

async function grabTorrent(torrentUrl, torrentTitle, imdbId, btn) {
  btn.disabled = true;
  btn.textContent = "Grabbing…";
  try {
    const res = await fetch("/api/iptorrents/grab", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        torrent_url:    torrentUrl,
        title:          torrentTitle,
        suggested_type: "movies",
        imdb_id:        imdbId,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || res.statusText);

    closeDetail();
    toast("Torrent sent to seedbox", "success");
    delete state.libCache.movies;
    openDrawer();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Grab";
    toast("Grab failed: " + err.message, "error");
  }
}

// ── TV search results ─────────────────────────────────────────────────────────

function renderTVSearchResults(results, q) {
  // BTN search returns different shape — adapt
  const items = Array.isArray(results) ? results : (results.results || []);
  if (items.length === 0) {
    showEmpty(`No results for "${esc(q)}"`, "Try a different title.");
    return;
  }

  const html = items.map(r => {
    const title = r.GroupName || r.title || r.name || "";
    const year  = r.Year || r.year || "";
    const poster = r.poster_url
      ? `<img src="${esc(r.poster_url)}" alt="${esc(title)}" loading="lazy">`
      : `<div class="result-poster-ph ${phClass(title)}">${esc(title.charAt(0).toUpperCase())}</div>`;

    return `<div class="search-result-item">
      <div class="result-poster">${poster}</div>
      <div class="result-info">
        <div class="result-title">${esc(title)}</div>
        <div class="result-meta">${esc(String(year))}</div>
      </div>
      <span class="btn-add in-library" style="font-size:12px;padding:6px 10px">BTN</span>
    </div>`;
  }).join("");

  $content.innerHTML = `<div class="search-results">${html}</div>`;
}

// ── Open movie card (library click + upgrade) ─────────────────────────────────

async function openMovieCard(card) {
  const imdbId    = card.dataset.imdbId;
  const title     = card.dataset.title;
  const posterUrl = card.dataset.poster;
  let tmdbId = card.dataset.tmdbId ? parseInt(card.dataset.tmdbId, 10) : null;

  // If tmdb_id not cached yet, fetch it now (poster endpoint returns it too)
  if (!tmdbId && imdbId) {
    try {
      const r = await fetch(`/api/library/poster/${encodeURIComponent(imdbId)}`);
      const d = await r.json();
      tmdbId = d.tmdb_id || null;
      if (tmdbId) card.dataset.tmdbId = String(tmdbId);
    } catch (_) {}
  }

  if (!imdbId && !tmdbId) {
    toast(`${title} is on Plex but has no IMDB ID, so there are no details to show`);
    return;
  }

  if (!tmdbId) {
    toast("TMDB ID not found — try again in a moment", "error");
    return;
  }

  showMovieDetail(tmdbId, { title, posterUrl });
}

// ── Activity / Jobs ───────────────────────────────────────────────────────────

async function pollJobs() {
  try {
    const [jobsRes, activeRes] = await Promise.all([
      fetch("/api/jobs?limit=30"),
      fetch("/api/movies/active"),
    ]);
    if (jobsRes.ok) {
      const data = await jobsRes.json();
      state.jobs = Array.isArray(data) ? data : (data.jobs || []);
    }
    state.activeMovies = activeRes.ok ? await activeRes.json() : [];
    updateActivityBtn();
    if (state.drawerOpen) renderDrawer();
    if (state.cat === "movies" && !state.searching) refreshDownloadingCards();
  } catch (_) {}
}

function startPoll() {
  pollJobs();
  state.pollTimer = setInterval(pollJobs, 3000);
}

function updateActivityBtn() {
  const activeJobs = state.jobs.filter(j => j.status === "running" || j.status === "pending");
  const total = activeJobs.length + (state.activeMovies?.length || 0);
  const hasActive = total > 0;
  $activityBtn.classList.toggle("has-active", hasActive);
  $activityCount.textContent = hasActive ? total : "";
  $activityCount.style.display = hasActive ? "" : "none";
  updateSyncBtn(activeJobs.some(j => j.type === "sync"));
}

function updateSyncBtn(syncing) {
  const btn = document.getElementById("sync-btn");
  btn.disabled = syncing;
  btn.textContent = syncing ? "Syncing…" : "Sync now";
}

async function triggerSync() {
  updateSyncBtn(true);
  try {
    const res = await fetch("/api/sources/sync", { method: "POST" });
    // 409 means a sync is already running, which the next poll will show
    if (!res.ok && res.status !== 409) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.detail || `HTTP ${res.status}`);
    }
    await pollJobs();
  } catch (err) {
    updateSyncBtn(false);
    toast("Sync failed: " + err.message, "error");
  }
}

function refreshDownloadingCards() {
  // Update progress bars on existing cards without full re-render
  const data = state.libCache.movies;
  if (!data) return;
  state.jobs.forEach(job => {
    if (job.status !== "running" || !job.item_name) return;
    // Find movie card with matching item in downloading state
    // We key on job id via data attribute
    const card = document.querySelector(`.card-downloading[data-job="${job.id}"]`);
    if (!card) return;
    const fill = card.querySelector(".card-progress-fill");
    const overlay = card.querySelector(".card-status-overlay div:last-child");
    if (fill) fill.style.width = (job.progress || 0) + "%";
    if (overlay) overlay.textContent = (job.progress || 0) + "%";
  });
}

// ── Drawer ────────────────────────────────────────────────────────────────────

function toggleDrawer() {
  if (state.drawerOpen) closeDrawer();
  else openDrawer();
}

function openDrawer() {
  state.drawerOpen = true;
  $drawer.classList.add("open");
  $drawerOverlay.classList.add("visible");
  renderDrawer();
  loadUnmatched();
}

// ── Needs a match ─────────────────────────────────────────────────────────────
// Kept outside drawer-body, which re-renders every poll and would wipe the inputs.

async function loadUnmatched() {
  const box = document.getElementById("unmatched");
  const res = await fetch("/api/movies/unmatched");
  const items = res.ok ? await res.json() : [];
  box.innerHTML = items.length ? `<div class="drawer-section-label">Needs a match</div>` : "";
  items.forEach(item => box.appendChild(unmatchedCard(item)));
}

function unmatchedCard(item) {
  const card = document.createElement("div");
  card.className = "job-item";
  card.innerHTML = `
    <div class="job-row1"><span class="job-name">${esc(item.item_name)}</span><span class="job-msg">${item.size_gb} GB</span></div>
    <div class="um-row">
      <input class="um-title" type="text" placeholder="Title">
      <input class="um-year" type="number" placeholder="Year">
    </div>
    <div class="um-row">
      <button class="btn-sync um-search">Search TMDB</button>
      <button class="btn-sync um-custom">Use custom name</button>
    </div>
    <div class="um-results"></div>`;
  const title = card.querySelector(".um-title");
  const year = card.querySelector(".um-year");
  title.value = item.item_name.replace(/\.(mkv|mp4|avi)$/i, "").replace(/[._]/g, " ");

  card.querySelector(".um-search").onclick = () => unmatchedSearch(card, item, title.value.trim(), year.value);
  card.querySelector(".um-custom").onclick = () => unmatchedMove(async () => {
    await postJson("/api/movies/manual-move", {
      category: item.category, item_name: item.item_name,
      title: title.value, year: year.value ? Number(year.value) : null,
    });
  });
  return card;
}

async function unmatchedSearch(card, item, query, year) {
  const out = card.querySelector(".um-results");
  if (!query) return;
  out.textContent = "Searching…";
  const res = await fetch(`/api/movies/search?q=${encodeURIComponent(query)}${year ? `&year=${year}` : ""}`);
  const results = res.ok ? await res.json() : [];
  out.textContent = results.length ? "Picking a film replaces any copy you already have (kept for review)." : "No TMDB results.";
  results.slice(0, 6).forEach(m => {
    const btn = document.createElement("button");
    btn.className = "um-result";
    btn.textContent = m.year ? `${m.title} (${m.year})` : m.title;
    btn.onclick = () => unmatchedMove(async () => {
      const name = btn.textContent.replace(/[<>:"/\\|?*]/g, " ").replace(/\s+/g, " ").trim();
      await postJson("/api/movies/match", {
        category: item.category, item_name: item.item_name, tmdb_id: m.tmdb_id,
        title: m.title, year: m.year, poster_url: m.poster_url, overview: m.overview,
        formatted_name: name,
      });
      await postJson("/api/jobs/move", { category: item.category, item_name: item.item_name });
    });
    out.appendChild(btn);
  });
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}`);
  }
}

async function unmatchedMove(action) {
  try {
    await action();
    toast("Move started");
    await pollJobs();
    await loadUnmatched();
  } catch (err) {
    toast("Move failed: " + err.message, "error");
  }
}

function closeDrawer() {
  state.drawerOpen = false;
  $drawer.classList.remove("open");
  $drawerOverlay.classList.remove("visible");
}

function renderDrawer() {
  const hasJobs    = state.jobs?.length > 0;
  const hasGrabs   = state.activeMovies?.length > 0;

  if (!hasJobs && !hasGrabs) {
    $drawerBody.innerHTML = `<div class="drawer-empty"><span>No recent activity</span></div>`;
    return;
  }

  // Grabbed/downloading section (seedbox queue)
  let grabsHtml = "";
  if (hasGrabs) {
    grabsHtml = `<div class="drawer-section-label">On Seedbox</div>` +
      state.activeMovies.map(m => {
        const badge = `<span class="job-status-badge badge-running">Downloading</span>`;

        // Two-phase progress: 0-50% = seedbox download, 50-100% = local copy
        const sbxPct  = m.sbx_pct  != null ? Math.min(m.sbx_pct,  100) : null;
        const jobPct  = m.job_pct  != null ? Math.min(m.job_pct,  100) : null;

        // Phase widths within their half of the bar
        const sbxFill  = sbxPct  != null ? (sbxPct  / 100 * 50) : 0;
        const jobFill  = jobPct  != null ? (jobPct  / 100 * 50) : 0;

        // Phase 1 pulsing only if actively downloading (no pct yet = unknown)
        const sbxClass = sbxPct == null ? "sbx-seg pulse" : "sbx-seg";
        // Phase 2 only appears once local copy has started
        const jobSeg   = jobPct != null
          ? `<div class="job-seg" style="width:${jobFill}%"></div>`
          : "";

        const pctLabel = sbxPct != null
          ? (jobPct != null ? `${Math.round(50 + jobFill)}%` : `${Math.round(sbxFill)}%`)
          : "";

        return `<div class="job-item running">
          <div class="job-row1">
            <span class="job-type-icon">⬇</span>
            <span class="job-name">${esc(m.title)}${m.year ? ` (${m.year})` : ""}</span>
            ${badge}
          </div>
          <div class="job-progress split-progress">
            <div class="${sbxClass}" style="width:${sbxFill}%"></div>
            ${jobSeg}
            ${pctLabel ? `<span class="split-pct">${pctLabel}</span>` : ""}
          </div>
        </div>`;
      }).join("");
  }

  // Jobs section
  let jobsHtml = "";
  if (hasJobs) {
    if (hasGrabs) jobsHtml += `<div class="drawer-section-label">Pipeline</div>`;
    jobsHtml += state.jobs.map(j => {
      const statusBadge = `<span class="job-status-badge badge-${j.status}">${j.status}</span>`;
      const progress = (j.status === "running" || j.status === "pending")
        ? `<div class="job-progress"><div class="job-progress-fill" style="width:${j.progress || 0}%"></div></div>`
        : "";
      const msgText = j.message
        ? `<div class="job-msg">${esc(j.message)}</div>`
        : "";

      let displayName = j.item_name || "(unknown)";
      displayName = displayName
        .replace(/\.(mkv|mp4|avi)$/i, "")
        .replace(/\b(2160p|1080p|720p|WEB[-.]?DL|BluRay|REMUX|HEVC|x265|x264|FLAC|DTS|AAC|DDP?\d*)\b.*/i, "")
        .replace(/[._]/g, " ")
        .trim();
      if (displayName.length > 60) displayName = displayName.slice(0, 57) + "…";

      return `<div class="job-item ${j.status}">
        <div class="job-row1">
          <span class="job-type-icon">${typeIcon(j.type)}</span>
          <span class="job-name">${esc(displayName)}</span>
          ${statusBadge}
        </div>
        ${msgText}
        ${progress}
      </div>`;
    }).join("");
  }

  $drawerBody.innerHTML = grabsHtml + jobsHtml;
}

// ── State helpers ─────────────────────────────────────────────────────────────

function showLoading(msg) {
  $content.innerHTML = `<div class="state-box">
    <div class="spinner"></div>
    <p>${esc(msg || "Loading…")}</p>
  </div>`;
}

function showEmpty(msg, hint) {
  $content.innerHTML = `<div class="state-box">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><line x1="8" y1="15" x2="16" y2="15"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
    <p>${esc(msg)}</p>
    ${hint ? `<p class="hint">${esc(hint)}</p>` : ""}
  </div>`;
}

function showError(msg) {
  $content.innerHTML = `<div class="state-box">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
    <p>${esc(msg)}</p>
  </div>`;
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", init);
