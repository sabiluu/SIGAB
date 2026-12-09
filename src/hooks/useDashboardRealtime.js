import { useState, useEffect, useCallback } from 'react';
import wsService from '../services/wsService';
import {
  fetchDashboardSnapshot,
  hydrateDashboardSnapshot,
  getCachedDashboardSnapshot,
} from '../services/dashboardService';

export default function useDashboardRealtime() {
  const [data, setData] = useState(() => getCachedDashboardSnapshot());
  const [loading, setLoading] = useState(() => !getCachedDashboardSnapshot());
  const [error, setError] = useState(null);

  const refresh = useCallback(async (force = false) => {
    try {
      const payload = await fetchDashboardSnapshot({ force });
      setData(payload);
      setError(null);
      setLoading(false);
      return payload;
    } catch (err) {
      setError(err.message || 'Gagal memuat data dashboard');
      setLoading(false);
      return null;
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    const fetchInitialData = async () => {
      try {
        const payload = await fetchDashboardSnapshot();
        if (mounted) {
          setData(payload);
          setError(null);
          setLoading(false);
        }
      } catch (err) {
        if (mounted) {
          setError(err.message || 'Gagal memuat data dashboard');
          setLoading(false);
        }
      }
    };

    fetchInitialData();

    // Sinkronisasi berkala otomatis setiap 5 menit agar seluruh halaman selalu mutakhir & seragam
    const intervalId = setInterval(fetchInitialData, 5 * 60 * 1000);

    // Connect to dashboard websocket channel
    wsService.connect('dashboard');

    // Subscribe to dashboard updates (selalu lewati hydrateDashboardSnapshot agar seragam)
    const unsubscribe = wsService.on('dashboard_update', (newData) => {
      hydrateDashboardSnapshot(newData)
        .then((hydrated) => {
          if (mounted) setData(hydrated);
        })
        .catch(() => {
          if (mounted) setData(newData);
        });
    });

    return () => {
      mounted = false;
      clearInterval(intervalId);
      unsubscribe();
      wsService.disconnect('dashboard');
    };
  }, []);

  return { data, loading, error, refresh };
}
