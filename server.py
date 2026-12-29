from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
import asyncio
from datetime import datetime
import os
import time
import base64
import secrets

import database as db
import authsvc
from routers import data, accounts, history, alerts, settings

# ===========================
# FASTAPI APP
# ===========================
app = FastAPI(title="MT5 Monitor API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# บีบอัด response (JSON/HTML/JS/CSS) เพื่อประหยัด bandwidth ของ Render
app.add_middleware(GZipMiddleware, minimum_size=400, compresslevel=6)

# ===== ป้องกันหน้า Dashboard ด้วย Basic Auth =====
# credentials: เก็บใน DB (เปลี่ยนได้จากหน้าตั้งค่า) หรือ fallback env DASH_USER/DASH_PASS
# ยกเว้น /api/data (EA ใช้ secret ใน body) และ /health (monitoring)
@app.middleware("http")
async def dashboard_basic_auth(request, call_next):
    if authsvc.enabled():
        path = request.url.path
        if path != "/api/data" and path != "/health":
            auth = request.headers.get("authorization", "")
            ok = False
            if auth[:6].lower() == "basic ":
                try:
                    raw = base64.b64decode(auth[6:]).decode("utf-8")
                    user, _, pw = raw.partition(":")
                    ok = authsvc.check(user, pw)
                except Exception:
                    ok = False
            if not ok:
                return JSONResponse(status_code=401, content={"detail": "Unauthorized"},
                                    headers={"WWW-Authenticate": 'Basic realm="MT5 Monitor"'})
    return await call_next(request)

# Include Routers
app.include_router(data.router)
app.include_router(accounts.router)
app.include_router(history.router)
app.include_router(alerts.router)
app.include_router(settings.router)

# Mount Static Files (สำหรับ frontend ที่แยกไฟล์)
# หากคุณใช้ frontend แบบ single page หรือ folder static สามารถตั้งค่าแบบนี้:
app.mount("/static", StaticFiles(directory="static"), name="static")
app.mount("/tabs", StaticFiles(directory="tabs"), name="tabs")

# ===========================
# BACKGROUND TASKS
# ===========================
async def alert_monitor_loop():
    """ตรวจสอบว่ามีการส่งข้อมูลมาภายในเวลาที่กำหนดหรือไม่"""
    while True:
        await asyncio.sleep(60)
        try:
            async with db.pool.acquire() as conn:
                row = await conn.fetchrow("SELECT global_enabled, bot_token, chat_id FROM alert_settings ORDER BY id LIMIT 1")
            
            if not row or not row["global_enabled"]:
                continue
            
            bot_token = row["bot_token"] or db.TELEGRAM_BOT_TOKEN
            chat_id   = row["chat_id"] or db.TELEGRAM_CHAT_ID
            if not bot_token or not chat_id:
                continue

            async with db.pool.acquire() as conn:
                acc_rows = await conn.fetch("SELECT alias, enabled FROM account_alert_settings")
            acc_settings = {r["alias"]: bool(r["enabled"]) for r in acc_rows}

            now = datetime.now(db.TZ_BANGKOK)
            for alias, data_dict in db.latest_cache.items():
                if acc_settings.get(alias, True) is False:
                    continue

                # ข้ามรายการที่โหลดจาก DB ตอน startup (ยังไม่ได้รับข้อมูลจริงในรอบนี้)
                if data_dict.get("_warm"):
                    continue

                display_name = data_dict.get("display_name", alias)
                received_str = data_dict.get("received_at", "")
                if not received_str:
                    continue
                
                try:
                    rt = datetime.strptime(received_str, '%Y-%m-%dT%H:%M:%S')
                    rt = db.TZ_BANGKOK.localize(rt)
                    elapsed_minutes = (now - rt).total_seconds() / 60
                except:
                    continue
                
                if alias not in db.alert_state:
                    db.alert_state[alias] = {"alert_count": 0, "last_alert_time": None}
                
                state = db.alert_state[alias]
                
                if elapsed_minutes >= 5:
                    count = state["alert_count"]
                    last_alert = state["last_alert_time"]
                    
                    should_alert = False
                    if count < 3:
                        should_alert = True
                    else:
                        if last_alert:
                            mins_since_last = (now - last_alert).total_seconds() / 60
                            if mins_since_last >= 60:
                                should_alert = True
                                
                    if should_alert:
                        msg = (
                            f"⚠️ <b>การเชื่อมต่อขาดหาย</b>\n"
                            f"บัญชี: <b>{display_name}</b>\n"
                            f"ขาดการติดต่อนาน: {int(elapsed_minutes)} นาที\n"
                            f"อัปเดตล่าสุด: {received_str}"
                        )
                        ok = await alerts.send_telegram(msg, bot_token, chat_id)
                        if ok:
                            state["alert_count"] += 1
                            state["last_alert_time"] = now
                else:
                    if state["alert_count"] > 0:
                        msg = (
                            f"✅ <b>การเชื่อมต่อกลับมาปกติ</b>\n"
                            f"บัญชี: <b>{display_name}</b>\n"
                            f"รับข้อมูลล่าสุด: {received_str}"
                        )
                        await alerts.send_telegram(msg, bot_token, chat_id)
                    state["alert_count"] = 0
                    state["last_alert_time"] = None
        except Exception as e:
            print(f"[Alert Loop Error] {e}")

# ===========================
# LIFESPAN (Startup / Shutdown)
# ===========================
async def realized_refresh_loop():
    """คำนวณ realized profit ล่วงหน้าต่อเนื่อง เพื่อให้ /api/latest ตอบพร้อมค่าได้ทันที"""
    while True:
        await asyncio.sleep(15)
        try:
            await accounts.refresh_realized()
        except Exception as e:
            print(f"[Realized Loop Error] {e}")


async def cleanup_loop():
    """ลบ snapshot เก่าเกิน MAX_HISTORY ต่อ alias เป็นรอบ (เริ่มหลัง 60 วิ แล้วทุก 15 นาที)"""
    await asyncio.sleep(60)
    while True:
        try:
            await db.cleanup_old_snapshots()
        except Exception as e:
            print(f"[Cleanup Loop Error] {e}")
        await asyncio.sleep(900)


@app.on_event("startup")
async def startup():
    await db.get_db_pool()
    auth_src = await authsvc.load(db)
    print(f"[Auth] dashboard auth from {auth_src} (enabled={authsvc.enabled()})")
    await db.warm_latest_cache()
    t0 = time.time()
    await accounts.refresh_realized(force=True)
    print(f"[Realized] prewarmed {len(accounts._realized_cache)} accounts in {time.time()-t0:.2f}s")
    asyncio.create_task(alert_monitor_loop())
    asyncio.create_task(realized_refresh_loop())
    asyncio.create_task(cleanup_loop())
    print("[System] API Server กำลังทำงาน...")

@app.on_event("shutdown")
async def shutdown():
    await db.close_db_pool()

# ===========================
# HEALTH CHECK (สำหรับ Render / monitoring)
# ===========================
@app.get("/health")
async def health():
    async def _ping():
        async with db.pool.acquire() as conn:
            await conn.fetchval("SELECT 1")

    try:
        # ต้องตอบเร็วเสมอ — ถ้า DB ไม่ตอบภายใน 5 วิ ถือว่า degraded (ไม่ปล่อยให้ request ค้าง)
        await asyncio.wait_for(_ping(), timeout=5)
        return {"status": "ok", "db": "up", "time": datetime.now(db.TZ_BANGKOK).isoformat()}
    except Exception as e:
        return JSONResponse(status_code=503, content={"status": "degraded", "db": "down", "error": str(e)})


# ===========================
# FRONTEND ROUTE
# ===========================
@app.get("/")
def serve_index():
    return FileResponse("index.html")

if __name__ == "__main__":
    import uvicorn
    # ตั้งค่ารันได้โดยตรง (ถ้าไม่ได้ใช้ uvicorn command)
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=True)
