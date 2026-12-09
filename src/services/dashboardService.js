/**
 * Dashboard Service — satu sumber data real-time terpadu (Single Source of Truth)
 * untuk Dashboard Admin, Radar Peta, Portal Warga, dan Landing Page.
 *
 * - Jika backend sedang menjalankan simulasi (`api_source === 'simulation'`), data simulasi dipakai penuh.
 * - Jika backend sudah menyajikan data live Open-Meteo, data backend dipakai penuh.
 * - Jika backend sedang fallback mock (`1250 m³/s` / `18.5 mm` atau `mock-*`) atau offline,
 *   otomatis menyelaraskan ke Open-Meteo Weather & Flood live dan menghitung ulang risiko 25 desa
 *   dengan rumus yang identik dengan backend agar seluruh halaman selalu 100% konsisten.
 */

import { apiFetch } from './api';
import {
  getVillages,
  syncFloodRealtime,
  fetchOpenMeteoWeatherDirect,
  fetchOpenMeteoDischargeDirect,
} from './floodService';

const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedVillageMeta = null;
let cachedVillageMetaAt = 0;
let inFlightVillageMeta = null;

let cachedDirectLive = null;
let cachedDirectLiveAt = 0;
let inFlightDirectLive = null;

let lastHydratedSnapshot = null;
let backendSyncAttempted = false;

export function normalizeVillageKey(name) {
  const clean = (name || '').replace(/^Desa\s+/i, '').trim().toLowerCase();
  if (clean === 'kadungrejo') return 'kedungrejo';
  return clean;
}

function determineRiskLevel(prob) {
  if (prob >= 76) return 'awas';
  if (prob >= 51) return 'tinggi';
  if (prob >= 25) return 'sedang';
  return 'rendah';
}

// Formula identik dengan app/services/flood_engine.py
function computeVillageRisk(elevIndex, historyScore, dischargeM3s, precipMm, accum6h) {
  const elev = Number(elevIndex ?? 18);
  const hist = Number(historyScore ?? 50);
  const sDebit = Math.min(100, Math.max(0, (Number(dischargeM3s || 0) / 1500) * 100));
  const acc = accum6h != null ? Number(accum6h) : Number(precipMm || 0) * 4;
  const sHujan = Math.min(100, Math.max(0, (Number(precipMm || 0) / 25) * 50 + (acc / 75) * 50));
  const sElevasi = Math.max(0, Math.min(100, (40 - elev) * 3));
  const sHistori = Math.max(0, Math.min(100, hist));
  const prob = Number(
    Math.max(0, Math.min(100, 0.35 * sDebit + 0.3 * sHujan + 0.2 * sElevasi + 0.15 * sHistori)).toFixed(2)
  );
  return {
    probability: prob,
    risk_level: determineRiskLevel(prob),
  };
}

function isSimulationSnapshot(snapshot) {
  const wSrc = snapshot?.weather?.api_source || '';
  const dSrc = snapshot?.discharge?.api_source || '';
  return wSrc === 'simulation' || dSrc === 'simulation';
}

function isMockSnapshot(snapshot) {
  if (!snapshot) return true;
  if (isSimulationSnapshot(snapshot)) return false;
  const wSrc = snapshot?.weather?.api_source || '';
  const dSrc = snapshot?.discharge?.api_source || '';
  if (wSrc.startsWith('mock') || dSrc.startsWith('mock')) return true;
  if (
    !wSrc &&
    !dSrc &&
    Number(snapshot?.discharge?.discharge_m3s) === 1250 &&
    Number(snapshot?.weather?.precipitation_mm) === 18.5
  ) {
    return true;
  }
  if (!snapshot?.discharge || snapshot?.discharge?.discharge_m3s == null) return true;
  return false;
}

async function loadVillageMetaMap() {
  if (cachedVillageMeta && Date.now() - cachedVillageMetaAt < CACHE_TTL_MS) {
    return cachedVillageMeta;
  }
  if (inFlightVillageMeta) return inFlightVillageMeta;

  inFlightVillageMeta = getVillages()
    .then((list) => {
      if (!Array.isArray(list)) return cachedVillageMeta || {};
      const map = {};
      list.forEach((v) => {
        const key = normalizeVillageKey(v.name);
        if (key && !map[key]) {
          map[key] = {
            id: v.id,
            name: (v.name || '').replace(/^Desa\s+/i, '').trim(),
            latitude: v.latitude != null ? Number(v.latitude) : null,
            longitude: v.longitude != null ? Number(v.longitude) : null,
            elevation_index: v.elevation_index != null ? Number(v.elevation_index) : null,
            history_score: v.history_score != null ? Number(v.history_score) : null,
            current_probability: v.current_probability != null ? Number(v.current_probability) : null,
            current_risk_level: v.current_risk_level || null,
          };
        }
      });
      cachedVillageMeta = map;
      cachedVillageMetaAt = Date.now();
      return map;
    })
    .catch(() => cachedVillageMeta || {})
    .finally(() => {
      inFlightVillageMeta = null;
    });

  return inFlightVillageMeta;
}

async function loadDirectOpenMeteo(force = false) {
  if (!force && cachedDirectLive && Date.now() - cachedDirectLiveAt < CACHE_TTL_MS) {
    return cachedDirectLive;
  }
  if (!force && inFlightDirectLive) return inFlightDirectLive;

  inFlightDirectLive = Promise.all([
    fetchOpenMeteoWeatherDirect(-7.1282, 112.1039),
    fetchOpenMeteoDischargeDirect(-7.12, 112.08),
  ])
    .then(([weather, discharge]) => {
      const nowStr = new Date().toISOString();
      const result = {
        weather: { ...weather, recorded_at: nowStr },
        discharge: { ...discharge, recorded_at: nowStr },
      };
      cachedDirectLive = result;
      cachedDirectLiveAt = Date.now();
      return result;
    })
    .catch(() => cachedDirectLive)
    .finally(() => {
      inFlightDirectLive = null;
    });

  return inFlightDirectLive;
}

function triggerBackgroundBackendSync() {
  if (backendSyncAttempted) return;
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('access_token') : null;
  if (!token || token.startsWith('demo-') || token.startsWith('sigab-')) return;
  backendSyncAttempted = true;
  syncFloodRealtime().catch(() => {
    // Abaikan jika user bukan admin atau server tidak dapat mengakses Open-Meteo
  });
}

function buildKecamatanSummary(villages) {
  const total = villages.length;
  const awasCount = villages.filter((v) => v.risk_level === 'awas').length;
  const tinggiCount = villages.filter((v) => v.risk_level === 'tinggi').length;
  const sedangCount = villages.filter((v) => v.risk_level === 'sedang').length;
  const rendahCount = villages.filter((v) => v.risk_level === 'rendah').length;
  const avgProb =
    total > 0
      ? Number((villages.reduce((sum, v) => sum + Number(v.probability || 0), 0) / total).toFixed(2))
      : 0;

  let overall = 'rendah';
  if (awasCount > 0) overall = 'awas';
  else if (tinggiCount > 0) overall = 'tinggi';
  else if (sedangCount > 0) overall = 'sedang';

  return {
    overall_status: overall,
    average_probability: avgProb,
    awas_count: awasCount,
    tinggi_count: tinggiCount,
    sedang_count: sedangCount,
    rendah_count: rendahCount,
    total_villages: total,
  };
}

export async function hydrateDashboardSnapshot(rawSnapshot, options = {}) {
  const force = Boolean(options?.force);
  const base = rawSnapshot || {
    type: 'dashboard_update',
    timestamp: new Date().toISOString(),
    weather: null,
    discharge: null,
    villages: [],
    shelters: [],
    kecamatan_summary: null,
  };

  // Cek apakah metadata elevasi/histori perlu dilengkapi dari /villages
  const needsMeta =
    !Array.isArray(base.villages) ||
    base.villages.length === 0 ||
    base.villages.some((v) => v.elevation_index == null || v.history_score == null);

  const metaMap = needsMeta ? await loadVillageMetaMap() : cachedVillageMeta || {};

  const simulationActive = isSimulationSnapshot(base);
  const mockDetected = !simulationActive && isMockSnapshot(base);

  let directLive = null;
  if (mockDetected) {
    triggerBackgroundBackendSync();
    directLive = await loadDirectOpenMeteo(force);
  }

  const weather = directLive ? directLive.weather : base.weather;
  const discharge = directLive ? directLive.discharge : base.discharge;

  const rawVillages = Array.isArray(base.villages) && base.villages.length > 0
    ? base.villages
    : Object.values(metaMap);

  const seen = new Set();
  const villages = [];

  rawVillages.forEach((v) => {
    const key = normalizeVillageKey(v.name);
    if (!key || seen.has(key)) return;
    seen.add(key);

    const meta = metaMap[key] || {};
    const displayName = (v.name || meta.name || key).replace(/^Desa\s+/i, '').trim();
    const formattedName = displayName.charAt(0).toUpperCase() + displayName.slice(1);
    const elevRaw = v.elevation_index != null ? v.elevation_index : meta.elevation_index;
    const histRaw = v.history_score != null ? v.history_score : meta.history_score;
    const elevVal = elevRaw != null ? Number(elevRaw) : null;
    const histVal = histRaw != null ? Number(histRaw) : null;

    let prob =
      v.current_probability != null
        ? Number(v.current_probability)
        : Number(v.probability ?? meta.current_probability ?? 0);
    let risk = (
      v.current_risk_level ||
      v.risk_level ||
      meta.current_risk_level ||
      determineRiskLevel(prob)
    ).toLowerCase();

    if (directLive && !simulationActive) {
      const calc = computeVillageRisk(
        elevVal,
        histVal,
        directLive.discharge.discharge_m3s,
        directLive.weather.precipitation_mm,
        directLive.weather.accumulated_6h
      );
      prob = calc.probability;
      risk = calc.risk_level;
    }

    villages.push({
      ...meta,
      ...v,
      name: formattedName,
      cleanName: key,
      latitude: v.latitude != null ? Number(v.latitude) : meta.latitude,
      longitude: v.longitude != null ? Number(v.longitude) : meta.longitude,
      elevation_index: elevVal,
      history_score: histVal,
      probability: prob,
      current_probability: prob,
      risk_level: risk,
      current_risk_level: risk,
      last_calculated_at: directLive ? directLive.weather.recorded_at : v.last_calculated_at || null,
    });
  });

  const hydrated = {
    ...base,
    weather,
    discharge,
    villages,
    kecamatan_summary: directLive
      ? buildKecamatanSummary(villages)
      : base.kecamatan_summary || buildKecamatanSummary(villages),
  };

  lastHydratedSnapshot = hydrated;
  return hydrated;
}

export function getCachedDashboardSnapshot() {
  return lastHydratedSnapshot;
}

export async function fetchDashboardSnapshot(options = {}) {
  const force = Boolean(options?.force);
  try {
    const raw = await apiFetch('/dashboard/realtime');
    return await hydrateDashboardSnapshot(raw, { force });
  } catch (err) {
    // Jika backend tidak terjangkau, tetap sajikan snapshot live Open-Meteo jika memungkinkan
    if (!force && lastHydratedSnapshot) return lastHydratedSnapshot;
    const fallback = await hydrateDashboardSnapshot(null, { force });
    if (fallback?.discharge || fallback?.villages?.length > 0) {
      return fallback;
    }
    throw err;
  }
}

export async function fetchShelters() {
  return apiFetch('/shelters');
}
