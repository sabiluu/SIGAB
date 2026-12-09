import { useEffect, useMemo, useRef, useState } from 'react'
import AdminLayout from '../../components/admin/AdminLayout'
import RiskMap from '../../components/RiskMap'
import useDashboardRealtime from '../../hooks/useDashboardRealtime'
import {
  getVillages,
  syncFloodRealtime,
  getDirectVillageWeather,
  fetchOpenMeteoWeatherDirect,
  fetchOpenMeteoDischargeDirect,
} from '../../services/floodService'

function normalizeVillageKey(name) {
  const clean = (name || '').replace(/^Desa\s+/i, '').trim().toLowerCase()
  if (clean === 'kadungrejo') return 'kedungrejo'
  return clean
}

function describeElevation(elev) {
  if (elev == null || Number.isNaN(Number(elev))) return 'Topografi Desa'
  const val = Number(elev)
  if (val < 15) return 'Dataran Rendah (Rawan)'
  if (val < 24) return 'Dataran Sedang'
  return 'Dataran Tinggi'
}

function determineRiskLevel(prob) {
  if (prob >= 76) return 'awas'
  if (prob >= 51) return 'tinggi'
  if (prob >= 25) return 'sedang'
  return 'rendah'
}

// Formula probabilitas identik dengan backend app/services/flood_engine.py
function computeLiveVillageRisk(elevIndex, historyScore, dischargeM3s, precipMm, accum6h) {
  const elev = Number(elevIndex ?? 18)
  const hist = Number(historyScore ?? 50)
  const sDebit = Math.min(100, Math.max(0, (Number(dischargeM3s || 0) / 1500) * 100))
  const acc = accum6h != null ? Number(accum6h) : Number(precipMm || 0) * 4
  const sHujan = Math.min(100, Math.max(0, (Number(precipMm || 0) / 25) * 50 + (acc / 75) * 50))
  const sElevasi = Math.max(0, Math.min(100, (40 - elev) * 3))
  const sHistori = Math.max(0, Math.min(100, hist))
  const prob = Number(Math.max(0, Math.min(100, 0.35 * sDebit + 0.3 * sHujan + 0.2 * sElevasi + 0.15 * sHistori)).toFixed(2))
  return {
    probability: prob,
    risk_level: determineRiskLevel(prob),
  }
}

export default function RadarPeta() {
  const { data, error: realtimeError, refresh } = useDashboardRealtime()
  const [selectedVillageName, setSelectedVillageName] = useState('Pucangarum')
  const [villageMetaByKey, setVillageMetaByKey] = useState({})
  const [villageWeather, setVillageWeather] = useState(null)
  const [directLiveSensor, setDirectLiveSensor] = useState(null)
  const weatherCacheRef = useRef(new Map())
  const backendSyncTriedRef = useRef(false)

  // Muat metadata lengkap 25 desa (/villages) sebagai jaminan elevation_index & history_score selalu tersedia
  useEffect(() => {
    let active = true
    getVillages()
      .then((list) => {
        if (!active || !Array.isArray(list)) return
        const meta = {}
        list.forEach((v) => {
          const key = normalizeVillageKey(v.name)
          if (key && !meta[key]) {
            meta[key] = {
              id: v.id,
              name: (v.name || '').replace(/^Desa\s+/i, '').trim(),
              latitude: v.latitude != null ? Number(v.latitude) : null,
              longitude: v.longitude != null ? Number(v.longitude) : null,
              elevation_index: v.elevation_index != null ? Number(v.elevation_index) : null,
              history_score: v.history_score != null ? Number(v.history_score) : null,
              current_probability: v.current_probability != null ? Number(v.current_probability) : null,
              current_risk_level: v.current_risk_level || null,
            }
          }
        })
        setVillageMetaByKey(meta)
      })
      .catch(() => {
        // Tetap gunakan data dari /dashboard/realtime jika /villages gagal
      })
    return () => {
      active = false
    }
  }, [])

  const weatherSource = data?.weather?.api_source || null
  const dischargeSource = data?.discharge?.api_source || null
  const isSimulationMode = weatherSource === 'simulation' || dischargeSource === 'simulation'
  const isBackendMock =
    (weatherSource && weatherSource.startsWith('mock')) ||
    (dischargeSource && dischargeSource.startsWith('mock')) ||
    (!weatherSource &&
      Number(data?.discharge?.discharge_m3s) === 1250 &&
      Number(data?.weather?.precipitation_mm) === 18.5)

  // 1. Jika backend masih menyimpan fallback mock (dan tidak sedang simulasi), otomatis picu sinkronisasi server
  useEffect(() => {
    if (isSimulationMode || !isBackendMock || backendSyncTriedRef.current) return
    backendSyncTriedRef.current = true
    syncFloodRealtime()
      .then(() => {
        weatherCacheRef.current.clear()
        return refresh()
      })
      .catch(() => {
        // Jika belum login admin / server tidak bisa akses Open-Meteo, koneksi live langsung browser tetap berjalan
      })
  }, [isSimulationMode, isBackendMock, refresh])

  // 2. Koneksi otomatis & berkala (setiap 5 menit) ke Open-Meteo live + refresh realtime dashboard
  useEffect(() => {
    if (isSimulationMode) {
      setDirectLiveSensor(null)
      return
    }

    let cancelled = false
    const pullDirectLive = async () => {
      try {
        const [liveWeather, liveDischarge] = await Promise.all([
          fetchOpenMeteoWeatherDirect(-7.1282, 112.1039),
          fetchOpenMeteoDischargeDirect(-7.12, 112.08),
        ])
        if (!cancelled) {
          setDirectLiveSensor({
            weather: liveWeather,
            discharge: liveDischarge,
          })
        }
      } catch {
        // Biarkan data terakhir tetap tampil jika browser sedang offline
      }
    }

    if (isBackendMock || realtimeError || !data?.discharge) {
      pullDirectLive()
    }

    const intervalId = setInterval(() => {
      refresh()
      if (isBackendMock || realtimeError || !data?.discharge) {
        pullDirectLive()
      }
    }, 5 * 60 * 1000)

    return () => {
      cancelled = true
      clearInterval(intervalId)
    }
  }, [isSimulationMode, isBackendMock, realtimeError, data?.discharge, refresh])

  const useDirectLive =
    !isSimulationMode &&
    Boolean(directLiveSensor) &&
    (isBackendMock || Boolean(realtimeError) || !data?.discharge)

  // Normalisasi dan gabungkan data realtime + metadata 25 desa unik tanpa duplikasi
  const villages = useMemo(() => {
    const rawVillages = data?.villages || []
    const villagesMap = new Map()

    rawVillages.forEach((v) => {
      const key = normalizeVillageKey(v.name)
      if (!key || villagesMap.has(key)) return
      const meta = villageMetaByKey[key] || {}
      const displayName = (v.name || meta.name || key).replace(/^Desa\s+/i, '').trim()
      const elevRaw = v.elevation_index != null ? v.elevation_index : meta.elevation_index
      const histRaw = v.history_score != null ? v.history_score : meta.history_score
      const elevVal = elevRaw != null ? Number(elevRaw) : null
      const histVal = histRaw != null ? Number(histRaw) : null

      let prob = v.current_probability != null ? Number(v.current_probability) : Number(v.probability || 0)
      let risk = (v.current_risk_level || v.risk_level || determineRiskLevel(prob)).toLowerCase()

      if (useDirectLive && directLiveSensor) {
        const liveCalc = computeLiveVillageRisk(
          elevVal,
          histVal,
          directLiveSensor.discharge.discharge_m3s,
          directLiveSensor.weather.precipitation_mm,
          directLiveSensor.weather.accumulated_6h
        )
        prob = liveCalc.probability
        risk = liveCalc.risk_level
      }

      villagesMap.set(key, {
        ...meta,
        ...v,
        name: displayName.charAt(0).toUpperCase() + displayName.slice(1),
        cleanName: key,
        latitude: v.latitude != null ? Number(v.latitude) : meta.latitude,
        longitude: v.longitude != null ? Number(v.longitude) : meta.longitude,
        elevation_index: elevVal,
        history_score: histVal,
        probability: prob,
        current_probability: prob,
        risk_level: risk,
        current_risk_level: risk,
      })
    })

    // Fallback jika /dashboard/realtime belum selesai tetapi /villages sudah tersedia
    if (villagesMap.size === 0) {
      Object.entries(villageMetaByKey).forEach(([key, meta]) => {
        let prob = meta.current_probability != null ? Number(meta.current_probability) : 0
        let risk = (meta.current_risk_level || determineRiskLevel(prob)).toLowerCase()
        if (useDirectLive && directLiveSensor) {
          const liveCalc = computeLiveVillageRisk(
            meta.elevation_index,
            meta.history_score,
            directLiveSensor.discharge.discharge_m3s,
            directLiveSensor.weather.precipitation_mm,
            directLiveSensor.weather.accumulated_6h
          )
          prob = liveCalc.probability
          risk = liveCalc.risk_level
        }
        const displayName = meta.name || key
        villagesMap.set(key, {
          ...meta,
          name: displayName.charAt(0).toUpperCase() + displayName.slice(1),
          cleanName: key,
          probability: prob,
          current_probability: prob,
          risk_level: risk,
          current_risk_level: risk,
        })
      })
    }

    return Array.from(villagesMap.values())
  }, [data?.villages, villageMetaByKey, useDirectLive, directLiveSensor])

  const sortedPriority = useMemo(
    () => [...villages].sort((a, b) => b.probability - a.probability).slice(0, 6),
    [villages]
  )

  const cleanSelected = normalizeVillageKey(selectedVillageName)
  const currentVillage = useMemo(() => {
    return (
      villages.find((v) => {
        const key = normalizeVillageKey(v.cleanName || v.name)
        return key === cleanSelected || key.includes(cleanSelected) || cleanSelected.includes(key)
      }) ||
      villages[0] || {
        name: selectedVillageName || 'Pucangarum',
        cleanName: cleanSelected || 'pucangarum',
        risk_level: 'sedang',
        probability: 0,
        elevation_index: null,
        history_score: null,
        latitude: -7.0929,
        longitude: 112.0766,
      }
    )
  }, [villages, cleanSelected, selectedVillageName])

  // Ambil cuaca live Open-Meteo otomatis sesuai koordinat desa terpilih (bukan saat simulasi)
  useEffect(() => {
    if (isSimulationMode) {
      setVillageWeather(null)
      return
    }
    const lat = Number(currentVillage?.latitude)
    const lon = Number(currentVillage?.longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      setVillageWeather(null)
      return
    }

    const cacheKey = `${currentVillage.cleanName}:${lat.toFixed(4)},${lon.toFixed(4)}`
    const cached = weatherCacheRef.current.get(cacheKey)
    if (cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
      setVillageWeather(cached.payload)
      return
    }

    let cancelled = false
    const loadVillageWeather = async () => {
      try {
        if (!useDirectLive && !isBackendMock) {
          const res = await getDirectVillageWeather(lat, lon)
          if (!cancelled && res && !String(res.api_source || '').startsWith('mock')) {
            weatherCacheRef.current.set(cacheKey, { payload: res, fetchedAt: Date.now() })
            setVillageWeather(res)
            return
          }
        }
      } catch {
        // Lanjut langsung ke Open-Meteo live
      }

      try {
        const directRes = await fetchOpenMeteoWeatherDirect(lat, lon)
        if (!cancelled && directRes) {
          weatherCacheRef.current.set(cacheKey, { payload: directRes, fetchedAt: Date.now() })
          setVillageWeather(directRes)
        }
      } catch {
        if (!cancelled) setVillageWeather(null)
      }
    }

    loadVillageWeather()
    return () => {
      cancelled = true
    }
  }, [
    currentVillage?.cleanName,
    currentVillage?.latitude,
    currentVillage?.longitude,
    isSimulationMode,
    isBackendMock,
    useDirectLive,
  ])

  const activeDischargeRaw = isSimulationMode
    ? data?.discharge?.discharge_m3s
    : useDirectLive
      ? directLiveSensor?.discharge?.discharge_m3s
      : data?.discharge?.discharge_m3s

  const dischargeVal =
    activeDischargeRaw != null
      ? Math.round(Number(activeDischargeRaw)).toLocaleString('id-ID')
      : '—'

  const activeRainRaw = isSimulationMode
    ? data?.weather?.precipitation_mm
    : villageWeather?.precipitation_mm != null
      ? Number(villageWeather.precipitation_mm)
      : useDirectLive
        ? directLiveSensor?.weather?.precipitation_mm
        : data?.weather?.precipitation_mm

  const rainVal = activeRainRaw != null ? Number(Number(activeRainRaw).toFixed(1)) : '—'

  const dischargeSublabel = isSimulationMode
    ? 'Bengawan Solo • Simulasi'
    : 'Bengawan Solo • Live GloFAS'

  const rainSublabel = isSimulationMode
    ? 'Kec. Baureno • Simulasi'
    : villageWeather
      ? `Desa ${currentVillage.name.replace(/^Desa\s+/i, '')} • ${Number(villageWeather.temperature_c || 0).toFixed(1)}°C`
      : 'Kec. Baureno • Live Open-Meteo'

  const handleSelectVillage = (villageObj) => {
    if (villageObj && villageObj.name) {
      const cName = villageObj.name.replace(/^Desa\s+/i, '').trim()
      setSelectedVillageName(cName)
    }
  }

  const riskBadgeClass = {
    awas: 'badge-awas',
    tinggi: 'badge-siaga',
    siaga: 'badge-siaga',
    sedang: 'badge-waspada',
    waspada: 'badge-waspada',
    rendah: 'badge-aman',
    aman: 'badge-aman',
  }[currentVillage.risk_level] || 'badge-aman'

  const dangerBorderColor = {
    awas: '#dc2626',
    tinggi: '#ea580c',
    siaga: '#ea580c',
    sedang: '#ca8a04',
    waspada: '#ca8a04',
    rendah: '#059669',
    aman: '#059669',
  }[currentVillage.risk_level] || '#059669'

  return (
    <AdminLayout activeMenu="radar">
      <div className="admin-section-head">
        <div>
          <h2>Radar Peta Wilayah & Geospasial</h2>
          <p>Pemantauan debit Sungai Bengawan Solo & risiko banjir 25 desa di Kecamatan Baureno.</p>
        </div>
      </div>

      <div className="admin-main-grid">
        <div className="portal-card" style={{
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          background: '#ffffff',
          borderRadius: '16px',
          border: '1px solid #e2e8f0',
          boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
          height: '620px'
        }}>
          {/* Framed Map Container */}
          <div style={{
            flex: 1,
            width: '100%',
            minHeight: '480px',
            borderRadius: '12px',
            overflow: 'hidden',
            border: '1.5px solid #cbd5e1',
            boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.02)',
            position: 'relative'
          }}>
            <RiskMap
              onSelectVillage={handleSelectVillage}
              selectedVillageName={selectedVillageName}
              shelters={data?.shelters || []}
              villagesData={villages.length > 0 ? villages : (data?.villages || [])}
              height="100%"
            />
          </div>

          {/* Separated Legend Bar below the map frame */}
          <div className="map-legend-bottom" style={{
            position: 'static',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            padding: '10px 16px',
            background: '#f8fafc',
            borderRadius: '10px',
            border: '1px solid #e2e8f0',
            fontSize: '0.72rem',
            color: '#475569',
            margin: '0',
            boxShadow: 'none',
            flexShrink: 0
          }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <i className="red-dot" /> Sangat Tinggi / Awas
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <i className="orange-dot" /> Tinggi / Siaga
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <i className="yellow-dot" /> Sedang / Waspada
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <i className="green-dot" /> Rendah / Aman
            </span>
            <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '13px' }}>🏠</span> Posko Evakuasi
            </span>
          </div>
        </div>
        <aside className="radar-detail-panel">
          <div className="portal-card danger-card" style={{ borderLeftColor: dangerBorderColor }}>
            <small>DESA TERPILIH (KLIK PETA / DAFTAR)</small>
            <h2>Desa {currentVillage.name.replace(/^Desa\s+/i, '')}</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span className={riskBadgeClass}>{currentVillage.risk_level.toUpperCase()}</span>
              {currentVillage.history_score != null && (
                <small style={{ color: '#64748b', fontSize: '0.72rem' }}>
                  Skor Histori Banjir: <b>{Math.round(currentVillage.history_score)}/100</b>
                </small>
              )}
            </div>
          </div>

          <div className="metrics-2x2">
            <div className="portal-card metric-box">
              <small>PROBABILITAS</small>
              <strong>{Math.round(currentVillage.probability)} <small>%</small></strong>
              <small style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>
                Kalkulasi Risiko Desa
              </small>
            </div>
            <div className="portal-card metric-box">
              <small>DEBIT SUNGAI</small>
              <strong>{dischargeVal} <small>m³/s</small></strong>
              <small style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>
                {dischargeSublabel}
              </small>
            </div>
            <div className="portal-card metric-box">
              <small>CURAH HUJAN</small>
              <strong>{rainVal} <small>mm</small></strong>
              <small style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>
                {rainSublabel}
              </small>
            </div>
            <div className="portal-card metric-box">
              <small>ELEVASI TANAH</small>
              <strong>
                {currentVillage.elevation_index != null
                  ? Number(currentVillage.elevation_index).toFixed(1)
                  : '—'}{' '}
                <small>mdpl</small>
              </strong>
              <small style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>
                {describeElevation(currentVillage.elevation_index)}
              </small>
            </div>
          </div>

          <div className="portal-card priority-list">
            <h4>Prioritas Risiko Tertinggi</h4>
            {sortedPriority.length === 0 ? (
              <p style={{ fontSize: '0.85rem', color: '#64748b', padding: '10px' }}>Memuat daftar risiko desa...</p>
            ) : (
              <ul>
                {sortedPriority.map((v) => {
                  const isItemActive = cleanSelected === normalizeVillageKey(v.cleanName || v.name)
                  const itemRiskColor = v.risk_level === 'awas'
                    ? '#dc2626'
                    : (v.risk_level === 'tinggi' || v.risk_level === 'siaga'
                      ? '#ea580c'
                      : (v.risk_level === 'sedang' || v.risk_level === 'waspada'
                        ? '#ca8a04'
                        : '#059669'))
                  return (
                    <li
                      key={v.id || v.cleanName}
                      onClick={() => {
                        const c = v.name.replace(/^Desa\s+/i, '')
                        setSelectedVillageName(c)
                      }}
                      style={{
                        cursor: 'pointer',
                        background: isItemActive ? '#eff6ff' : 'transparent',
                        padding: '6px 10px',
                        borderRadius: '6px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        transition: 'background 0.15s'
                      }}
                    >
                      <span style={{ fontWeight: isItemActive ? 700 : 500 }}>
                        {v.name.replace(/^Desa\s+/i, '')}
                      </span>
                      <strong style={{ color: itemRiskColor }}>
                        {Math.round(v.probability)}% ({v.risk_level.toUpperCase()})
                      </strong>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </AdminLayout>
  )
}
