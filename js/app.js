/* EkoRisk Qarabağ — MVP frontend */

const I18N = { az: {}, en: {} };
const STATIC_MODE = window.STATIC_MODE === true;


const LAYER_COLORS = {
  flood: "#3a7ca5",
  landslide: "#c9184a",
  erosion: "#b06a3b",
  forest_loss: "#2f7d5b",
  anthropogenic: "#f0b429",
  mining: "#e8743b",
};

const PRESETS = {
  balanced: [18, 18, 15, 20, 14, 15],
  flood: [35, 30, 15, 8, 7, 5],
  forest: [8, 10, 12, 45, 15, 10],
  mining: [5, 8, 10, 22, 15, 40],
  anthropogenic: [8, 8, 12, 12, 52, 8],
};

const PHASE_COLORS = {
  pre: "rgba(53, 208, 186, 0.07)",
  occupation: "rgba(201, 24, 74, 0.08)",
  post: "rgba(240, 180, 41, 0.07)",
};

const state = {
  lang: "az",
  view: "about",
  meta: null,
  weights: [...PRESETS.balanced],
  grid: null,
  districts: null,
  classes: null,
  breaks: null,
  summary: null,
  timeseries: null,
  landcover: null,
  mining: null,
  catalog: null,
  report: null,
  hazard: "risk",
  selectedDistrict: null,
  index: "ndvi",
  seriesDistrict: "",
  reportDirty: true,
};

let map = null;
let gridLayer = null;
let markerLayer = null;
let aoiLayer = null;
let mapReady = false;
const charts = { rank: null, index: null, landcover: null };

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

const t = (key) => (I18N[state.lang] && I18N[state.lang][key]) || I18N.az[key] || key;
const pick = (obj, base) => obj[`${base}_${state.lang}`] || obj[`${base}_az`] || "";
const layerName = (layer) => (state.lang === "az" ? layer.az : layer.en);
const className = (cls) => (state.lang === "az" ? cls.az : cls.en);
const fmt = (n, digits = 0) =>
  Number(n).toLocaleString(state.lang === "az" ? "az-AZ" : "en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

async function fetchJSON(url) {
  if (STATIC_MODE) return StaticAPI.handle(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

function weightsQuery(weights = state.weights) {
  return weights.map((w) => Math.round(w * 10) / 10).join(",");
}

function toast(message) {
  let el = $(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 3600);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function loadLocales() {
  const [az, en] = await Promise.all([
    fetchJSON("/api/locales/az"),
    fetchJSON("/api/locales/en"),
  ]);
  I18N.az = az;
  I18N.en = en;
}

async function init() {
  try {
    await loadLocales();
    state.meta = await fetchJSON("/api/meta");
  } catch (err) {
    console.error(err);
    toast(t("error"));
    return;
  }
  I18N.az.projectFull = state.meta.project.az;
  I18N.en.projectFull = state.meta.project.en;
  I18N.az.institution = state.meta.project.institution_az;
  I18N.en.institution = state.meta.project.institution_en;
  applyI18n();
  buildStaticUI();
  await loadAll();
  bindEvents();
  renderAll();
}

async function loadAll() {
  const q = weightsQuery();
  try {
    const [grid, districts, summary, timeseries, landcover, mining, catalog] = await Promise.all([
      fetchJSON(`/api/grid?w=${q}`),
      fetchJSON(`/api/districts?w=${q}`),
      fetchJSON(`/api/summary?w=${q}`),
      fetchJSON(`/api/timeseries?w=${q}`),
      fetchJSON("/api/landcover"),
      fetchJSON("/api/mining"),
      fetchJSON("/api/catalog"),
    ]);
    state.grid = grid;
    state.districts = districts.districts;
    state.classes = grid.classes;
    state.breaks = grid.breaks;
    state.summary = summary.summary;
    state.timeseries = timeseries;
    state.landcover = landcover;
    state.mining = mining;
    state.catalog = catalog;
    state.reportDirty = true;
  } catch (err) {
    console.error(err);
    toast(t("error"));
  }
}

async function refreshModel() {
  const q = weightsQuery();
  try {
    const [grid, districts, summary] = await Promise.all([
      fetchJSON(`/api/grid?w=${q}`),
      fetchJSON(`/api/districts?w=${q}`),
      fetchJSON(`/api/summary?w=${q}`),
    ]);
    state.grid = grid;
    state.districts = districts.districts;
    state.classes = grid.classes;
    state.breaks = grid.breaks;
    state.summary = summary.summary;
    state.reportDirty = true;
    renderMap();
    renderKPIs();
    renderTopDistricts();
    renderLegend();
    renderLayerList();
    renderModel();
    if (state.selectedDistrict) renderDistrictDetail(state.selectedDistrict);
  } catch (err) {
    console.error(err);
    toast(t("error"));
  }
}

/* ------------------------------------------------------------------ */
/* Static UI                                                           */
/* ------------------------------------------------------------------ */

function buildStaticUI() {
  renderLayerList();
  buildWeightSliders();
  buildPresets();
  buildIndexChips();
  buildDistrictSelect();
  buildPhaseLegend();
  buildDistrictMarkers();
  renderModel();
}

function renderLayerList() {
  const wrap = $("#layerList");
  wrap.innerHTML = "";
  const items = [
    { key: "risk", az: t("composite"), en: t("composite"), weight: 100 },
    ...state.meta.layers,
  ];
  items.forEach((layer) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `layer-item${state.hazard === layer.key ? " active" : ""}`;
    btn.dataset.key = layer.key;
    const color = layer.key === "risk" ? "linear-gradient(135deg,#2e9e6b,#f0b429,#c9184a)" : LAYER_COLORS[layer.key];
    const weight = layer.key === "risk" ? "" : `${Math.round(state.weights[state.meta.layers.findIndex((l) => l.key === layer.key)] / state.weights.reduce((a, b) => a + b, 0) * 100)}%`;
    btn.innerHTML = `
      <span class="layer-swatch" style="background:${color}"></span>
      <span>${layerName(layer)}</span>
      <span class="layer-weight">${weight}</span>`;
    btn.addEventListener("click", () => {
      state.hazard = layer.key;
      renderLayerList();
      renderLegend();
      renderMap();
    });
    wrap.appendChild(btn);
  });
}

function renderLegend() {
  const wrap = $("#legend");
  wrap.innerHTML = "";
  if (state.hazard === "risk") {
    const classes = state.classes || state.meta.classes;
    classes.forEach((cls) => {
      const row = document.createElement("div");
      row.className = "legend-row";
      row.innerHTML = `
        <span class="legend-swatch" style="background:${cls.color}"></span>
        <span>${className(cls)}</span>
        <span class="legend-range">${fmt(cls.min, 0)}–${fmt(cls.max, 0)}</span>`;
      wrap.appendChild(row);
    });
  } else {
    const bins = [20, 40, 60, 80, 100];
    let lo = 0;
    bins.forEach((hi, i) => {
      const row = document.createElement("div");
      row.className = "legend-row";
      const cls = (state.classes || state.meta.classes)[i];
      row.innerHTML = `
        <span class="legend-swatch" style="background:${cls.color}"></span>
        <span>${className(cls)}</span>
        <span class="legend-range">${lo}–${hi}</span>`;
      wrap.appendChild(row);
      lo = hi;
    });
  }
  renderClassBar();
}

function renderClassBar() {
  const bar = $("#classBar");
  const caption = $("#classCaption");
  if (!state.summary) return;
  const counts = state.summary.class_counts || {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  bar.innerHTML = "";
  (state.classes || state.meta.classes).forEach((cls) => {
    const n = counts[cls.key] || 0;
    if (!n) return;
    const span = document.createElement("span");
    span.style.width = `${(n / total) * 100}%`;
    span.style.background = cls.color;
    span.title = `${className(cls)}: ${n}`;
    bar.appendChild(span);
  });
  caption.textContent = `${fmt(total)} ${t("cells")} · 5 ${t("classesN")} · ${fmt(state.summary.total_area_km2)} km²`;
}

function buildWeightSliders() {
  const wrap = $("#weightSliders");
  wrap.innerHTML = "";
  state.meta.layers.forEach((layer, i) => {
    const row = document.createElement("div");
    row.className = "weight-row";
    row.innerHTML = `
      <div class="weight-top">
        <span>${layerName(layer)}</span>
        <span class="weight-val" id="wv-${layer.key}">—</span>
      </div>
      <input type="range" min="0" max="40" step="1" value="${state.weights[i]}" data-index="${i}" aria-label="${layerName(layer)}">`;
    const input = $("input", row);
    input.addEventListener("input", () => {
      state.weights[i] = Number(input.value);
      updateWeightLabels();
      scheduleModelRefresh();
    });
    wrap.appendChild(row);
  });
  updateWeightLabels();
}

function updateWeightLabels() {
  const total = state.weights.reduce((a, b) => a + b, 0) || 1;
  state.meta.layers.forEach((layer, i) => {
    const el = $(`#wv-${layer.key}`);
    if (el) el.textContent = `${Math.round((state.weights[i] / total) * 100)}%`;
  });
  const totalEl = $("#weightTotal");
  if (totalEl) totalEl.textContent = "100%";
}

const scheduleModelRefresh = debounce(() => refreshModel(), 320);

function buildPresets() {
  const wrap = $("#presetRow");
  const presets = [
    ["balanced", "presetBalanced"],
    ["flood", "presetFlood"],
    ["forest", "presetForest"],
    ["mining", "presetMining"],
    ["anthropogenic", "presetAnthropogenic"],
  ];
  wrap.innerHTML = "";
  presets.forEach(([key, label]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.dataset.preset = key;
    btn.textContent = t(label);
    btn.addEventListener("click", () => {
      state.weights = [...PRESETS[key]];
      $$("#weightSliders input[type=range]").forEach((input, i) => {
        input.value = state.weights[i];
      });
      updateWeightLabels();
      refreshModel();
      renderLayerList();
      renderLegend();
    });
    wrap.appendChild(btn);
  });
}

function buildIndexChips() {
  const wrap = $("#indexChips");
  wrap.innerHTML = "";
  state.meta.indices.forEach((idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `chip-btn${state.index === idx.key ? " active" : ""}`;
    btn.dataset.index = idx.key;
    btn.textContent = state.lang === "az" ? idx.az : idx.en;
    btn.addEventListener("click", () => {
      state.index = idx.key;
      $$("#indexChips .chip-btn").forEach((b) => b.classList.toggle("active", b.dataset.index === idx.key));
      renderDynamics();
    });
    wrap.appendChild(btn);
  });
}

function buildDistrictSelect() {
  const select = $("#districtSelect");
  select.innerHTML = `<option value="">${t("regional")}</option>`;
  (state.meta.districts || []).forEach((d) => {
    const opt = document.createElement("option");
    opt.value = d.name;
    opt.textContent = d.name;
    select.appendChild(opt);
  });
  select.value = state.seriesDistrict;
  select.addEventListener("change", () => {
    state.seriesDistrict = select.value;
    renderDynamics();
  });
}

function buildPhaseLegend() {
  const wrap = $("#phaseLegend");
  wrap.innerHTML = "";
  (state.meta.phases || []).forEach((p) => {
    const item = document.createElement("span");
    item.className = "phase-item";
    const name = state.lang === "az" ? p.az : p.en;
    item.innerHTML = `<span class="phase-swatch" style="background:${PHASE_COLORS[p.key]}"></span><span>${name}</span>`;
    wrap.appendChild(item);
  });
}

const LABEL_OFFSETS = {
  Xankəndi: [-38, 6],
  Şuşa: [30, 20],
  Xocalı: [10, -18],
  Xocavənd: [16, 4],
  Ağdam: [8, -10],
};

function buildDistrictMarkers() {
  if (!map) return;
  if (markerLayer) markerLayer.clearLayers();
  (state.meta.districts || []).forEach((d) => {
    const [ox, oy] = LABEL_OFFSETS[d.name] || [0, 0];
    const marker = L.marker([d.lat, d.lon], {
      icon: L.divIcon({
        className: "district-marker",
        html: `<span class="district-label" style="transform:translate(calc(-50% + ${ox}px), calc(-50% + ${oy}px))"><span class="dot" style="background:${districtColor(d.name)}"></span>${d.name}</span>`,
        iconSize: [0, 0],
      }),
      keyboard: false,
    });
    marker.on("click", () => selectDistrict(d.name));
    marker.addTo(markerLayer);
  });

  (state.mining?.sites || []).forEach((site) => {
    const marker = L.marker([site.lat, site.lon], {
      icon: L.divIcon({ className: "mining-marker", html: '<span class="mining-pin"></span>', iconSize: [12, 12] }),
      zIndexOffset: 400,
    });
    marker.bindPopup(`
      <b>${site.name}</b>
      <div class="popup-row"><span>${state.lang === "az" ? "Resurs" : "Commodity"}</span><span>${pick(site, "commodity")}</span></div>
      <div class="popup-row"><span>${state.lang === "az" ? "Status" : "Status"}</span><span>${pick(site, "status")}</span></div>
      <div class="popup-row"><span>${state.lang === "az" ? "Sahə" : "Area"}</span><span>${fmt(site.area_ha)} ${t("ha")}</span></div>
      <div class="popup-row"><span>${state.lang === "az" ? "Təsir" : "Impact"}</span></div>
      <div style="font-size:10.5px;color:#9fb3b1;margin-top:2px">${pick(site, "impact")}</div>`);
    marker.addTo(markerLayer);
  });
}

function districtColor(name) {
  const d = (state.districts || []).find((x) => x.name === name);
  if (!d) return "#5f7375";
  const cls = (state.classes || []).find((c) => c.key === d.class);
  return cls ? cls.color : "#5f7375";
}

/* ------------------------------------------------------------------ */
/* Map                                                                 */
/* ------------------------------------------------------------------ */

function initMap() {
  map = L.map("map", {
    zoomControl: false,
    attributionControl: true,
    minZoom: 7,
    maxZoom: 12,
  }).setView([39.7, 46.8], 8);

  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    { attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ", maxZoom: 16 }
  ).addTo(map);

  map.createPane("labels");
  map.getPane("labels").style.zIndex = 320;
  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    { pane: "labels", maxZoom: 16, opacity: 0.75 }
  ).addTo(map);

  L.control.zoom({ position: "bottomright" }).addTo(map);
  L.control.scale({ position: "bottomright", imperial: false, maxWidth: 110 }).addTo(map);

  map.createPane("grid");
  map.getPane("grid").style.zIndex = 350;
  gridLayer = L.layerGroup().addTo(map);
  markerLayer = L.layerGroup().addTo(map);

  aoiLayer = L.polygon(state.meta.aoi, {
    color: "#35d0ba",
    weight: 1.2,
    dashArray: "5 5",
    fill: false,
    opacity: 0.7,
    interactive: false,
  }).addTo(map);

  map.fitBounds(aoiLayer.getBounds(), { padding: [26, 26] });
  mapReady = true;

  map.on("click", () => {
    state.selectedDistrict = null;
    renderDistrictDetail(null);
  });
}

function hazardColor(value) {
  const bins = [20, 40, 60, 80];
  const classes = state.classes || state.meta.classes;
  for (let i = 0; i < bins.length; i++) {
    if (value < bins[i]) return classes[i].color;
  }
  return classes[4].color;
}

function renderMap() {
  if (!mapReady || !state.grid) return;
  gridLayer.clearLayers();
  const layerIdx = state.meta.layers.findIndex((l) => l.key === state.hazard);
  const cellClass = Object.fromEntries((state.classes || state.meta.classes).map((c) => [c.key, c]));

  state.grid.cells.forEach((cell) => {
    const district = state.meta.districts[cell.d];
    let color;
    let value;
    if (state.hazard === "risk") {
      color = (cellClass[cell.k] || state.meta.classes[4]).color;
      value = cell.r;
    } else {
      value = cell.v[layerIdx];
      color = hazardColor(value);
    }
    const half = cell.s / 2;
    const rect = L.rectangle(
      [[cell.lat - half, cell.lon - half], [cell.lat + half, cell.lon + half]],
      {
        pane: "grid",
        stroke: false,
        fillColor: color,
        fillOpacity: state.hazard === "risk" ? 0.62 : 0.68,
        className: "risk-cell",
      }
    );
    const label = state.hazard === "risk" ? t("riskIndexShort") : layerName(state.meta.layers[layerIdx]);
    rect.bindTooltip(
      `<b>${district ? district.name : ""}</b><br>${label}: ${fmt(value, 1)}`,
      { sticky: true, direction: "top", opacity: 1, className: "risk-tooltip" }
    );
    if (district) rect.on("click", () => selectDistrict(district.name));
    rect.addTo(gridLayer);
  });

  buildDistrictMarkers();
}

function selectDistrict(name) {
  state.selectedDistrict = name;
  renderDistrictDetail(name);
  const d = (state.meta.districts || []).find((x) => x.name === name);
  if (d && map) map.panTo([d.lat, d.lon], { animate: true, duration: 0.4 });
}

/* ------------------------------------------------------------------ */
/* Renderers                                                           */
/* ------------------------------------------------------------------ */

function renderAbout() {
  const a = state.meta && state.meta.about;
  if (!a) return;
  const lang = state.lang;
  const pick = (obj, key) => obj[`${key}_${lang}`] ?? obj[`${key}_az`] ?? "";
  const item = (obj) => obj[lang] ?? obj.az ?? "";

  $("#aboutHero").innerHTML = `
    <div>
      <span class="chip">${esc(pick(a, "program"))}</span>
      <h2>${esc(t("projectFull"))}</h2>
      <p class="about-lead">${esc(pick(a, "scope"))}</p>
      <div class="about-inst">${esc(pick(a, "institution"))}</div>
    </div>
    <div class="about-stats">
      ${a.stats.map((s) => `<div class="about-stat"><b>${esc(s.value)}</b><span>${esc(pick(s, "label"))}</span></div>`).join("")}
    </div>`;

  $("#aboutGoalCard").innerHTML = `<h3>${t("aboutGoal")}</h3><p>${esc(pick(a, "goal"))}</p>`;
  $("#aboutTasksCard").innerHTML = `<h3>${t("aboutTasks")}</h3><ol class="about-list about-list--num">${a.tasks.map((x) => `<li>${esc(item(x))}</li>`).join("")}</ol>`;
  $("#aboutExpectedCard").innerHTML = `<h3>${t("aboutExpected")}</h3><ul class="about-list about-list--check">${a.expected.map((x) => `<li>${esc(item(x))}</li>`).join("")}</ul>`;
  $("#aboutMethodsCard").innerHTML = `<h3>${t("aboutMethods")}</h3><div class="about-methods">${a.methods.map((m) => `<div class="about-method"><b>${esc(pick(m, "title"))}</b><p>${esc(pick(m, "body"))}</p></div>`).join("")}</div>`;
  $("#aboutPhasesCard").innerHTML = `<h3>${t("aboutPhases")}</h3><div class="about-phases">${a.phases.map((p) => `<div class="about-phase"><div class="period">${esc(p.period)}</div><b>${esc(pick(p, "title"))}</b><p>${esc(pick(p, "body"))}</p></div>`).join("")}</div>`;
}

function renderAll() {
  renderMap();
  renderLegend();
  renderKPIs();
  renderTopDistricts();
  renderDistrictDetail(state.selectedDistrict);
  renderModel();
  renderDynamics();
  renderData();
  renderAbout();
  renderReport();
}

function renderKPIs() {
  if (!state.summary) return;
  const s = state.summary;
  $("#kpiArea").textContent = fmt(s.total_area_km2);
  $("#kpiHigh").innerHTML = `${fmt(s.high_risk_share, 1)}<small>%</small>`;
  $("#kpiCritical").textContent = fmt(s.critical_km2);
  $("#kpiMining").textContent = fmt(s.mining_sites);
}

function renderTopDistricts() {
  const wrap = $("#topDistricts");
  wrap.innerHTML = "";
  if (!state.districts) return;
  state.districts.slice(0, 6).forEach((d, i) => {
    const cls = (state.classes || []).find((c) => c.key === d.class);
    const row = document.createElement("div");
    row.className = "rank-row";
    row.innerHTML = `
      <span class="rank-index">${String(i + 1).padStart(2, "0")}</span>
      <span class="rank-name">${d.name}</span>
      <span class="rank-score">${fmt(d.risk, 1)}</span>
      <span class="rank-track"><span style="width:${d.risk}%;background:${cls ? cls.color : "#35d0ba"}"></span></span>`;
    row.addEventListener("click", () => selectDistrict(d.name));
    wrap.appendChild(row);
  });
}

function renderDistrictDetail(name) {
  const wrap = $("#districtDetail");
  if (!name) {
    wrap.className = "detail-empty";
    wrap.textContent = t("selectDistrict");
    return;
  }
  const d = (state.districts || []).find((x) => x.name === name);
  if (!d) return;
  const cls = (state.classes || []).find((c) => c.key === d.class) || { color: "#35d0ba" };
  const driver = state.meta.layers.find((l) => l.key === d.top_driver);
  wrap.className = "";
  wrap.innerHTML = `
    <div class="detail-name">${d.name}</div>
    <div class="detail-sub">${d.region} · ${fmt(d.area_km2)} km²</div>
    <div class="detail-score">
      <b style="color:${cls.color}">${fmt(d.risk, 1)}</b>
      <span>${className(cls)} · ${t("riskIndexShort")}</span>
    </div>
    <div class="detail-bars">
      ${state.meta.layers
        .map((l) => {
          const v = d.layers[l.key];
          return `<div class="detail-bar-row">
            <span>${layerName(l)}</span>
            <span class="bar"><span style="width:${v}%;background:${LAYER_COLORS[l.key]}"></span></span>
            <span class="val">${fmt(v, 0)}</span>
          </div>`;
        })
        .join("")}
    </div>
    <div class="detail-meta">
      <span>${t("riskArea")}: <b>${fmt(d.risk_area_km2)} km²</b></span>
      <span>${t("topDriver")}: <b>${driver ? layerName(driver) : d.top_driver}</b></span>
      <span>${t("regionLabel")}: <b>${d.region}</b></span>
    </div>`;
}

function renderModel() {
  if (!state.summary) return;
  const s = state.summary;
  $("#modelMean").textContent = `${t("modelMean")}: ${fmt(s.mean_risk, 1)}`;

  const kpis = [
    [fmt(s.mean_risk, 1), t("modelMean")],
    [`${fmt(s.high_risk_share, 1)}%`, t("modelHigh")],
    [`${fmt(s.critical_km2)} km²`, t("modelCritical")],
    [fmt(s.priority_districts), t("modelDistricts")],
  ];
  $("#modelKpis").innerHTML = kpis
    .map(([v, l]) => `<div class="model-kpi"><b>${v}</b><span>${l}</span></div>`)
    .join("");

  const legend = $("#modelLegend");
  legend.innerHTML = "";
  (state.classes || state.meta.classes).forEach((cls) => {
    const row = document.createElement("div");
    row.className = "legend-row";
    row.innerHTML = `<span class="legend-swatch" style="background:${cls.color}"></span><span>${className(cls)}</span><span class="legend-range">${fmt(cls.min, 0)}–${fmt(cls.max, 0)}</span>`;
    legend.appendChild(row);
  });

  renderRankChart();
  renderDistrictTable();
}

function renderRankChart() {
  if (!state.districts) return;
  const rows = [...state.districts];
  const ctx = $("#rankChart").getContext("2d");
  if (charts.rank) charts.rank.destroy();
  charts.rank = new Chart(ctx, {
    type: "bar",
    data: {
      labels: rows.map((d) => d.name),
      datasets: [
        {
          data: rows.map((d) => d.risk),
          backgroundColor: rows.map((d) => {
            const cls = (state.classes || []).find((c) => c.key === d.class);
            return cls ? cls.color : "#35d0ba";
          }),
          borderRadius: 2,
          barThickness: 12,
        },
      ],
    },
    options: {
      indexAxis: "y",
      maintainAspectRatio: false,
      responsive: true,
      animation: { duration: 320 },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (item) => {
              const d = rows[item.dataIndex];
              const cls = (state.classes || []).find((c) => c.key === d.class);
              return `${t("riskIndexShort")}: ${fmt(d.risk, 1)} · ${cls ? className(cls) : ""}`;
            },
          },
        },
      },
      scales: {
        x: {
          min: 0,
          max: Math.max(60, Math.ceil(Math.max(...rows.map((d) => d.risk)) / 10) * 10),
          grid: { color: "rgba(255,255,255,0.05)" },
          ticks: { font: { family: "ui-monospace, monospace", size: 9.5 } },
        },
        y: { grid: { display: false }, ticks: { font: { size: 10.5 } } },
      },
    },
  });
}

function renderDistrictTable() {
  const tbody = $("#districtTable tbody");
  if (!state.districts) return;
  tbody.innerHTML = state.districts
    .map((d) => {
      const cls = (state.classes || []).find((c) => c.key === d.class) || { color: "#35d0ba" };
      const driver = state.meta.layers.find((l) => l.key === d.top_driver);
      return `<tr>
        <td class="name">${d.name}</td>
        <td><span class="class-pill"><i style="background:${cls.color}"></i>${className(cls)}</span></td>
        <td class="num">${fmt(d.risk, 1)}</td>
        <td class="num">${fmt(d.risk_area_km2)}</td>
        <td>${driver ? layerName(driver) : d.top_driver}</td>
      </tr>`;
    })
    .join("");
}

/* ------------------------------------------------------------------ */
/* Dynamics                                                            */
/* ------------------------------------------------------------------ */

function renderDynamics() {
  if (!state.timeseries) return;
  const ts = state.timeseries;
  const idx = ts.indices.find((i) => i.key === state.index) || ts.indices[0];
  const info = state.meta.indices.find((i) => i.key === idx.key);
  const method = (state.meta.methods || []).find((m) => m.key === idx.key);

  const fullName = state.lang === "az" ? idx.name_az : idx.name_en;
  const desc = method ? (state.lang === "az" ? method.az : method.en) : "";
  $("#indexInfo").innerHTML = `
    <div class="full-name">${fullName}</div>
    ${desc ? `<div class="desc">${desc}</div>` : ""}
    ${method ? `<div class="formula">${method.formula}</div>` : ""}
    <div class="desc">${state.lang === "az" ? "Regional orta göstərici və seçilmiş rayon üzrə müqayisə." : "Regional mean and comparison with a selected district."}</div>`;

  const phaseList = $("#phaseList");
  phaseList.innerHTML = "";
  (ts.phases || []).forEach((p) => {
    const row = document.createElement("div");
    row.className = "phase-row";
    row.innerHTML = `<span class="phase-swatch" style="background:${PHASE_COLORS[p.key]}"></span><span>${state.lang === "az" ? p.az : p.en}</span><span class="yrs">${p.from}–${p.to}</span>`;
    phaseList.appendChild(row);
  });

  const regional = idx.series;
  const districtSeries = state.seriesDistrict ? ts.districts[state.seriesDistrict]?.[idx.key] : null;
  const last = regional[regional.length - 1];

  $("#deltaRow").innerHTML = `
    <div class="delta ${idx.change_1990_2020 < 0 ? "down" : "up"}"><b>${idx.change_1990_2020 > 0 ? "+" : ""}${fmt(idx.change_1990_2020, 3)}</b><span>${t("changePre")}</span></div>
    <div class="delta ${idx.change_2020_2024 < 0 ? "down" : "up"}"><b>${idx.change_2020_2024 > 0 ? "+" : ""}${fmt(idx.change_2020_2024, 3)}</b><span>${t("changePost")}</span></div>
    <div class="delta"><b>${fmt(last, idx.unit === "°C" ? 1 : 3)}${idx.unit ? " " + idx.unit : ""}</b><span>${t("value2024")}</span></div>`;

  const ctx = $("#indexChart").getContext("2d");
  if (charts.index) charts.index.destroy();
  const datasets = [
    {
      label: t("regional"),
      data: regional,
      borderColor: "#35d0ba",
      backgroundColor: "rgba(53, 208, 186, 0.10)",
      borderWidth: 2,
      pointRadius: 2.5,
      pointBackgroundColor: "#35d0ba",
      tension: 0.32,
      fill: true,
    },
  ];
  if (districtSeries) {
    datasets.push({
      label: state.seriesDistrict,
      data: districtSeries,
      borderColor: "#f0b429",
      backgroundColor: "transparent",
      borderWidth: 1.6,
      borderDash: [5, 4],
      pointRadius: 0,
      tension: 0.32,
    });
  }

  charts.index = new Chart(ctx, {
    type: "line",
    data: { labels: ts.years, datasets },
    options: {
      maintainAspectRatio: false,
      responsive: true,
      animation: { duration: 320 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { labels: { boxWidth: 14, boxHeight: 2, font: { size: 10 } } },
        phaseBands: { phases: ts.phases, years: ts.years },
        tooltip: {
          callbacks: {
            label: (item) => `${item.dataset.label}: ${fmt(item.parsed.y, idx.unit === "°C" ? 2 : 3)}${idx.unit ? " " + idx.unit : ""}`,
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { font: { family: "ui-monospace, monospace", size: 9.5 } } },
        y: {
          grid: { color: "rgba(255,255,255,0.05)" },
          ticks: { font: { family: "ui-monospace, monospace", size: 9.5 } },
          title: { display: !!idx.unit, text: idx.unit, font: { size: 9.5 } },
        },
      },
    },
  });

  renderLandCover();
  renderHotspots();
}

function renderLandCover() {
  if (!state.landcover) return;
  const lc = state.landcover;
  const ctx = $("#landCoverChart").getContext("2d");
  if (charts.landcover) charts.landcover.destroy();
  charts.landcover = new Chart(ctx, {
    type: "bar",
    data: {
      labels: lc.years,
      datasets: lc.categories.map((cat, i) => ({
        label: state.lang === "az" ? cat.az : cat.en,
        data: lc.rows.map((r) => r.values[i]),
        backgroundColor: cat.color,
        borderWidth: 0,
        borderRadius: 1,
      })),
    },
    options: {
      maintainAspectRatio: false,
      responsive: true,
      animation: { duration: 320 },
      plugins: {
        legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, font: { size: 9.5 } } },
        tooltip: {
          callbacks: {
            label: (item) => `${item.dataset.label}: ${fmt(item.parsed.y)} km²`,
          },
        },
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { font: { family: "ui-monospace, monospace", size: 9.5 } } },
        y: { stacked: true, grid: { color: "rgba(255,255,255,0.05)" }, ticks: { font: { family: "ui-monospace, monospace", size: 9.5 } } },
      },
    },
  });

  const tbody = $("#landCoverTable tbody");
  tbody.innerHTML = lc.changes
    .map((c) => {
      const cat = lc.categories.find((x) => x.key === c.key);
      const positive = c.delta_km2 > 0;
      return `<tr>
        <td class="name"><span class="class-pill"><i style="background:${cat.color}"></i>${state.lang === "az" ? c.az : c.en}</span></td>
        <td class="num" style="color:${positive ? "#e8743b" : "#35d0ba"}">${positive ? "+" : ""}${fmt(c.delta_km2)}</td>
        <td class="num" style="color:${positive ? "#e8743b" : "#35d0ba"}">${positive ? "+" : ""}${fmt(c.delta_pct, 1)}%</td>
      </tr>`;
    })
    .join("");
}

function renderHotspots() {
  const wrap = $("#hotspotList");
  if (!state.mining) return;
  wrap.innerHTML = `<div class="panel-head" style="margin:2px 0 4px">${t("hotspots")}</div>` +
    state.mining.forest_hotspots
      .map((h) => `<div class="hotspot-row"><span>${h.name}</span><span class="ha">${fmt(h.loss_ha)} ${t("ha")}</span></div>`)
      .join("");
}

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

function renderData() {
  if (!state.catalog) return;
  $("#sceneCount").textContent = fmt(state.catalog.total_scenes);
  const tbody = $("#catalogTable tbody");
  tbody.innerHTML = state.catalog.datasets
    .map((d) => {
      const status = pick(d, "status");
      const statusClass = /davam|qismən|rəqəmsal|ongoing|partial|digit/i.test(status) ? "warn" : "ok";
      return `<tr>
        <td class="name">${state.lang === "az" ? d.az : d.en}</td>
        <td>${pick(d, "type")}</td>
        <td class="mono" style="font-size:10px">${d.period}</td>
        <td class="mono" style="font-size:10px">${d.resolution}</td>
        <td class="num">${fmt(d.scenes)}</td>
        <td><span class="pill ${statusClass}">${status}</span></td>
      </tr>`;
    })
    .join("");

  const methods = $("#methodGrid");
  methods.innerHTML = (state.meta.methods || [])
    .map((m) => `<div class="method-card">
      <div class="method-key">${m.key.toUpperCase()}</div>
      <div class="method-formula">${m.formula}</div>
      <div class="method-desc">${state.lang === "az" ? m.az : m.en}</div>
    </div>`)
    .join("");

  const mining = $("#miningList");
  mining.innerHTML = (state.mining?.sites || [])
    .map((m) => `<div class="mining-item">
      <div class="mining-top"><span class="mining-name">${m.name}</span><span class="mining-ha">${fmt(m.area_ha)} ${t("ha")}</span></div>
      <div class="mining-sub">${pick(m, "commodity")} · ${pick(m, "status")}</div>
      <div class="mining-impact">${pick(m, "impact")}</div>
    </div>`)
    .join("");
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

async function renderReport(force = false) {
  if (!state.reportDirty && !force && state.report) {
    paintReport();
    return;
  }
  try {
    state.report = await fetchJSON(`/api/report?w=${weightsQuery()}`);
    state.reportDirty = false;
    paintReport();
  } catch (err) {
    console.error(err);
    toast(t("error"));
  }
}

function paintReport() {
  const r = state.report;
  if (!r) return;
  const s = r.kpis;
  $("#reportKpis").innerHTML = [
    [fmt(s.total_area_km2), t("kpiArea")],
    [fmt(s.mean_risk, 1), t("modelMean")],
    [`${fmt(s.high_risk_share, 1)}%`, t("modelHigh")],
    [`${fmt(s.critical_km2)} km²`, t("modelCritical")],
  ]
    .map(([v, l]) => `<div class="report-kpi"><b>${v}</b><span>${l}</span></div>`)
    .join("");

  $("#reportBody").innerHTML = r.sections
    .map((sec) => `<div class="report-section"><h3>${state.lang === "az" ? sec.title_az : sec.title_en}</h3><p>${state.lang === "az" ? sec.body_az : sec.body_en}</p></div>`)
    .join("");

  const when = new Date(r.generated);
  $("#reportMeta").textContent = `${t("generated")}: ${when.toLocaleString(state.lang === "az" ? "az-AZ" : "en-US")} · ${t("weightsLabel")}: ${r.weights.map((w) => `${layerName(w)} ${Math.round(w.weight)}%`).join(" · ")}`;
  $("#reportFoot").innerHTML = `<span>${t("institution")} · ${t("reportFoot")}</span><span>${t("dataNote")}</span>`;
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function bindEvents() {
  $$(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
  });

  $$(".lang-switch button").forEach((btn) => {
    btn.addEventListener("click", () => setLang(btn.dataset.lang));
  });

  $("#btnReset").addEventListener("click", () => {
    if (map && aoiLayer) map.fitBounds(aoiLayer.getBounds(), { padding: [26, 26] });
  });

  $("#btnModelReset").addEventListener("click", () => {
    state.weights = [...PRESETS.balanced];
    $$("#weightSliders input[type=range]").forEach((input, i) => {
      input.value = state.weights[i];
    });
    updateWeightLabels();
    refreshModel();
    renderLayerList();
    renderLegend();
  });

  $("#btnModelApply").addEventListener("click", () => switchView("map"));

  $("#btnExportCsv").addEventListener("click", (e) => {
    if (STATIC_MODE) {
      e.preventDefault();
      StaticAPI.downloadCsv(state.weights);
      return;
    }
    window.location.href = `/api/export/districts.csv?w=${weightsQuery()}`;
  });

  $("#btnCsvReport").addEventListener("click", (e) => {
    if (STATIC_MODE) {
      e.preventDefault();
      StaticAPI.downloadCsv(state.weights);
      return;
    }
    e.currentTarget.href = `/api/export/districts.csv?w=${weightsQuery()}`;
  });
  $("#btnGeoJson").addEventListener("click", (e) => {
    if (STATIC_MODE) {
      e.preventDefault();
      StaticAPI.downloadGeoJson(state.weights);
      return;
    }
    e.currentTarget.href = `/api/export/risk.geojson?w=${weightsQuery()}`;
  });

  $("#btnPrint").addEventListener("click", () => window.print());

  const btnAboutMap = $("#btnAboutMap");
  if (btnAboutMap) btnAboutMap.addEventListener("click", () => switchView("map"));
}

function switchView(view) {
  state.view = view;
  $$(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === view));
  $$(".view").forEach((sec) => sec.classList.toggle("active", sec.id === `view-${view}`));
  if (view === "map") {
    setTimeout(() => {
      if (!mapReady) {
        initMap();
        renderMap();
      }
      if (map) map.invalidateSize();
    }, 60);
  }
  if (view === "model") renderModel();
  if (view === "report") renderReport();
  if (view === "dynamics") renderDynamics();
}

function setLang(lang) {
  state.lang = lang;
  document.documentElement.lang = lang;
  $$(".lang-switch button").forEach((b) => b.classList.toggle("active", b.dataset.lang === lang));
  I18N.az.projectFull = state.meta.project.az;
  I18N.en.projectFull = state.meta.project.en;
  I18N.az.institution = state.meta.project.institution_az;
  I18N.en.institution = state.meta.project.institution_en;
  applyI18n();
  buildStaticUI();
  renderAll();
  if (state.view === "report") renderReport(true);
}

function applyI18n() {
  $$("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.title = `${t("projectFull")} — ${t("appTitle")}`;
}

/* Phase bands plugin */
const phaseBandsPlugin = {
  id: "phaseBands",
  beforeDatasetsDraw(chart, _args, opts) {
    if (!opts || !opts.phases || !opts.years) return;
    const { ctx, chartArea, scales } = chart;
    if (!chartArea || !scales.x) return;
    const half = (scales.x.getPixelForValue(1) - scales.x.getPixelForValue(0)) / 2;
    opts.phases.forEach((p) => {
      const i0 = opts.years.indexOf(p.from);
      const i1 = opts.years.indexOf(p.to);
      if (i0 < 0 || i1 < 0) return;
      const x0 = scales.x.getPixelForValue(i0) - half;
      const x1 = scales.x.getPixelForValue(i1) + half;
      ctx.save();
      ctx.fillStyle = PHASE_COLORS[p.key] || "rgba(255,255,255,0.03)";
      ctx.fillRect(x0, chartArea.top, x1 - x0, chartArea.bottom - chartArea.top);
      ctx.restore();
    });
  },
};

Chart.register(phaseBandsPlugin);
Chart.defaults.color = "#8ba1a3";
Chart.defaults.font.size = 10.5;
Chart.defaults.borderColor = "rgba(255,255,255,0.06)";

init();
