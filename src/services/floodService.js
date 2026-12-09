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
