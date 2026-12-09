import { useEffect, useMemo, useRef, useState } from 'react'
import AdminLayout from '../../components/admin/AdminLayout'
import RiskMap from '../../components/RiskMap'
import useDashboardRealtime from '../../hooks/useDashboardRealtime'
import { normalizeVillageKey } from '../../services/dashboardService'
import { fetchOpenMeteoWeatherDirect } from '../../services/floodService'

function describeElevation(elev) {
  if (elev == null || Number.isNaN(Number(elev))) return 'Topografi Desa'
  const val = Number(elev)
  if (val < 15) return 'Dataran Rendah (Rawan)'
  if (val < 24) return 'Dataran Sedang'
  return 'Dataran Tinggi'
}

function formatRiskLabel(level) {
  const l = (level || 'rendah').toLowerCase()
  if (l === 'awas' || l === 'sangat tinggi') return 'AWAS'
  if (l === 'tinggi' || l === 'siaga') return 'SIAGA'
  if (l === 'sedang' || l === 'waspada') return 'WASPADA'
  return 'AMAN'
}

export default function RadarPeta() {
  const { data } = useDashboardRealtime()
  const [selectedVillageName, setSelectedVillageName] = useState(() => {
    try {
      const saved = sessionStorage.getItem('sigab_radar_selected_village')
      if (saved) {
        sessionStorage.removeItem('sigab_radar_selected_village')
        return saved
      }
    } catch {
      // ignore
    }
    return 'Pucangarum'
  })
  const [villageTemp, setVillageTemp] = useState(null)
  const tempCacheRef = useRef(new Map())

  const isSimulationMode =
    data?.weather?.api_source === 'simulation' ||
    data?.discharge?.api_source === 'simulation'

  // Gunakan langsung data terpadu 25 desa dari useDashboardRealtime (100% identik dengan Dashboard)
  const villages = useMemo(() => {
    const rawVillages = data?.villages || []
    const seen = new Set()
    const list = []
    rawVillages.forEach((v) => {
      const key = normalizeVillageKey(v.cleanName || v.name)
      if (!key || seen.has(key)) return
      seen.add(key)
      const prob = v.current_probability != null ? Number(v.current_probability) : Number(v.probability || 0)
      const risk = (
        v.current_risk_level ||
        v.risk_level ||
        (prob >= 76 ? 'awas' : prob >= 51 ? 'tinggi' : prob >= 25 ? 'sedang' : 'rendah')
      ).toLowerCase()
      const displayName = (v.name || key).replace(/^Desa\s+/i, '').trim()
      list.push({
        ...v,
        name: displayName.charAt(0).toUpperCase() + displayName.slice(1),
        cleanName: key,
        probability: prob,
        current_probability: prob,
        risk_level: risk,
        current_risk_level: risk,
      })
    })
    return list
  }, [data?.villages])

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
        risk_level: 'rendah',
        probability: 0,
        elevation_index: null,
        history_score: null,
        latitude: -7.0929,
        longitude: 112.0766,
      }
    )
  }, [villages, cleanSelected, selectedVillageName])

  // Ambil suhu lokal koordinat desa terpilih (info tambahan tanpa mengubah kesesuaian angka dengan Dashboard)
  useEffect(() => {
    if (isSimulationMode) {
      setVillageTemp(null)
      return
    }
    const lat = Number(currentVillage?.latitude)
    const lon = Number(currentVillage?.longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      setVillageTemp(null)
      return
    }

    const cacheKey = `${currentVillage.cleanName}:${lat.toFixed(4)},${lon.toFixed(4)}`
    const cached = tempCacheRef.current.get(cacheKey)
    if (cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
      setVillageTemp(cached.temp)
      return
    }

    let cancelled = false
    fetchOpenMeteoWeatherDirect(lat, lon)
      .then((res) => {
        if (cancelled || res?.temperature_c == null) return
        const t = Number(res.temperature_c)
        tempCacheRef.current.set(cacheKey, { temp: t, fetchedAt: Date.now() })
        setVillageTemp(t)
      })
      .catch(() => {
        if (!cancelled) setVillageTemp(null)
      })

    return () => {
      cancelled = true
    }
  }, [currentVillage?.cleanName, currentVillage?.latitude, currentVillage?.longitude, isSimulationMode])

  const dischargeVal =
    data?.discharge?.discharge_m3s != null
      ? Math.round(Number(data.discharge.discharge_m3s)).toLocaleString('id-ID')
      : '—'

  const rainVal =
    data?.weather?.precipitation_mm != null
      ? Number(Number(data.weather.precipitation_mm).toFixed(1))
      : '—'

  const dischargeSublabel = isSimulationMode
    ? 'Bengawan Solo • Simulasi'
    : 'Bengawan Solo • Live GloFAS'

  const rainSublabel = isSimulationMode
    ? 'Kec. Baureno • Simulasi'
    : villageTemp != null
      ? `Desa ${currentVillage.name.replace(/^Desa\s+/i, '')} • ${villageTemp.toFixed(1)}°C`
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
              villagesData={villages}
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
              <span className={riskBadgeClass}>{formatRiskLabel(currentVillage.risk_level)}</span>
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
                        {Math.round(v.probability)}% ({formatRiskLabel(v.risk_level)})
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
