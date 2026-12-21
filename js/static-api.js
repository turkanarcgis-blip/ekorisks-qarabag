/* Static-mode API: computes the risk model in the browser for GitHub Pages. */
(() => {
  "use strict";
  if (!window.STATIC_MODE) return;

  const cache = new Map();
  const loadJSON = (path) => {
    if (!cache.has(path)) {
      cache.set(path, fetch(path).then((res) => {
        if (!res.ok) throw new Error(`${path}: ${res.status}`);
        return res.json();
      }));
    }
    return cache.get(path);
  };

  const meta = () => loadJSON("data/meta.json");
  const rawGrid = () => loadJSON("data/grid.json");
  const timeseries = () => loadJSON("data/timeseries.json");
  const landcover = () => loadJSON("data/landcover.json");
  const miningData = () => loadJSON("data/mining.json");
  const catalog = () => loadJSON("data/catalog.json");

  const round = (value, digits = 1) => {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  };

  const n = (value, digits = 0) =>
    Number(value).toLocaleString("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).replace(/,/g, " ");

  function normalizeWeights(weights) {
    const values = weights.map((v) => Math.max(0, Number(v)));
    const total = values.reduce((a, b) => a + b, 0);
    if (total <= 0) return values.map(() => 1 / values.length);
    return values.map((v) => v / total);
  }

  const composite = (values, weights) =>
    round(values.reduce((sum, v, i) => sum + v * weights[i], 0), 1);

  function classBreaks(values) {
    const sorted = [...values].sort((a, b) => a - b);
    if (!sorted.length) return [20, 40, 60, 80];
    const k = 5;
    let centers = [0.1, 0.3, 0.5, 0.7, 0.9].map(
      (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
    );
    for (let iter = 0; iter < 40; iter += 1) {
      const groups = Array.from({ length: k }, () => []);
      for (const value of sorted) {
        let best = 0;
        let bestDistance = Infinity;
        for (let j = 0; j < k; j += 1) {
          const distance = Math.abs(value - centers[j]);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = j;
          }
        }
        groups[best].push(value);
      }
      const next = groups.map((group, j) =>
        group.length ? group.reduce((a, b) => a + b, 0) / group.length : centers[j]
      );
      const stable = next.every((c, j) => Math.abs(c - centers[j]) < 1e-6);
      centers = next;
      if (stable) break;
    }
    centers.sort((a, b) => a - b);
    const breaks = centers.slice(0, 4).map((c, i) => round((c + centers[i + 1]) / 2, 1));
    return new Set(breaks).size < 4 ? [20, 40, 60, 80] : breaks;
  }

  function riskIndex(value, breaks) {
    for (let i = 0; i < breaks.length; i += 1) {
      if (value < breaks[i]) return i;
    }
    return 4;
  }

  function classesPayload(breaks, baseClasses) {
    let lo = 0;
    return baseClasses.map((cls, i) => {
      const hi = i < breaks.length ? breaks[i] : 100;
      const out = { ...cls, min: round(lo, 1), max: round(hi, 1) };
      lo = hi;
      return out;
    });
  }

  function parseWeights(raw, metaData) {
    const fallback = metaData.layers.map((layer) => Number(layer.weight));
    if (!raw) return fallback;
    const parts = raw.split(",").map(Number);
    if (parts.length !== metaData.layers.length || parts.some(Number.isNaN)) return fallback;
    return parts;
  }

  async function gridPayload(weights) {
    const [metaData, raw] = await Promise.all([meta(), rawGrid()]);
    const w = normalizeWeights(weights);
    const risks = raw.cells.map((cell) => composite(cell.v, w));
    const breaks = classBreaks(risks);
    const classes = classesPayload(breaks, metaData.classes);
    const cells = raw.cells.map((cell, i) => ({
      lat: cell.lat,
      lon: cell.lon,
      s: cell.s,
      r: risks[i],
      v: cell.v,
      d: cell.d,
      k: classes[riskIndex(risks[i], breaks)].key,
    }));
    return {
      cells,
      step: raw.step,
      weights: w.map((value) => round(value, 4)),
      breaks,
      classes,
    };
  }

  async function districtStats(weights, breaks = null) {
    const [metaData, raw] = await Promise.all([meta(), rawGrid()]);
    const w = normalizeWeights(weights);
    const risks = raw.cells.map((cell) => composite(cell.v, w));
    const cuts = breaks || classBreaks(risks);
    const classes = classesPayload(cuts, metaData.classes);
    const layerKeys = metaData.layers.map((layer) => layer.key);
    const buckets = metaData.districts.map(() => []);
    raw.cells.forEach((cell) => buckets[cell.d].push(cell));

    const out = [];
    metaData.districts.forEach((district, idx) => {
      const cells = buckets[idx];
      if (!cells.length) return;
      const cellRisks = cells.map((cell) => composite(cell.v, w));
      const mean = cellRisks.reduce((a, b) => a + b, 0) / cellRisks.length;
      const highShare = cellRisks.filter((r) => {
        const key = classes[riskIndex(r, cuts)].key;
        return key === "high" || key === "critical";
      }).length / cellRisks.length;
      const criticalShare = cellRisks.filter(
        (r) => classes[riskIndex(r, cuts)].key === "critical"
      ).length / cellRisks.length;
      const layerMean = {};
      layerKeys.forEach((key, i) => {
        layerMean[key] = round(cells.reduce((sum, cell) => sum + cell.v[i], 0) / cells.length, 1);
      });
      const topDriver = layerKeys.reduce(
        (best, key) => (layerMean[key] > layerMean[best] ? key : best),
        layerKeys[0]
      );
      const cls = classes[riskIndex(mean, cuts)];
      out.push({
        id: idx,
        name: district.name,
        region: district.region,
        lat: district.lat,
        lon: district.lon,
        area_km2: district.area_km2,
        priority: district.priority,
        risk: round(mean, 1),
        class: cls.key,
        class_az: cls.az,
        class_en: cls.en,
        risk_area_km2: Math.round(highShare * district.area_km2),
        critical_area_km2: Math.round(criticalShare * district.area_km2),
        high_share: round(highShare * 100, 1),
        top_driver: topDriver,
        layers: layerMean,
      });
    });
    return out.sort((a, b) => b.risk - a.risk);
  }

  async function summaryPayload(weights, breaks = null) {
    const [metaData, raw, mining] = await Promise.all([meta(), rawGrid(), miningData()]);
    const w = normalizeWeights(weights);
    const risks = raw.cells.map((cell) => composite(cell.v, w));
    const cuts = breaks || classBreaks(risks);
    const classes = classesPayload(cuts, metaData.classes);
    const areas = raw.cells.map(
      (cell) => (cell.s * 111) * (cell.s * 111 * Math.cos((cell.lat * Math.PI) / 180))
    );
    const totalArea = areas.reduce((a, b) => a + b, 0);
    let highArea = 0;
    let criticalArea = 0;
    risks.forEach((risk, i) => {
      const key = classes[riskIndex(risk, cuts)].key;
      if (key === "high" || key === "critical") highArea += areas[i];
      if (key === "critical") criticalArea += areas[i];
    });
    const classCounts = {};
    metaData.classes.forEach((cls) => { classCounts[cls.key] = 0; });
    risks.forEach((risk) => {
      classCounts[classes[riskIndex(risk, cuts)].key] += 1;
    });
    return {
      cells: raw.cells.length,
      total_area_km2: Math.round(totalArea),
      high_risk_km2: Math.round(highArea),
      critical_km2: Math.round(criticalArea),
      high_risk_share: round((100 * highArea) / totalArea, 1),
      mean_risk: round(risks.reduce((a, b) => a + b, 0) / risks.length, 1),
      class_counts: classCounts,
      breaks: cuts,
      mining_sites: mining.sites.length,
      forest_loss_ha: mining.forest_hotspots.reduce((sum, spot) => sum + spot.loss_ha, 0),
      priority_districts: metaData.districts.filter((d) => d.priority).length,
    };
  }

  async function weightsPayload(weights) {
    const metaData = await meta();
    const w = normalizeWeights(weights);
    return metaData.layers.map((layer, i) => ({ ...layer, weight: round(w[i] * 100, 1) }));
  }

  async function reportPayload(weights) {
    const [metaData, grid, stats, s, ts, lc, mining, catalogData] = await Promise.all([
      meta(),
      gridPayload(weights),
      districtStats(weights),
      summaryPayload(weights),
      timeseries(),
      landcover(),
      miningData(),
      catalog(),
    ]);
    const w = normalizeWeights(weights);
    const top = stats.slice(0, 5);
    const topNames = top.map((d) => d.name).join(", ");
    const forest = lc.changes.find((c) => c.key === "forest");
    const built = lc.changes.find((c) => c.key === "builtup");
    const bare = lc.changes.find((c) => c.key === "bare");
    const ndvi = ts.indices.find((i) => i.key === "ndvi");
    const lst = ts.indices.find((i) => i.key === "lst");
    const weightText = metaData.layers
      .map((layer, i) => `${layer.az} ${Math.round(w[i] * 100)}%`)
      .join("; ");
    const weightTextEn = metaData.layers
      .map((layer, i) => `${layer.en} ${Math.round(w[i] * 100)}%`)
      .join("; ");

    const sections = [
      {
        key: "scope",
        title_az: "1. Tədqiqat sahəsi və rəqəmsal baza",
        title_en: "1. Study area and digital database",
        body_az: `Təhlil ${n(s.total_area_km2)} km² sahəni əhatə edən təxmini tədqiqat konturunda, ${grid.step}° (~${(grid.step * 111).toFixed(1)} km) həll qabiliyyətli ${s.cells} analitik hücrə üzərində aparılmışdır. Baza 15 inzibati rayonu, 10 məlumat dəstini və ${n(catalogData.total_scenes)} peyk səhnəsini birləşdirir. Dövrlər: işğaldan əvvəl (1990), işğal dövrü (1991–2020) və post-konflikt bərpa (2021–2024).`,
        body_en: `The analysis covers ${n(s.total_area_km2)} km² within the approximate study outline, using ${s.cells} analytical cells at ${grid.step}° (~${(grid.step * 111).toFixed(1)} km) resolution. The database combines 15 districts, 10 datasets and ${n(catalogData.total_scenes)} satellite scenes. Periods: pre-conflict (1990), occupation (1991–2020) and post-conflict recovery (2021–2024).`,
      },
      {
        key: "model",
        title_az: "2. Çəkili üst-üstə qoyma (Weighted Overlay) modeli",
        title_en: "2. Weighted overlay risk model",
        body_az: `Altı risk faktoru çəkili cəm ilə birləşdirilmişdir: ${weightText}. Orta risk indeksi ${n(s.mean_risk, 1)} təşkil edir; sahənin ${n(s.high_risk_share, 1)}%-i yüksək və kritik sinifə aiddir (${n(s.high_risk_km2)} km²), kritik zona ${n(s.critical_km2)} km²-dir. Ən yüksək riskli rayonlar: ${topNames}.`,
        body_en: `Six risk factors were combined by weighted sum: ${weightTextEn}. The mean risk index is ${n(s.mean_risk, 1)}; ${n(s.high_risk_share, 1)}% of the area falls into the high and critical classes (${n(s.high_risk_km2)} km²), with ${n(s.critical_km2)} km² classified as critical. Highest-risk districts: ${topNames}.`,
      },
      {
        key: "landcover",
        title_az: "3. Torpaq örtüyü və meşə dinamikası",
        title_en: "3. Land cover and forest dynamics",
        body_az: `1990–2024-cü illər aralığında meşə sahəsi ${n(Math.abs(forest.delta_km2))} km² (${n(forest.delta_pct, 1)}%) azalmış, tikinti sahələri ${n(built.delta_km2)} km² (${n(built.delta_pct, 1)}%) artmış, çılpaq səthlər ${n(bare.delta_km2)} km² genişlənmişdir. Meşə itkisinin əsas ocaqları Kəlbəcər, Şuşa–Xocalı və Laçın–Qubadlı massivləridir (ümumi ${n(s.forest_loss_ha)} ha).`,
        body_en: `Between 1990 and 2024 forest area decreased by ${n(Math.abs(forest.delta_km2))} km² (${n(forest.delta_pct, 1)}%), built-up areas grew by ${n(built.delta_km2)} km² (${n(built.delta_pct, 1)}%), and bare surfaces expanded by ${n(bare.delta_km2)} km². The main forest-loss hotspots are the Kalbajar, Shusha–Khojaly and Lachin–Gubadli massifs (${n(s.forest_loss_ha)} ha in total).`,
      },
      {
        key: "mining",
        title_az: "4. Mədən təsiri və çirklənmə",
        title_en: "4. Mining impact and contamination",
        body_az: `4 qanunsuz və ya dayandırılmış mədən sahəsi (Söyüdlü, Vejnəli, Qızılbulaq, Ağduzdağ) xəritələnmişdir. Bu sahələrin ümumi pozulmuş ərazisi ${n(mining.sites.reduce((sum, m) => sum + m.area_ha, 0))} ha-dır. Mədən təsiri meşə itkisi və eroziya göstəriciləri ilə müsbət korrelyasiya göstərir.`,
        body_en: `Four illegal or suspended mining sites (Soyudlu, Vejnali, Gizilbulag, Aghduzdagh) were mapped, with ${n(mining.sites.reduce((sum, m) => sum + m.area_ha, 0))} ha of disturbed land in total. Mining impact correlates positively with forest loss and erosion indicators.`,
      },
      {
        key: "dynamics",
        title_az: "5. Spektral indekslərin dinamikası",
        title_en: "5. Spectral index dynamics",
        body_az: `Regional orta NDVİ 1990–2020-ci illərdə ${ndvi.change_1990_2020 >= 0 ? "+" : ""}${ndvi.change_1990_2020.toFixed(3)} dəyişmiş, 2021–2024-cü illərdə ${ndvi.change_2020_2024 >= 0 ? "+" : ""}${ndvi.change_2020_2024.toFixed(3)} bərpa əlaməti göstərmişdir. Yer səthinin temperaturu (LST) 1990–2020-ci illərdə ${lst.change_1990_2020 >= 0 ? "+" : ""}${lst.change_1990_2020.toFixed(1)} °C artmışdır. NDBİ artımı tikinti və infrastruktur təzyiqini təsdiqləyir.`,
        body_en: `Regional mean NDVI changed by ${ndvi.change_1990_2020 >= 0 ? "+" : ""}${ndvi.change_1990_2020.toFixed(3)} over 1990–2020 and showed a ${ndvi.change_2020_2024 >= 0 ? "+" : ""}${ndvi.change_2020_2024.toFixed(3)} recovery signal in 2021–2024. Land surface temperature (LST) rose by ${lst.change_1990_2020 >= 0 ? "+" : ""}${lst.change_1990_2020.toFixed(1)} °C between 1990 and 2020. The NDBI increase confirms built-up and infrastructure pressure.`,
      },
      {
        key: "recommendations",
        title_az: "6. Tövsiyələr",
        title_en: "6. Recommendations",
        body_az: "1) Kritik zonalarda bərpa işləri və meşəsalma üçün prioritet xəritə hazırlansın. 2) Söyüdlü və Vejnəli sahələrində hidrokimyəvi monitorinq başladılsın. 3) Sel və sürüşmə riski yüksək olan vadilərdə dayanıqlı infrastruktur planlaşdırılsın. 4) Sentinel-2 əsasında 10 m dəqiqliklə rüblük dəyişiklik monitorinqi qurulsun. 5) Nəticələr Dövlət müəssisələri üçün açıq rəqəmsal baza kimi təqdim edilsin.",
        body_en: "1) Prepare a priority map for rehabilitation and reforestation in critical zones. 2) Start hydrochemical monitoring at the Soyudlu and Vejnali sites. 3) Plan resilient infrastructure in valleys with high flood and landslide risk. 4) Establish quarterly change monitoring at 10 m resolution with Sentinel-2. 5) Publish the results as an open digital database for state institutions.",
      },
    ];

    return {
      generated: `${new Date().toISOString().slice(0, 19)}+00:00`,
      weights: await weightsPayload(weights),
      breaks: grid.breaks,
      kpis: s,
      top_districts: top,
      sections,
    };
  }

  const csvCell = (value) => {
    const text = String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };

  function download(content, type, filename) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function downloadCsv(weights) {
    const [metaData, stats] = await Promise.all([meta(), districtStats(weights)]);
    const layerKeys = metaData.layers.map((layer) => layer.key);
    const header = [
      "district", "economic_region", "area_km2", "mean_risk_index", "risk_class",
      "risk_area_km2", "critical_area_km2", "top_driver", ...layerKeys,
    ];
    const rows = stats.map((d) => [
      d.name, d.region, d.area_km2, d.risk, d.class_en,
      d.risk_area_km2, d.critical_area_km2, d.top_driver,
      ...layerKeys.map((key) => d.layers[key]),
    ]);
    const csv = "\uFEFF" + [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
    download(csv, "text/csv;charset=utf-8", "ekorisks_districts.csv");
  }

  async function downloadGeoJson(weights) {
    const [metaData, payload] = await Promise.all([meta(), gridPayload(weights)]);
    const half = payload.step / 2;
    const layerKeys = metaData.layers.map((layer) => layer.key);
    const features = payload.cells.map((cell) => {
      const ring = [
        [cell.lon - half, cell.lat - half], [cell.lon + half, cell.lat - half],
        [cell.lon + half, cell.lat + half], [cell.lon - half, cell.lat + half],
        [cell.lon - half, cell.lat - half],
      ];
      const props = {
        risk: cell.r, class: cell.k,
        district: metaData.districts[cell.d].name,
      };
      layerKeys.forEach((key, i) => { props[key] = cell.v[i]; });
      return {
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [ring] },
        properties: props,
      };
    });
    download(
      JSON.stringify({ type: "FeatureCollection", features }),
      "application/geo+json",
      "ekorisks_grid.geojson"
    );
  }

  async function handle(url) {
    const parsed = new URL(url, location.href);
    const path = parsed.pathname.replace(/^.*\/api\//, "/api/");
    const metaData = await meta();
    const weights = parseWeights(parsed.searchParams.get("w"), metaData);
    switch (path) {
      case "/api/meta":
        return metaData;
      case "/api/grid":
        return gridPayload(weights);
      case "/api/districts": {
        const payload = await gridPayload(weights);
        return {
          breaks: payload.breaks,
          classes: payload.classes,
          districts: await districtStats(weights, payload.breaks),
        };
      }
      case "/api/summary": {
        const payload = await gridPayload(weights);
        return {
          weights: payload.weights,
          breaks: payload.breaks,
          classes: payload.classes,
          summary: await summaryPayload(weights, payload.breaks),
        };
      }
      case "/api/timeseries":
        return timeseries();
      case "/api/landcover":
        return landcover();
      case "/api/mining":
        return miningData();
      case "/api/catalog":
        return catalog();
      case "/api/report":
        return reportPayload(weights);
      default:
        if (path.startsWith("/api/locales/")) {
          return loadJSON(`data/locales/${path.split("/").pop()}.json?v=20261221`);
        }
        throw new Error(`Unknown static endpoint: ${path}`);
    }
  }

  window.StaticAPI = { handle, downloadCsv, downloadGeoJson };
})();
