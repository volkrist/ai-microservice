console.log("APP.JS [HRB]", "loaded at", location.href);
document.title = "AI Job Finder";
const API_BASE = localStorage.getItem("API_BASE") || "http://127.0.0.1:8001";
const API_V1 = `${API_BASE}/v1`;
console.log("API_BASE =", API_BASE, "API_V1 =", API_V1);
const api = (path) => `${API_V1}${path}`;

// UI state persistence
const LS_KEY = "ai_job_finder_ui_state_v1";
let uiState = {
  // logical view key: "search" | "details" | "analyze" | "track" | "profile"
  activeView: "search",
  keywords: "",
  freshnessDays: 3,
  analyzeFirstN: 20,
  updatesSince: "",
  selectedVacancyId: null,
  selectedTextHash: null,
  // HTML содержимое блока Details (для красивого восстановления после F5)
  detailsHtml: null,
  trackedTextHashes: [],
  trackedVacancyIds: [],
  lastSearchResults: [],
  viewMode: "learning",
  // Analyze tab persistence
  analyzeText: "",
  analyzeResult: null,
  analyzeVacancyId: null,
  analyzeTextHash: null,
  analyzeLastHash: null,
  analyzeLastAnalyzedVacancyId: null,
  updatesWindow: "24h",
  updatesPinned: [],
  updatesGrouped: true,
  searchWindow: "24h",
  vacancyStates: [],
  detailsHistoryShowAll: false,
  // score gates (UI only)
  gateEnabled: false,
  gateMinScore: 70,
  gateHideInsteadOfDim: true,
  gateApplyTo: "both", // "search" | "updates" | "both"
  hideLowQuality: false,
  // Auto-track settings (persist)
  autoTrackTopEnabled: false,
  autoTrackTopN: 3,
  // Filters (persist)
  alertsFilterType: "",
  searchFlagFilter: "",
};

function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return { ...uiState, ...parsed };
  } catch {
    return null;
  }
}

function saveState() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(uiState));
  } catch {
    // ignore quota errors
  }
}

function patchState(partial) {
  uiState = { ...uiState, ...partial };
  saveState();
}

// Нормализация имени вкладки: приводит к логическому виду без побочных эффектов
function normalizeView(view) {
  const allowed = new Set(["search", "details", "analyze", "track", "alerts", "analytics", "profile"]);
  let v = (view || "").toString();
  if (v.startsWith("tab-")) {
    v = v.slice(4);
  }
  if (!allowed.has(v)) {
    v = "search";
  }
  return v;
}

const trackedState = {};

function initTrackedStateFromUiState() {
  const ids = Array.isArray(uiState.trackedVacancyIds) ? uiState.trackedVacancyIds : [];
  ids.forEach((id) => {
    trackedState[String(id)] = true;
  });
}

/** AI analysis result by vacancy id (from POST /search/{id}/analyze). Used for Details from memory. */
const analysisByVacancyId = {};
let searchResults = [];
let selectedVacancy = null;

function $(id) { return document.getElementById(id); }

function showError(blockId, msg) {
  const el = $(blockId);
  if (!el) return;
  el.textContent = msg || "";
  el.style.display = msg ? "block" : "none";
}

function setButtonLoading(btn, loading) {
  if (!btn) return;
  if (loading) {
    btn.disabled = true;
    btn.textContent = "Loading...";
  } else {
    btn.disabled = false;
    btn.textContent = btn.dataset.label || btn.textContent;
  }
}

function parseKeywords(raw) {
  if (!raw) return [];
  return String(raw).split(",").map(s => s.trim()).filter(Boolean);
}

function formatDate(v) {
  if (!v) return "";
  try {
    const d = new Date(v);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 19).replace("T", " ");
  } catch (_) { }
  return String(v);
}

function renderViewModeToggles() {
  const ids = ["viewModeToggleSearch", "viewModeToggleAnalyze"];
  const cur = (uiState && uiState.viewMode) ? uiState.viewMode : "learning";

  ids.forEach(id => {
    const el = $(id);
    if (!el) return;

    el.innerHTML = `
      <div class="seg">
        <button type="button" class="seg-btn ${cur === "learning" ? "is-on" : ""}" data-mode="learning">Learning</button>
        <button type="button" class="seg-btn ${cur === "filtering" ? "is-on" : ""}" data-mode="filtering">Filtering</button>
      </div>
    `;

    el.querySelectorAll("button[data-mode]").forEach(btn => {
      btn.addEventListener("click", () => setViewMode(btn.getAttribute("data-mode")));
    });
  });
}

function setViewMode(mode) {
  const m = (mode === "filtering") ? "filtering" : "learning";
  patchState({ viewMode: m });
  const searchPanel = $("tab-search");
  if (searchPanel) {
    searchPanel.classList.toggle("mode-filtering", m === "filtering");
    searchPanel.classList.toggle("mode-learning", m !== "filtering");
  }
  renderViewModeToggles();
  renderAnalyzeResult(uiState.analyzeResult);
  if (typeof renderResults === "function" && Array.isArray(searchResults)) {
    renderResults(searchResults);
  }
}

async function apiFetch(url, options = {}) {
  const fullUrl = url.startsWith("http") ? url : api(url);
  const res = await fetch(fullUrl, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  if (!res.ok) {
    const details = typeof data === "string" ? data : JSON.stringify(data, null, 2);
    throw new Error(`${res.status} ${res.statusText}\n${details}`);
  }
  return data;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function fmtStats(diffStats) {
  if (!diffStats) return "";
  const added = diffStats.added ?? diffStats.plus ?? 0;
  const removed = diffStats.removed ?? diffStats.minus ?? 0;
  return `+${added} / -${removed}`;
}

function fmtDelta(n) {
  if (typeof n !== "number") return "";
  return n > 0 ? `+${n}` : `${n}`;
}

function windowToMs(w) {
  if (w === "24h") return 24 * 60 * 60 * 1000;
  if (w === "3d") return 3 * 24 * 60 * 60 * 1000;
  if (w === "7d") return 7 * 24 * 60 * 60 * 1000;
  if (w === "30d") return 30 * 24 * 60 * 60 * 1000;
  return 24 * 60 * 60 * 1000;
}

function parseVacancyWhen(v) {
  const s = v.published_at || v.fetched_at || v.changed_at || v.at || "";
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

function parseWhen(it) {
  const s = it.changed_at || it.at || "";
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

/** Top "what changed": impact.top_personalization or first 1–2 lines of diff_preview */
function getWhatChanged(it) {
  let result = "";
  const top = it.impact?.top_personalization;
  if (top != null && String(top).trim()) result = String(top).trim();
  else {
    const diff = it.diff_preview;
    if (diff && typeof diff === "string") {
      const lines = String(diff).split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 2);
      result = lines.join(" ").trim();
    }
  }
  const s = result.trim();
  return s.length > 140 ? s.slice(0, 140) + "…" : s;
}

function gateAppliesTo(tabName) {
  const a = uiState.gateApplyTo || "both";
  return a === "both" || a === tabName;
}

function getVacancyScore(v) {
  const candidates = [
    v?.analysis?.score,
    v?.analyzeResult?.score,
    v?.last_analysis?.score,
    v?.analysis_result?.score,
    v?.result?.score,
    v?.score,
  ];
  for (const x of candidates) {
    if (typeof x === "number" && Number.isFinite(x)) return x;
  }
  return null;
}

function isBelowGate(v) {
  if (!uiState.gateEnabled) return false;
  const minScore = Number(uiState.gateMinScore ?? 0);
  const score = getVacancyScore(v);
  if (score === null) return false;
  return score < minScore;
}

function isPinnedVacancy(id) {
  const arr = uiState?.updatesPinned || [];
  return arr.includes(Number(id));
}

function togglePinnedVacancy(id) {
  const vid = Number(id);
  uiState.updatesPinned = uiState.updatesPinned || [];
  const i = uiState.updatesPinned.indexOf(vid);
  if (i >= 0) uiState.updatesPinned.splice(i, 1);
  else uiState.updatesPinned.push(vid);
  patchState({ updatesPinned: uiState.updatesPinned });
}

async function apiGetJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.json();
}

async function loadVacancyStates() {
  const res = await fetch(`${API_V1}/vacancies/states`);
  if (!res.ok) throw new Error(`States failed: ${res.status}`);
  const data = await res.json();
  const items = Array.isArray(data.items) ? data.items : (Array.isArray(data) ? data : []);
  patchState({ vacancyStates: items });
  return items;
}

function updateHistoryToggleBtn() {
  const btn = $("detailsHistoryToggleBtn");
  if (!btn) return;
  btn.textContent = uiState.detailsHistoryShowAll ? "Show less" : "Show all";
}

function renderDetailsHistoryList(items) {
  const box = $("detailsHistoryBox");
  if (!box) return;

  const all = items || [];
  const showAll = !!uiState.detailsHistoryShowAll;
  const visible = showAll ? all : all.slice(0, 5);

  if (visible.length === 0) {
    box.innerHTML = `<div class="muted">No history</div>`;
    return;
  }

  const rows = visible.map((it) => {
    const vid = Number(it.version_id);
    const when = it.created_at ? formatDate(it.created_at) : "";
    const changed = it.changed ? "changed" : "base";

    const added = it.diff_stats?.added ?? it.diff_stats?.plus ?? 0;
    const removed = it.diff_stats?.removed ?? it.diff_stats?.minus ?? 0;
    const stats = `+${added} / -${removed}`;

    const ds = it.impact?.delta_score;
    const df = it.impact?.delta_flags;

    const extraText = [
      `#${vid}`,
      when,
      changed,
      stats,
      (typeof ds === "number") ? `score ${ds > 0 ? "+" + ds : ds}` : "",
      (typeof df === "number") ? `flags ${df > 0 ? "+" + df : df}` : "",
    ].filter(Boolean).join(" • ");

    const hasDiff = (it.diff_preview && String(it.diff_preview).trim().length > 0)
      || (it.changed === true);

    return `
      <div class="update-row" style="margin-top:6px;">
        <div class="update-left">
          <span class="update-meta muted">${escapeHtml(extraText)}</span>
        </div>
        <div class="update-right">
          ${hasDiff ? `<button type="button" class="btn btn-small" data-hv="${escapeHtml(String(vid))}">View diff</button>` : ``}
        </div>
      </div>
    `;
  }).join("");

  box.innerHTML = rows;

  box.querySelectorAll("button[data-hv]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const vid = btn.getAttribute("data-hv");
      if (vid) onHistoryViewDiff(Number(vid));
    });
  });
}

async function loadDetailsHistory(vacancyId) {
  const box = $("detailsHistoryBox");
  if (box) box.innerHTML = `<div class="muted">Loading...</div>`;
  try {
    const items = await apiGetJson(`${API_V1}/track/${vacancyId}/history`);
    patchState({ detailsHistoryItems: items });
    renderDetailsHistoryList(items);
  } catch (e) {
    if (box) box.innerHTML = `<div class="muted">History error: ${escapeHtml(String(e.message || e))}</div>`;
  }
}

function showDiffModal(title, text) {
  const b = $("diffModalBackdrop");
  const t = $("diffModalTitle");
  const body = $("diffModalBody");
  if (!b || !t || !body) return;
  t.textContent = title || "Diff";
  body.textContent = text || "";
  b.classList.add("show");
}

function hideDiffModal() {
  $("diffModalBackdrop")?.classList.remove("show");
}

async function copyDiffFromModal() {
  const el = $("diffModalBody");
  const text = el ? (el.textContent || "") : "";
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }
}

async function onHistoryViewDiff(versionId) {
  const v = await apiGetJson(`${API_V1}/track/version/${versionId}`);
  const diff = v.unified_diff || v.diff_unified || v.diff || v.diff_preview || "";
  showDiffModal(`Diff #${versionId}`, diff || "(no diff)");
}

async function getVacancyForDetailsById(id) {
  const idStr = String(id);
  const idNum = Number(id);
  const list =
    (Array.isArray(searchResults) && searchResults.length && searchResults) ||
    uiState.lastSearchResults ||
    [];
  const found = list.find((x) => String(x.id) === idStr);

  // Всегда запрашиваем полные данные с бэкенда (score_reason, red_flags с evidence), иначе в Details неполная информация
  try {
    const data = await apiFetch(`${API_V1}/vacancies/${encodeURIComponent(idNum)}`);
    if (data && typeof data === "object") {
      return { ...(found || {}), ...data };
    }
  } catch (e) {
    console.warn("getVacancyForDetailsById: API failed, using list data", e);
  }

  if (found) return found;
  throw new Error("Vacancy not found in UI state");
}

function formatLocalDateTime(dt) {
  if (!dt) return "";
  const d = new Date(dt);
  if (Number.isNaN(d.getTime())) return String(dt);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function getTrackedForRow(v) {
  const idNum = Number(v && v.id);
  if (!Number.isFinite(idNum)) return false;
  if (Array.isArray(uiState.trackedVacancyIds) && uiState.trackedVacancyIds.includes(idNum)) return true;
  return !!trackedState[String(idNum)];
}

function isTrackedRow(v) {
  const idNum = Number(v.id);
  const trackedById = getTrackedForRow(v);
  const trackedByStateId =
    Array.isArray(uiState.trackedVacancyIds) &&
    uiState.trackedVacancyIds.includes(idNum);
  return !!(trackedById || trackedByStateId);
}

function updateRowTrackedState(tr, tracked) {
  if (!tr) return;
  const badgeCell = tr.querySelector(".tracked-badge-cell");
  const trackWrap = tr.querySelector(".track-wrap-track");
  const untrackWrap = tr.querySelector(".track-wrap-untrack");
  if (badgeCell) badgeCell.innerHTML = tracked ? `<span class="badge badge-tracked">yes</span>` : `<span class="badge badge-off">no</span>`;
  if (trackWrap) trackWrap.classList.toggle("hidden", tracked);
  if (untrackWrap) untrackWrap.classList.toggle("hidden", !tracked);
}

function updateRowTrackedUI(vacancyId, isTracked) {
  const row = document.querySelector(`tr.result-row[data-vacancy-id="${vacancyId}"]`);
  if (!row) return;

  const cell = row.querySelector(".tracked-badge-cell");
  if (cell) {
    cell.innerHTML = isTracked
      ? `<span class="badge badge-tracked">yes</span>`
      : `<span class="badge badge-off">no</span>`;
  }

  const wrapTrack = row.querySelector(".track-wrap-track");
  const wrapUntrack = row.querySelector(".track-wrap-untrack");
  if (wrapTrack) wrapTrack.classList.toggle("hidden", !!isTracked);
  if (wrapUntrack) wrapUntrack.classList.toggle("hidden", !isTracked);
}

function normRedFlagCodes(redFlags) {
  const rf = Array.isArray(redFlags) ? redFlags : [];
  const codes = [];
  for (const f of rf) {
    if (!f) continue;
    if (typeof f === "string") codes.push(f);
    else if (typeof f === "object") {
      if (f.code) codes.push(f.code);
      else if (f.label) codes.push(String(f.label));
    }
  }
  return codes.filter(Boolean);
}

function normQualityFlags(qf) {
  return (Array.isArray(qf) ? qf : []).filter(Boolean);
}

function normAllFlagCodes(item) {
  const red = normRedFlagCodes(item?.red_flags);
  const qual = normQualityFlags(item?.quality_flags);
  return [...red, ...qual];
}

function getQualityDelta(item) {
  const n = Number(item?.quality_delta || 0);
  return Number.isFinite(n) ? n : 0;
}

function isLowQuality(v) {
  const qDelta = getQualityDelta(v);
  const qf = normQualityFlags(v?.quality_flags);
  if (qDelta <= -10) return true;
  if (qf.includes("missing_requirements")) return true;
  if (qf.includes("missing_responsibilities")) return true;
  return false;
}

function renderRedFlagBadges(redFlags) {
  if (!redFlags || !redFlags.length) return "";
  return redFlags.map(f => {
    const label = escapeHtml((f.label || f.code || "").slice(0, 24));
    return `<span class="badge badge-flag" title="${escapeHtml(f.evidence || "")}">${label}</span>`;
  }).join(" ");
}

function buildAnalyzeTextFromVacancy(v) {
  // приоритет: полный текст -> текст -> snippet
  return String(v.full_text || v.text || v.snippet || "").trim();
}

function switchTab(viewKey, options = {}) {
  const persist = options.persist !== false;

  // viewKey can be "details" or "tab-details"
  const tabId = viewKey.startsWith("tab-") ? viewKey : `tab-${viewKey}`;
  const logical = viewKey.startsWith("tab-") ? viewKey.slice(4) : viewKey;

  if (persist) {
    patchState({ activeView: normalizeView(logical) });
  }

  // buttons
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));

  // sections: active + hidden must be consistent
  document.querySelectorAll(".tab-section").forEach(s => {
    s.classList.remove("active");
    s.classList.add("hidden");
  });

  const btn = document.querySelector(`[data-tab="${tabId}"]`);
  const section = $(tabId);

  if (btn) btn.classList.add("active");
  if (section) {
    section.classList.add("active");
    section.classList.remove("hidden");
  }

  if (logical === "analyze") {
    const ta = document.querySelector("#tab-analyze #analyzeInput") || $("analyzeInput");
    if (ta) ta.value = uiState.analyzeText || "";
    try {
      renderAnalyzeResult(uiState.analyzeResult);
    } catch {}
    if (typeof updateAnalyzeButtonState === "function") updateAnalyzeButtonState();
  }

  if (logical === "analytics") {
    try { refreshAnalytics(); } catch {}
  }
}

function pickVacancyTextForAnalyze(v) {
  // Пытаемся найти "настоящий" текст вакансии в разных возможных полях
  const candidates = [
    v && v.text,
    v && v.full_text,
    v && v.raw_text,
    v && v.description,
    v && v.body,
    v && v.content,
  ];
  for (const t of candidates) {
    if (typeof t === "string" && t.trim().length >= 20) return t.trim();
  }

  // Фолбэк: соберём минимальный текст из title+snippet, если полного текста нет
  const title = (v && v.title) ? String(v.title).trim() : "";
  const snippet = (v && v.snippet) ? String(v.snippet).trim() : "";
  const parts = [];
  if (title) parts.push(title);
  if (snippet) parts.push(snippet);
  return parts.join("\n\n").trim();
}

function autosizeTextarea(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 720) + "px"; // лимит чтобы не ломать layout
}

async function fetchVacancyFullText(vacancyId) {
  try {
    const resp = await fetch(`${API_V1}/vacancies/${vacancyId}`);
    if (!resp.ok) return "";

    const data = await resp.json();
    const text =
      data.text ||
      data.description ||
      data.raw_text ||
      data.full_text ||
      data.content ||
      "";

    const t = String(text || "").trim();
    const full = t.length >= 50 ? t : "";
    
    console.log(
      "[fetchVacancyFullText]",
      "len =", full.length,
      full.slice(0, 120)
    );
    
    return full;
  } catch {
    return "";
  }
}

async function goAnalyzeWithVacancy(v) {
  if (!v) return;

  // Источник истины для Analyze — uiState.analyzeText; textarea всегда его отражает
  const initialText = (v.text && v.text.trim()) ? v.text.trim() : (buildAnalyzeTextFromVacancy(v) || "");
  const full = await fetchVacancyFullText(v.id);
  const textToUse = (full && full.length >= 50) ? full : initialText;

  uiState.analyzeVacancyId = v.id;
  uiState.analyzeText = textToUse;
  uiState.analyzeTextHash = null;
  uiState.analyzeResult = null;
  try {
    patchState({ analyzeVacancyId: v.id, analyzeText: textToUse, analyzeTextHash: null, analyzeResult: null });
  } catch {}

  switchTab("tab-analyze");

  requestAnimationFrame(() => {
    const ta = document.querySelector("#tab-analyze #analyzeInput") || $("analyzeInput");
    if (ta) {
      ta.value = uiState.analyzeText || "";
      ta.scrollTop = 0;
    }
    try {
      renderAnalyzeResult(uiState.analyzeResult);
    } catch {}
    if (typeof updateAnalyzeButtonState === "function") updateAnalyzeButtonState();
    setTimeout(() => {
      const ta2 = document.querySelector("#tab-analyze #analyzeInput");
      if (ta2) autosizeTextarea(ta2);
    }, 0);
  });
}

async function markViewedIfPossible(v) {
  try {
    const textHash = (v && v.analysis && v.analysis.text_hash) || v?.text_hash;
    if (!textHash || String(textHash).length < 20) return;

    await fetch(`${API_V1}/vacancies/${encodeURIComponent(textHash)}/state`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ viewed: true }),
    });
    await loadVacancyStates();
  } catch {
    // не ломаем UI, если state недоступен
  }
}

async function openDetailsTab(v, options = {}) {
  const setActive = options.setActive !== false;
  selectedVacancy = v;
  const emptyEl = $("detailEmpty");
  const contentEl = $("detailContent");
  const errEl = $("detailError");
  if (errEl) showError("detailError", "");

  if (!v) {
    // Если в uiState уже есть detailsHtml, показываем его вместо плейсхолдера
    const htmlFromState = uiState && uiState.detailsHtml;
    if (htmlFromState && contentEl) {
      if (emptyEl) emptyEl.classList.add("hidden");
      contentEl.classList.remove("hidden");
      contentEl.innerHTML = htmlFromState;
      // После F5 Tracked в сохранённом HTML мог устареть — подставляем актуальное состояние из uiState/trackedState
      const sid = uiState.selectedVacancyId;
      if (sid != null) {
        const tracked = getTrackedForRow({ id: sid });
        const trackWrap = contentEl.querySelector(".detail-track-row .track-wrap-track");
        const untrackWrap = contentEl.querySelector(".detail-track-row .track-wrap-untrack");
        const badge = contentEl.querySelector(".detail-track-row .badge-tracked, .detail-track-row .badge-off");
        if (trackWrap) trackWrap.classList.toggle("hidden", tracked);
        if (untrackWrap) untrackWrap.classList.toggle("hidden", !tracked);
        if (badge) {
          badge.className = tracked ? "badge badge-tracked" : "badge badge-off";
          badge.textContent = tracked ? "yes" : "no";
        }
      }
    } else {
      // detailsHtml пустой — показываем плейсхолдер
      if (emptyEl) emptyEl.classList.remove("hidden");
      if (contentEl) contentEl.classList.add("hidden");
    }
    return;
  }

  if (emptyEl) emptyEl.classList.add("hidden");
  if (contentEl) contentEl.classList.remove("hidden");

  // Tracked только из trackedState / uiState, не из v.tracked
  const isTracked =
    !!trackedState[String(v.id)] ||
    (Array.isArray(uiState.trackedVacancyIds) && uiState.trackedVacancyIds.includes(Number(v.id)));

  console.log("OPEN_DETAILS", { id: v?.id, isTracked, trackedIds: uiState.trackedVacancyIds });

  const analysis = analysisByVacancyId[v.id];
  const score = analysis ? analysis.score : (v.score != null ? Number(v.score) : "");
  const reason = escapeHtml((analysis ? analysis.reason : v.score_reason) || "");
  const rfForDetail = analysis ? (analysis.red_flags || []) : (v.red_flags || []);
  const qfForDetail = analysis ? (analysis.quality_flags || []) : (v.quality_flags || []);
  const qDeltaForDetail = analysis ? (analysis.quality_delta || 0) : (v.quality_delta || 0);
  const urlHtml = v.url ? `<a href="${escapeHtml(v.url)}" target="_blank" rel="noreferrer">${escapeHtml(v.url)}</a>` : "—";
  const flagsList = rfForDetail.map(f => {
    const code = escapeHtml(f.code || "");
    const label = escapeHtml(f.label || "");
    const ev = escapeHtml((f.evidence || "").slice(0, 300));
    return `<div class="detail-flag"><strong>${label}</strong> (${code}): ${ev}</div>`;
  }).join("");
  const qualityList = qfForDetail.length
    ? `<div class="detail-field"><strong>Quality flags:</strong> ${qfForDetail.map(f => `<span class="badge badge-flag">${escapeHtml(f)}</span>`).join(" ")} ${qDeltaForDetail !== 0 ? `<span class="muted">(Δ ${qDeltaForDetail > 0 ? "+" : ""}${qDeltaForDetail})</span>` : ""}</div>`
    : "";
  const trackedBadge = isTracked ? `<span class="badge badge-tracked">yes</span>` : `<span class="badge badge-off">no</span>`;

  contentEl.innerHTML = `
    <div class="detail-field"><strong>Title:</strong> ${escapeHtml(v.title || "")}</div>
    <div class="detail-field"><strong>Source:</strong> ${escapeHtml(v.source || "")}</div>
    <div class="detail-field"><strong>URL:</strong> ${urlHtml}</div>
    <div class="detail-field"><strong>Score:</strong> ${score !== "" ? score : "—"}</div>
    <div class="detail-field detail-reason"><strong>Score reason:</strong> ${reason}</div>
    <div class="detail-field detail-flags-block">
      <strong>Red flags:</strong>
      ${flagsList ? `<div class="detail-flags">${flagsList}</div>` : "<span class=\"muted\">none</span>"}
    </div>
    ${qualityList}
    <div class="detail-field detail-track-row">
      <strong>Tracked:</strong> ${trackedBadge}
      <span class="track-btn-wrap track-wrap-track${isTracked ? " hidden" : ""}">
        <button type="button" class="trackBtn btn btn-sm btn-green" data-id="${v.id}" data-track="true">Track</button>
      </span>
      <span class="track-btn-wrap track-wrap-untrack${!isTracked ? " hidden" : ""}">
        <button type="button" class="trackBtn btn btn-ghost btn-sm btn-red" data-id="${v.id}" data-track="false">Untrack</button>
      </span>
      <button type="button" id="detailsAnalyzeBtn" class="btn secondary">Analyze this vacancy</button>
    </div>
  `;
  const detailsAnalyzeBtn = $("detailsAnalyzeBtn");
  if (detailsAnalyzeBtn) detailsAnalyzeBtn.onclick = () => goAnalyzeWithVacancy(selectedVacancy);

  // помечаем вакансию как просмотренную через VacancyState, если есть text_hash
  await markViewedIfPossible({ ...v, analysis });

  // сохраняем детали в uiState для восстановления после перезагрузки
  try {
    const textHash = v.text_hash || (analysis && analysis.text_hash) || null;
    const detailsHtml = contentEl.innerHTML || "";
    const nextView = setActive ? "details" : uiState.activeView || "search";
    patchState({
      activeView: normalizeView(nextView),
      selectedVacancyId: v.id,
      selectedTextHash: textHash,
      detailsHtml,
    });
  } catch {
    // не ломаем UI
  }

  uiState.selectedVacancyId = v.id;
  loadDetailsHistory(v.id).catch(() => {});
}

const HARD_FLAGS = new Set(["seniority_mismatch", "suspicious_short_text"]);

const SOFT_FLAGS = new Set(["no_salary_stated"]);

function hasHardFlags(v) {
  const rf = (v.red_flags || []).map((x) => String(x.code || x || "")).filter(Boolean);
  const qf = (v.quality_flags || []).map((x) => String(x || "")).filter(Boolean);
  const allFlags = [...rf, ...qf];
  return allFlags.some((f) => HARD_FLAGS.has(f));
}

function passesFilter(v, minScore) {
  const score = Number(v.score ?? 0);
  return score >= minScore && !hasHardFlags(v);
}

function getRejectReason(v, minScore) {
  const score = Number(v.score ?? 0);
  const rf = (v.red_flags || []).map((x) => String(x.code || x || "")).filter(Boolean);
  const qf = (v.quality_flags || []).map((x) => String(x || "")).filter(Boolean);
  const allFlags = [...rf, ...qf];
  const hardHit = allFlags.find((f) => HARD_FLAGS.has(f));
  if (hardHit) return hardHit;
  if (score < minScore) return `score<${minScore}`;
  return null;
}

function explainDecision(v, minScore) {
  const score = Number(v.score ?? 0);
  const rf = (v.red_flags || []).map((x) => String(x.code || x || "")).filter(Boolean);
  const qf = (v.quality_flags || []).map((x) => String(x || "")).filter(Boolean);
  const allFlags = [...rf, ...qf];
  const hardHit = allFlags.find((f) => HARD_FLAGS.has(f));
  if (hardHit) return `REJECT: hard flag ${hardHit}`;
  if (score < minScore) return `REJECT: score ${score} < ${minScore}`;
  const softList = allFlags.filter((f) => SOFT_FLAGS.has(f));
  const softSuffix = softList.length ? ` (${softList.join(", ")})` : "";
  return `PASS: score ${score} ≥ ${minScore}${softSuffix}`;
}

function renderResults(items) {
  searchResults = items || [];
  const now = Date.now();
  const ms = windowToMs(uiState?.searchWindow || "24h");
  const favById = new Set(
    (uiState?.vacancyStates || []).filter((s) => s.favorite).map((s) => Number(s.vacancy_id))
  );
  const favByHash = new Set(
    (uiState?.vacancyStates || []).filter((s) => s.favorite).map((s) => String(s.text_hash || ""))
  );
  const filtered = (items || []).filter((v) => {
    const id = Number(v.id);
    if (favById.has(id)) return true;
    const th = String(v.text_hash || (v.analysis && v.analysis.text_hash) || "");
    if (th && favByHash.has(th)) return true;
    const t = parseVacancyWhen(v);
    if (!t) return true;
    return (now - t) <= ms;
  });
  let displayList = filtered;
  const tab = "search";
  if (gateAppliesTo(tab)) {
    if (uiState.gateHideInsteadOfDim) {
      displayList = displayList.filter((v) => !isBelowGate(v));
    } else {
      displayList = [...displayList].sort((a, b) => Number(isBelowGate(a)) - Number(isBelowGate(b)));
    }
  }
  if (uiState.hideLowQuality) {
    displayList = displayList.filter(v => !isLowQuality(v));
  }
  
  // Apply flag filter
  const ff = (uiState.searchFlagFilter || "").trim();
  if (ff) {
    displayList = displayList.filter(v => normAllFlagCodes(v).includes(ff));
  }
  
  const mode = uiState.viewMode || "learning";
  const minScore = Number($("minScoreInput")?.value || 60) || 60;
  
  // Auto-track top passed vacancies
  autoTrackTopFromDisplay(displayList, minScore);
  
  const passed = displayList.filter((v) => passesFilter(v, minScore));
  const rejected = displayList.filter((v) => !passesFilter(v, minScore));
  const rows = mode === "filtering" ? passed : displayList.slice();

  const total = displayList.length;
  const passedCount = passed.length;
  const rejectedCount = rejected.length;
  const passRatePct = total ? Math.round((passedCount / total) * 100) : 0;

  const flagCounts = new Map();
  displayList.forEach((v) => {
    for (const code of normAllFlagCodes(v)) {
      flagCounts.set(code, (flagCounts.get(code) || 0) + 1);
    }
  });
  const topFlags = [...flagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([code, n]) => `${code} (${n})`);

  const rejectedReasonCounts = {};
  rejected.forEach((v) => {
    const reason = getRejectReason(v, minScore);
    if (reason) rejectedReasonCounts[reason] = (rejectedReasonCounts[reason] || 0) + 1;
  });
  const rejectedTop2Line = Object.entries(rejectedReasonCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([reason, n]) => `${reason}:${n}`)
    .join(", ");
  const hardFlagsList = Array.from(HARD_FLAGS).join(", ");

  const statsEl = $("searchStatsPanel");
  if (statsEl) {
    if (total === 0) {
      statsEl.style.display = "none";
    } else {
      const passedCls = mode === "filtering" ? " stat-passed" : "";
      const rejectedCls = mode === "filtering" ? " stat-rejected" : "";
      statsEl.innerHTML = `
        <span class="mode-pill-${mode}">${mode === "learning" ? "Learning" : "Filtering"}</span>
        Min score: ${minScore} · Hard flags: ${escapeHtml(hardFlagsList)}
        <br />
        Total: ${total} · <span class="${passedCls}">Passed: ${passedCount}</span> · <span class="${rejectedCls}">Rejected: ${rejectedCount}</span>
        · Pass rate: ${passRatePct}%
        ${topFlags.length ? `<br />Top flags: ${escapeHtml(topFlags.join(", "))}` : ""}
        ${ff ? `<br />Flag filter: <strong>${escapeHtml(ff)}</strong> <button class="btn btn-sm" data-act="search-clear-flag-filter" style="margin-left:6px;">Clear</button>` : ""}
      `;
      statsEl.style.display = "block";
    }
  }

  const tbody = $("resultsTbody");
  const noResults = $("noResults");
  if (!tbody) return;
  tbody.innerHTML = "";
  if (noResults) noResults.style.display = (rows.length ? "none" : "block");

  rows.forEach((v) => {
    const pass = passesFilter(v, minScore);
    const rowClass = mode === "filtering" ? "result-row row-pass" : `result-row ${pass ? "row-pass" : "row-reject"}`;
    const idNum = Number(v.id);
    const trackedById = getTrackedForRow(v);
    const trackedByStateId =
      Array.isArray(uiState.trackedVacancyIds) &&
      uiState.trackedVacancyIds.includes(idNum);
    const tracked = trackedById || trackedByStateId;
    const score = v.score != null ? Number(v.score) : "";
    const rf = (v.red_flags || []).map((x) => ({ code: x.code || x, label: x.label || x.code || x, evidence: x.evidence }));
    const qf = (v.quality_flags || []).map((x) => ({ code: x, label: x }));
    const allFlags = [...rf, ...qf];
    
    // Render flags with separate badges for red_flags, quality_flags, and quality_delta
    const redCodes = normRedFlagCodes(v.red_flags);
    const qCodes = normQualityFlags(v.quality_flags);
    const qDelta = getQualityDelta(v);
    
    const redBadges = redCodes.map(c => `<span class="badge badge-flag">${escapeHtml(c)}</span>`).join(" ");
    const qBadges = qCodes.map(c => `<span class="badge badge-qflag">${escapeHtml(c)}</span>`).join(" ");
    const qDeltaBadge = qDelta !== 0
      ? `<span class="badge badge-qdelta">QΔ ${qDelta > 0 ? "+" : ""}${qDelta}</span>`
      : "";
    
    const flagsCellHtml = `
      <div class="flags-wrap">
        ${redBadges || ""}
        ${qBadges || ""}
        ${qDeltaBadge}
      </div>
    `;
    
    const explain = mode === "learning" ? `<div class="explain-decision">${escapeHtml(explainDecision(v, minScore))}</div>` : "";
    const dim = !uiState.gateHideInsteadOfDim && isBelowGate(v);
    const tr = document.createElement("tr");
    tr.className = rowClass;
    tr.classList.toggle("dimmed", dim);
    tr.setAttribute("data-vacancy-id", String(idNum));
    const urlCell = v.url
      ? `<a href="${escapeHtml(v.url)}" target="_blank" rel="noreferrer">link</a>`
      : "";
    const activeBadge = v.is_active ? `<span class="badge">yes</span>` : `<span class="badge">no</span>`;
    const trackedBadge = tracked ? `<span class="badge badge-tracked">yes</span>` : `<span class="badge badge-off">no</span>`;
    tr.innerHTML = `
      <td>${escapeHtml(v.title || "")}</td>
      <td>${escapeHtml(v.source || "")}</td>
      <td>${urlCell}</td>
      <td>${escapeHtml((v.snippet || "").slice(0, 120))}</td>
      <td>${escapeHtml(formatDate(v.created || v.fetched_at || v.created_at))}</td>
      <td>${activeBadge}</td>
      <td class="tracked-badge-cell">${trackedBadge}</td>
      <td class="score-cell">${score !== "" ? score : "—"}</td>
      <td class="flags-cell">${flagsCellHtml || "—"}${explain}</td>
      <td class="actions-cell">
        <button type="button" class="rowAnalyzeBtn btn btn-sm secondary" data-id="${idNum}" data-label="Analyze">Analyze</button>
        <span class="track-btn-wrap track-wrap-track${tracked ? " hidden" : ""}">
          <button
            type="button"
            class="trackBtn btn btn-sm btn-green"
            data-action="toggle-track"
            data-id="${idNum}"
            data-track="true"
          >Track</button>
        </span>
        <span class="track-btn-wrap track-wrap-untrack${!tracked ? " hidden" : ""}">
          <button
            type="button"
            class="trackBtn btn btn-ghost btn-sm btn-red"
            data-action="toggle-track"
            data-id="${idNum}"
            data-track="false"
          >Untrack</button>
        </span>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Rejected block (Filtering only)
  const rejectedEl = $("rejectedBlock");
  if (rejectedEl) {
    if (mode !== "filtering" || rejectedCount === 0) {
      rejectedEl.style.display = "none";
      rejectedEl.innerHTML = "";
    } else {
      rejectedEl.style.display = "block";
      const showFirst = 5;
      const rejectedPreview = rejected.slice(0, showFirst);
      const rejectedListHtml = rejectedPreview
        .map(
          (v) =>
            `<div class="rejected-item"><strong>${escapeHtml((v.title || "").slice(0, 60))}</strong> — ${escapeHtml(explainDecision(v, minScore))}</div>`
        )
        .join("");
      const summaryLine = `Rejected: ${rejectedCount}${rejectedTop2Line ? ` (${escapeHtml(rejectedTop2Line)})` : ""}.`;
      rejectedEl.innerHTML = `
        <div class="rejected-header">
          <span class="rejected-title">Rejected (${rejectedCount})</span>
          <button type="button" class="btn btn-sm rejected-toggle" data-action="toggle-rejected">Show</button>
        </div>
        <div class="rejected-summary">${summaryLine}</div>
        <div class="rejected-list hidden">
          ${rejectedListHtml}
        </div>
      `;
      const toggleBtn = rejectedEl.querySelector(".rejected-toggle");
      const listDiv = rejectedEl.querySelector(".rejected-list");
      if (toggleBtn && listDiv) {
        toggleBtn.addEventListener("click", () => {
          const isHidden = listDiv.classList.contains("hidden");
          listDiv.classList.toggle("hidden", !isHidden);
          toggleBtn.textContent = isHidden ? "Hide" : "Show";
        });
      }
    }
  }

}

async function analyzeVacancyById(id) {
  // помечаем, для какой вакансии сейчас хотим анализ,
  // и сбрасываем следы прошлого анализа, чтобы не считать это повтором,
  // пока пользователь явно не нажал Analyze для этой вакансии
  uiState.analyzeVacancyId = id;
  uiState.analyzeTextHash = null;
  uiState.analyzeLastAnalyzedVacancyId = null;
  uiState.analyzeResult = null;

  const res = await fetch(api(`/search/${id}/analyze`), { method: "POST" });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(t || `Analyze failed: ${res.status}`);
  }
  const data = await res.json();
  // data = { score, reason, red_flags }

  // найти вакансию в текущем списке
  const job = searchResults.find(j => String(j.id) === String(id));
  if (!job) {
    console.error("Vacancy not found for analyze:", id);
    return data;
  }

  // применить результат анализа к объекту
  job.score = data.score;
  job.score_reason = data.reason;
  job.red_flags = Array.isArray(data.red_flags) ? data.red_flags : [];

  // сохранить также в кэше для Details/Analyze таба
  analysisByVacancyId[id] = {
    score: data.score,
    reason: data.reason,
    red_flags: job.red_flags,
  };

  // запоминаем, для какой вакансии последний успешный анализ
  uiState.analyzeLastAnalyzedVacancyId = id;

  // перерисовать таблицу (обновятся Score и Flags)
  renderResults(searchResults);

  return data;
}

function updateRowScoreAndFlags(tr, analysis) {
  if (!tr || !analysis) return;
  const scoreCell = tr.querySelector(".score-cell");
  const flagsCell = tr.querySelector(".flags-cell");
  if (scoreCell) scoreCell.textContent = analysis.score != null ? analysis.score : "—";
  
  // Render flags with separate badges for red_flags, quality_flags, and quality_delta
  const redCodes = normRedFlagCodes(analysis.red_flags);
  const qCodes = normQualityFlags(analysis.quality_flags);
  const qDelta = getQualityDelta(analysis);
  
  const redBadges = redCodes.map(c => `<span class="badge badge-flag">${escapeHtml(c)}</span>`).join(" ");
  const qBadges = qCodes.map(c => `<span class="badge badge-qflag">${escapeHtml(c)}</span>`).join(" ");
  const qDeltaBadge = qDelta !== 0
    ? `<span class="badge badge-qdelta">QΔ ${qDelta > 0 ? "+" : ""}${qDelta}</span>`
    : "";
  
  const flagsCellHtml = `
    <div class="flags-wrap">
      ${redBadges || ""}
      ${qBadges || ""}
      ${qDeltaBadge}
    </div>
  `;
  
  if (flagsCell) flagsCell.innerHTML = flagsCellHtml || "—";
}

async function onSearch() {
  const searchBtn = $("searchBtn");
  try {
    showError("searchError", "");
    setButtonLoading(searchBtn, true);
    const keywords = parseKeywords($("keywordsInput") && $("keywordsInput").value);
    const freshnessRaw = $("freshnessDaysInput") && $("freshnessDaysInput").value;
    const freshness_days = freshnessRaw ? Number(freshnessRaw) : 3;

    const payload = { keywords };
    if (freshness_days !== null && !Number.isNaN(freshness_days)) {
      payload.freshness_days = freshness_days;
    }
    patchState({
      keywords: $("keywordsInput") && $("keywordsInput").value || "",
      freshnessDays: freshness_days,
    });

    const url = `${API_V1}/search/query`;
    console.log("SEARCH URL =", url);

    const data = await apiFetch(url, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const items = Array.isArray(data) ? data : (data?.items || []);

    patchState({ lastSearchResults: items, activeView: "search" });
    renderResults(items);
  } catch (err) {
    showError("searchError", err.message);
  } finally {
    setButtonLoading(searchBtn, false);
  }
}

function renderUpdates(items) {
  const el = $("updatesList");
  if (!el) return;

  const tab = "updates";
  let list = items || [];
  if (gateAppliesTo(tab)) {
    if (uiState.gateHideInsteadOfDim) {
      list = list.filter((v) => !isBelowGate(v));
    } else {
      list = [...list].sort((a, b) => Number(isBelowGate(a)) - Number(isBelowGate(b)));
    }
  }

  const rows = list.map((it) => {
    const title = (it.title || "").trim();
    const titleHtml = title
      ? `<span class="update-title">${escapeHtml(title)}</span>`
      : `<span class="update-title muted">(no title)</span>`;

    const when = it.changed_at || it.at || "";
    const whenHtml = when
      ? `<span class="update-meta muted">${escapeHtml(formatDate(when))}</span>`
      : "";

    const changed = it.changed ? "changed" : "base";
    const stats = fmtStats(it.diff_stats);
    const imp = it.impact;
    const ds = imp?.delta_score ?? imp?.score_delta;
    const df = imp?.delta_flags ?? (imp?.red_flags
      ? (Array.isArray(imp.red_flags.added) ? imp.red_flags.added.length : 0) -
        (Array.isArray(imp.red_flags.removed) ? imp.red_flags.removed.length : 0)
      : undefined);

    const extraText = [
      changed,
      stats ? stats : "",
      (typeof ds === "number") ? `score ${fmtDelta(ds)}` : "",
      (typeof df === "number") ? `flags ${fmtDelta(df)}` : ""
    ].filter(Boolean).join(" • ");

    const whatChanged = it.changed ? getWhatChanged(it) : "";
    const whatChangedHtml = whatChanged
      ? `<div class="update-what-changed muted">${escapeHtml(whatChanged)}</div>`
      : "";

    const pillHtml = it.changed
      ? `<span class="pill pill-warn">changed</span>`
      : `<span class="pill">base</span>`;

    const vid = String(it.vacancy_id);
    const pinned = isPinnedVacancy(vid);
    const pinText = pinned ? "Pinned" : "Pin";
    const dim = !uiState.gateHideInsteadOfDim && isBelowGate(it);

    return `
      <div class="update-row${dim ? " dimmed" : ""}">
        <div class="update-left">
          <span class="update-id">#${escapeHtml(vid)}</span>
          ${titleHtml}
          ${whenHtml}
          ${extraText ? `<span class="update-meta muted">${escapeHtml(extraText)}</span>` : ""}
          ${whatChangedHtml}
        </div>
        <div class="update-right">
          ${pillHtml}
          <button type="button" class="btn btn-small" data-pin="${escapeHtml(vid)}">${pinText}</button>
          <button type="button" class="btn btn-small" data-open="${escapeHtml(vid)}">Open Details</button>
        </div>
      </div>
    `;
  }).join("");

  const onlyChanged = $("updatesChangedOnly")?.checked;
  el.innerHTML = rows || (
    onlyChanged
      ? `<div class="muted">No changed updates (yet)</div>`
      : `<div class="muted">No updates</div>`
  );

  el.querySelectorAll("button[data-open]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-open");
      if (id) openDetailsById(Number(id));
    });
  });

  el.querySelectorAll("button[data-pin]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-pin");
      if (!id) return;
      togglePinnedVacancy(Number(id));
      await refreshUpdates();
    });
  });
}

function highlightUpdatesWindowButtons() {
  const w = uiState?.updatesWindow || "24h";
  document.querySelectorAll("button[data-upw]").forEach((b) => {
    const isOn = b.getAttribute("data-upw") === w;
    b.classList.toggle("btn-primary", isOn);
  });
}

function alertWhy(a) {
  const t = String(a?.event_type || "");
  if (t === "hard_reject" || t === "hard_reject_on_tracked") return "Жёсткий отказ по гейтам (для тебя не подходит).";
  if (t === "score_cross") return "Скор перешёл порог — стоит проверить.";
  if (t === "new_red_flag") return "Появился новый риск/флаг в тексте вакансии.";
  if (t === "tracking_started") return "Трекинг включён, появилась baseline-версия.";
  if (t === "quality_drop") return "Качество текста ухудшилось — возможен 'мусор'/вода.";
  return "Есть изменения по вакансии.";
}

function alertBadges(a) {
  const parts = [];
  const rf = normRedFlagCodes(a?.analysis_snapshot?.red_flags || a?.red_flags);
  const qf = normQualityFlags(a?.analysis_snapshot?.quality_flags || a?.quality_flags);
  const qd = getQualityDelta(a?.analysis_snapshot || a);

  for (const c of rf.slice(0, 4)) parts.push(`<span class="badge badge-flag">${escapeHtml(c)}</span>`);
  for (const c of qf.slice(0, 4)) parts.push(`<span class="badge badge-qflag">${escapeHtml(c)}</span>`);
  if (qd !== 0) parts.push(`<span class="badge badge-qdelta">QΔ ${qd > 0 ? "+" : ""}${qd}</span>`);

  return parts.join(" ");
}

function groupAlerts(items) {
  const list = Array.isArray(items) ? items : [];
  const m = new Map();

  for (const a of list) {
    const key = `${a?.vacancy_id ?? "none"}:${a?.event_type ?? "alert"}`;
    if (!m.has(key)) m.set(key, []);
    m.get(key).push(a);
  }

  const groups = [];
  for (const [key, arr] of m.entries()) {
    // свежие сверху (по created_at строкой ISO или датой)
    arr.sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")));
    groups.push({ key, items: arr, head: arr[0], count: arr.length });
  }

  // группы тоже сортируем по свежести
  groups.sort((g1, g2) => String(g2.head?.created_at || "").localeCompare(String(g1.head?.created_at || "")));
  return groups;
}

function renderAlertsList(items) {
  const el = $("alertsList");
  if (!el) return;
  
  // Apply filter by event_type
  let list = items || [];
  const t = (uiState.alertsFilterType || "").trim();
  if (t) list = list.filter(a => String(a.event_type || "") === t);
  
  const filterLine = t
    ? `<div class="muted" style="margin-bottom:8px;">Filter: <strong>${escapeHtml(t)}</strong>
         <button class="btn btn-sm" data-act="alerts-clear-filter" style="margin-left:8px;">Clear</button>
       </div>`
    : "";
  
  const groups = groupAlerts(list);
  const rows = groups.map((g) => {
    const a = g.head;
    const more = g.count > 1 ? `<span class="badge badge-off">+${g.count - 1} more</span>` : "";
    const why = alertWhy(a);
    const badges = alertBadges(a);
    const readCls = a.is_read ? "muted" : "";
    
    // Score before/after
    const sBefore = a.score_before != null ? Number(a.score_before) : null;
    const sAfter = a.score_after != null ? Number(a.score_after) : null;

    const scoreLine = (sBefore != null || sAfter != null)
      ? `<div class="muted" style="margin-top:6px;">
          Score: ${sBefore != null ? escapeHtml(String(sBefore)) : "—"} → ${sAfter != null ? escapeHtml(String(sAfter)) : "—"}
        </div>`
      : "";
    
    const title = `<div class="alert-title">
      <div style="display:flex; gap:8px; align-items:center;">
        <span class="badge badge-event">${escapeHtml(a.event_type || "alert")}</span>
        ${more}
      </div>
      <span class="muted">${escapeHtml(a.created_at || "")}</span>
    </div>`;

    const body = `<div class="alert-body">
      <div class="muted">${escapeHtml(why)}</div>
      ${scoreLine}
      ${badges ? `<div class="flags-wrap" style="margin-top:8px;">${badges}</div>` : ""}
      ${a.title ? `<div style="margin-top:8px;"><strong>${escapeHtml(a.title)}</strong></div>` : ""}
      ${a.body ? `<div class="muted" style="margin-top:4px;">${escapeHtml(a.body)}</div>` : ""}
    </div>`;

    const actions = `<div class="alert-actions">
      ${!a.is_read ? `<button class="btn btn-sm" data-act="alert-read" data-id="${escapeHtml(String(a.id))}">Read</button>` : ""}
      ${a.vacancy_id ? `<button class="btn btn-sm" data-act="alert-open" data-vac="${escapeHtml(String(a.vacancy_id))}">Open</button>` : ""}
    </div>`;

    return `
      <div class="alert-card ${readCls}">
        ${title}
        ${body}
        ${actions}
      </div>
    `;
  }).join("");
  el.innerHTML = filterLine + (rows || `<div class="muted">No alerts</div>`);
}

async function loadAlerts() {
  const unreadOnly = $("alertsUnreadOnly")?.checked;
  const params = new URLSearchParams();
  params.set("limit", "50");
  if (unreadOnly) params.set("unread_only", "1");
  const url = `${API_V1}/alerts?${params.toString()}`;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Alerts: ${res.status}`);
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    renderAlertsList(items);
  } catch (e) {
    showError("alertsError", e.message || String(e));
    renderAlertsList([]);
  }
}

async function refreshAlerts() {
  const btn = $("refreshAlertsBtn");
  try {
    showError("alertsError", "");
    setButtonLoading(btn, true);
    await loadAlerts();
  } catch (e) {
    showError("alertsError", e.message || String(e));
  } finally {
    setButtonLoading(btn, false);
  }
}

async function fetchAnalyticsSummary(windowKey) {
  const w = windowKey || "7d";
  const url = `${API_V1}/analytics/summary?window=${encodeURIComponent(w)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`analytics ${res.status}: ${txt || res.statusText}`);
  }
  return await res.json();
}

function fmtPct(x) {
  if (x == null || !Number.isFinite(Number(x))) return "—";
  return `${Math.round(Number(x) * 100)}%`;
}

function fmtNum(x) {
  if (x == null || x === "") return "—";
  const n = Number(x);
  return Number.isFinite(n) ? String(n) : "—";
}

function renderAnalyticsSummary(data) {
  const cardsEl = $("analyticsCards");
  const byTypeEl = $("analyticsAlertsByType");
  const topRedEl = $("analyticsTopRed");
  const topQEl = $("analyticsTopQuality");
  const errEl = $("analyticsError");

  if (errEl) {
    errEl.textContent = "";
    errEl.style.display = "none";
  }

  if (!data) {
    if (cardsEl) cardsEl.innerHTML = "";
    if (byTypeEl) byTypeEl.textContent = "";
    if (topRedEl) topRedEl.textContent = "";
    if (topQEl) topQEl.textContent = "";
    return;
  }

  const alertsTotal = fmtNum(data.alerts_total);
  const changedVersions = fmtNum(data.changed_versions);
  const avgScore = data.avg_score == null ? "—" : String(data.avg_score);
  const hardRejectRate = fmtPct(data.hard_reject_rate);

  if (cardsEl) {
    cardsEl.innerHTML = `
      <div class="card"><div class="muted">Alerts</div><div class="big">${alertsTotal}</div></div>
      <div class="card"><div class="muted">Changed versions</div><div class="big">${changedVersions}</div></div>
      <div class="card"><div class="muted">Avg score</div><div class="big">${escapeHtml(avgScore)}</div></div>
      <div class="card"><div class="muted">Hard reject</div><div class="big">${hardRejectRate}</div></div>
    `;
  }

  const byType = data.alerts_by_type || {};
  const byTypeHtml = Object.entries(byType)
    .sort((a,b) => (b[1]||0) - (a[1]||0))
    .map(([k,v]) => `
      <button class="btn btn-sm secondary"
        data-act="analytics-type"
        data-type="${escapeHtml(k)}"
        style="margin:0 6px 6px 0;">
        ${escapeHtml(k)} <span class="muted">(${v})</span>
      </button>
    `).join("");
  if (byTypeEl) byTypeEl.innerHTML = byTypeHtml || "—";

  function flagsToButtons(arr, kind) {
    const list = Array.isArray(arr) ? arr : [];
    return list.slice(0, 10).map(([k,n]) => `
      <button class="btn btn-sm secondary"
        data-act="analytics-flag"
        data-flag="${escapeHtml(String(k))}"
        data-kind="${escapeHtml(kind)}"
        style="margin:0 6px 6px 0;">
        ${escapeHtml(String(k))} <span class="muted">(${n})</span>
      </button>
    `).join("");
  }

  if (topRedEl) topRedEl.innerHTML = flagsToButtons(data.top_red_flags, "red") || "—";
  if (topQEl) topQEl.innerHTML = flagsToButtons(data.top_quality_flags, "quality") || "—";
}

async function refreshAnalytics() {
  const sel = $("analyticsWindow");
  const errEl = $("analyticsError");
  const w = sel ? sel.value : "7d";
  try {
    const data = await fetchAnalyticsSummary(w);
    renderAnalyticsSummary(data);
  } catch (e) {
    const msg = e?.message ? e.message : String(e);
    if (errEl) {
      errEl.textContent = msg;
      errEl.style.display = "block";
    }
    renderAnalyticsSummary(null);
  }
}

async function openDetailsById(vacancyId) {
  const v = searchResults.find(r => String(r.id) === String(vacancyId));
  if (v) {
    switchTab("details");
    openDetailsTab(v, { setActive: false });
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-section").forEach(s => s.classList.remove("active"));
    const detailsBtn = document.querySelector('[data-tab="tab-details"]');
    const detailsSection = $("tab-details");
    if (detailsBtn) detailsBtn.classList.add("active");
    if (detailsSection) detailsSection.classList.add("active");
    return;
  }
  try {
    const res = await fetch(`${API_V1}/vacancies/${vacancyId}`);
    if (!res.ok) {
      if (res.status === 404) {
        showError("trackError", "Vacancy not found");
      } else {
        showError("trackError", "Failed to load vacancy details");
      }
      return;
    }
    const data = await res.json();
    switchTab("details");
    openDetailsTab(data, { setActive: false });
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-section").forEach(s => s.classList.remove("active"));
    const detailsBtn = document.querySelector('[data-tab="tab-details"]');
    const detailsSection = $("tab-details");
    if (detailsBtn) detailsBtn.classList.add("active");
    if (detailsSection) detailsSection.classList.add("active");
  } catch {
    showError("trackError", "Failed to load vacancy details");
  }
}

async function loadUpdates() {
  const res = await fetch(`${API_V1}/track/updates`);
  if (!res.ok) throw new Error(`Updates failed: ${res.status}`);
  const data = await res.json();
  let items = Array.isArray(data.items) ? data.items : [];

  const onlyChanged = $("updatesChangedOnly")?.checked;
  if (onlyChanged) items = items.filter((x) => !!x.changed);

  const trackOnly = $("updatesTrackedOnly")?.checked;
  if (trackOnly && items.some((x) => x.tracked != null || x.active != null)) {
    items = items.filter((x) => !!x.tracked || !!x.active);
  }

  const now = Date.now();
  const w = uiState?.updatesWindow || "24h";
  const ms = windowToMs(w);

  let filtered = items.filter((it) => {
    const t = parseWhen(it);
    if (!t) return true;
    return (now - t) <= ms;
  });

  const pinnedSet = new Set((uiState?.updatesPinned || []).map(Number));
  const pinnedItems = items.filter((it) => pinnedSet.has(Number(it.vacancy_id)));
  const map = new Map();
  [...pinnedItems, ...filtered].forEach((it) => map.set(Number(it.vacancy_id), it));
  filtered = Array.from(map.values());

  filtered.sort((a, b) => {
    const c = Number(!!b.changed) - Number(!!a.changed);
    if (c !== 0) return c;
    const ta = parseWhen(a);
    const tb = parseWhen(b);
    return tb - ta;
  });

  const grouped = $("updatesGrouped")?.checked ?? uiState.updatesGrouped;
  patchState({ updatesGrouped: grouped });
  if (grouped) {
    const byId = new Map();
    for (const it of filtered) {
      const id = Number(it.vacancy_id);
      if (!byId.has(id)) {
        byId.set(id, it);
        continue;
      }
      const a = parseWhen(byId.get(id));
      const b = parseWhen(it);
      if (b >= a) byId.set(id, it);
    }
    filtered = Array.from(byId.values());
    filtered.sort((a, b) => {
      const c = Number(!!b.changed) - Number(!!a.changed);
      if (c !== 0) return c;
      return parseWhen(b) - parseWhen(a);
    });
  }

  renderUpdates(filtered);
}

async function refreshUpdates() {
  const refreshBtn = $("refreshUpdatesBtn");
  try {
    showError("trackError", "");
    setButtonLoading(refreshBtn, true);
    await loadUpdates();
  } catch (err) {
    showError("trackError", err.message);
  } finally {
    setButtonLoading(refreshBtn, false);
  }
}

async function syncTrackedActive() {
  try {
    const res = await fetch(`${API_V1}/track/active`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const list = await res.json();
    const ids = [];
    const hashes = [];

    Object.keys(trackedState).forEach((k) => delete trackedState[k]);

    (list || []).forEach((item) => {
      if (item?.vacancy_id != null) {
        const idNum = Number(item.vacancy_id);
        trackedState[String(idNum)] = true;
        ids.push(idNum);
      }
      if (item?.text_hash) hashes.push(item.text_hash);
    });

    // Источник истины = backend. После успешного ответа полностью принимаем его (даже пустой список).
    patchState({ trackedVacancyIds: ids, trackedTextHashes: hashes });
    if (searchResults && searchResults.length) renderResults(searchResults);

    // если сейчас открыт Details — перерисовать его, чтобы pill/кнопка обновились
    if (normalizeView(uiState.activeView) === "details" && uiState.selectedVacancyId != null) {
      const idNum = Number(uiState.selectedVacancyId);
      try {
        if (selectedVacancy && Number(selectedVacancy.id) === idNum) {
          openDetailsTab(selectedVacancy, { setActive: true });
        } else {
          const v = await getVacancyForDetailsById(idNum);
          selectedVacancy = v;
          openDetailsTab(v, { setActive: true });
        }
      } catch (err) {
        console.warn("syncTrackedActive -> refresh details failed", err);
      }
    }

    return { ok: true, ids };
  } catch (e) {
    console.error("Failed to sync tracked active", e);
    // При ошибке — fallback на localStorage, не перетираем state
    initTrackedStateFromUiState();
    if (searchResults && searchResults.length) renderResults(searchResults);
    return { ok: false, error: e };
  }
}

async function bulkSetTracked(nextTracked) {
  if (!Array.isArray(searchResults) || searchResults.length === 0) return;

  showError("searchError", "");

  try {
    const ids = searchResults.map((r) => Number(r.id)).filter(Number.isFinite);
    const res = await fetch(`${API_V1}/track/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids, tracked: !!nextTracked }),
    });
    if (!res.ok) throw new Error(await res.text() || `HTTP ${res.status}`);

    await syncTrackedActive();
    if (Array.isArray(searchResults)) renderResults(searchResults);
  } catch (e) {
    console.warn("bulkSetTracked failed", e);
    showError("searchError", e.message || String(e));
  }
}

// Тоггл трекинга по vacancy_id с обновлением state и таблицы
async function toggleTrackById(id, tracked, source = "search") {
  console.log("toggleTrackById()", { id, tracked, source, API_V1 });

  const idNum = Number(id);
  if (!Number.isFinite(idNum)) return;
  const idStr = String(idNum);
  const inDetails = source === "details";

  if (inDetails) showError("detailError", "");
  else showError("searchError", "");

  try {
    const url = `${API_V1}/search/${idNum}/track`;
    console.log("TRACK PUT ->", url, { tracked });

    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracked }),
    });

    const txt = await res.text();
    console.log("TRACK PUT <-", res.status, txt);

    if (!res.ok) throw new Error(txt || `HTTP ${res.status}`);

    trackedState[idStr] = tracked;

    // обновляем trackedTextHashes / trackedVacancyIds в uiState
    try {
      const vacancy =
        searchResults.find(r => String(r.id) === idStr) ||
        (selectedVacancy && String(selectedVacancy.id) === idStr ? selectedVacancy : null);
      let textHash = null;
      if (vacancy) {
        const a = analysisByVacancyId[vacancy.id];
        textHash = vacancy.text_hash || (a && a.text_hash) || null;
      }
      const hashArr = Array.isArray(uiState.trackedTextHashes)
        ? uiState.trackedTextHashes.slice()
        : [];
      if (textHash) {
        const idx = hashArr.indexOf(textHash);
        if (tracked && idx === -1) hashArr.push(textHash);
        if (!tracked && idx !== -1) hashArr.splice(idx, 1);
      }
      const idArr = (Array.isArray(uiState.trackedVacancyIds) ? uiState.trackedVacancyIds : [])
        .map((id) => Number(id))
        .filter(Number.isFinite);
      const idIdx = idArr.indexOf(idNum);
      if (tracked && idIdx === -1) idArr.push(idNum);
      if (!tracked && idIdx !== -1) idArr.splice(idIdx, 1);

      patchState({ trackedTextHashes: hashArr, trackedVacancyIds: idArr });
    } catch {
      // не роняем UI, если не удалось обновить tracked state
    }

    // если пользователь сейчас на вкладке Search — жёстко фиксируем activeView="search"
    if (uiState.activeView === "search") {
      patchState({ activeView: "search" });
    }

    updateRowTrackedUI(idNum, tracked);

    if (tracked) {
      uiState.updatesSince = "";
      saveState?.();
      if (uiState.activeView === "track" && typeof refreshUpdates === "function") {
        try {
          await refreshUpdates();
        } catch (e) {
          console.warn("Track -> refreshUpdates failed", e);
        }
      }
    } else {
      if (uiState.activeView === "alerts") refreshAlerts().catch(() => {});
      if (uiState.activeView === "analytics") refreshAnalytics().catch(() => {});
    }

    if (inDetails) {
      try {
        const v = await getVacancyForDetailsById(idNum);
        selectedVacancy = v;
        uiState.selectedVacancyId = v.id;
        openDetailsTab(v, { setActive: true });
      } catch (e) {
        console.warn("Toggle -> cannot reload details", e);
      }
    }
  } catch (err) {
    if (inDetails) showError("detailError", err.message || String(err));
    else showError("searchError", err.message || String(err));
    console.error("toggleTrackById FAILED", err);
  }
}

async function autoTrackTopFromDisplay(displayList, minScore) {
  if (!uiState.autoTrackTopEnabled) return;

  const N = Math.max(1, Number(uiState.autoTrackTopN || 3));
  const candidates = (displayList || [])
    .filter(v => passesFilter(v, minScore))          // уже твоя логика "Passed"
    .filter(v => !isTrackedRow(v))
    .sort((a,b) => Number(b.score || 0) - Number(a.score || 0))
    .slice(0, N);

  for (const v of candidates) {
    try {
      // Используем функцию toggleTrackById
      await toggleTrackById(Number(v.id), true, "search");
    } catch (e) {
      console.warn("autoTrack failed", v?.id, e);
    }
  }

  // обновить tracked ids и перерисовать (как ты обычно делаешь после toggle)
  // toggleTrackById уже обновляет состояние, но можно перерисовать таблицу
  if (typeof renderResults === "function" && Array.isArray(searchResults)) {
    renderResults(searchResults);
  }
}

function initTabs() {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-tab");
      switchTab(tabId);
      if (tabId === "tab-profile") onLoadProfile();
      if (tabId === "tab-details") openDetailsTab(selectedVacancy || null, { setActive: false });
      if (tabId === "tab-alerts") refreshAlerts().catch(() => {});
    });
  });
}

// Analyze
let analyzeHashSeq = 0;

async function sha256Hex(s) {
  const data = new TextEncoder().encode(s);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function updateAnalyzeButtonState() {
  const btn = $("analyzeBtn");
  const ta = $("analyzeInput");
  if (!btn || !ta) return;

  const text = (ta.value || "").trim();
  btn.disabled = (text.length === 0) || !!uiState.analyzeInFlight;
}

function analyzeReset() {
  const errEl = $("analyzeError");
  const emptyEl = $("analyzeEmpty");
  const resultEl = $("analyzeResult");
  if (errEl) {
    errEl.classList.add("hidden");
    errEl.textContent = "";
  }
  if (emptyEl) emptyEl.classList.remove("hidden");
  if (resultEl) {
    resultEl.classList.add("hidden");
    resultEl.innerHTML = "";
  }
}

function parseReasonTags(reasonText) {
  const s = String(reasonText || "");
  const out = { cache: null, hard: [], warn: [], textChanged: null };

  // cache: hit/miss
  const mCache = s.match(/\bcache\s*:\s*(hit|miss)\b/i);
  if (mCache) out.cache = mCache[1].toLowerCase();

  // HARD: ...
  const mHard = s.match(/\bHARD\s*:\s*([^\n\r]+)/i);
  if (mHard && mHard[1]) {
    out.hard = mHard[1].split(/[;,|]/).map(x => x.trim()).filter(Boolean);
  }

  // WARN: ...
  const mWarn = s.match(/\bWARN\s*:\s*([^\n\r]+)/i);
  if (mWarn && mWarn[1]) {
    out.warn = mWarn[1].split(/[;,|]/).map(x => x.trim()).filter(Boolean);
  }

  // Text changed: yes/no (если где-то есть в тексте)
  const mChanged = s.match(/\btext\s*changed\s*:\s*(yes|no)\b/i);
  if (mChanged) out.textChanged = mChanged[1].toLowerCase();

  return out;
}

function buildAnalyzeTopChips(r, reasonText) {
  const chips = [];

  // 1) Cache
  const cacheHit = (r && (r.cache_hit === true || r.cache === "hit" || r.cache === true));
  chips.push(`<span class="badge">${cacheHit ? "Cache: hit" : "Cache: miss"}</span>`);

  // 2) Text changed
  const textChanged = (r && (r.text_changed === true || r.changed === true));
  chips.push(`<span class="badge">Text changed: ${textChanged ? "yes" : "no"}</span>`);

  // 3) HARD/WARN из полей (если есть)
  const hardList = []
    .concat(Array.isArray(r?.hard) ? r.hard : [])
    .concat(Array.isArray(r?.hard_reject) ? r.hard_reject : [])
    .map(x => String(x?.label ?? x).trim())
    .filter(Boolean);

  const warnList = []
    .concat(Array.isArray(r?.warn) ? r.warn : [])
    .map(x => String(x?.label ?? x).trim())
    .filter(Boolean);

  // 4) HARD/WARN fallback: по reasonText (если ты туда раньше писал маркеры)
  // поддержит варианты: "HARD: seniority", "WARN: english B2+"
  const rt = String(reasonText || "");
  const hardFromReason = (rt.match(/HARD:\s*([^\n\r]+)/gi) || [])
    .map(s => s.replace(/^HARD:\s*/i, "").trim())
    .filter(Boolean);
  const warnFromReason = (rt.match(/WARN:\s*([^\n\r]+)/gi) || [])
    .map(s => s.replace(/^WARN:\s*/i, "").trim())
    .filter(Boolean);

  const hardAll = [...new Set([...hardList, ...hardFromReason])];
  const warnAll = [...new Set([...warnList, ...warnFromReason])];

  // 5) HARD/WARN fallback: по red_flags code + quality_flags (минимально полезный маппинг)
  const rf = Array.isArray(r?.red_flags) ? r.red_flags : [];
  const qf = Array.isArray(r?.quality_flags) ? r.quality_flags : [];
  const rfCodes = rf.map(f => String(f?.code ?? f?.label ?? f ?? "")).filter(Boolean);
  const qfCodes = qf.map(f => String(f ?? "")).filter(Boolean);
  const codes = [...rfCodes, ...qfCodes];

  function pushHard(label) {
    if (!hardAll.includes(label)) hardAll.push(label);
  }
  function pushWarn(label) {
    if (!warnAll.includes(label)) warnAll.push(label);
  }

  if (codes.includes("senior_only") || codes.includes("seniority_mismatch")) pushHard("seniority");
  if (codes.includes("experience_3y_plus") || codes.includes("years_3_plus")) pushHard("3+ years");
  if (codes.includes("english_b2_plus") || codes.includes("english_required_b2")) pushWarn("english B2+");

  hardAll.forEach(x => chips.push(`<span class="badge badge-bad">HARD: ${escapeHtml(x)}</span>`));
  warnAll.forEach(x => chips.push(`<span class="badge badge-warn">WARN: ${escapeHtml(x)}</span>`));

  // 6) FIT count (если ты хочешь "сколько подходит")
  // Логика простая: подходит = нет HARD и score >= 70
  const scoreNum = Number(r?.score);
  const fit = (hardAll.length === 0) && Number.isFinite(scoreNum) && scoreNum >= 70;
  chips.push(`<span class="badge ${fit ? "badge-ok" : ""}">FIT: ${fit ? "yes" : "no"}</span>`);

  return `<div class="analyze-status-chips">${chips.join("")}</div>`;
}

function detectSignals(text) {
  const t = String(text || "").toLowerCase();

  const hard = [];
  const warn = [];

  // HARD: senior/lead + опыт 3+ years
  if (/\b(senior|lead|principal|staff|tech lead|team lead|engineering manager|head of)\b/.test(t)) {
    hard.push("seniority");
  }

  // 3+ years / 4+ / 5+ (и варианты)
  if (/\b(3\+|4\+|5\+)\s*(years|yrs)\b/.test(t) || /\b(at least|minimum|over)\s*(3|4|5)\s*(years|yrs)\b/.test(t)) {
    hard.push("3+ years");
  }

  // WARN: English B2/C1/Fluent/Advanced
  if (/\b(english)\s*(b2|c1)\b/.test(t) || /\b(fluent|advanced)\s+english\b/.test(t)) {
    warn.push("english b2+");
  }

  return { hard, warn };
}

function computeFit(score, hardList) {
  // "подходит" = нет HARD и score >= 70 (можешь поменять порог)
  const s = Number(score);
  return hardList.length === 0 && Number.isFinite(s) && s >= 70;
}

function renderAnalyzeResult(r) {
  const emptyEl = $("analyzeEmpty");
  const resultEl = $("analyzeResult");
  if (!r) {
    if (emptyEl) emptyEl.classList.remove("hidden");
    if (resultEl) resultEl.classList.add("hidden");
    return;
  }

  if (emptyEl) emptyEl.classList.add("hidden");
  if (resultEl) resultEl.classList.remove("hidden");

  const rf = Array.isArray(r.red_flags) ? r.red_flags : [];
  const qf = Array.isArray(r.quality_flags) ? r.quality_flags : [];
  const qDelta = Number(r.quality_delta || 0);
  const hasShortText = rf.some(f => (f && (f.code || f.label || "")) === "suspicious_short_text") ||
                       qf.includes("suspicious_short_text");

  const shortTextHint = hasShortText
    ? '<div class="analyze-short-hint">Вставь полный текст вакансии (описание + требования)</div>'
    : "";

  const flagsHtml = rf.length
    ? `<ul class="analyze-bullets">
        ${rf.map(f => {
      const label = (f && f.label) || (typeof f === "string" ? f : "");
      const code = (f && f.code) || "";
      const ev = (f && f.evidence) || "";
      return `<li>
            <div><strong>${escapeHtml(label)}</strong>${code ? ` <span class="muted">(${escapeHtml(code)})</span>` : ""}</div>
            ${ev ? `<div class="muted">${escapeHtml(ev)}</div>` : ""}
          </li>`;
    }).join("")}
      </ul>`
    : `<div class="muted">No red flags</div>`;

  const qualityHtml = qf.length
    ? `<div class="analyze-quality-section" style="margin-top:12px;">
        <div class="detail-field"><strong>Quality</strong> ${qDelta !== 0 ? `<span class="muted">(Δ ${qDelta > 0 ? "+" : ""}${qDelta})</span>` : ""}</div>
        <div>${qf.map(f => `<span class="badge badge-flag">${escapeHtml(f)}</span>`).join(" ")}</div>
      </div>`
    : "";

  const reasonText = String(r.reason || "");
  const topChipsHtml = buildAnalyzeTopChips(r, reasonText);

  const mode = (uiState && uiState.viewMode) ? uiState.viewMode : "learning";

  // берем текст для правил (лучше: то, что в textarea)
  const srcText =
    (uiState && uiState.analyzeText) ||
    (($("analyzeInput") && $("analyzeInput").value) ? $("analyzeInput").value : "") ||
    reasonText;

  const sig = detectSignals(srcText);
  const fitYes = computeFit(r.score, sig.hard);

  // Эти бейджи показываем ТОЛЬКО в filtering
  const filteringBadgesHtml = (mode === "filtering")
    ? `
      ${sig.hard.map(x => `<span class="badge badge-bad">HARD: ${escapeHtml(x)}</span>`).join("")}
      ${sig.warn.map(x => `<span class="badge badge-warn">WARN: ${escapeHtml(x)}</span>`).join("")}
      <span class="badge ${fitYes ? "badge-ok" : "badge-warn"}">FIT: ${fitYes ? "yes" : "no"}</span>
    `
    : "";

  // --- Personalization chips (как у тебя было)
  let personalizationItems = [];
  const m = reasonText.match(/personalization\s*:\s*([^\n\r]+)/i);
  if (m && m[1]) {
    const raw = m[1]
      .split(/[;,|]/)
      .map(s => s.trim())
      .filter(Boolean);

    personalizationItems = raw.map(part => {
      let mm = part.match(/^([a-zA-Z_]+)\s*([+-]?\d+)$/);
      if (!mm) mm = part.match(/^([a-zA-Z_]+)\s*([+-]?\d+)\b/);
      if (!mm) mm = part.match(/^([a-zA-Z_]+)([+-]?\d+)$/);
      if (mm) return { key: mm[1], val: mm[2] };
      const mm2 = part.match(/^([a-zA-Z_]+)\s+(.+)$/);
      if (mm2) return { key: mm2[1], val: mm2[2] };
      return { key: part, val: "" };
    });
  }

  // --- Delta viz (base -> deltas -> final) ---
  function clamp01to100(x) {
    const n = Number(x);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n));
  }

  // нормализуем deltas из personalizationItems
  const deltas = (personalizationItems || []).map(it => {
    const key = String(it.key || "").trim();
    const vRaw = String(it.val ?? "").trim();
    const n = Number(vRaw);
    return {
      key,
      raw: vRaw,
      n: Number.isFinite(n) ? n : 0,
      isNum: Number.isFinite(n),
    };
  });

  const totalDelta = deltas.reduce((acc, d) => acc + (d.isNum ? d.n : 0), 0);
  const finalScore = Number(r.score);
  const baseScore = clamp01to100((Number.isFinite(finalScore) ? finalScore : 0) - totalDelta);

  // сортировка факторов по влиянию (|delta|), показываем только != 0
  const factorsSorted = deltas
    .filter(d => d.isNum && d.n !== 0)
    .sort((a, b) => Math.abs(b.n) - Math.abs(a.n));

  // визуальная шкала: base -> final (проценты)
  const basePct = clamp01to100(baseScore);
  const finalPct = clamp01to100(Number.isFinite(finalScore) ? finalScore : 0);

  const deltaSummaryLine = factorsSorted.length
    ? factorsSorted.map(d => `${d.key} ${d.n > 0 ? "+" : ""}${d.n}`).join(", ")
    : "no delta";

  const deltaBarHtml = `
    <div class="analyze-section delta-box">
      <div class="delta-head">
        <strong>Delta</strong>
        <span class="muted">
          pre ${Math.round(baseScore)}
          ${totalDelta >= 0 ? "+" : "−"} pers ${Math.abs(Math.round(totalDelta))}
          = final ${escapeHtml(String(r.score ?? ""))}
        </span>
      </div>

      <div class="delta-bar" title="${escapeHtml(deltaSummaryLine)}">
        <div class="delta-track"></div>
        <div class="delta-marker delta-base" style="left:${basePct}%"></div>
        <div class="delta-marker delta-final" style="left:${finalPct}%"></div>
      </div>

      <div class="delta-legend muted">
        <span>base</span>
        <span>final</span>
      </div>

      ${factorsSorted.length ? `
        <div class="delta-factors">
          ${factorsSorted.map(d => `
            <div class="delta-row">
              <span class="delta-k">${escapeHtml(d.key)}</span>
              <span class="delta-v ${d.n > 0 ? "chip-pos" : (d.n < 0 ? "chip-neg" : "chip-zero")}">${escapeHtml((d.n > 0 ? "+" : "") + String(d.n))}</span>
            </div>
          `).join("")}
        </div>
      ` : `<div class="muted" style="margin-top:6px;">No personalization delta</div>`}
    </div>
  `;

  const seniorNote = personalizationItems.length
    ? `<div class="muted" style="margin-top:4px;">Note: chips show personalization delta, not keyword matches.</div>`
    : "";

  const personalizationHtml = personalizationItems.length
    ? `<div class="analyze-section">
         <div><strong>Personalization</strong></div>
         <div class="analyze-chips">
           ${personalizationItems.map(it => {
      const k = escapeHtml(it.key);
      const vRaw = String(it.val ?? "");
      const v = escapeHtml(vRaw);
      const n = Number(vRaw);
      const icon = Number.isFinite(n) ? (n > 0 ? "✔" : (n < 0 ? "✖" : "●")) : "●";
      const iconCls = Number.isFinite(n) ? (n > 0 ? "chip-pos" : (n < 0 ? "chip-neg" : "chip-zero")) : "chip-zero";
      return `<span class="chip ${iconCls}">
               <span class="chip-icon" aria-hidden="true">${icon}</span>
               <span class="chip-key">${k}</span>
               ${vRaw !== "" ? `<span class="chip-val"><strong>${v}</strong></span>` : ""}
             </span>`;
    }).join("")}
         </div>
         ${seniorNote}
       </div>`
    : "";

  const scoreNum = Number(r.score);
  const cls = scoreNum >= 70 ? "score-high" : (scoreNum >= 40 ? "score-mid" : "score-low");
  const scoreLabel = scoreNum >= 70 ? "GOOD" : (scoreNum >= 40 ? "MAYBE" : "BAD");

  const textHash = String(r.text_hash || "");
  const flagsCount = flags.length;

  // confidence hint
  let confidenceHint = "";
  if (hasShortText) {
    confidenceHint = `<div class="hint-warn">Short description — confidence reduced</div>`;
  } else if (scoreNum >= 70 && flagsCount === 0) {
    confidenceHint = `<div class="hint-ok">High confidence match</div>`;
  }

  function humanKey(k) {
    const key = String(k || "").toLowerCase();
    if (key === "role") return "role";
    if (key === "skills") return "skills";
    if (key === "senior" || key === "seniority" || key === "level") return "seniority";
    return key || "factor";
  }
  function signOf(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return "";
    return x > 0 ? "+" : (x < 0 ? "-" : "0");
  }

  let whyLine = "";
  if (hasShortText) {
    whyLine = "Short text — result may be incomplete";
  } else if (Array.isArray(personalizationItems) && personalizationItems.length) {
    const parts = personalizationItems.slice(0, 3).map(it => {
      const s = signOf(it.val);
      const key = humanKey(it.key);
      if (s === "+") return `matched ${key}`;
      if (s === "-") return `mismatch ${key}`;
      if (s === "0") return `neutral ${key}`;
      return key;
    });
    if (scoreNum >= 70 && (Array.isArray(flags) ? flags.length : 0) === 0) {
      whyLine = parts.join(", ");
    } else {
      whyLine = parts.join(", ");
    }
  } else {
    if (scoreNum >= 70) whyLine = "Looks relevant based on description";
    else if (scoreNum >= 40) whyLine = "Partially relevant, needs review";
    else whyLine = "Low match to profile";
  }

  // -------- Readability: Summary + Sections --------

  // 1) Summary: score + why (1 строка) + top chips
  // Добавляем filtering badges внутрь существующего контейнера из topChipsHtml
  let chipsHtml = topChipsHtml || "";
  if (mode === "filtering" && filteringBadgesHtml && chipsHtml.includes("analyze-status-chips")) {
    // Заменяем закрывающий тег на filtering badges + закрывающий тег
    chipsHtml = chipsHtml.replace("</div>", `${filteringBadgesHtml}</div>`);
  } else if (mode === "filtering" && filteringBadgesHtml) {
    // Если контейнера нет, создаем новый
    chipsHtml = `<div class="analyze-status-chips">${filteringBadgesHtml}</div>`;
  }

  const summaryHtml = `
    <div class="analyze-summary">
      <div class="analyze-summary-left">
        <div class="analyze-score-line">
          <span class="score-badge ${cls}">${escapeHtml(String(r.score ?? ""))}</span>
          <span class="score-tag ${cls}">${escapeHtml(scoreLabel)}</span>
        </div>
        ${whyLine ? `<div class="score-why muted">${escapeHtml(whyLine)}</div>` : ""}
        ${chipsHtml}
      </div>
      <div class="analyze-summary-right">
        <span class="muted">flags: <strong>${flagsCount}</strong></span>
        ${textHash ? `<div class="muted analyze-hash">hash: ${escapeHtml(textHash.slice(0, 10))}…</div>` : ""}
      </div>
    </div>
  `;

  // 2) Sections: Fit summary (первые 2–4 строки reason) + Concerns (red_flags) + Full Reason + Debug
  const reasonLines = reasonText
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);

  const fitLines = reasonLines.slice(0, 4);
  const fitHtml = fitLines.length
    ? `<ul class="analyze-bullets">${fitLines.map(s => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
    : `<div class="muted">No reason provided</div>`;

  const debugText = r.debug ? String(r.debug) : "";
  const hasDebug = Boolean(debugText);

  const sectionsHtml = `
    <div class="analyze-sections">
      <div class="analyze-section">
        <div class="detail-field"><strong>Fit summary</strong></div>
        ${fitHtml}
      </div>

      <div class="analyze-section">
        <div class="detail-field"><strong>Concerns / risks</strong></div>
        ${flagsHtml}
      </div>
      ${qualityHtml}
      
      <div class="analyze-section">
        <div class="detail-field"><strong>Reason (full)</strong></div>
        <pre class="detail-reason">${escapeHtml(reasonText)}</pre>
      </div>
      
      ${hasDebug ? `
      <div class="analyze-section">
        <div class="detail-field"><strong>Debug</strong></div>
        <pre class="detail-debug">${escapeHtml(debugText)}</pre>
      </div>
      ` : ""}
    </div>
  `;

  // 3) Details: кнопка toggle для дополнительных деталей (если нужно)
  const detailsOpen = true;  // Всегда показывать детали
  const detailsHtml = `
    <div class="analyze-section">
      <button class="btn btn-small" id="toggleAnalyzeDetails" type="button" style="display:none;">${detailsOpen ? "Hide details" : "Show details"}</button>
      <div id="analyzeDetailsBody" style="display:none;"></div>
    </div>
  `;

  if (resultEl) {
    resultEl.innerHTML = `
      <div class="analyze-card">
        ${shortTextHint}
        ${summaryHtml}
        ${confidenceHint}
        ${deltaBarHtml}
        ${personalizationHtml}
        ${sectionsHtml}
        ${detailsHtml}
      </div>
    `;

    const btn = $("toggleAnalyzeDetails");
    const body = $("analyzeDetailsBody");
    if (btn && body) {
      btn.addEventListener("click", () => {
        const isHidden = body.classList.contains("hidden");
        if (isHidden) {
          body.classList.remove("hidden");
          btn.textContent = "Hide details";
        } else {
          body.classList.add("hidden");
          btn.textContent = "Show details";
        }
      });
    }

    resultEl.classList.remove("hidden");
  }
}

function stripInjectedAnalysis(text) {
  return String(text || "")
    .replace(/^\s*Score\s*:\s*.*$/gim, "")
    .replace(/^\s*Score\s+reason\s*:\s*.*$/gim, "")
    .replace(/^\s*Red\s+flags?\s*:\s*.*$/gim, "")
    .replace(/^\s*personalization\s*:\s*.*$/gim, "")
    .trim();
}

function getCleanAnalyzeText() {
  const ta = $("analyzeInput");
  const raw = ta ? (ta.value || "") : "";
  return stripInjectedAnalysis(raw);
}

async function analyzeViaApi(text) {
  const res = await fetch(`${API_V1}/analyze/text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });

  if (!res.ok) throw new Error(`Analyze API error: ${res.status}`);

  const data = await res.json();
  console.log("Analyze API response:", data);
  return data;
}

function initAnalyze() {
  const btn = $("analyzeBtn");
  const clearBtn = $("analyzeClearBtn");
  const input = $("analyzeInput");
  if (!btn || !clearBtn || !input) return;

  // ОБЯЗАТЕЛЬНЫЙ ФИКС №1: любое изменение текста → результат анализа сбрасывается
  const ta = $("analyzeInput");
  if (ta && !ta._resetBound) {
    ta.addEventListener("input", () => {
      uiState.analyzeResult = null;
      uiState.analyzeTextHash = null;
      uiState.analyzeLastHash = null;
      uiState.analyzeInFlight = false;
      saveState();
      renderAnalyzeResult(null);
      updateAnalyzeButtonState();
    });
    ta._resetBound = true;
  }

  updateAnalyzeButtonState();

  btn.addEventListener("click", async () => {
    $("analyzeError").classList.add("hidden");
    $("analyzeError").textContent = "";

    const raw = ta ? ta.value : "";
    const text = raw.trim();
    if (!text) {
      $("analyzeError").textContent = "Paste vacancy text first.";
      $("analyzeError").classList.remove("hidden");
      return;
    }

    const oldText = btn.textContent;
    btn.textContent = "Analyzing...";
    uiState.analyzeInFlight = true;
    updateAnalyzeButtonState();

    try {
      const r = await analyzeViaApi(text);
      // после анализа не трогаем textarea — только state и рендер
      uiState.analyzeResult = r;
      uiState.analyzeTextHash = (r.text_only_hash ?? r.text_hash) ?? null;
      uiState.analyzeLastHash = (r.text_only_hash ?? r.text_hash) ?? null;
      saveState();
      renderAnalyzeResult(r);

      patchState({
        activeView: "analyze",
        analyzeText: text,
        analyzeVacancyId: selectedVacancy?.id ?? null,
      });
    } catch (e) {
      const msg = (e && e.message) ? e.message : String(e);
      $("analyzeError").textContent = `Backend is offline: ${msg}`;
      $("analyzeError").classList.remove("hidden");
      analyzeReset();
    } finally {
      btn.textContent = oldText;
      uiState.analyzeInFlight = false;
      updateAnalyzeButtonState();
    }
  });

  clearBtn.addEventListener("click", () => {
    input.value = "";
    $("analyzeError").classList.add("hidden");
    $("analyzeError").textContent = "";
    // 1 точка фикса: сброс — всегда state → save → render
    uiState.analyzeResult = null;
    uiState.analyzeTextHash = null;
    uiState.analyzeLastHash = null;
    saveState();
    renderAnalyzeResult(null);
    updateAnalyzeButtonState();
    patchState({
      analyzeText: "",
      analyzeVacancyId: null,
    });
  });

  const cleanBtn = $("analyzeCleanBtn");
  if (cleanBtn) {
    cleanBtn.addEventListener("click", () => {
      const ta = document.querySelector("#tab-analyze #analyzeInput");
      if (!ta) return;

      const cleaned = getCleanAnalyzeText();
      if (ta.value !== cleaned) ta.value = cleaned;

      uiState.analyzeText = cleaned;
      uiState.analyzeResult = null;
      uiState.analyzeLastHash = null;
      saveState?.();

      renderAnalyzeResult(null);
      updateAnalyzeButtonState();
    });
  }

  const copyBtn = $("analyzeCopyBtn");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const cleaned = getCleanAnalyzeText();
      if (!cleaned.trim()) return;

      try {
        await navigator.clipboard.writeText(cleaned);
      } catch {
        const ta = $("analyzeInput");
        if (ta) {
          ta.focus();
          ta.select();
          document.execCommand("copy");
        }
      }
    });
  }

  const backBtn = $("analyzeBackBtn");
  if (backBtn) backBtn.addEventListener("click", () => switchTab("details"));
}

// Profile
function onLoadProfile() {
  showError("profileError", "");
  const info = $("profInfo");
  if (info) info.textContent = "Loading...";
  apiFetch(api("/profile"))
    .then(p => {
      if ($("skills")) $("skills").value = Array.isArray(p.skills) ? p.skills.join(", ") : (p.skills || "");
      if ($("level")) $("level").value = p.level || "junior";
      if ($("format")) $("format").value = p.work_format || "any";
      if ($("defkw")) $("defkw").value = Array.isArray(p.keywords_default) ? p.keywords_default.join(", ") : (p.keywords_default || "");
      if (info) info.textContent = "Loaded";
    })
    .catch(err => {
      showError("profileError", err.message);
      if (info) info.textContent = "";
    });
}
function onSaveProfile() {
  showError("profileError", "");
  const info = $("profInfo");
  if (info) info.textContent = "Saving...";
  const body = {
    skills: ($("skills") && $("skills").value || "").split(",").map(s => s.trim()).filter(Boolean),
    level: ($("level") && $("level").value || "junior"),
    work_format: ($("format") && $("format").value || "any"),
    keywords_default: ($("defkw") && $("defkw").value || "").split(",").map(s => s.trim()).filter(Boolean),
  };
  apiFetch(api("/profile"), { method: "PUT", body: JSON.stringify(body) })
    .then(() => {
      if (info) info.textContent = "Saved";
    })
    .catch(err => {
      showError("profileError", err.message);
      if (info) info.textContent = "";
    });
}

document.addEventListener("DOMContentLoaded", () => {
  // 0) Чистим legacy-ключи, чтобы единственным источником правды был LS_KEY
  try {
    [
      "activeTab",
      "activeView",
      "selectedJobId",
      "selectedVacancyId",
      "detailsText",
      "lastAnalyzeResult",
      "lastAnalyzeText",
    ].forEach(k => localStorage.removeItem(k));
  } catch {
    // игнорируем ошибки localStorage
  }

  // 1) Загружаем сохранённое состояние UI
  const saved = loadState();
  if (saved) {
    uiState = saved;
  }

  // Guard: если в state стоит details, но нет selectedVacancyId — откатываемся на search
  if (normalizeView(uiState.activeView) === "details" && uiState.selectedVacancyId == null) {
    uiState.activeView = "search";
  }

  initTrackedStateFromUiState();

  (async () => {
    renderViewModeToggles();
    initTabs();
    initAnalyze();
    loadVacancyStates().catch(() => {});

    const logicalView = normalizeView(uiState.activeView || "search");
    patchState({ activeView: logicalView });
    switchTab(`tab-${logicalView}`, { persist: false });
    if (logicalView === "profile") onLoadProfile();

    await syncTrackedActive().catch(() => initTrackedStateFromUiState());

    if (Array.isArray(uiState.lastSearchResults)) {
      searchResults = uiState.lastSearchResults.slice();
      renderResults(searchResults);
    }

    if (logicalView === "details" && uiState.selectedVacancyId != null) {
      try {
        const v = await getVacancyForDetailsById(Number(uiState.selectedVacancyId));
        selectedVacancy = v;
        openDetailsTab(v, { setActive: false });
      } catch {
        openDetailsTab(null);
      }
    } else {
      openDetailsTab(null);
    }

    // восстановление инпутов
  if ($("keywordsInput") && uiState.keywords) {
    $("keywordsInput").value = uiState.keywords;
  }
  if ($("freshnessDaysInput") && uiState.freshnessDays != null) {
    $("freshnessDaysInput").value = String(uiState.freshnessDays);
  }
  if ($("analyzeFirstN") && uiState.analyzeFirstN != null) {
    $("analyzeFirstN").value = String(uiState.analyzeFirstN);
  }
  if ($("gateEnabled")) $("gateEnabled").checked = !!uiState.gateEnabled;
  if ($("gateMinScore")) $("gateMinScore").value = String(uiState.gateMinScore ?? 70);
  if ($("gateHideInsteadOfDim")) $("gateHideInsteadOfDim").checked = !!uiState.gateHideInsteadOfDim;
  if ($("gateApplyTo")) $("gateApplyTo").value = uiState.gateApplyTo || "both";
  if ($("hideLowQualityChk")) $("hideLowQualityChk").checked = !!uiState.hideLowQuality;
  if ($("autoTrackTopEnabledChk")) $("autoTrackTopEnabledChk").checked = !!uiState.autoTrackTopEnabled;
  if ($("autoTrackTopN")) $("autoTrackTopN").value = String(uiState.autoTrackTopN ?? 3);

  // Restore Analyze state (после инициализации вкладки). Textarea всегда отражает uiState.analyzeText
  try {
    const analyzeInputEl = document.querySelector("#tab-analyze #analyzeInput");
    if (analyzeInputEl) {
      analyzeInputEl.value = uiState.analyzeText || "";
    }
    if (uiState.analyzeResult) {
      renderAnalyzeResult(uiState.analyzeResult);
    }
    if (typeof updateAnalyzeButtonState === "function") {
      updateAnalyzeButtonState();
    }
  } catch {
    // не ломаем UI при ошибке ре-гидратации Analyze
  }

  const tbody = $("resultsTbody");
  if (tbody) {
    tbody.addEventListener("click", (e) => {
      const row = e.target.closest("tr.result-row");
      const trackBtn = e.target.closest('button[data-action="toggle-track"]');

      // Делегирование Track/Untrack
      if (trackBtn && row) {
        const id = trackBtn.dataset.id;
        const desired = trackBtn.dataset.track === "true";
        toggleTrackById(id, desired, "search");
        return;
      }

      // Клик по строке (кроме кнопок/ссылок) — открыть Details
      if (row && !e.target.closest("button, a")) {
        const id = row.dataset.vacancyId;
        const v = searchResults.find(r => String(r.id) === id);
        if (v) {
          // Клик по строке Search: переключаемся в Details и считаем это явным выбором
          patchState({ activeView: "details" });
          openDetailsTab(v, { setActive: false });
          document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
          document.querySelectorAll(".tab-section").forEach(s => s.classList.remove("active"));
          const detailsBtn = document.querySelector('[data-tab="tab-details"]');
          const detailsSection = $("tab-details");
          if (detailsBtn) detailsBtn.classList.add("active");
          if (detailsSection) detailsSection.classList.add("active");
        }
      }
    });
  }

  // Диагностический делегат для Track/Untrack (перехватываем раньше остальных)
  document.addEventListener(
    "click",
    async (e) => {
      const btn = e.target.closest('button[data-action="toggle-track"]');
      if (!btn) return;

      e.preventDefault();
      e.stopPropagation();

      const id = btn.dataset.id;
      const desired = btn.dataset.track === "true";

      console.log("TOGGLE-TRACK CLICK", {
        id,
        desired,
        track: btn.dataset.track,
        text: btn.textContent?.trim(),
      });

      try {
        await toggleTrackById(id, desired, "search");
        console.log("toggleTrackById DONE", { id, desired });
      } catch (err) {
        console.error("toggleTrackById FAILED", err);
      }
    },
    true,
  );

  document.addEventListener("click", async (e) => {
    // Row click -> Details (игнорируем клики по кнопкам/ссылкам)
    const isAction = e.target.closest("button, a, .rowAnalyzeBtn, .trackBtn");
    if (!isAction) {
      const tr = e.target.closest('tr[data-vacancy-id]');
      if (tr) {
        const id = tr.getAttribute("data-vacancy-id"); // важно: читаем атрибут, не dataset
        console.log("ROW CLICK -> Details id =", id);
        if (!id) return;
        try {
          const v = await getVacancyForDetailsById(id);
          selectedVacancy = v;
          uiState.selectedVacancyId = Number(id);
          openDetailsTab(v);
          switchTab("details");
          saveState?.();
        } catch (err) {
          console.error("getVacancyForDetailsById failed", err);
          showError?.("searchError", String(err?.message || err));
        }
        return;
      }
    }

    const rowAnalyzeBtn = e.target.closest(".rowAnalyzeBtn");
    if (rowAnalyzeBtn) {
      const id = rowAnalyzeBtn.dataset.id;
      if (!id) return;
      const tr = rowAnalyzeBtn.closest("tr");
      const label = rowAnalyzeBtn.dataset.label || "Analyze";
      rowAnalyzeBtn.disabled = true;
      rowAnalyzeBtn.textContent = "...";
      showError("searchError", "");
      try {
        const data = await analyzeVacancyById(id);
        updateRowScoreAndFlags(tr, data);
        if (selectedVacancy && String(selectedVacancy.id) === id) openDetailsTab(selectedVacancy);
      } catch (err) {
        showError("searchError", err.message);
      } finally {
        rowAnalyzeBtn.disabled = false;
        rowAnalyzeBtn.textContent = label;
      }
      return;
    }

    const btn = e.target.closest(".trackBtn");
    if (btn) {
      const id = btn.dataset.id;
      const next = btn.dataset.track === "true";
      if (!id) return;

      const v = (uiState.lastSearchResults || []).find(x => String(x.id) === String(id));
      if (v) {
        selectedVacancy = v;
        uiState.selectedVacancyId = v.id;
      }

      await toggleTrackById(id, next, btn.closest("#detailContent") ? "details" : "search");

      if (next) {
        uiState.updatesSince = "";
        saveState();
      } else if (uiState.activeView === "alerts") {
        refreshAlerts().catch(() => {});
      }
      return;
    }

    // Alerts: alert-read и alert-open
    const alertBtn = e.target.closest("button[data-act]");
    if (alertBtn) {
      const act = alertBtn.getAttribute("data-act");
      if (act === "alert-open") {
        const id = alertBtn.getAttribute("data-vac");
        if (id) {
          // vacancy_id из алерта - открываем Details
          openDetailsById(Number(id));
        }
        return;
      }

      if (act === "alert-read") {
        const id = alertBtn.getAttribute("data-id");
        if (!id) return;
        try {
          const res = await fetch(`${API_V1}/alerts/${id}/read`, { method: "PUT" });
          if (res.ok) await refreshAlerts();
        } catch (err) {
          console.warn("Mark read failed", err);
        }
        return;
      }

      if (act === "alerts-clear-filter") {
        patchState({ alertsFilterType: "" });
        await refreshAlerts();
        return;
      }

      if (act === "analytics-type") {
        const t = alertBtn.dataset.type || "";
        patchState({ alertsFilterType: t });
        switchTab("alerts");
        await refreshAlerts();
        return;
      }

      if (act === "analytics-flag") {
        const code = alertBtn.dataset.flag || "";
        patchState({ searchFlagFilter: code });
        switchTab("search");
        if (Array.isArray(searchResults)) {
          renderResults(searchResults);
        }
        return;
      }

      if (act === "search-clear-flag-filter") {
        patchState({ searchFlagFilter: "" });
        if (Array.isArray(searchResults)) {
          renderResults(searchResults);
        }
        return;
      }
    }
  });

  if ($("searchBtn")) $("searchBtn").addEventListener("click", onSearch);
  if ($("trackAllBtn")) $("trackAllBtn").addEventListener("click", () => bulkSetTracked(true));
  if ($("untrackAllBtn")) $("untrackAllBtn").addEventListener("click", () => bulkSetTracked(false));

  function highlightSearchWindowButtons() {
    const w = uiState?.searchWindow || "24h";
    document.querySelectorAll("button[data-srw]").forEach((b) => {
      b.classList.toggle("btn-primary", b.getAttribute("data-srw") === w);
    });
  }
  document.querySelectorAll("button[data-srw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const w = btn.getAttribute("data-srw");
      if (!w) return;
      patchState({ searchWindow: w });
      highlightSearchWindowButtons();
      renderResults(uiState.lastSearchResults || []);
    });
  });
  highlightSearchWindowButtons();

  const minScoreInput = $("minScoreInput");
  if (minScoreInput) {
    minScoreInput.addEventListener("input", () => {
      if (Array.isArray(searchResults)) renderResults(searchResults);
    });
  }

  function applyGateFromControls() {
    const ge = $("gateEnabled");
    const gs = $("gateMinScore");
    const gh = $("gateHideInsteadOfDim");
    const ga = $("gateApplyTo");
    patchState({
      gateEnabled: ge ? ge.checked : uiState.gateEnabled,
      gateMinScore: gs ? Number(gs.value) || 70 : uiState.gateMinScore,
      gateHideInsteadOfDim: gh ? gh.checked : uiState.gateHideInsteadOfDim,
      gateApplyTo: ga ? ga.value || "both" : uiState.gateApplyTo,
    });
    renderResults(uiState.lastSearchResults || []);
    refreshUpdates().catch(() => {});
  }
  $("gateEnabled")?.addEventListener("change", applyGateFromControls);
  $("gateMinScore")?.addEventListener("input", applyGateFromControls);
  $("gateHideInsteadOfDim")?.addEventListener("change", applyGateFromControls);
  $("gateApplyTo")?.addEventListener("change", applyGateFromControls);
  
  const hq = $("hideLowQualityChk");
  if (hq) {
    hq.addEventListener("change", () => {
      patchState({ hideLowQuality: hq.checked });
      renderResults(uiState.lastSearchResults || []);
    });
  }
  
  const autoTrackChk = $("autoTrackTopEnabledChk");
  const autoTrackN = $("autoTrackTopN");
  if (autoTrackChk) {
    autoTrackChk.addEventListener("change", () => {
      patchState({ autoTrackTopEnabled: autoTrackChk.checked });
    });
  }
  if (autoTrackN) {
    autoTrackN.addEventListener("change", () => {
      const n = Math.max(1, Math.min(10, Number(autoTrackN.value) || 3));
      patchState({ autoTrackTopN: n });
    });
  }

  const analyzeFirstNBtn = $("analyzeFirstNBtn");
  if (analyzeFirstNBtn) {
    analyzeFirstNBtn.addEventListener("click", async () => {
      const input = $("analyzeFirstN");
      const n = Math.min(Math.max(1, parseInt(input?.value || "20", 10) || 20), 100);
      patchState({ analyzeFirstN: n });
      const toRun = searchResults.slice(0, n);
      if (!toRun.length) {
        showError("searchError", "Run Search first.");
        return;
      }
      showError("searchError", "");
      const origLabel = analyzeFirstNBtn.dataset.label || "Run";
      analyzeFirstNBtn.disabled = true;
      try {
        for (let i = 0; i < toRun.length; i++) {
          const v = toRun[i];
          analyzeFirstNBtn.textContent = `Analyzing ${i + 1}/${toRun.length}...`;
          try {
            const data = await analyzeVacancyById(v.id);
            const tr = $("resultsTbody") && $("resultsTbody").querySelector(`tr[data-vacancy-id="${v.id}"]`);
            updateRowScoreAndFlags(tr, data);
            if (selectedVacancy && selectedVacancy.id === v.id) openDetailsTab(selectedVacancy);
          } catch (_) { /* skip failed row */ }
        }
      } finally {
        analyzeFirstNBtn.textContent = origLabel;
        analyzeFirstNBtn.disabled = false;
      }
    });
  }

  if ($("refreshUpdatesBtn")) $("refreshUpdatesBtn").addEventListener("click", refreshUpdates);
  if ($("refreshAlertsBtn")) $("refreshAlertsBtn").addEventListener("click", refreshAlerts);
  
  const aSel = $("analyticsWindow");
  if (aSel) {
    aSel.addEventListener("change", () => refreshAnalytics());
  }

  const aBtn = $("analyticsRefreshBtn");
  if (aBtn) {
    aBtn.addEventListener("click", () => refreshAnalytics());
  }
  const readAllBtn = $("alertsReadAllBtn");
  if (readAllBtn) {
    readAllBtn.addEventListener("click", async () => {
      readAllBtn.disabled = true;
      try {
        const res = await fetch(`${API_V1}/alerts/read_all`, { method: "PUT" });
        if (res.ok) await refreshAlerts();
      } finally {
        readAllBtn.disabled = false;
      }
    });
  }
  $("alertsUnreadOnly")?.addEventListener("change", () => loadAlerts());
  $("updatesChangedOnly")?.addEventListener("change", refreshUpdates);
  $("updatesTrackedOnly")?.addEventListener("change", refreshUpdates);
  $("updatesGrouped")?.addEventListener("change", refreshUpdates);
  if ($("updatesGrouped")) $("updatesGrouped").checked = !!uiState.updatesGrouped;
  document.querySelectorAll("button[data-upw]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const w = btn.getAttribute("data-upw");
      if (!w) return;
      patchState({ updatesWindow: w });
      await refreshUpdates();
      highlightUpdatesWindowButtons();
    });
  });
  highlightUpdatesWindowButtons();
  $("detailsHistoryRefreshBtn")?.addEventListener("click", async () => {
    if (uiState?.selectedVacancyId) await loadDetailsHistory(uiState.selectedVacancyId);
  });
  $("detailsHistoryToggleBtn")?.addEventListener("click", () => {
    const next = !uiState.detailsHistoryShowAll;
    patchState({ detailsHistoryShowAll: next });
    updateHistoryToggleBtn();
    if (uiState.detailsHistoryItems) renderDetailsHistoryList(uiState.detailsHistoryItems);
  });
  updateHistoryToggleBtn();
  $("diffModalCopyBtn")?.addEventListener("click", () => copyDiffFromModal());
  $("diffModalCloseBtn")?.addEventListener("click", hideDiffModal);
  $("diffModalBackdrop")?.addEventListener("click", (e) => {
    if (e.target === $("diffModalBackdrop")) hideDiffModal();
  });
  if ($("btnLoadProfile")) $("btnLoadProfile").addEventListener("click", onLoadProfile);
  if ($("btnSaveProfile")) $("btnSaveProfile").addEventListener("click", onSaveProfile);

  if (uiState.activeView === "track" || $("refreshUpdatesBtn")) {
    refreshUpdates().catch(() => {
      console.warn("Initial refreshUpdates failed (startup).");
    });
  }
  if (uiState.activeView === "alerts" || $("refreshAlertsBtn")) {
    refreshAlerts().catch(() => {});
  }

  })();
});
