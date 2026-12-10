import { useEffect, useRef, useState } from 'react'
import { useAccessibility } from '../../context/AccessibilityContext'
import { IconStop, IconVolume } from './Icons'

const DOCK_STORAGE_KEY = 'sigab_a11y_mobile_y'
const DOCK_MIN_TOP = 88
const DOCK_BOTTOM_OFFSET = 148
const ADMIN_HASHES = new Set([
  '#petugas',
  '#admin',
  '#portal-petugas',
  '#portal-admin',
  '#dashboard-petugas',
  '#dashboard-admin',
  '#radar',
  '#radar-admin',
  '#sos',
  '#sos-admin',
  '#posko',
  '#posko-admin',
  '#masuk-petugas',
  '#login-petugas',
])

function isAdminHash() {
  if (typeof window === 'undefined') return false
  const h = (window.location.hash || '').split('?')[0].toLowerCase()
  return ADMIN_HASHES.has(h)
}

function clampDockY(y) {
  if (typeof window === 'undefined') return DOCK_MIN_TOP
  return Math.round(
    Math.min(Math.max(DOCK_MIN_TOP, y), Math.max(DOCK_MIN_TOP, window.innerHeight - DOCK_BOTTOM_OFFSET)),
  )
}

export const AccessibilityIcon = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="4.5" r="2" />
    <path d="M5 9.5h14" />
    <path d="M12 9.5v5.5" />
    <path d="M9 21l3-6 3 6" />
  </svg>
)

export default function AccessibilityWidget() {
  const {
    prefs,
    updatePref,
    resetPrefs,
    readCurrentScreen,
    stopSpeaking,
    isSpeaking,
    isPanelOpen,
    closePanel,
    togglePanel,
    activeCount,
    speechSupported,
    vibrationSupported,
  } = useAccessibility()

  const panelRef = useRef(null)
  const [isAdminRoute, setIsAdminRoute] = useState(() => isAdminHash())
  const [dockY, setDockY] = useState(() => {
    if (typeof window === 'undefined') return null
    try {
      const saved = localStorage.getItem(DOCK_STORAGE_KEY)
      if (saved === null) return null
      const parsed = Number(saved)
      return Number.isFinite(parsed) ? clampDockY(parsed) : null
    } catch {
      return null
    }
  })
  const [isScrolling, setIsScrolling] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const dragRef = useRef({ active: false, pointerId: null, startY: 0, startTop: 0, moved: false, lastY: null })
  const suppressClickRef = useRef(false)
  const scrollTimerRef = useRef(null)

  // Nonaktifkan widget aksesibilitas saat berada di halaman Admin / Petugas
  useEffect(() => {
    const syncRoute = () => {
      const admin = isAdminHash()
      setIsAdminRoute(admin)
      if (admin) closePanel()
    }
    syncRoute()
    window.addEventListener('hashchange', syncRoute)
    window.addEventListener('popstate', syncRoute)
    return () => {
      window.removeEventListener('hashchange', syncRoute)
      window.removeEventListener('popstate', syncRoute)
    }
  }, [closePanel])

  // Keyboard shortcut Alt+A to toggle, Escape to close
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (isAdminRoute) return
      if (e.altKey && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault()
        togglePanel()
      } else if (e.key === 'Escape' && isPanelOpen) {
        closePanel()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isAdminRoute, isPanelOpen, togglePanel, closePanel])

  // Auto-tuck mobile dock while scrolling so content remains unobstructed
  useEffect(() => {
    const handleScroll = () => {
      if (window.innerWidth >= 768) return
      setIsScrolling(true)
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = setTimeout(() => {
        setIsScrolling(false)
      }, 650)
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', handleScroll)
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    }
  }, [])

  // Keep custom mobile dock Y position within safe viewport bounds on resize/rotation
  useEffect(() => {
    if (dockY === null) return
    const handleResize = () => {
      setDockY((prev) => (prev === null ? null : clampDockY(prev)))
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [dockY])

  const handleDockPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      startTop: rect.top,
      moved: false,
      lastY: rect.top,
    }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }

  const handleDockPointerMove = (e) => {
    if (!dragRef.current.active || dragRef.current.pointerId !== e.pointerId) return
    const deltaY = e.clientY - dragRef.current.startY
    if (!dragRef.current.moved && Math.abs(deltaY) > 6) {
      dragRef.current.moved = true
      setIsDragging(true)
    }
    if (dragRef.current.moved) {
      const nextY = clampDockY(dragRef.current.startTop + deltaY)
      dragRef.current.lastY = nextY
      setDockY(nextY)
    }
  }

  const finishDrag = (e) => {
    if (!dragRef.current.active) return
    if (dragRef.current.pointerId !== null) {
      try {
        e.currentTarget.releasePointerCapture?.(dragRef.current.pointerId)
      } catch {
        // Ignore if capture was already released
      }
    }
    if (dragRef.current.moved) {
      suppressClickRef.current = true
      try {
        localStorage.setItem(DOCK_STORAGE_KEY, String(dragRef.current.lastY))
      } catch {
        // Ignore storage quota errors
      }
    }
    dragRef.current.active = false
    setIsDragging(false)
  }

  const handleDockClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    togglePanel()
  }

  const handleSkipToContent = (e) => {
    e.preventDefault()
    const target =
      document.querySelector('main') ||
      document.querySelector('[role="main"]') ||
      document.querySelector('h1')
    if (target) {
      if (!target.hasAttribute('tabindex')) {
        target.setAttribute('tabindex', '-1')
      }
      target.focus()
      target.scrollIntoView({ behavior: prefs.reduceMotion ? 'auto' : 'smooth', block: 'start' })
    }
  }

  if (isAdminRoute) return null

  return (
    <>
      <a href="#main-content" className="skip-to-content" onClick={handleSkipToContent}>
        Lewati ke konten utama
      </a>

      {!isPanelOpen && (
        <button
          type="button"
          className={`a11y-mobile-dock${isScrolling && !isDragging ? ' is-scrolling' : ''}${isDragging ? ' is-dragging' : ''}${activeCount > 0 ? ' has-active' : ''}`}
          style={dockY !== null ? { top: `${dockY}px`, bottom: 'auto' } : undefined}
          onPointerDown={handleDockPointerDown}
          onPointerMove={handleDockPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onClick={handleDockClick}
          aria-label={activeCount > 0 ? `Pengaturan Aksesibilitas (${activeCount} aktif)` : 'Pengaturan Aksesibilitas'}
          title="Aksesibilitas (geser atas/bawah untuk memindahkan)"
        >
          <span className="a11y-mobile-dock-grip" aria-hidden="true" />
          <AccessibilityIcon size={18} />
          {activeCount > 0 && (
            <span className="a11y-mobile-dock-badge" aria-hidden="true">
              {activeCount}
            </span>
          )}
        </button>
      )}

      {isPanelOpen && (
        <div
          className="a11y-modal-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePanel()
          }}
        >
          <section
            ref={panelRef}
            className="a11y-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Pengaturan Aksesibilitas SIGAB"
          >
            <div className="a11y-panel-header">
              <h2 className="a11y-panel-title">
                <AccessibilityIcon size={19} />
                <span>Pengaturan Aksesibilitas</span>
              </h2>
              <button
                type="button"
                className="a11y-close-btn"
                onClick={closePanel}
                aria-label="Tutup panel aksesibilitas"
              >
                ✕
              </button>
            </div>

            <div className="a11y-section">
              <span className="a11y-label">Ukuran Teks</span>
              <div className="a11y-font-group" role="group" aria-label="Ukuran Teks">
                {[
                  { id: 'normal', label: 'Normal' },
                  { id: 'large', label: 'Besar' },
                  { id: 'xlarge', label: 'Ekstra' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`a11y-pill-btn ${prefs.fontSize === opt.id ? 'active' : ''}`}
                    aria-pressed={prefs.fontSize === opt.id}
                    onClick={() => updatePref('fontSize', opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="a11y-section">
              <span className="a11y-label">Tampilan & Kenyamanan</span>
              <div className="a11y-toggle-list">
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.highContrast}
                  className={`a11y-toggle-item ${prefs.highContrast ? 'active' : ''}`}
                  onClick={() => updatePref('highContrast', !prefs.highContrast)}
                >
                  <div className="a11y-toggle-text">
                    <strong>Mode Kontras Tinggi</strong>
                    <span>Perjelas batas, fokus & teks luar ruang</span>
                  </div>
                  <span className="a11y-switch" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.readableSpacing}
                  className={`a11y-toggle-item ${prefs.readableSpacing ? 'active' : ''}`}
                  onClick={() => updatePref('readableSpacing', !prefs.readableSpacing)}
                >
                  <div className="a11y-toggle-text">
                    <strong>Spasi Baca Nyaman</strong>
                    <span>Jarak huruf & baris lebih renggang</span>
                  </div>
                  <span className="a11y-switch" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.reduceMotion}
                  className={`a11y-toggle-item ${prefs.reduceMotion ? 'active' : ''}`}
                  onClick={() => updatePref('reduceMotion', !prefs.reduceMotion)}
                >
                  <div className="a11y-toggle-text">
                    <strong>Kurangi Animasi</strong>
                    <span>Matikan efek gerak & transisi</span>
                  </div>
                  <span className="a11y-switch" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="a11y-section">
              <span className="a11y-label">Bantuan Darurat & Suara</span>
              <div className="a11y-toggle-list">
                {speechSupported && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.voiceEnabled}
                    className={`a11y-toggle-item ${prefs.voiceEnabled ? 'active' : ''}`}
                    onClick={() => updatePref('voiceEnabled', !prefs.voiceEnabled)}
                  >
                    <div className="a11y-toggle-text">
                      <strong>Pembaca Suara (ID)</strong>
                      <span>Bacakan status darurat & SOS</span>
                    </div>
                    <span className="a11y-switch" aria-hidden="true" />
                  </button>
                )}

                {vibrationSupported && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.vibrationEnabled}
                    className={`a11y-toggle-item ${prefs.vibrationEnabled ? 'active' : ''}`}
                    onClick={() => updatePref('vibrationEnabled', !prefs.vibrationEnabled)}
                  >
                    <div className="a11y-toggle-text">
                      <strong>Getar Darurat (HP)</strong>
                      <span>Pola getar saat peringatan/SOS</span>
                    </div>
                    <span className="a11y-switch" aria-hidden="true" />
                  </button>
                )}
              </div>

              {speechSupported && (
                <div className="a11y-voice-actions">
                  <button
                    type="button"
                    className="a11y-action-btn ui-inline-label"
                    style={{ justifyContent: 'center' }}
                    onClick={readCurrentScreen}
                  >
                    <IconVolume size={15} />
                    <span>Bacakan Layar Ini</span>
                  </button>
                  {isSpeaking && (
                    <button
                      type="button"
                      className="a11y-action-btn stop ui-inline-label"
                      style={{ justifyContent: 'center' }}
                      onClick={stopSpeaking}
                    >
                      <IconStop size={15} />
                      <span>Berhenti</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="a11y-panel-footer">
              <span>Pintasan: Alt + A</span>
              <button type="button" className="a11y-reset-btn" onClick={resetPrefs}>
                Reset Default
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}
