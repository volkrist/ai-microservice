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
  // Analyze tab persistence
  analyzeText: "",
  analyzeResult: null,
  analyzeVacancyId: null,
  analyzeTextHash: null,
  analyzeLastHash: null,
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
  const allowed = new Set(["search", "details", "analyze", "track", "profile"]);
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

function getTrackedForRow(v) {
  const idNum = Number(v && v.id);
  if (Number.isFinite(idNum) && Array.isArray(uiState.trackedVacancyIds)) {
    return uiState.trackedVacancyIds.includes(idNum);
  }
  return false;
}

function updateRowTrackedState(tr, tracked) {
  if (!tr) return;
  const badgeCell = tr.querySelector(".tracked-badge-cell");
  const trackWrap = tr.querySelector(".track-wrap-track");
  const untrackWrap = tr.querySelector(".track-wrap-untrack");
  if (badgeCell) badgeCell.innerHTML = tracked ? `<span class="badge badge-tracked">yes</span>` : `<span class="badge">no</span>`;
  if (trackWrap) trackWrap.classList.toggle("hidden", tracked);
  if (untrackWrap) untrackWrap.classList.toggle("hidden", !tracked);
}

function renderRedFlagBadges(redFlags) {
  if (!redFlags || !redFlags.length) return "";
  return redFlags.map(f => {
    const label = escapeHtml((f.label || f.code || "").slice(0, 24));
    return `<span class="badge badge-flag" title="${escapeHtml(f.evidence || "")}">${label}</span>`;
  }).join(" ");
}

function buildAnalyzeTextFromVacancy(v) {
  const flags = Array.isArray(v.red_flags) ? v.red_flags : [];
  const flagsText = flags.length
    ? flags.map(f => `- ${f.label} (${f.code}): ${f.evidence || ""}`.trim()).join("\n")
    : "none";

  return [
    `Title: ${v.title || ""}`,
    `Source: ${v.source || ""}`,
    v.url ? `URL: ${v.url}` : "",
    v.snippet ? `Snippet: ${v.snippet}` : "",
    `Score: ${v.score ?? ""}`,
    `Score reason:\n${v.score_reason || ""}`,
    `Red flags:\n${flagsText}`
  ].filter(Boolean).join("\n\n");
}

function switchTab(viewKey, options = {}) {
  const persist = options.persist !== false; // по умолчанию сохраняем activeView в uiState
  // viewKey can be "details" or "tab-details" – normalize to both logical and DOM id
  const tabId = viewKey.startsWith("tab-") ? viewKey : `tab-${viewKey}`;
  const logical = viewKey.startsWith("tab-") ? viewKey.slice(4) : viewKey;

  // в state храним только логическое имя ("details"), не "tab-details"
  if (persist) {
    patchState({ activeView: normalizeView(logical) });
  }

  document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
  document.querySelectorAll(".tab-section").forEach(s => s.classList.remove("active"));
  const btn = document.querySelector(`[data-tab="${tabId}"]`);
  const section = $(tabId);
  if (btn) btn.classList.add("active");
  if (section) section.classList.add("active");
}

function goAnalyzeWithVacancy(v) {
  if (!v) return;
  const text = buildAnalyzeTextFromVacancy(v);
  const input = $("analyzeInput");
  if (input) input.value = text;
  switchTab("analyze");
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
    } else {
      // detailsHtml пустой — показываем плейсхолдер
      if (emptyEl) emptyEl.classList.remove("hidden");
      if (contentEl) contentEl.classList.add("hidden");
    }
    return;
  }

  if (emptyEl) emptyEl.classList.add("hidden");
  if (contentEl) contentEl.classList.remove("hidden");

  const tracked = getTrackedForRow(v);
  const analysis = analysisByVacancyId[v.id];
  const score = analysis ? analysis.score : (v.score != null ? Number(v.score) : "");
  const reason = escapeHtml((analysis ? analysis.reason : v.score_reason) || "");
  const flagsForDetail = analysis ? (analysis.red_flags || []) : (v.red_flags || []);
  const urlHtml = v.url ? `<a href="${escapeHtml(v.url)}" target="_blank" rel="noreferrer">${escapeHtml(v.url)}</a>` : "—";
  const flagsList = flagsForDetail.map(f => {
    const code = escapeHtml(f.code || "");
    const label = escapeHtml(f.label || "");
    const ev = escapeHtml((f.evidence || "").slice(0, 300));
    return `<div class="detail-flag"><strong>${label}</strong> (${code}): ${ev}</div>`;
  }).join("");
  const trackedBadge = tracked ? `<span class="badge badge-tracked">yes</span>` : `<span class="badge">no</span>`;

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
    <div class="detail-field detail-track-row">
      <strong>Tracked:</strong> ${trackedBadge}
      <span class="track-btn-wrap track-wrap-track${tracked ? " hidden" : ""}">
        <button type="button" class="trackBtn btn btn-sm" data-id="${v.id}" data-track="true">Track</button>
      </span>
      <span class="track-btn-wrap track-wrap-untrack${!tracked ? " hidden" : ""}">
        <button type="button" class="trackBtn btn btn-ghost btn-sm" data-id="${v.id}" data-track="false">Untrack</button>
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
}

function renderResults(items) {
  searchResults = items || [];
  const tbody = $("resultsTbody");
  const noResults = $("noResults");
  if (!tbody) return;
  tbody.innerHTML = "";
  if (noResults) noResults.style.display = (searchResults.length) ? "none" : "block";

  searchResults.forEach(v => {
    const trackedById = getTrackedForRow(v);
    const trackedByStateId = Array.isArray(uiState.trackedVacancyIds)
      && uiState.trackedVacancyIds.includes(v.id);
    const tracked = trackedById || trackedByStateId;
    const score = v.score != null ? Number(v.score) : "";
    const flagsHtml = renderRedFlagBadges(v.red_flags || []);
    const tr = document.createElement("tr");
    tr.className = "result-row";
    // сохраняем id строки для делегирования кликов (Details / Track)
    tr.dataset.vacancyId = String(v.id);
    const urlCell = v.url
      ? `<a href="${escapeHtml(v.url)}" target="_blank" rel="noreferrer">link</a>`
      : "";
    const activeBadge = v.is_active ? `<span class="badge">yes</span>` : `<span class="badge">no</span>`;
    const trackedBadge = tracked ? `<span class="badge badge-tracked">yes</span>` : `<span class="badge">no</span>`;
    tr.innerHTML = `
      <td>${escapeHtml(v.title || "")}</td>
      <td>${escapeHtml(v.source || "")}</td>
      <td>${urlCell}</td>
      <td>${escapeHtml((v.snippet || "").slice(0, 120))}</td>
      <td>${escapeHtml(formatDate(v.created || v.fetched_at || v.created_at))}</td>
      <td>${activeBadge}</td>
      <td class="tracked-badge-cell">${trackedBadge}</td>
      <td class="score-cell">${score !== "" ? score : "—"}</td>
      <td class="flags-cell">${flagsHtml || "—"}</td>
      <td class="actions-cell">
        <button type="button" class="rowAnalyzeBtn btn btn-sm secondary" data-id="${v.id}" data-label="Analyze">Analyze</button>
        <span class="track-btn-wrap track-wrap-track${tracked ? " hidden" : ""}">
          <button
            type="button"
            class="trackBtn btn btn-sm"
            data-action="toggle-track"
            data-id="${v.id}"
            data-track="true"
          >Track</button>
        </span>
        <span class="track-btn-wrap track-wrap-untrack${!tracked ? " hidden" : ""}">
          <button
            type="button"
            class="trackBtn btn btn-ghost btn-sm"
            data-action="toggle-track"
            data-id="${v.id}"
            data-track="false"
          >Untrack</button>
        </span>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // если есть отложенное восстановление Details по selectedVacancyId
  if (window.__pendingDetailsId != null) {
    const id = window.__pendingDetailsId;
    const v = searchResults.find(x => String(x.id) === String(id));
    if (v) {
      openDetailsTab(v, { setActive: false });
      window.__pendingDetailsId = null;
    } else {
      // если в текущих результатах вакансии нет, попробуем догрузить её по API
      fetch(`${API_V1}/vacancies/${encodeURIComponent(id)}`)
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (!data) return;
          openDetailsTab(data, { setActive: false });
          window.__pendingDetailsId = null;
        })
        .catch(() => {
          // не ломаем UI, если не удалось догрузить вакансию
        });
    }
  }
}

async function analyzeVacancyById(id) {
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

  // перерисовать таблицу (обновятся Score и Flags)
  renderResults(searchResults);

  return data;
}

function updateRowScoreAndFlags(tr, analysis) {
  if (!tr || !analysis) return;
  const scoreCell = tr.querySelector(".score-cell");
  const flagsCell = tr.querySelector(".flags-cell");
  if (scoreCell) scoreCell.textContent = analysis.score != null ? analysis.score : "—";
  if (flagsCell) flagsCell.innerHTML = renderRedFlagBadges(analysis.red_flags || []) || "—";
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

    // сохраняем результаты поиска в uiState для восстановления после F5
    patchState({ lastSearchResults: items });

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

  const rows = (items || []).map(it => {
    const title = (it.title || "").trim();
    const titleHtml = title
      ? `<span class="update-title">${escapeHtml(title)}</span>`
      : `<span class="update-title muted">(no title)</span>`;

    const when = it.changed_at || it.at || "";
    const whenHtml = when
      ? `<span class="update-meta muted">${escapeHtml(formatDate(when))}</span>`
      : "";

    const pillHtml = it.changed
      ? `<span class="pill pill-warn">changed</span>`
      : `<span class="pill">no</span>`;

    // --- diff mini (+/- and %) ---
    const ds = it.diff_stats || null;
    const diffMini = (it.changed && ds && typeof ds === "object")
      ? `<span class="update-meta muted">+${Number(ds.added ?? 0)} / -${Number(ds.removed ?? 0)} • ${Math.round(Number(ds.ratio ?? 0) * 100)}%</span>`
      : "";

    // --- impact mini (score / flags / personalization) ---
    const imp = it.impact || null;

    let impactScoreHtml = "";
    let impactFlagsHtml = "";
    let impactPersHtml = "";

    if (it.changed && imp && typeof imp === "object") {
      const sd = Number(imp.score_delta ?? 0);
      if (Number.isFinite(sd) && sd !== 0) {
        impactScoreHtml = `<span class="update-meta ${sd > 0 ? "impact-pos" : "impact-neg"}">score ${sd > 0 ? "↑" : "↓"}${Math.abs(sd)}</span>`;
      }

      const rf = imp.red_flags || {};
      const added = Array.isArray(rf.added) ? rf.added.length : 0;
      const removed = Array.isArray(rf.removed) ? rf.removed.length : 0;

      if (added) impactFlagsHtml += `<span class="update-meta impact-neg">+${added} flag</span>`;
      if (removed) impactFlagsHtml += `<span class="update-meta impact-pos">-${removed} flag</span>`;

      const pd = imp.personalization_delta || {};
      if (pd && typeof pd === "object") {
        const arr = Object.entries(pd)
          .map(([k, v]) => [String(k), Number(v)])
          .filter(([, v]) => Number.isFinite(v) && v !== 0)
          .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
          .slice(0, 2);

        if (arr.length) {
          impactPersHtml = arr.map(([k, v]) => {
            const up = v > 0;
            return `<span class="update-meta ${up ? "impact-pos" : "impact-neg"}">${escapeHtml(k)} ${up ? "↑" : "↓"}${Math.abs(v)}</span>`;
          }).join("");
        }
      }
    }

    const impactMini = (impactScoreHtml || impactFlagsHtml || impactPersHtml)
      ? `<div class="update-impact">${impactScoreHtml}${impactFlagsHtml}${impactPersHtml}</div>`
      : "";

    // --- diff preview toggle (only when changed + preview exists) ---
    const hasPreview = it.changed && it.diff_preview && String(it.diff_preview).trim().length > 0;
    const vid = String(it.vacancy_id);

    const diffBtnHtml = hasPreview
      ? `<button type="button" class="btn btn-small btn-ghost" data-diff="${escapeHtml(vid)}">View diff</button>`
      : "";

    const diffBlockHtml = hasPreview
      ? `<pre class="diff-pre hidden" data-diff-body="${escapeHtml(vid)}">${escapeHtml(String(it.diff_preview))}</pre>`
      : "";

    return `
      <div class="update-row">
        <div class="update-left">
          <span class="update-id">#${escapeHtml(vid)}</span>
          ${titleHtml}
          ${whenHtml}
          ${diffMini}
          ${impactMini}
        </div>
        <div class="update-right">
          ${pillHtml}
          ${diffBtnHtml}
          <button type="button" class="btn btn-small" data-open="${escapeHtml(vid)}">Open Details</button>
        </div>
      </div>
      ${diffBlockHtml}
    `;
  }).join("");

  el.innerHTML = rows || `<div class="muted">No updates</div>`;

  el.querySelectorAll("button[data-open]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-open");
      if (id) openDetailsById(Number(id));
    });
  });

  // toggle diff preview
  el.querySelectorAll("button[data-diff]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-diff");
      if (!id) return;
      const pre = el.querySelector(`pre[data-diff-body="${CSS.escape(id)}"]`);
      if (pre) pre.classList.toggle("hidden");
    });
  });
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

  const changedOnly = $("updatesChangedOnly")?.checked;
  const raw = data?.items ?? [];
  const items = changedOnly ? raw.filter(x => x.changed) : raw;

  renderUpdates(items);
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
    const list = await apiFetch(`${API_V1}/track/active`, { method: "GET" });
    const hashes = [];
    const ids = [];
    // сбрасываем локальный trackedState и восстанавливаем по данным backend
    Object.keys(trackedState).forEach(k => delete trackedState[k]);
    (list || []).forEach(item => {
      if (item && item.vacancy_id != null) {
        trackedState[item.vacancy_id] = true;
        ids.push(item.vacancy_id);
      }
      if (item && item.text_hash) {
        hashes.push(item.text_hash);
      }
    });
    patchState({ trackedTextHashes: hashes, trackedVacancyIds: ids });
    // перерисуем результаты, если уже загружены
    if (searchResults && searchResults.length) {
      renderResults(searchResults);
    }
  } catch (e) {
    console.error("Failed to sync tracked active", e);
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
      const idArr = Array.isArray(uiState.trackedVacancyIds)
        ? uiState.trackedVacancyIds.slice()
        : [];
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

    // Перерисовываем только таблицу результатов (без смены вкладки и дополнительных запросов)
    if (searchResults && searchResults.length) {
      renderResults(searchResults);
    }
  } catch (err) {
    if (inDetails) showError("detailError", err.message || String(err));
    else showError("searchError", err.message || String(err));
    console.error("toggleTrackById FAILED", err);
  }
}

function initTabs() {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-tab");
      switchTab(tabId);
      if (tabId === "tab-profile") onLoadProfile();
      if (tabId === "tab-details") openDetailsTab(selectedVacancy || null, { setActive: false });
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

  const current = (ta.value || "");
  const hasText = current.trim().length > 0;

  if (!hasText) {
    btn.disabled = true;
    return;
  }

  const seq = ++analyzeHashSeq;
  const currentHash = await sha256Hex(current);

  if (seq !== analyzeHashSeq) return;

  // не блокировать кнопку из-за текста результата (Fit summary / Personalization)
  const isResultText = current.includes("Fit summary") || current.includes("Personalization");
  const isSame = uiState.analyzeLastHash && currentHash === uiState.analyzeLastHash && !isResultText;

  btn.disabled = !!isSame || !!uiState.analyzeInFlight;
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

  const flags = Array.isArray(r.red_flags) ? r.red_flags : [];
  const hasShortText = flags.some(
    f => (f && (f.code || f.label || "")) === "suspicious_short_text"
  );

  const shortTextHint = hasShortText
    ? '<div class="analyze-short-hint">Вставь полный текст вакансии (описание + требования)</div>'
    : "";

  const flagsHtml = flags.length
    ? `<ul class="analyze-bullets">
        ${flags.map(f => {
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

  const reasonText = String(r.reason || "");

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
        <span class="muted">base ${Math.round(baseScore)} → final ${escapeHtml(String(r.score ?? ""))}</span>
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

  // 1) Summary: score + why (1 строка) + badges
  const firstReasonLine = (reasonText.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0] || "");
  const scoreWhy = whyLine ? String(whyLine) : firstReasonLine;
  const scoreWhyShort = scoreWhy.length > 140 ? (scoreWhy.slice(0, 137) + "…") : scoreWhy;

  // badges: cache (если есть) + text changed (если можем понять)
  let cacheBadge = "";
  const cacheHit =
    (r && (r.cache_hit === true || r.cacheHit === true)) ||
    (r.meta && (r.meta.cache_hit === true || r.meta.cacheHit === true));
  const cacheMiss =
    (r && (r.cache_hit === false || r.cacheHit === false)) ||
    (r.meta && (r.meta.cache_hit === false || r.meta.cacheHit === false));
  if (cacheHit) cacheBadge = `<span class="badge">Cache: hit</span>`;
  else if (cacheMiss) cacheBadge = `<span class="badge">Cache: miss</span>`;

  // попытка определить changed: compare last analyzeTextHash vs result hash (если совпадает по смыслу)
  let changedBadge = "";
  const resTextOnlyHash = String(r.text_only_hash || r.textOnlyHash || "");
  const resHashForCompare = resTextOnlyHash || textHash; // fallback
  const lastHash = uiState && uiState.analyzeTextHash ? String(uiState.analyzeTextHash) : "";
  if (lastHash && resHashForCompare) {
    const same = lastHash === resHashForCompare;
    changedBadge = `<span class="badge ${same ? "" : "badge-warn"}">Text changed: ${same ? "no" : "yes"}</span>`;
  }

  const summaryHtml = `
    <div class="analyze-summary">
      <div class="analyze-summary-left">
        <div class="analyze-score-line">
          <span class="score-badge ${cls}">${escapeHtml(String(r.score ?? ""))}</span>
          <span class="score-tag ${cls}">${escapeHtml(scoreLabel)}</span>
        </div>
        ${scoreWhyShort ? `<div class="score-why muted">${escapeHtml(scoreWhyShort)}</div>` : ""}
        <div class="analyze-badges">
          ${cacheBadge}
          ${changedBadge}
        </div>
      </div>
      <div class="analyze-summary-right">
        <span class="muted">flags: <strong>${flagsCount}</strong></span>
        ${textHash ? `<div class="muted analyze-hash">hash: ${escapeHtml(textHash.slice(0, 10))}…</div>` : ""}
      </div>
    </div>
  `;

  // 2) Sections: Fit summary (первые 2–4 строки reason) + Concerns (red_flags)
  const reasonLines = reasonText
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);

  const fitLines = reasonLines.slice(0, 4);
  const fitHtml = fitLines.length
    ? `<ul class="analyze-bullets">${fitLines.map(s => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
    : `<div class="muted">No reason provided</div>`;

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
    </div>
  `;

  // 3) Details: Reason + Debug (по умолчанию свернуто)
  const detailsOpen = false;
  const debugText = r.debug ? String(r.debug) : "";
  const hasDebug = Boolean(debugText);

  const detailsHtml = `
    <div class="analyze-section">
      <button class="btn btn-small" id="toggleAnalyzeDetails" type="button">${detailsOpen ? "Hide details" : "Show details"}</button>
      <div id="analyzeDetailsBody" class="${detailsOpen ? "" : "hidden"}" style="margin-top:8px;">
        <div><strong>Reason</strong></div>
        <pre class="detail-reason">${escapeHtml(reasonText)}</pre>
        ${hasDebug ? `<div style="margin-top:10px;"><strong>Debug</strong></div><pre class="detail-debug">${escapeHtml(debugText)}</pre>` : ""}
      </div>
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
      const ta = $("analyzeInput");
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

// Отложенное восстановление Details по selectedVacancyId
async function rehydrateDetailsOnLoad() {
  if (uiState.activeView !== "details") return;
  if (uiState.selectedVacancyId == null) return;
  const id = uiState.selectedVacancyId;
  try {
    // 1) Подтягиваем актуальный список tracked-вакансий
    const trackList = await apiFetch(`${API_V1}/track/active`, { method: "GET" });
    const trackedIds = new Set(
      (trackList || [])
        .map(item => item && item.vacancy_id)
        .filter(v => v != null)
        .map(v => String(v))
    );

    // 2) Подтягиваем саму вакансию с последним анализом
    const vac = await apiFetch(`${API_V1}/vacancies/${encodeURIComponent(id)}`, {
      method: "GET",
    });
    if (!vac) return;

    // 3) Проставляем флаг tracked, если id есть в списке
    if (trackedIds.has(String(vac.id))) {
      vac.tracked = true;
    }

    // 4) Вызываем полноценный рендер Details, не меняя activeView (setActive=false)
    openDetailsTab(vac, { setActive: false });
  } catch {
    // не ломаем UI, если не удалось догрузить вакансию
  }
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

  // 2) Рендерим Details из состояния (или плейсхолдер) как fallback
  openDetailsTab(null);

  // 3) Если есть сохранённые результаты поиска — восстановим таблицу до любых ручных действий
  if (Array.isArray(uiState.lastSearchResults) && uiState.lastSearchResults.length) {
    searchResults = uiState.lastSearchResults.slice();
    // перед отрисовкой сразу синхронизируем tracked (trackedVacancyIds заполнятся в syncTrackedActive)
    syncTrackedActive()
      .then(() => {
        renderResults(searchResults);
      })
      .catch(() => {
        renderResults(searchResults);
      });
  }

  initTabs();
  initAnalyze();

  // нормализация activeView: только из uiState, без legacy-ключей
  const logicalView = normalizeView(uiState.activeView || "search");
  const savedTab = `tab-${logicalView}`;
  patchState({ activeView: logicalView });

  // восстановление вкладки и полей (DOM id формата tab-*)
  switchTab(savedTab, { persist: false });
  const tabId = savedTab;
  if (tabId === "tab-profile") onLoadProfile();
  // при старте не затираем Details, если selectedVacancy ещё нет: детализацию дорендерит rehydrateDetailsOnLoad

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

  // Restore Analyze state (после инициализации вкладки)
  try {
    const analyzeInputEl = $("analyzeInput");
    if (uiState.analyzeText && analyzeInputEl) {
      analyzeInputEl.value = uiState.analyzeText;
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

  // если есть сохранённый selectedVacancyId, откроем Details после первой отрисовки результатов
  if (uiState.selectedVacancyId != null) {
    window.__pendingDetailsId = uiState.selectedVacancyId;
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
    if (btn && btn.closest("#detailContent")) {
      const id = btn.dataset.id;
      const tracked = btn.dataset.track === "true";
      await toggleTrackById(id, tracked, "details");
      return;
    }
  });

  if ($("searchBtn")) $("searchBtn").addEventListener("click", onSearch);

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
  if ($("btnLoadProfile")) $("btnLoadProfile").addEventListener("click", onLoadProfile);
  if ($("btnSaveProfile")) $("btnSaveProfile").addEventListener("click", onSaveProfile);

  // стартовый авто-refresh обновлений, чтобы UI сразу применил состояние без ручного клика
  if (uiState.activeView === "track" || $("refreshUpdatesBtn")) {
    refreshUpdates().catch(() => {
      // игнорируем ошибки при старте, только лог в консоль
      console.warn("Initial refreshUpdates failed (startup).");
    });
  }

  // 3) Rehydrate Details: если активна вкладка Details и есть selectedVacancyId — догружаем вакансию по API
  rehydrateDetailsOnLoad();
});
