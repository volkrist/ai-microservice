const API = "http://127.0.0.1:8001";
const LS_SELECTED_ID = "selectedJobId";
const LS_ACTIVE_VIEW = "activeView";      // "search" | "details" | "analyze"
const LS_DETAILS_TEXT = "detailsText";

let analysisById = JSON.parse(localStorage.getItem("analysisById") || "{}");

function saveAnalysisById() {
  localStorage.setItem("analysisById", JSON.stringify(analysisById));
}

let jobs = []; // {id, title, text, analysis?}
let nextId = 1;

// VacancyState, ключ: text_hash -> { text_hash, viewed_at, favorite, note, score }
let vacancyStates = {};

// Фильтры UI
let filterFavoritesOnly = false;
let filterViewedOnly = false;
let filterMinScore = 0;

function saveLocal() {
  localStorage.setItem("manual_jobs", JSON.stringify(jobs));
}

function loadLocal() {
  const raw = localStorage.getItem("manual_jobs");
  if (raw) {
    jobs = JSON.parse(raw);
    nextId = (jobs.reduce((m, j) => Math.max(m, j.id), 0) || 0) + 1;
  }
}

async function loadVacancyStates() {
  try {
    const res = await fetch(`${API}/v1/vacancies/states`);
    if (!res.ok) return;
    const data = await res.json(); // [{text_hash, viewed_at, favorite, note, score}]
    vacancyStates = {};
    data.forEach(s => {
      if (s.text_hash) vacancyStates[s.text_hash] = s;
    });
  } catch (e) {
    console.error("Failed to load vacancy states", e);
  }
}

async function updateVacancyState(textHash, payload) {
  if (!textHash) return;
  try {
    const res = await fetch(`${API}/v1/vacancies/${textHash}/state`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return;
    const data = await res.json();
    vacancyStates[textHash] = data;
    render();
  } catch (e) {
    console.error("Failed to update vacancy state", e);
  }
}

function setActiveView(view) {
  localStorage.setItem(LS_ACTIVE_VIEW, view);
}

function render() {
  const tbody = document.getElementById("rows");
  if (!tbody) {
    console.error('tbody id="rows" not found yet');
    return;
  }
  tbody.innerHTML = "";
  jobs.forEach(j => {
    const score = j.analysis?.score ?? "--";
    const flags = (j.analysis?.red_flags?.length ?? 0) ? String(j.analysis.red_flags.length) : "—";
    const textHash = j.analysis?.text_hash;
    const state = textHash ? vacancyStates[textHash] || null : null;
    const favorite = state?.favorite || false;
    const viewed = !!state?.viewed_at;
    const effectiveScore = typeof j.analysis?.score === "number"
      ? j.analysis.score
      : (typeof state?.score === "number" ? state.score : null);

    // применяем фильтры
    if (filterFavoritesOnly && !favorite) return;
    if (filterViewedOnly && !viewed) return;
    if (filterMinScore > 0 && (effectiveScore === null || effectiveScore < filterMinScore)) return;

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input type="checkbox" id="sel-${j.id}"></td>
      <td>${escapeHtml(j.title)}</td>
      <td id="score-${j.id}">${score}</td>
      <td id="flags-${j.id}">${flags}</td>
      <td>
        <label>
          <input type="checkbox" ${favorite ? "checked" : ""} onclick="toggleFavorite(${j.id}, this)">
          Fav
        </label>
        <span style="margin-left:4px; font-size: 12px; color: ${viewed ? "green" : "#999"};">
          ${viewed ? "Viewed" : ""}
        </span>
      </td>
      <td>
        <button onclick="analyzeOne(${j.id})">Analyze</button>
        <button onclick="showReason(${j.id})">Reason</button>
        <button onclick="details(${j.id})">Details</button>
        <button onclick="editNote(${j.id})">Note</button>
        <button onclick="removeOne(${j.id})">Delete</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function addVacancy() {
  const title = document.getElementById("vTitle").value.trim();
  const text = document.getElementById("vText").value.trim();
  if (!title || !text) return;

  jobs.unshift({ id: nextId++, title, text });
  document.getElementById("vTitle").value = "";
  document.getElementById("vText").value = "";
  saveLocal();
  render();
}

function removeOne(id) {
  jobs = jobs.filter(j => j.id !== id);
  saveLocal();
  render();
}

async function analyzeOne(id) {
  setActiveView("analyze");
  const res = await fetch(`${API}/v1/search/${id}/analyze`, { method: "POST" });
  const data = await res.json(); // {score, reason, red_flags}

  // 1) сохраняем анализ в объект вакансии
  const job = jobs.find(j => String(j.id) === String(id));
  if (job) job.analysis = data;

  // 2) сохраняем в persistent-кэш анализа
  analysisById[id] = data;
  saveAnalysisById();

  // 3) сохраняем список вакансий и перерисовываем таблицу
  saveLocal();
  render();
}

async function analyzeSelected() {
  // последовательно, но только выбранные (ручной контроль)
  const selected = jobs.filter(j => {
    const cb = document.getElementById(`sel-${j.id}`);
    return cb && cb.checked;
  });

  for (const j of selected) {
    await analyzeOne(j.id);
  }
}

function details(id) {
  setActiveView("details");
  localStorage.setItem(LS_SELECTED_ID, String(id));

  const j = jobs.find(x => x.id === id);
  if (!j?.analysis) return;
  const a = j.analysis;

  const out =
    `TITLE: ${j.title}\n\nSCORE: ${a.score}\n\nREASON:\n${a.reason}\n\nFLAGS:\n` +
    (a.red_flags?.length ? JSON.stringify(a.red_flags, null, 2) : "none");

  document.getElementById("details").innerText = out;
  localStorage.setItem(LS_DETAILS_TEXT, out);

  // помечаем как просмотренную, если есть text_hash
  const textHash = a.text_hash;
  if (textHash) {
    updateVacancyState(textHash, { viewed: true });
  }
}

function showReason(id) {
  const job = jobs.find(j => String(j.id) === String(id));
  const reason = job?.analysis?.reason || "No reason";
  alert(reason);
}

function toggleFavorite(id, checkboxEl) {
  const job = jobs.find(j => String(j.id) === String(id));
  const textHash = job?.analysis?.text_hash;
  if (!textHash) return;
  updateVacancyState(textHash, { favorite: !!checkboxEl.checked });
}

function editNote(id) {
  const job = jobs.find(j => String(j.id) === String(id));
  const textHash = job?.analysis?.text_hash;
  if (!textHash) return;
  const current = vacancyStates[textHash]?.note || "";
  const note = prompt("Note for this vacancy:", current);
  if (note === null) return;
  updateVacancyState(textHash, { note });
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#039;");
}

function initFiltersUI() {
  const container = document.getElementById("filters") || document.body;
  const wrap = document.createElement("div");
  wrap.style.margin = "8px 0";
  wrap.innerHTML = `
    <label style="margin-right:8px;">
      <input type="checkbox" id="flt-fav"> Favorites only
    </label>
    <label style="margin-right:8px;">
      <input type="checkbox" id="flt-viewed"> Viewed only
    </label>
    <label style="margin-right:8px;">
      Min score: <input type="number" id="flt-min-score" min="0" max="100" style="width:60px;">
    </label>
  `;
  container.prepend(wrap);

  document.getElementById("flt-fav").addEventListener("change", e => {
    filterFavoritesOnly = e.target.checked;
    render();
  });
  document.getElementById("flt-viewed").addEventListener("change", e => {
    filterViewedOnly = e.target.checked;
    render();
  });
  document.getElementById("flt-min-score").addEventListener("input", e => {
    const v = parseInt(e.target.value || "0", 10);
    filterMinScore = isNaN(v) ? 0 : Math.max(0, Math.min(100, v));
    render();
  });
}

function restoreAnalysisIntoJobs() {
  jobs.forEach(j => {
    if (!j.analysis && analysisById[j.id]) {
      j.analysis = analysisById[j.id];
    }
  });
}

// init
loadLocal();
window.addEventListener("DOMContentLoaded", async () => {
  restoreAnalysisIntoJobs();
  await loadVacancyStates();
  initFiltersUI();
  render();

  const activeView = localStorage.getItem(LS_ACTIVE_VIEW) || "search";
  const savedId = parseInt(localStorage.getItem(LS_SELECTED_ID) || "", 10);

  if (activeView === "details") {
    if (!isNaN(savedId)) {
      const job = jobs.find(j => j.id === savedId);
      if (job?.analysis) {
        details(savedId);
        return;
      }
    }
    const txt = localStorage.getItem(LS_DETAILS_TEXT);
    if (txt) {
      const el = document.getElementById("details");
      if (el) el.innerText = txt;
    }
  }
});
