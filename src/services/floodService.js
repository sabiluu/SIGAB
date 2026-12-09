/**
 * Flood Service — fungsi untuk data banjir & risiko desa.
 */

import { apiFetch } from './api';

export async function getVillages() {
  return apiFetch('/villages');
}

export async function getVillageDetail(id) {
  return apiFetch(`/villages/${id}`);
}

export async function getFloodLatest() {
  return apiFetch('/flood/latest');
}

export async function getFloodHistory(villageId) {
  return apiFetch(`/flood/history/${villageId}`);
}

export async function syncFloodRealtime() {
  return apiFetch('/flood/sync', { method: 'POST', timeout: 30000 });
}

export async function getDirectVillageWeather(lat, lon) {
  const query = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
  });
  return apiFetch(`/flood/weather/external?${query.toString()}`, { timeout: 15000 });
}

export async function fetchOpenMeteoWeatherDirect(lat = -7.1282, lon = 112.1039) {
  const query = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m',
    hourly: 'precipitation',
    timezone: 'Asia/Jakarta',
    forecast_days: '1',
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query.toString()}`);
  if (!response.ok) throw new Error(`Open-Meteo Weather HTTP ${response.status}`);
  const data = await response.json();
  const current = data?.current || {};
  const hourlyPrecip = Array.isArray(data?.hourly?.precipitation) ? data.hourly.precipitation : [];
  const precipNow = Number(current.precipitation || 0);
  const accum6h =
    hourlyPrecip.length >= 6
      ? Number(hourlyPrecip.slice(0, 6).reduce((acc, v) => acc + Number(v || 0), 0).toFixed(2))
      : Number((precipNow * 4).toFixed(2));
  const accum12h =
    hourlyPrecip.length >= 12
      ? Number(hourlyPrecip.slice(0, 12).reduce((acc, v) => acc + Number(v || 0), 0).toFixed(2))
      : Number((precipNow * 8).toFixed(2));

  return {
    precipitation_mm: precipNow,
    accumulated_6h: accum6h,
    accumulated_12h: accum12h,
    temperature_c: Number(current.temperature_2m ?? 28),
    wind_speed_kmh: Number(current.wind_speed_10m ?? 10),
    api_source: 'open-meteo-weather',
    latitude: lat,
    longitude: lon,
  };
}

export async function fetchOpenMeteoDischargeDirect(lat = -7.12, lon = 112.08) {
  const query = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    daily: 'river_discharge',
    forecast_days: '8',
  });
  const response = await fetch(`https://flood-api.open-meteo.com/v1/flood?${query.toString()}`);
  if (!response.ok) throw new Error(`Open-Meteo Flood HTTP ${response.status}`);
  const data = await response.json();
  const clean = (data?.daily?.river_discharge || []).filter((d) => d != null).map(Number);
  if (clean.length === 0) throw new Error('Open-Meteo Flood data kosong');

  return {
    discharge_m3s: clean[0],
    forecast_1d: clean[1] ?? clean[0],
    forecast_3d: clean[3] ?? clean[0],
    forecast_7d: clean[7] ?? clean[0],
    api_source: 'open-meteo-flood',
    latitude: lat,
    longitude: lon,
  };
}

export async function getFloodIncidents(params = {}) {
  const query = new URLSearchParams();
  if (params.category && params.category !== 'semua') query.append('category', params.category);
  if (params.village_id) query.append('village_id', params.village_id);
  if (params.year) query.append('year', params.year);
  if (params.search) query.append('search', params.search);
  if (params.page_size) query.append('page_size', params.page_size);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return apiFetch(`/flood/incidents${qs}`);
}

export async function getFloodArchiveStats(params = {}) {
  const query = new URLSearchParams();
  if (params.year) query.append('year', params.year);
  if (params.village_id) query.append('village_id', params.village_id);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return apiFetch(`/flood/incidents/stats${qs}`);
}

export async function syncFloodCsv() {
  return apiFetch('/flood/archive/sync-csv', { method: 'POST' });
}

export async function syncSatuData() {
  return apiFetch('/flood/satu-data/sync', { method: 'POST' });
}

export async function getSatuDataStatus() {
  return apiFetch('/flood/satu-data/status');
}
