/**
 * SOS Service — fungsi untuk tiket darurat.
 */

import { apiFetch } from './api';

export async function createSOSTicket(data) {
  const saveLocalFallback = () => {
    const generatedId = 'TKT-' + Math.floor(1000 + Math.random() * 9000);
    const nowIso = new Date().toISOString();
    const elderlyCnt = Number(data.elderly_count || 0) || (data.has_elderly ? 1 : 0);
    const toddlerCnt = Number(data.toddler_count || 0) || (data.has_toddler ? 1 : 0);
    const disabilityCnt = Number(data.disability_count || 0) || (data.has_disability ? 1 : 0);
    const pregnantCnt = Number(data.pregnant_count || 0) || (data.has_pregnant ? 1 : 0);
    const familyCnt = Math.max(1, Number(data.family_count || 1), elderlyCnt + toddlerCnt + disabilityCnt + pregnantCnt);
    const computedScore =
      familyCnt * 10 +
      elderlyCnt * 25 +
      toddlerCnt * 25 +
      disabilityCnt * 30 +
      pregnantCnt * 20;
    const localTicket = {
      id: generatedId,
      ticket_number: generatedId,
      ...data,
      family_count: familyCnt,
      has_elderly: elderlyCnt > 0,
      has_toddler: toddlerCnt > 0,
      has_disability: disabilityCnt > 0,
      has_pregnant: pregnantCnt > 0,
      elderly_count: elderlyCnt,
      toddler_count: toddlerCnt,
      disability_count: disabilityCnt,
      pregnant_count: pregnantCnt,
      priority_score: computedScore,
      status: 'submitted',
      submitted_at: nowIso,
      created_at: nowIso,
      is_simulation: Boolean(data.is_simulation),
      _local_only: true,
    };
    try {
      const tickets = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
      const filtered = tickets.filter(t => String(t.id) !== String(localTicket.id) && String(t.ticket_number) !== String(localTicket.ticket_number));
      filtered.unshift(localTicket);
      localStorage.setItem('sigab_local_sos_tickets', JSON.stringify(filtered));
    } catch {
      // abaikan
    }
    return localTicket;
  };

  try {
    const res = await apiFetch('/sos', {
      method: 'POST',
      body: JSON.stringify(data),
      timeout: 15000,
    });
    // Simpan juga salinan tiket ke local storage agar persistensi ganda terjaga
    // dan riwayat tidak pernah hilang baik online maupun offline
    try {
      const tickets = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
      const filtered = tickets.filter(t => String(t.id) !== String(res.id) && String(t.ticket_number) !== String(res.ticket_number));
      filtered.unshift({ ...res, is_simulation: Boolean(res.is_simulation || data.is_simulation), _local_only: false });
      localStorage.setItem('sigab_local_sos_tickets', JSON.stringify(filtered));
    } catch {}
    return res;
  } catch (err) {
    const isNetworkOrTimeout =
      err.status === 0 ||
      err.status === 408 ||
      err.message?.includes('tidak dapat dihubungi') ||
      err.message?.includes('terlalu lama') ||
      err.message?.includes('Failed to fetch') ||
      err.name === 'AbortError';

    const currentToken = typeof localStorage !== 'undefined' ? (localStorage.getItem('access_token') || '') : '';
    const isDemoSession = !currentToken || currentToken.startsWith('demo-') || currentToken.startsWith('sigab-');
    const isAuthError = err.status === 401 || (err.message || '').toLowerCase().includes('validate credentials');

    // Hanya simpan ke fallback lokal jika server benar-benar tidak dapat dijangkau (offline/timeout)
    // Jangan menelan error server (401/404/422/500) secara diam-diam agar pengajuan tidak gagal masuk ke admin tanpa ketahuan
    if (isNetworkOrTimeout) {
      console.warn('Server offline/timeout, menyimpan tiket SOS ke fallback lokal:', err.message);
      return saveLocalFallback();
    }

    if (isAuthError) {
      if (isDemoSession) {
        throw new Error('Akun sedang berada di sesi demo offline (saat login tadi server tidak terjangkau). Silakan keluar dan masuk kembali agar tiket SOS terkirim ke server & Admin.');
      }
      throw new Error('Sesi login Anda telah berakhir. Silakan keluar dan masuk kembali untuk mengirim SOS ke server.');
    }

    throw err;
  }
}

function readLocalTickets() {
  try {
    const raw = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeLocalTickets(tickets) {
  try {
    localStorage.setItem('sigab_local_sos_tickets', JSON.stringify(tickets.slice(0, 200)));
  } catch {
    // abaikan jika storage penuh
  }
}

function mergeAndSortTickets(remote, localTickets, persist = false) {
  const remoteList = Array.isArray(remote) ? remote : [];
  const remoteIds = new Set(remoteList.map((t) => String(t.ticket_number || t.id)));
  const uniqueLocals = localTickets.filter((t) => !remoteIds.has(String(t.ticket_number || t.id)));
  const merged = [...uniqueLocals, ...remoteList];
  merged.sort((a, b) => new Date(b.submitted_at || b.created_at || 0) - new Date(a.submitted_at || a.created_at || 0));
  if (persist && merged.length > 0) {
    writeLocalTickets(merged);
  }
  return merged;
}

export async function getSOSTickets(params = {}) {
  const query = new URLSearchParams();
  if (params.sort_by) query.append('sort_by', params.sort_by);
  if (params.status) query.append('status', params.status);
  if (params.is_simulation !== undefined && params.is_simulation !== null) {
    query.append('is_simulation', params.is_simulation);
  }
  const qs = query.toString() ? `?${query.toString()}` : '';
  const isUnfiltered = !params.status && (params.is_simulation === undefined || params.is_simulation === null);
  try {
    const remote = await apiFetch(`/sos${qs}`);
    const localTickets = readLocalTickets();
    if (Array.isArray(remote)) {
      return mergeAndSortTickets(remote, localTickets, isUnfiltered);
    }
    return remote;
  } catch {
    const localTickets = readLocalTickets();
    localTickets.sort((a, b) => new Date(b.submitted_at || b.created_at || 0) - new Date(a.submitted_at || a.created_at || 0));
    return localTickets;
  }
}

export async function getMyTickets() {
  try {
    const remote = await apiFetch('/sos/my');
    const localTickets = readLocalTickets();
    if (Array.isArray(remote)) {
      return mergeAndSortTickets(remote, localTickets, true);
    }
    return remote;
  } catch {
    const localTickets = readLocalTickets();
    localTickets.sort((a, b) => new Date(b.submitted_at || b.created_at || 0) - new Date(a.submitted_at || a.created_at || 0));
    return localTickets;
  }
}

export async function getSOSTicketById(id) {
  try {
    return await apiFetch(`/sos/${id}`);
  } catch (err) {
    const localTickets = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
    const found = localTickets.find((t) => String(t.id) === String(id));
    if (found) return found;
    throw err;
  }
}

export async function updateSOSStatus(id, updateData) {
  const updateLocalOnly = () => {
    const localTickets = readLocalTickets();
    const idx = localTickets.findIndex((t) => String(t.id) === String(id) || String(t.ticket_number) === String(id));
    if (idx !== -1) {
      localTickets[idx] = {
        ...localTickets[idx],
        ...updateData,
        updated_at: new Date().toISOString(),
      };
      writeLocalTickets(localTickets);
      return localTickets[idx];
    }
    return null;
  };

  // Tiket lokal/offline (TKT-xxxx) langsung diperbarui di localStorage tanpa memicu 422 di backend
  if (String(id).startsWith('TKT-')) {
    const updated = updateLocalOnly();
    if (updated) return updated;
  }

  try {
    const res = await apiFetch(`/sos/${id}`, {
      method: 'PUT',
      body: JSON.stringify(updateData),
    });
    try {
      const localTickets = readLocalTickets();
      const idx = localTickets.findIndex((t) => String(t.id) === String(id) || String(t.ticket_number) === String(id));
      if (idx !== -1) {
        localTickets[idx] = { ...localTickets[idx], ...updateData, ...res };
        writeLocalTickets(localTickets);
      }
    } catch {}
    return res;
  } catch (err) {
    const isNetworkOrTimeout =
      err.status === 0 ||
      err.status === 408 ||
      err.message?.includes('tidak dapat dihubungi') ||
      err.message?.includes('terlalu lama') ||
      err.message?.includes('Failed to fetch') ||
      err.name === 'AbortError';

    const currentToken = typeof localStorage !== 'undefined' ? (localStorage.getItem('access_token') || '') : '';
    const isDemoSession = !currentToken || currentToken.startsWith('demo-') || currentToken.startsWith('sigab-');
    const isLocalFallbackStatus = err.status === 404 || err.status === 422 || err.status === 401;

    if (isNetworkOrTimeout || isDemoSession || isLocalFallbackStatus) {
      const updated = updateLocalOnly();
      if (updated) return updated;
    }
    throw err;
  }
}

export async function uploadSOSPhoto(file) {
  try {
    const formData = new FormData();
    formData.append('file', file);
    return await apiFetch('/sos/upload-photo', {
      method: 'POST',
      body: formData,
      timeout: 15000,
    });
  } catch {
    // Fallback: convert file to data URL for offline preview
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ photo_url: reader.result });
      reader.onerror = () => resolve({ photo_url: '' });
      reader.readAsDataURL(file);
    });
  }
}
