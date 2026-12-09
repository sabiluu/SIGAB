import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { MapContainer, TileLayer, Marker, Popup, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { createSOSTicket, getMyTickets, uploadSOSPhoto } from '../../services/sosService';
import { resolveMediaUrl } from '../../services/api';
import wsService from '../../services/wsService';
import { useAuth } from '../../context/AuthContext';
import { useAccessibility } from '../../context/AccessibilityContext';
import { formatWIBDateTime } from '../../utils/helpers';
import {
  IconAccessibility,
  IconAlert,
  IconCamera,
  IconClock,
  IconFlask,
  IconHeart,
  IconImage,
  IconList,
  IconLock,
  IconNavigation,
  IconPhone,
  IconPin,
  IconRadio,
  IconRefresh,
  IconSearch,
  IconShield,
  IconUser,
  IconUsers,
  IconZap,
} from '../common/Icons';

import useGeolocation, { reverseGeocodeLocation } from '../../hooks/useGeolocation';

const userPinIcon = L.divIcon({
  className: 'custom-sos-pin',
  html: `
    <div style="position: relative; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center;">
      <div style="position: absolute; width: 36px; height: 36px; border-radius: 50%; background: rgba(220, 38, 38, 0.4); animation: pulse 1.5s infinite;"></div>
      <div style="background-color: #dc2626; color: white; border-radius: 50%; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: bold; border: 2.5px solid white; box-shadow: 0 3px 8px rgba(0,0,0,0.45); cursor: default;">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
      </div>
    </div>
  `,
  iconSize: [36, 36],
  iconAnchor: [18, 18],
});

function MapPanController({ center }) {
  const map = useMap();
  useEffect(() => {
    if (center && center.lat && center.lng) {
      map.flyTo([center.lat, center.lng], 16, { duration: 0.8 });
      setTimeout(() => {
        map.invalidateSize();
      }, 250);
    }
  }, [center?.lat, center?.lng, map]);
  return null;
}

// Lokasi murni real GPS (mencegah pemalsuan lokasi)

export default function WargaSOS({ onNavigate, geo: externalGeo, userProfile = null, isEmergencyActive = false, isPersonalSim = false, simStatus = null, onStartSimulationAwas = null }) {
  const { user } = useAuth();
  const activeUser = userProfile || user;
  const { vibrate, speak } = useAccessibility();
  const internalGeo = useGeolocation();
  const geo = externalGeo || internalGeo;

  // Validasi Darurat: Pengiriman SOS HANYA aktif jika status desa AWAS (prob >= 76%), status darurat backend aktif, ATAU Simulasi (Pribadi/Global) di fase AWAS
  const isEmergency = useMemo(() => {
    if (isPersonalSim || simStatus?.is_running) {
      return Boolean(isEmergencyActive || simStatus?.is_emergency || simStatus?.risk_level === 'awas' || Number(simStatus?.probability) >= 76);
    }
    return Boolean(
      isEmergencyActive ||
      activeUser?.risk_level === 'awas' ||
      Number(activeUser?.current_probability) >= 76
    );
  }, [isPersonalSim, simStatus, isEmergencyActive, activeUser]);

  const [activeTab, setActiveTab] = useState('create'); // 'create' or 'history'
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [ticket, setTicket] = useState(null);
  const [currentClock, setCurrentClock] = useState(new Date());

  // Real-time ticking clock untuk jam real di form
  useEffect(() => {
    const timer = setInterval(() => setCurrentClock(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  
  // Riwayat tiket warga
  const [myTickets, setMyTickets] = useState([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [ticketSearch, setTicketSearch] = useState('');
  const [ticketFilterStatus, setTicketFilterStatus] = useState('all');

  // Filtered tickets berdasarkan search kode tiket & status
  const filteredMyTickets = useMemo(() => {
    return myTickets.filter((t) => {
      const q = ticketSearch.trim().toLowerCase();
      const ticketNum = String(t.ticket_number || t.id || '').toLowerCase();
      const addr = String(t.gps_address || '').toLowerCase();
      const matchQuery = !q || ticketNum.includes(q) || addr.includes(q);
      if (!matchQuery) return false;

      const st = (t.status || '').toLowerCase();
      if (ticketFilterStatus === 'all') return true;
      if (ticketFilterStatus === 'simulation') return Boolean(t.is_simulation);
      if (ticketFilterStatus === 'waiting') return st === 'submitted' || st === 'menunggu';
      if (ticketFilterStatus === 'process') return ['verified', 'dispatched', 'arrived', 'diproses'].includes(st);
      if (ticketFilterStatus === 'completed') return st === 'completed' || st === 'selesai';
      return true;
    });
  }, [myTickets, ticketSearch, ticketFilterStatus]);

  // Foto situasi / banjir
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [photoBase64, setPhotoBase64] = useState(null);
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [cameraFacing, setCameraFacing] = useState('environment'); // 'environment' or 'user'
  const [cameraError, setCameraError] = useState(null);
  const [cameraFlash, setCameraFlash] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const cameraInputRef = useRef(null);
  const galleryInputRef = useRef(null);

  // Data form - sinkron dengan GPS device nyata
  const [gpsLocation, setGpsLocation] = useState(
    geo?.position ? { lat: geo.position.latitude, lng: geo.position.longitude } : null
  );
  const [address, setAddress] = useState(
    geo?.fullAddress || geo?.address || 'Mencari lokasi perangkat...'
  );
  const [detailPatokan, setDetailPatokan] = useState('');
  const [familyCount, setFamilyCount] = useState(1);
  const [vulnerable, setVulnerable] = useState({
    elderly: 0,
    toddler: 0,
    disability: 0,
    pregnant: 0
  });
  const totalVulnerable = vulnerable.elderly + vulnerable.toddler + vulnerable.pregnant + vulnerable.disability;
  const hasAnyVulnerable = totalVulnerable > 0;

  const updateVulnerableCount = (key, delta) => {
    const currentVal = vulnerable[key] || 0;
    const nextVal = Math.max(0, Math.min(50, currentVal + delta));
    if (nextVal === currentVal) return;
    const nextState = { ...vulnerable, [key]: nextVal };
    const nextTotal = nextState.elderly + nextState.toddler + nextState.pregnant + nextState.disability;
    setVulnerable(nextState);
    if (nextTotal > familyCount) {
      setFamilyCount(Math.min(50, nextTotal));
    }
  };

  const formatTicketVulnerable = (t) => {
    const parts = [];
    const e = Number(t.elderly_count || 0) || (t.has_elderly ? 1 : 0);
    const td = Number(t.toddler_count || 0) || (t.has_toddler ? 1 : 0);
    const p = Number(t.pregnant_count || 0) || (t.has_pregnant ? 1 : 0);
    const d = Number(t.disability_count || 0) || (t.has_disability ? 1 : 0);
    if (e > 0) parts.push(`${e} Lansia`);
    if (td > 0) parts.push(`${td} Balita`);
    if (p > 0) parts.push(`${p} Ibu Hamil`);
    if (d > 0) parts.push(`${d} Disabilitas`);
    return parts.length > 0 ? ` • ${parts.join(' • ')}` : '';
  };

  const [loadingGps, setLoadingGps] = useState(false);
  const [gpsAccuracy, setGpsAccuracy] = useState(geo?.position?.accuracy || null);
  const [locationSource, setLocationSource] = useState(
    geo?.isRealDevice ? 'real_gps' : 'syncing'
  );

  // Pastikan selalu menggunakan GPS perangkat nyata saat formulir SOS dibuka (mencegah pemalsuan lokasi)
  useEffect(() => {
    if (geo?.isCustom && geo?.useRealDeviceLocation) {
      geo.useRealDeviceLocation();
    }
  }, []);

  // Sinkronkan GPS otomatis murni dari sensor GPS/jaringan real perangkat
  useEffect(() => {
    if (geo?.position?.latitude && geo?.position?.longitude) {
      setGpsLocation({ lat: geo.position.latitude, lng: geo.position.longitude });
      if (geo.position.accuracy) {
        setGpsAccuracy(geo.position.accuracy);
      }
      if (geo.fullAddress || geo.address) {
        setAddress(geo.fullAddress || geo.address);
      }
      setLocationSource(geo.isRealDevice ? 'real_gps' : 'ip');
      setLoadingGps(false);
    }
  }, [geo?.position?.latitude, geo?.position?.longitude, geo?.position?.accuracy, geo?.fullAddress, geo?.address, geo?.isRealDevice]);

  // Handler Refresh GPS secara manual saat tombol diklik
  const detectGPS = async () => {
    setLoadingGps(true);
    setLocationSource('syncing');

    if (geo?.refresh) {
      geo.refresh();
      setTimeout(() => setLoadingGps(false), 2500);
      return;
    }

    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const acc = pos.coords.accuracy || 10;
          setGpsLocation({ lat, lng });
          setGpsAccuracy(acc);
          setLocationSource('real_gps');

          const names = await reverseGeocodeLocation(lat, lng);
          setAddress(names.full || names.short);
          setLoadingGps(false);
        },
        async () => {
          setLoadingGps(false);
        },
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 10000 }
      );
    } else {
      setLoadingGps(false);
    }
  };

  // Load ticket history
  const loadMyTickets = async () => {
    // Fast initial render from local cache if list is currently empty
    try {
      const cached = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
      if (cached.length > 0) {
        setMyTickets(prev => prev.length === 0 ? cached : prev);
      }
    } catch {}

    setLoadingTickets(true);
    try {
      const res = await getMyTickets();
      setMyTickets(res || []);
    } catch (err) {
      console.error('Gagal memuat tiket warga:', err);
      try {
        const fallback = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
        setMyTickets(fallback);
      } catch {}
    } finally {
      setLoadingTickets(false);
    }
  };

  // Muat riwayat tiket pada saat komponen dimuat (mount) & saat tab riwayat dibuka
  useEffect(() => {
    loadMyTickets();
  }, []);

  useEffect(() => {
    if (activeTab === 'history') {
      loadMyTickets();
    }
  }, [activeTab]);

  // WebSocket listener for SOS events on channel 'alerts'
  useEffect(() => {
    wsService.connect('alerts', {
      villageId: user?.village_id,
      userId: user?.id,
      role: 'user',
    });

    const handleSOSUpdate = (data) => {
      // Update active ticket if matches
      if (ticket && (data.ticket_id === ticket.id || (data.ticket_number && data.ticket_number === ticket.ticket_number))) {
        setTicket(prev => ({ 
          ...prev, 
          status: data.status,
          assigned_unit: data.extra_data?.assigned_unit || data.assigned_unit || prev.assigned_unit 
        }));
      }

      // Update list of myTickets if present
      setMyTickets(prev => prev.map(t => {
        if (t.id === data.ticket_id || (data.ticket_number && data.ticket_number === t.ticket_number)) {
          return { 
            ...t, 
            status: data.status,
            assigned_unit: data.extra_data?.assigned_unit || data.assigned_unit || t.assigned_unit 
          };
        }
        return t;
      }));

      // Synchronize update with local storage
      try {
        const localTickets = JSON.parse(localStorage.getItem('sigab_local_sos_tickets') || '[]');
        const updatedLocals = localTickets.map(t => {
          if (t.id === data.ticket_id || (data.ticket_number && data.ticket_number === t.ticket_number)) {
            return {
              ...t,
              status: data.status,
              assigned_unit: data.extra_data?.assigned_unit || data.assigned_unit || t.assigned_unit
            };
          }
          return t;
        });
        localStorage.setItem('sigab_local_sos_tickets', JSON.stringify(updatedLocals));
      } catch {}
    };

    const events = ['sos_verified', 'sos_dispatched', 'sos_arrived', 'sos_completed', 'sos_rejected', 'sos_updated'];
    const unsubs = events.map(evt => wsService.on(evt, handleSOSUpdate));

    return () => unsubs.forEach(unsub => unsub());
  }, [ticket]);

  const compressImage = (file) => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;
          const maxDim = 1200;
          if (width > height && width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          resolve(dataUrl);
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  };

  const handlePhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressedDataUrl = await compressImage(file);
      setPhotoFile(file);
      setPhotoPreview(compressedDataUrl);
      setPhotoBase64(compressedDataUrl);
    } catch (err) {
      console.error('Gagal memproses foto:', err);
    }
  };

  const handleRemovePhoto = () => {
    setPhotoFile(null);
    setPhotoPreview(null);
    setPhotoBase64(null);
    stopLiveCamera();
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (galleryInputRef.current) galleryInputRef.current.value = '';
  };

  const playCameraClickSound = () => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        const ctx = new AudioContextClass();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1100, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(320, ctx.currentTime + 0.08);
        gain.gain.setValueAtTime(0.35, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.09);
      }
    } catch (e) {}
  };

  const startLiveCamera = async (facing = 'environment') => {
    setIsCameraActive(true);
    setCameraError(null);
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
    } catch (err) {
      console.error('Camera access error:', err);
      setCameraError('Kamera tidak dapat diakses atau izin kamera ditolak. Silakan periksa pengaturan browser Anda atau pilih foto dari berkas/galeri.');
    }
  };

  const stopLiveCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setIsCameraActive(false);
  };

  const switchCamera = () => {
    const nextFacing = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(nextFacing);
    startLiveCamera(nextFacing);
  };

  const capturePhotoFromCamera = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    playCameraClickSound();
    setCameraFlash(true);
    setTimeout(() => setCameraFlash(false), 220);

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);

    canvas.toBlob((blob) => {
      if (blob) {
        const file = new File([blob], `sos_camera_${Date.now()}.jpg`, { type: 'image/jpeg' });
        setPhotoFile(file);
      }
    }, 'image/jpeg', 0.85);

    setPhotoPreview(dataUrl);
    setPhotoBase64(dataUrl);
    stopLiveCamera();
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }
    };
  }, []);

  const handleSubmit = async () => {
    if (!isEmergency) {
      alert('Pengiriman SOS ditolak otomatis. Fitur panggilan darurat hanya aktif saat status wilayah DARURAT / AWAS (probabilitas ≥ 76%) atau saat mode Simulasi Akun Warga mencapai status AWAS.');
      return;
    }

    if (!gpsLocation) {
      alert('Lokasi GPS belum terkunci. Mohon tunggu atau refresh GPS.');
      return;
    }

    const isSimMode = Boolean(
      isPersonalSim ||
      simStatus?.is_running ||
      (detailPatokan && detailPatokan.toLowerCase().includes('simulasi')) || 
      (address && address.toLowerCase().includes('simulasi'))
    );

    setLoading(true);
    try {
      let finalPhotoUrl = null;
      if (photoFile) {
        try {
          const uploadRes = await uploadSOSPhoto(photoFile);
          if (uploadRes && uploadRes.photo_url) {
            finalPhotoUrl = uploadRes.photo_url;
          }
        } catch (uploadErr) {
          console.warn('Gagal upload ke server, fallback ke base64:', uploadErr);
          finalPhotoUrl = photoBase64;
        }
      }

      const fullAddress = (detailPatokan && detailPatokan.trim())
        ? `${address || 'Lokasi Warga'} (Patokan: ${detailPatokan.trim()})`
        : (address || 'Lokasi Warga');

      const payload = {
        reporter_id: activeUser?.id || 1,
        village_id: Number(activeUser?.village_id) || 3,
        gps_latitude: gpsLocation.lat,
        gps_longitude: gpsLocation.lng,
        gps_address: fullAddress,
        family_count: Math.max(familyCount, totalVulnerable),
        has_elderly: vulnerable.elderly > 0,
        has_toddler: vulnerable.toddler > 0,
        has_disability: vulnerable.disability > 0,
        has_pregnant: vulnerable.pregnant > 0,
        elderly_count: vulnerable.elderly,
        toddler_count: vulnerable.toddler,
        disability_count: vulnerable.disability,
        pregnant_count: vulnerable.pregnant,
        photo_url: finalPhotoUrl,
        is_simulation: isSimMode
      };
      const res = await createSOSTicket(payload);
      setTicket(res);
      setStep(3);
      vibrate([200, 100, 200]);
      speak('Sinyal darurat SOS berhasil dikirim. Tetap tenang, petugas sedang memproses laporan Anda.');
      // Auto add to myTickets list
      setMyTickets(prev => [res, ...prev.filter(t => String(t.id) !== String(res.id) && String(t.ticket_number) !== String(res.ticket_number))]);
    } catch (err) {
      alert('Gagal mengirim SOS: ' + (err.message || 'Terjadi kesalahan'));
    } finally {
      setLoading(false);
    }
  };

  const getStatusBadge = (status) => {
    const s = (status || '').toLowerCase();
    switch (s) {
      case 'submitted':
      case 'menunggu':
        return <span className="status-badge-pill status-waspada">Menunggu Verifikasi</span>;
      case 'verified':
      case 'terverifikasi':
        return <span className="status-badge-pill status-siaga">Terverifikasi</span>;
      case 'dispatched':
      case 'armada meluncur':
        return <span className="status-badge-pill status-awas">Armada Meluncur</span>;
      case 'arrived':
      case 'tiba':
        return <span className="status-badge-pill" style={{ background: '#f3e8ff', color: '#7e22ce' }}>Tiba di Lokasi</span>;
      case 'completed':
      case 'selesai':
        return <span className="status-badge-pill status-aman">Selesai</span>;
      case 'rejected':
      case 'dibatalkan':
        return <span className="status-badge-pill" style={{ background: '#fee2e2', color: '#b91c1c' }}>Dibatalkan</span>;
      default:
        return <span className="status-badge-pill">{status || '—'}</span>;
    }
  };

  const renderTrackerSteps = (currentStatus, assignedUnit) => {
    const stepsConfig = [
      { key: 'submitted', title: '1. Tiket Diterima', desc: 'Menunggu konfirmasi petugas Pusdalops BPBD' },
      { key: 'verified', title: '2. Terverifikasi', desc: 'Petugas sedang menyusun koordinasi regu lapangan' },
      { key: 'dispatched', title: '3. Armada Bergerak', desc: assignedUnit ? `Armada ditugaskan: ${assignedUnit}` : 'Perahu karet & personel SAR dalam perjalanan' },
      { key: 'arrived', title: '4. Tiba di Lokasi', desc: 'Tim SAR telah tiba di titik evakuasi Anda' },
      { key: 'completed', title: '5. Selesai Evakuasi', desc: 'Warga telah dievakuasi ke tempat aman/posko' },
    ];

    const order = ['submitted', 'verified', 'dispatched', 'arrived', 'completed'];
    const currentIndex = order.indexOf(currentStatus);

    return (
      <div style={{ marginTop: '16px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        {stepsConfig.map((s, idx) => {
          const isDone = currentIndex >= idx;
          const isCurrent = currentIndex === idx;

          return (
            <div key={s.key} style={{ display: 'flex', gap: '12px', alignItems: 'flex-start', position: 'relative' }}>
              {idx < stepsConfig.length - 1 && (
                <div style={{
                  position: 'absolute',
                  left: '14px',
                  top: '28px',
                  bottom: '-14px',
                  width: '2px',
                  background: isDone && !isCurrent ? '#10b981' : '#e2e8f0',
                  zIndex: 1
                }} />
              )}
              <div style={{
                width: '30px',
                height: '30px',
                borderRadius: '50%',
                backgroundColor: isDone ? (isCurrent ? '#dc2626' : '#10b981') : '#f1f5f9',
                color: isDone ? 'white' : '#94a3b8',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 800,
                fontSize: '12px',
                flexShrink: 0,
                zIndex: 2,
                boxShadow: isCurrent ? '0 0 0 4px rgba(220, 38, 38, 0.2)' : 'none'
              }}>
                {isDone && !isCurrent ? '✓' : idx + 1}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: isCurrent ? 800 : 700, color: isCurrent ? '#dc2626' : (isDone ? '#0c1a24' : '#64748b'), fontSize: '0.88rem' }}>
                  {s.title}
                </div>
                <div style={{ fontSize: '0.78rem', color: isDone ? '#475569' : '#94a3b8', marginTop: '2px' }}>
                  {s.desc}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="warga-sos-view">
      {/* Top Action Row: Back & Live Clock */}
      <div className="sos-top-actions">
        <button 
          type="button"
          onClick={() => onNavigate('beranda')} 
          className="sos-back-btn"
          title="Kembali ke halaman utama"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="19" y1="12" x2="5" y2="12" />
            <polyline points="12 19 5 12 12 5" />
          </svg>
          <span>Kembali ke Beranda</span>
        </button>

        <div className="sos-clock-badge">
          <span className="sos-pulse-dot" />
          <span>Waktu Pelaporan Real:</span>
          <strong style={{ color: 'var(--warga-navy)' }}>{formatWIBDateTime(currentClock, true)}</strong>
        </div>
      </div>

      {/* Hero Command Header Banner */}
      <div className="sos-hero-banner">
        <div className="sos-hero-banner-main">
          <div className="sos-hero-badge-row">
            <span className="sos-hero-live-pill">
              <span className="sos-hero-live-dot" />
              JALUR PRIORITAS PUSDALOPS BPBD
            </span>
            <span className="sos-hero-gps-pill">
              {gpsLocation ? <span className="ui-inline-label"><IconLock size={13} /> GPS Terkunci Otomatis</span> : <span className="ui-inline-label"><IconRadio size={13} /> Mencari Sinyal GPS...</span>}
            </span>
          </div>
          <h1 className="sos-hero-title">Permintaan Evakuasi Darurat (SOS)</h1>
          <p className="sos-hero-subtitle">
            Sinyal lokasi Anda terhubung langsung ke monitor tim SAR Kecamatan Baureno. Ikuti <strong>2 langkah singkat</strong> di bawah agar armada penyelamat segera dikirim.
          </p>
        </div>

        <a href="tel:112" className="sos-hero-hotline" title="Hubungi Hotline Darurat 112">
          <span className="sos-hero-hotline-icon"><IconPhone size={18} /></span>
          <div className="sos-hero-hotline-text">
            <small>Darurat Telepon</small>
            <strong>Panggil 112</strong>
          </div>
        </a>
      </div>

      {/* Segmented Tab Switcher */}
      <div className="sos-segmented-tabs">
        <button
          type="button"
          onClick={() => setActiveTab('create')}
          className={`sos-segmented-tab tab-danger ${activeTab === 'create' ? 'active' : ''}`}
        >
          <span className="ui-inline-label"><IconAlert size={16} /> Buat Tiket SOS Baru</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`sos-segmented-tab ${activeTab === 'history' ? 'active' : ''}`}
        >
          <span className="ui-inline-label"><IconList size={16} /> Riwayat &amp; Status Tiket {myTickets.length > 0 && `(${myTickets.length})`}</span>
        </button>
      </div>

      {/* TAB 1: FORM SOS BARU */}
      {activeTab === 'create' && (
        <div className="sos-card">
          {/* Modern 3-Card Stepper */}
          <div className="sos-stepper-modern">
            <div
              className={`sos-step-card ${step === 1 ? 'active' : step > 1 ? 'completed' : ''}`}
              onClick={() => { if (step === 2) setStep(1); }}
              style={{ cursor: step === 2 ? 'pointer' : 'default' }}
            >
              <div className="sos-step-num">{step > 1 ? '✓' : '1'}</div>
              <div className="sos-step-meta">
                <strong>Titik Lokasi GPS</strong>
                <span>Kunci koordinat &amp; patokan</span>
              </div>
            </div>

            <div className={`sos-step-card ${step === 2 ? 'active' : step > 2 ? 'completed' : ''}`}>
              <div className="sos-step-num">{step > 2 ? '✓' : '2'}</div>
              <div className="sos-step-meta">
                <strong>Data Korban &amp; Foto</strong>
                <span>Jumlah jiwa &amp; kondisi</span>
              </div>
            </div>

            <div className={`sos-step-card ${step === 3 ? 'active' : ''}`}>
              <div className="sos-step-num">3</div>
              <div className="sos-step-meta">
                <strong>Pelacakan Tim SAR</strong>
                <span>Status armada real-time</span>
              </div>
            </div>
          </div>

          {/* SOS Lock Warning Banner if NOT in Emergency */}
          {!isEmergency && step < 3 && (
            <div style={{
              background: '#fffbeb',
              border: '1.5px solid #fde68a',
              borderRadius: '12px',
              padding: '16px 18px',
              marginBottom: '16px',
              display: 'flex',
              gap: '14px',
              alignItems: 'flex-start'
            }}>
              <div style={{ color: '#b45309', lineHeight: 1, marginTop: '2px' }}><IconLock size={26} /></div>
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                  <h4 style={{ margin: 0, color: '#92400e', fontSize: '0.96rem', fontWeight: 800 }}>
                    Layanan SOS Terkunci (Wilayah Belum Berstatus AWAS)
                  </h4>
                  <span style={{
                    background: '#fef3c7',
                    color: '#b45309',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: '6px',
                    border: '1px solid #fde68a'
                  }}>
                    Proteksi Keselamatan
                  </span>
                </div>
                <p style={{ margin: '0 0 12px', color: '#78350f', fontSize: '0.82rem', lineHeight: 1.55 }}>
                  Pengiriman tiket evakuasi darurat SOS ke Pusdalops BPBD <strong>hanya aktif</strong> jika status wilayah berada pada level <strong>DARURAT / AWAS</strong> (probabilitas ≥ 76%), atau saat <strong>Simulasi Akun Warga</strong> mencapai status AWAS.
                </p>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => {
                      if (onStartSimulationAwas) {
                        onStartSimulationAwas();
                      } else {
                        const key = `sigab_user_sim_state_${user?.id || 'guest'}`;
                        localStorage.setItem(key, JSON.stringify({ isRunning: true, phaseIndex: 3, remainingSec: 600, lastUpdated: Date.now() }));
                        window.dispatchEvent(new CustomEvent('sigab_sim_state_changed'));
                      }
                    }}
                    style={{
                      background: '#dc2626',
                      color: '#ffffff',
                      border: 'none',
                      padding: '8px 16px',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      fontWeight: 800,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      boxShadow: '0 2px 6px rgba(220, 38, 38, 0.25)'
                    }}
                  >
                    <IconAlert size={15} /><span>Aktifkan Fase AWAS (94%) & Buka Kunci SOS</span>
                  </button>
                  <span style={{ fontSize: '0.76rem', color: '#92400e' }}>
                    Gunakan opsi ini untuk simulasi / uji coba latihan evakuasi mandiri.
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Quick Simulation Data Fill Banner */}
          {step < 3 && (
            <div className="sos-simulation-card">
              <div className="sos-sim-text">
                <strong>
                  <IconFlask size={15} /><span>Mode Uji Coba / Demo Cepat</span>
                </strong>
                <p>
                  Sedang melakukan demonstrasi atau uji sistem? Isi formulir otomatis dengan 1 klik.
                </p>
              </div>
              <button
                type="button"
                className="btn-fill-sim"
                onClick={() => {
                  setFamilyCount(4);
                  setVulnerable({ elderly: 1, toddler: 1, pregnant: 0, disability: 0 });
                  setDetailPatokan('Air luapan sungai masuk ke dalam rumah setinggi 1.5 meter, arus deras, butuh evakuasi perahu karet segera!');
                  if (!gpsLocation) {
                    setGpsLocation({ lat: -7.1285, lng: 112.104 });
                    setAddress('Bantaran Bengawan Solo, RT 02 / RW 01, Desa Baureno, Kec. Baureno');
                  }
                }}
              >
                <span className="ui-inline-label"><IconZap size={14} /> Isi Data Contoh</span>
              </button>
            </div>
          )}

          {/* STEP 1: GPS & LOKASI */}
          {step === 1 && (
            <div className="sos-step">
              <h3 className="sos-section-title">1. Pastikan Lokasi Anda di Peta</h3>
              <p className="sos-section-desc">
                Titik lokasi Anda terkunci otomatis menggunakan GPS perangkat agar tim penyelamat BPBD dapat langsung menuju ke posisi Anda.
              </p>
              
              {/* Mini Map */}
              <div style={{ height: '280px', borderRadius: '12px', overflow: 'hidden', marginBottom: '16px', border: '1.5px solid var(--warga-border)', position: 'relative', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' }}>
                {gpsLocation ? (
                  <MapContainer
                    center={[gpsLocation.lat, gpsLocation.lng]}
                    zoom={16}
                    preferCanvas={true}
                    inertia={true}
                    inertiaDeceleration={2800}
                    style={{ height: '100%', width: '100%' }}
                  >
                    <TileLayer
                      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      updateWhenZooming={false}
                      updateWhenIdle={false}
                      keepBuffer={4}
                    />
                    <MapPanController center={gpsLocation} />
                    <Marker 
                      position={[gpsLocation.lat, gpsLocation.lng]} 
                      icon={userPinIcon}
                      draggable={false}
                    >
                      <Popup>
                        <div style={{ textAlign: 'center', fontSize: '12px' }}>
                          <strong style={{ color: '#dc2626' }}>Titik Evakuasi Real</strong><br />
                          <span>{address}</span><br />
                          <small style={{ color: '#16a34a', fontWeight: 600 }}>Terkunci otomatis via GPS perangkat</small>
                        </div>
                      </Popup>
                    </Marker>
                  </MapContainer>
                ) : (
                  <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', color: '#64748b', gap: '8px' }}>
                    <div style={{ width: '26px', height: '26px', border: '3px solid #cbd5e1', borderTopColor: 'var(--warga-teal)', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                    <span style={{ fontSize: '13px', fontWeight: 600 }}><span className="ui-inline-label" style={{ fontSize: '13px', fontWeight: 600 }}><IconRadio size={15} /> Mengunci koordinat GPS perangkat Anda...</span></span>
                  </div>
                )}
                
                {/* Floating Map Hint */}
                <div style={{
                  position: 'absolute',
                  top: '10px',
                  right: '10px',
                  zIndex: 999,
                  background: 'rgba(15, 23, 42, 0.85)',
                  backdropFilter: 'blur(4px)',
                  color: 'white',
                  padding: '6px 14px',
                  borderRadius: '20px',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  pointerEvents: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  border: '1px solid rgba(255, 255, 255, 0.15)'
                }}>
                  <span style={{ color: '#4ade80', display: 'inline-flex' }}><IconLock size={13} /></span>
                  <span>Lokasi Terkunci Real GPS</span>
                </div>
              </div>

              {/* Status Lokasi & Detail GPS Card */}
              <div className="sos-location-card">
                <div className="sos-location-head">
                  <div style={{ flex: 1, minWidth: '220px' }}>
                    <div className="sos-location-label">Alamat Terdeteksi:</div>
                    <div className="sos-location-address">
                      <span className="ui-inline-label"><IconPin size={15} /> <span>{address}</span></span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={detectGPS}
                    disabled={loadingGps}
                    className="btn-refresh-gps"
                  >
                    {loadingGps ? <span className="ui-inline-label"><IconRadio size={14} /> Mencari...</span> : <span className="ui-inline-label"><IconRefresh size={14} /> Refresh GPS</span>}
                  </button>
                </div>

                {gpsLocation && (
                  <div className="sos-coords-strip">
                    <span><strong>Lat:</strong> {gpsLocation.lat.toFixed(6)}</span>
                    <span><strong>Lng:</strong> {gpsLocation.lng.toFixed(6)}</span>
                    {gpsAccuracy && <span><strong>Akurasi:</strong> ±{Math.round(gpsAccuracy)}m</span>}
                    <span className={`sos-source-badge ${locationSource === 'real_gps' ? 'gps' : 'ip'}`}>
                      {locationSource === 'real_gps' ? '● Lokasi Perangkat Real (GPS)' : '● Lokasi Jaringan (IP)'}
                    </span>
                  </div>
                )}
              </div>

              {/* Detail Patokan Input with Quick Tap Chips */}
              <div className="sos-form-group">
                <label className="sos-form-label">
                  Patokan Lokasi &amp; Kondisi Singkat (Opsional — Ketuk chip di bawah untuk isi cepat)
                </label>
                <div className="sos-quick-chips">
                  {[
                    'Air sudah masuk rumah',
                    'Arus sungai deras',
                    'Dekat Masjid / Musala',
                    'Dekat Balai Desa',
                    'Butuh perahu karet segera',
                    'Bertahan di lantai 2 / atap',
                  ].map((chipText) => {
                    const isAdded = detailPatokan.toLowerCase().includes(chipText.toLowerCase());
                    return (
                      <button
                        key={chipText}
                        type="button"
                        className={`sos-quick-chip ${isAdded ? 'active' : ''}`}
                        onClick={() => {
                          if (isAdded) return;
                          setDetailPatokan((prev) =>
                            prev.trim() ? `${prev.trim()}, ${chipText}` : chipText
                          );
                        }}
                      >
                        <span>{isAdded ? '✓' : '+'}</span> {chipText}
                      </button>
                    );
                  })}
                </div>
                <input 
                  type="text" 
                  className="sos-input-text"
                  placeholder="Contoh: Depan Musala Nurul Huda RT 03 / Rumah pagar biru dekat balai desa"
                  value={detailPatokan}
                  onChange={(e) => setDetailPatokan(e.target.value)}
                />
              </div>

              {/* Next Button */}
              <div className="sos-action-row">
                <button 
                  type="button"
                  onClick={() => setStep(2)} 
                  disabled={!gpsLocation}
                  className="btn-sos-primary"
                  style={{ width: '100%', flex: 'none' }}
                >
                  <span>Lanjutkan ke Data Evakuasi</span>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="5" y1="12" x2="19" y2="12" />
                    <polyline points="12 5 19 12 12 19" />
                  </svg>
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: DATA KORBAN & FOTO */}
          {step === 2 && (
            <div className="sos-step">
              <div className="sos-step2-header-row">
                <div>
                  <h3 className="sos-section-title">2. Data Rombongan &amp; Kelompok Rentan</h3>
                  <p className="sos-section-desc" style={{ marginBottom: 0 }}>
                    Data ini menentukan skor prioritas penyelamatan dan kapasitas perahu SAR yang ditugaskan ke lokasi Anda.
                  </p>
                </div>
                <div className={`sos-triage-pill ${hasAnyVulnerable ? 'critical' : 'high'}`}>
                  <span className="sos-triage-dot" />
                  <div>
                    <small>Estimasi Prioritas SAR</small>
                    <strong>
                      {hasAnyVulnerable
                        ? `PRIORITAS UTAMA (${totalVulnerable} Rentan)`
                        : 'PRIORITAS TINGGI'}
                    </strong>
                  </div>
                </div>
              </div>
              
              {/* Jumlah Anggota Keluarga Stepper */}
              <div className="sos-form-group">
                <label className="sos-form-label">
                  Jumlah Jiwa yang Perlu Dievakuasi
                </label>
                <div className="sos-counter-box">
                  <span style={{ fontSize: '0.85rem', color: 'var(--warga-text-muted)', fontWeight: 600 }}>
                    Total anggota keluarga di lokasi:
                  </span>
                  <div className="sos-counter-controls">
                    <button
                      type="button"
                      className="sos-counter-btn"
                      disabled={familyCount <= Math.max(1, totalVulnerable)}
                      onClick={() => setFamilyCount(Math.max(1, totalVulnerable, familyCount - 1))}
                      title={familyCount <= Math.max(1, totalVulnerable) && totalVulnerable > 0 ? 'Kurangi jumlah kelompok rentan terlebih dahulu' : 'Kurangi'}
                    >
                      −
                    </button>
                    <span className="sos-counter-num">{familyCount}</span>
                    <button
                      type="button"
                      className="sos-counter-btn"
                      onClick={() => setFamilyCount(Math.min(50, familyCount + 1))}
                      title="Tambah"
                    >
                      +
                    </button>
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="sos-preset-row">
                  {[1, 2, 4, 6].map((num) => (
                    <button
                      key={num}
                      type="button"
                      className={`sos-preset-chip ${familyCount === num ? 'active' : ''}`}
                      onClick={() => setFamilyCount(Math.max(num, totalVulnerable))}
                    >
                      {num === 6 ? '6+ Jiwa' : `${num} Jiwa`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Kelompok Rentan Counter Grid */}
              <div className="sos-form-group">
                <div className="sos-vuln-label-row">
                  <label className="sos-form-label" style={{ marginBottom: 0 }}>
                    Kelompok Rentan (Atur jumlah anggota keluarga di lokasi):
                  </label>
                  {totalVulnerable > 0 && (
                    <span className="sos-vuln-total-pill">
                      {totalVulnerable} dari {familyCount} jiwa rentan
                    </span>
                  )}
                </div>
                <div className="sos-vulnerable-grid">
                  {[
                    {
                      key: 'elderly',
                      title: 'Lansia (>60 th)',
                      subtitle: 'Butuh bantuan mobilitas',
                      icon: <IconUser size={19} />,
                    },
                    {
                      key: 'toddler',
                      title: 'Balita / Anak',
                      subtitle: 'Butuh rompi pelampung anak',
                      icon: <IconUsers size={19} />,
                    },
                    {
                      key: 'pregnant',
                      title: 'Ibu Hamil',
                      subtitle: 'Prioritas medis & ambulans',
                      icon: <IconHeart size={19} />,
                    },
                    {
                      key: 'disability',
                      title: 'Disabilitas / Sakit',
                      subtitle: 'Butuh tandu evakuasi',
                      icon: <IconAccessibility size={19} />,
                    },
                  ].map((item) => {
                    const count = vulnerable[item.key] || 0;
                    return (
                      <div
                        key={item.key}
                        className={`sos-vulnerable-card ${count > 0 ? 'selected' : ''}`}
                        onClick={() => {
                          if (count === 0) updateVulnerableCount(item.key, 1);
                        }}
                      >
                        <div className="sos-vuln-left">
                          <span className="sos-vuln-icon">{item.icon}</span>
                          <div className="sos-vuln-info">
                            <strong>{item.title}</strong>
                            <span>{item.subtitle}</span>
                          </div>
                        </div>
                        <div
                          className="sos-vuln-stepper"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="sos-vuln-step-btn"
                            disabled={count <= 0}
                            onClick={() => updateVulnerableCount(item.key, -1)}
                            aria-label={`Kurangi jumlah ${item.title}`}
                            title={`Kurangi ${item.title}`}
                          >
                            −
                          </button>
                          <span className="sos-vuln-step-count" aria-live="polite">
                            {count}
                          </span>
                          <button
                            type="button"
                            className="sos-vuln-step-btn"
                            disabled={count >= 50}
                            onClick={() => updateVulnerableCount(item.key, 1)}
                            aria-label={`Tambah jumlah ${item.title}`}
                            title={`Tambah ${item.title}`}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* DOKUMENTASI FOTO SITUASI BANJIR */}
              <div className="sos-photo-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                  <label className="sos-form-label" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <IconCamera size={16} /> Foto Situasi Genangan / Banjir (Opsional)
                  </label>
                  <span className="sos-source-badge gps">
                    Sangat Dianjurkan
                  </span>
                </div>
                <p style={{ margin: '0 0 14px 0', color: 'var(--warga-text-muted)', fontSize: '0.78rem', lineHeight: 1.4 }}>
                  Dokumentasi visual ketinggian air dan kondisi lingkungan sekitar membantu tim BPBD menyiapkan armada penyelamat serta menentukan rute evakuasi yang tepat.
                </p>

                {/* Hidden File Inputs */}
                <input 
                  type="file" 
                  accept="image/*" 
                  capture="environment" 
                  ref={cameraInputRef} 
                  onChange={handlePhotoSelect} 
                  style={{ display: 'none' }} 
                />
                <input 
                  type="file" 
                  accept="image/*" 
                  ref={galleryInputRef} 
                  onChange={handlePhotoSelect} 
                  style={{ display: 'none' }} 
                />

                {/* Live Camera Viewfinder */}
                {isCameraActive ? (
                  <div style={{ position: 'relative', borderRadius: '12px', overflow: 'hidden', background: '#000000', border: '2px solid #dc2626', boxShadow: '0 8px 24px rgba(220, 38, 38, 0.25)' }}>
                    {cameraFlash && (
                      <div style={{ position: 'absolute', inset: 0, background: '#ffffff', zIndex: 30, opacity: 0.85, transition: 'opacity 0.2s' }} />
                    )}

                    <video 
                      ref={videoRef} 
                      autoPlay 
                      playsInline 
                      muted 
                      style={{ width: '100%', height: '320px', objectFit: 'cover', display: 'block' }} 
                    />

                    {/* Viewfinder HUD Overlays */}
                    <div style={{ position: 'absolute', top: '12px', left: '12px', right: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 10 }}>
                      <span style={{ background: 'rgba(220, 38, 38, 0.85)', color: 'white', padding: '4px 10px', borderRadius: '20px', fontSize: '11px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ width: '8px', height: '8px', background: 'white', borderRadius: '50%', display: 'inline-block', animation: 'pulseDotNearest 1.2s infinite' }} />
                        KAMERA AKTIF
                      </span>

                      <button
                        type="button"
                        onClick={switchCamera}
                        style={{
                          background: 'rgba(15, 23, 42, 0.75)',
                          color: 'white',
                          border: '1px solid rgba(255,255,255,0.3)',
                          padding: '6px 12px',
                          borderRadius: '20px',
                          fontSize: '11px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px'
                        }}
                      >
                        <span className="ui-inline-label"><IconRefresh size={13} /> Beralih Kamera</span>
                      </button>
                    </div>

                    <div style={{ position: 'absolute', inset: '40px', border: '1px dashed rgba(255,255,255,0.4)', borderRadius: '10px', pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <div style={{ width: '40px', height: '40px', border: '2px solid rgba(255,255,255,0.6)', borderRadius: '50%' }} />
                    </div>

                    <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: '16px', background: 'linear-gradient(transparent, rgba(0,0,0,0.85))', display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 10 }}>
                      <button
                        type="button"
                        onClick={stopLiveCamera}
                        style={{
                          background: 'rgba(255,255,255,0.2)',
                          color: 'white',
                          border: 'none',
                          padding: '8px 14px',
                          borderRadius: '8px',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        ✕ Batal
                      </button>

                      <button
                        type="button"
                        onClick={capturePhotoFromCamera}
                        style={{
                          width: '64px',
                          height: '64px',
                          borderRadius: '50%',
                          background: '#ffffff',
                          border: '4px solid #dc2626',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          boxShadow: '0 0 20px rgba(220, 38, 38, 0.6)'
                        }}
                        title="Ambil foto"
                      >
                        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: '18px' }}>
                          <IconCamera size={20} />
                        </div>
                      </button>

                      <div style={{ width: '60px' }} />
                    </div>
                  </div>
                ) : cameraError ? (
                  <div style={{ background: '#fee2e2', border: '1px solid #fecaca', borderRadius: '10px', padding: '14px', marginBottom: '12px' }}>
                    <div style={{ color: '#dc2626', fontWeight: 800, fontSize: '13px', marginBottom: '4px' }}>
                      <span className="ui-inline-label"><IconAlert size={15} /> Akses Kamera Terkendala</span>
                    </div>
                    <p style={{ margin: '0 0 10px 0', fontSize: '12px', color: '#991b1b' }}>
                      {cameraError}
                    </p>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => startLiveCamera(cameraFacing)}
                        className="btn-sos-primary"
                        style={{ padding: '6px 14px', fontSize: '12px', flex: 'none' }}
                      >
                        Coba Lagi
                      </button>
                      <button
                        type="button"
                        onClick={() => galleryInputRef.current?.click()}
                        className="btn-sos-secondary"
                        style={{ padding: '6px 14px', fontSize: '12px', flex: 'none' }}
                      >
                        Pilih dari File
                      </button>
                    </div>
                  </div>
                ) : !photoPreview ? (
                  <div className="sos-photo-actions-grid">
                    <button
                      type="button"
                      onClick={() => startLiveCamera(cameraFacing)}
                      className="btn-open-camera"
                    >
                      <IconCamera size={18} />
                      <span>Buka Kamera Langsung</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => galleryInputRef.current?.click()}
                      className="btn-open-gallery"
                    >
                      <IconImage size={17} />
                      <span>Pilih dari Galeri</span>
                    </button>
                  </div>
                ) : (
                  <div style={{ position: 'relative', borderRadius: '10px', overflow: 'hidden', border: '2px solid #10b981', background: '#0f172a' }}>
                    <img 
                      src={photoPreview} 
                      alt="Hasil Foto Banjir" 
                      style={{ width: '100%', maxHeight: '260px', objectFit: 'cover', display: 'block', cursor: 'pointer' }}
                      onClick={() => setLightboxPhoto(photoPreview)}
                    />
                    <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: '10px 14px', background: 'rgba(15, 23, 42, 0.88)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'white', fontSize: '12px' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
                        <span style={{ color: '#4ade80' }}>✓</span> Foto Siap Dikirim
                      </span>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button
                          type="button"
                          onClick={() => startLiveCamera(cameraFacing)}
                          style={{ background: 'var(--warga-teal)', border: 'none', color: 'white', padding: '5px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 700 }}
                        >
                          <span className="ui-inline-label"><IconCamera size={13} /> Ambil Ulang</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleRemovePhoto}
                          style={{ background: '#dc2626', border: 'none', color: 'white', padding: '5px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 700 }}
                        >
                          Hapus
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Action Buttons: Back & Submit */}
              <div className="sos-action-row">
                <button 
                  type="button"
                  onClick={() => setStep(1)} 
                  className="btn-sos-secondary"
                >
                  ← Kembali ke Lokasi
                </button>
                <button 
                  type="button"
                  onClick={handleSubmit} 
                  disabled={!isEmergency || loading}
                  className="btn-sos-danger-submit"
                  style={{
                    flex: 2,
                    background: !isEmergency ? '#94a3b8' : undefined,
                    borderColor: !isEmergency ? '#94a3b8' : undefined,
                    cursor: !isEmergency ? 'not-allowed' : 'pointer',
                    opacity: !isEmergency ? 0.8 : 1
                  }}
                >
                  {!isEmergency ? (
                    <>
                      <IconLock size={16} />
                      <span>PENGIRIMAN TERKUNCI (STATUS BELUM AWAS)</span>
                    </>
                  ) : (
                    <>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                        <line x1="12" y1="9" x2="12" y2="13" />
                        <line x1="12" y1="17" x2="12.01" y2="17" />
                      </svg>
                      <span>{loading ? 'Mengirim Data...' : 'KIRIM PERMINTAAN SOS'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: TIKET BERHASIL & TRACKING LIVE */}
          {step === 3 && ticket && (
            <div className="sos-step">
              <div className="sos-success-hero">
                <div className="sos-success-icon">{ticket._local_only ? <IconAlert size={22} /> : '✓'}</div>
                <h3 className="sos-section-title" style={{ color: ticket._local_only ? '#b45309' : '#15803d' }}>
                  {ticket._local_only ? 'Tiket SOS Tersimpan Lokal (Server Offline)' : 'Permintaan SOS Berhasil Dikirim!'}
                </h3>
                <p className="sos-section-desc" style={{ marginBottom: 0 }}>
                  {ticket._local_only
                    ? 'Server backend tidak terjangkau dari perangkat ini sehingga tiket hanya tersimpan di browser Anda dan belum masuk ke monitor Admin.'
                    : 'Laporan darurat Anda telah masuk ke monitor Pusdalops BPBD Baureno.'}
                </p>
              </div>

              {/* Summary Card */}
              <div className="sos-ticket-summary-card">
                <div className="sos-ticket-summary-row">
                  <span style={{ color: 'var(--warga-text-muted)' }}>Nomor Tiket:</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--warga-navy)' }}>
                      {ticket.ticket_number || ticket.id}
                    </span>
                    {ticket.is_simulation && (
                      <span style={{
                        background: '#8b5cf6',
                        color: '#ffffff',
                        fontSize: '0.68rem',
                        fontWeight: 800,
                        padding: '2px 8px',
                        borderRadius: '6px',
                        letterSpacing: '0.04em',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px'
                      }}>
                        <IconFlask size={12} /> SIMULASI
                      </span>
                    )}
                  </div>
                </div>
                <div className="sos-ticket-summary-row">
                  <span style={{ color: 'var(--warga-text-muted)' }}>Waktu Terkirim:</span>
                  <span style={{ fontWeight: 700, color: 'var(--warga-navy)' }}>
                    {formatWIBDateTime(ticket.submitted_at || ticket.created_at || new Date())}
                  </span>
                </div>
                <div className="sos-ticket-summary-row">
                  <span style={{ color: 'var(--warga-text-muted)' }}>Jumlah Korban:</span>
                  <span style={{ fontWeight: 700, color: 'var(--warga-navy)' }}>
                    {ticket.family_count} Jiwa
                  </span>
                </div>
                <div className="sos-ticket-summary-row">
                  <span style={{ color: 'var(--warga-text-muted)' }}>Status Saat Ini:</span>
                  {getStatusBadge(ticket.status)}
                </div>

                {ticket.photo_url && (
                  <div style={{ marginTop: '12px', borderTop: '1px solid var(--warga-border)', paddingTop: '10px' }}>
                    <span style={{ fontSize: '12px', color: 'var(--warga-text-muted)', display: 'block', marginBottom: '6px', fontWeight: 700 }}>
                      <span className="ui-inline-label" style={{ fontSize: '12px', color: 'var(--warga-text-muted)', marginBottom: '6px', fontWeight: 700 }}><IconCamera size={14} /> Foto Situasi yang Dikirim:</span>
                    </span>
                    <img 
                      src={resolveMediaUrl(ticket.photo_url)} 
                      alt="Foto Lokasi" 
                      style={{ width: '100%', maxHeight: '180px', objectFit: 'cover', borderRadius: '8px', border: '1px solid var(--warga-border)', cursor: 'pointer' }}
                      onClick={() => setLightboxPhoto(resolveMediaUrl(ticket.photo_url))}
                    />
                  </div>
                )}
              </div>

              {/* Real-time Tracking Stepper */}
              <div className="sos-tracker-box">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid #e0f2fe', paddingBottom: '10px' }}>
                  <h4 style={{ margin: 0, color: '#0369a1', fontSize: '0.92rem', fontWeight: 800 }}>
                    <span className="ui-inline-label"><IconRadio size={16} /> Pelacakan Evakuasi Real-time</span>
                  </h4>
                  <span style={{ fontSize: '0.72rem', color: '#0284c7', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span className="sos-pulse-dot" style={{ background: '#0284c7' }} /> Terhubung Live
                  </span>
                </div>
                {renderTrackerSteps(ticket.status, ticket.assigned_unit)}
              </div>

              {/* Call 112 Hotline Box */}
              <div className="sos-call-112-box">
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ color: '#dc2626', display: 'inline-flex' }}><IconPhone size={20} /></span>
                  <div>
                    <strong style={{ color: '#b91c1c', display: 'block', fontSize: '0.85rem' }}>
                      Butuh bantuan langsung via telepon?
                    </strong>
                    <span style={{ color: '#7f1d1d', fontSize: '0.76rem' }}>
                      Tetap di tempat tinggi, hubungi petugas siaga darurat:
                    </span>
                  </div>
                </div>
                <a 
                  href="tel:112" 
                  className="btn-fill-sim"
                  style={{ textDecoration: 'none' }}
                >
                  Panggil 112 (Bebas Pulsa)
                </a>
              </div>

              <button
                type="button"
                onClick={() => { setStep(1); setTicket(null); setPhotoFile(null); setPhotoPreview(null); setPhotoBase64(null); }}
                className="btn-sos-secondary"
                style={{ width: '100%' }}
              >
                + Buat Laporan SOS Baru Lainnya
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: RIWAYAT & STATUS TIKET WARGA */}
      {activeTab === 'history' && (
        <div className="sos-card">
          <div className="sos-card-head">
            <h2 className="sos-card-title">
              <span className="ui-inline-label"><IconList size={20} /> Riwayat &amp; Status Tiket SOS Anda</span>
            </h2>
            <button
              type="button"
              onClick={loadMyTickets}
              className="btn-refresh-gps"
            >
              <span className="ui-inline-label"><IconRefresh size={14} /> Segarkan Data</span>
            </button>
          </div>

          {/* Permanent Archive Callout */}
          <div style={{
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            borderRadius: '10px',
            padding: '10px 14px',
            marginBottom: '16px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            fontSize: '0.8rem',
            color: '#166534'
          }}>
            <span style={{ color: '#15803d', display: 'inline-flex', flexShrink: 0 }}><IconShield size={20} /></span>
            <span>
              <strong>Arsip Riwayat Permanen:</strong> Seluruh laporan SOS (kejadian darurat riil maupun sesi latihan simulasi) tersimpan secara permanen di riwayat akun Anda dan tidak akan terhapus meskipun simulasi telah selesai.
            </span>
          </div>

          {/* Search bar & Filter Pills for My Tickets */}
          {myTickets.length > 0 && (
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '10px',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '20px',
              padding: '12px 14px',
              background: '#f8fafc',
              borderRadius: '12px',
              border: '1px solid var(--warga-border)'
            }}>
              {/* Search Input */}
              <div style={{ position: 'relative', flex: '1 1 200px', minWidth: '180px' }}>
                <input
                  type="text"
                  placeholder="Cari kode tiket (SOS-2026-...) ..."
                  value={ticketSearch}
                  onChange={(e) => setTicketSearch(e.target.value)}
                  className="sos-input-text"
                  style={{ padding: '8px 12px 8px 34px', fontSize: '0.82rem' }}
                />
                <span style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', fontSize: '13px' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}><IconSearch size={14} /></span>
                </span>
                {ticketSearch && (
                  <button
                    type="button"
                    onClick={() => setTicketSearch('')}
                    style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '12px' }}
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Filter Pills */}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setTicketFilterStatus('all')}
                  className={`sos-preset-chip ${ticketFilterStatus === 'all' ? 'active' : ''}`}
                >
                  Semua ({myTickets.length})
                </button>
                <button
                  type="button"
                  onClick={() => setTicketFilterStatus('simulation')}
                  className={`sos-preset-chip ${ticketFilterStatus === 'simulation' ? 'active' : ''}`}
                >
                  <span className="ui-inline-label"><IconFlask size={13} /> Simulasi ({myTickets.filter(t => t.is_simulation).length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTicketFilterStatus('waiting')}
                  className={`sos-preset-chip ${ticketFilterStatus === 'waiting' ? 'active' : ''}`}
                >
                  Menunggu ({myTickets.filter(t => (t.status === 'submitted' || t.status === 'MENUNGGU')).length})
                </button>
                <button
                  type="button"
                  onClick={() => setTicketFilterStatus('process')}
                  className={`sos-preset-chip ${ticketFilterStatus === 'process' ? 'active' : ''}`}
                >
                  Diproses ({myTickets.filter(t => ['verified', 'dispatched', 'arrived'].includes(t.status)).length})
                </button>
                <button
                  type="button"
                  onClick={() => setTicketFilterStatus('completed')}
                  className={`sos-preset-chip ${ticketFilterStatus === 'completed' ? 'active' : ''}`}
                >
                  Selesai ({myTickets.filter(t => t.status === 'completed').length})
                </button>
              </div>
            </div>
          )}

          {loadingTickets ? (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--warga-text-muted)' }}>
              <span className="ui-inline-label" style={{ justifyContent: 'center' }}><IconClock size={16} /> Memuat riwayat tiket evakuasi...</span>
            </div>
          ) : myTickets.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '3rem', background: '#f8fafc', borderRadius: '12px', border: '1px dashed var(--warga-border)' }}>
              <div style={{ marginBottom: '10px', color: '#64748b' }}><IconShield size={36} /></div>
              <h3 style={{ color: 'var(--warga-navy)', margin: '0 0 4px 0', fontSize: '1.05rem', fontWeight: 800 }}>Belum Ada Tiket SOS</h3>
              <p style={{ color: 'var(--warga-text-muted)', fontSize: '0.82rem', margin: 0 }}>
                Anda belum pernah mengajukan tiket evakuasi darurat.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className="btn-sos-danger-submit"
                style={{ marginTop: '16px', padding: '10px 20px', fontSize: '0.82rem' }}
              >
                <span className="ui-inline-label"><IconAlert size={15} /> Buat Permintaan SOS</span>
              </button>
            </div>
          ) : filteredMyTickets.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '2.5rem', background: '#f8fafc', borderRadius: '12px', border: '1px dashed var(--warga-border)' }}>
              <div style={{ marginBottom: '8px', color: '#64748b' }}><IconSearch size={30} /></div>
              <h4 style={{ color: 'var(--warga-navy)', margin: '0 0 4px 0', fontWeight: 800 }}>Tidak Ada Tiket yang Cocok</h4>
              <p style={{ color: 'var(--warga-text-muted)', fontSize: '0.82rem', margin: 0 }}>
                Tidak ditemukan tiket dengan kata kunci "{ticketSearch}".
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {filteredMyTickets.map((t) => (
                <div 
                  key={t.id} 
                  style={{
                    border: '1px solid var(--warga-border)',
                    borderRadius: '12px',
                    padding: '18px 20px',
                    background: t.status === 'dispatched' ? '#fffdf5' : '#ffffff',
                    boxShadow: '0 2px 8px rgba(12, 26, 36, 0.04)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <span style={{ fontWeight: 800, fontSize: '0.98rem', color: 'var(--warga-navy)' }}>
                        {t.ticket_number || t.id}
                      </span>
                      {t.is_simulation && (
                        <span style={{
                          background: '#8b5cf6',
                          color: '#ffffff',
                          fontSize: '0.66rem',
                          fontWeight: 800,
                          padding: '2px 8px',
                          borderRadius: '6px',
                          letterSpacing: '0.04em',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px'
                        }}>
                          <IconFlask size={12} /> SIMULASI
                        </span>
                      )}
                      <span style={{ fontSize: '0.78rem', color: 'var(--warga-text-muted)' }}>
                        {formatWIBDateTime(t.submitted_at || t.created_at)}
                      </span>
                    </div>
                    {getStatusBadge(t.status)}
                  </div>

                  <div style={{ fontSize: '0.84rem', color: 'var(--warga-text-body)', lineHeight: 1.5, marginBottom: '8px' }}>
                    <div className="ui-inline-label"><IconPin size={14} /> <span><strong>Lokasi:</strong> {t.gps_address}</span></div>
                    <div className="ui-inline-label" style={{ marginTop: '3px' }}><IconUsers size={14} /> <span><strong>Jumlah Korban:</strong> {t.family_count} Jiwa{formatTicketVulnerable(t)}</span></div>
                    {t.assigned_unit && (
                      <div className="ui-inline-label" style={{ color: '#b45309', fontWeight: 700, marginTop: '4px' }}>
                        <IconNavigation size={14} /> <span><strong>Armada Ditugaskan:</strong> {t.assigned_unit}</span>
                      </div>
                    )}
                  </div>

                  {/* Foto Terlampir di Riwayat */}
                  {t.photo_url && (
                    <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--warga-border)', display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <img 
                        src={resolveMediaUrl(t.photo_url)} 
                        alt="Foto Tiket" 
                        style={{ width: '60px', height: '60px', objectFit: 'cover', borderRadius: '8px', border: '1px solid var(--warga-border)', cursor: 'pointer' }}
                        onClick={() => setLightboxPhoto(resolveMediaUrl(t.photo_url))}
                      />
                      <div>
                        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--warga-navy)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}><IconCamera size={14} /> Foto Situasi Banjir</span>
                        <button
                          type="button"
                          onClick={() => setLightboxPhoto(resolveMediaUrl(t.photo_url))}
                          style={{ background: 'none', border: 'none', color: 'var(--warga-teal)', fontSize: '0.74rem', cursor: 'pointer', padding: 0, textDecoration: 'underline', fontWeight: 700 }}
                        >
                          Lihat Ukuran Penuh ↗
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Tracker Stepper for In-Progress Tickets */}
                  {['submitted', 'verified', 'dispatched', 'arrived'].includes(t.status) && (
                    <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px dashed var(--warga-border)' }}>
                      {renderTrackerSteps(t.status, t.assigned_unit)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Lightbox Modal untuk Melihat Foto Penuh */}
      {lightboxPhoto && (
        <div 
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
          onClick={() => setLightboxPhoto(null)}
        >
          <div style={{ position: 'relative', maxWidth: '92vw', maxHeight: '92vh' }} onClick={e => e.stopPropagation()}>
            <img 
              src={lightboxPhoto} 
              alt="Foto Situasi Penuh" 
              style={{ maxWidth: '100%', maxHeight: '85vh', borderRadius: '8px', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.5)', display: 'block' }} 
            />
            <button
              type="button"
              onClick={() => setLightboxPhoto(null)}
              style={{ position: 'absolute', top: '-14px', right: '-14px', background: '#dc2626', color: 'white', border: 'none', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', fontWeight: 'bold', fontSize: '16px', boxShadow: '0 2px 6px rgba(0,0,0,0.3)' }}
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
