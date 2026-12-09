"""
Scheduler (Cron Job) untuk menjalankan task latar belakang secara otomatis.
Menggunakan APScheduler untuk menjalankan Flood Engine setiap 30 menit.
"""

import logging
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy.orm import Session
import asyncio

from datetime import datetime, timedelta
from .database import SessionLocal
from ..services.flood_engine import assess_and_update_flood_risks
from ..services.flood_simulation import simulation_manager

logger = logging.getLogger("scheduler")

# Inisialisasi scheduler
scheduler = AsyncIOScheduler()

async def run_flood_engine_job():
    """Job untuk menjalankan update risiko banjir secara otomatis."""
    # Jangan menimpa data saat simulasi banjir 7 fase sedang berjalan
    try:
        if simulation_manager.get_status().get("is_running"):
            logger.info("[Scheduler] Simulasi banjir sedang aktif — melewati sinkronisasi periodik.")
            return
    except Exception:
        pass

    logger.info("[Scheduler] Memulai eksekusi Flood Engine otomatis...")
    db: Session = SessionLocal()
    try:
        # Jalankan kalkulasi risiko (akan mengambil cuaca, debit, dan hitung probabilitas)
        result = await assess_and_update_flood_risks(db)
        logger.info(f"[Scheduler] Flood Engine selesai: Diperbarui {result['villages_updated']} desa. "
                    f"Notifikasi terkirim: {result['alerts_sent']}.")
        
        # Broadcast dashboard snapshot
        from ..services.dashboard_builder import build_dashboard_snapshot
        from ..services.ws_manager import ws_manager
        
        snapshot = build_dashboard_snapshot(db)
        await ws_manager.broadcast("dashboard", snapshot)
        logger.info("[Scheduler] Dashboard snapshot broadcasted to all connected clients.")

        # Jika sempat memakai fallback mock karena gangguan jaringan sementara, jadwalkan retry cepat 60 detik lagi
        w_src = (result.get("weather") or {}).get("api_source", "")
        d_src = (result.get("discharge") or {}).get("api_source", "")
        if (w_src.startswith("mock") or d_src.startswith("mock")) and scheduler.running:
            scheduler.add_job(
                run_flood_engine_job,
                trigger="date",
                run_date=datetime.now() + timedelta(seconds=60),
                id="flood_engine_retry_job",
                name="Retry Sinkronisasi Live Open-Meteo",
                replace_existing=True,
            )
            logger.info("[Scheduler] Fallback mock terdeteksi — retry otomatis dijadwalkan dalam 60 detik.")
    except asyncio.CancelledError:
        logger.info("[Scheduler] Flood Engine job dibatalkan (shutdown).")
    except Exception as e:
        logger.error(f"[Scheduler] Terjadi kesalahan saat menjalankan Flood Engine: {e}")
    finally:
        db.close()


def start_scheduler():
    """Mulai scheduler saat aplikasi startup."""
    if scheduler.running:
        return
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        # Tidak ada asyncio event loop aktif (misal running unit test murni / script CLI)
        logger.info("[Scheduler] Tidak ada asyncio event loop aktif. Menunda scheduler.")
        return

    # Jadwalkan Flood Engine berjalan otomatis setiap 10 menit dan eksekusi langsung saat startup
    scheduler.add_job(
        run_flood_engine_job,
        trigger=IntervalTrigger(minutes=10),
        id="flood_engine_job",
        name="Update Probabilitas Banjir Periodik",
        next_run_time=datetime.now(),
        replace_existing=True,
    )
    
    scheduler.start()
    logger.info("[Scheduler] APScheduler berhasil dimulai. Flood Engine dijadwalkan berjalan otomatis setiap 10 menit (dan langsung saat startup).")

from apscheduler.schedulers.base import STATE_RUNNING

def stop_scheduler():
    """Hentikan scheduler saat aplikasi shutdown."""
    if scheduler.state == STATE_RUNNING:
        try:
            scheduler.shutdown(wait=False)
            logger.info("[Scheduler] APScheduler dihentikan.")
        except Exception:
            pass
