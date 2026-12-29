from fastapi import APIRouter, HTTPException, Query, Request
import database as db
from models import AccountConfig, AccountRename
from httpcache import cached_json

router = APIRouter()

# โหมดการแยกบัญชี: real | demo | contest (ไม่ระบุ/ all = ทั้งหมด)
VALID_MODES = {"real", "demo", "contest"}

def _mode_filter(mode):
    """คืนค่า mode ที่ถูกต้อง หรือ None ถ้าไม่ต้องกรอง"""
    m = (mode or "").strip().lower()
    return m if m in VALID_MODES else None

@router.get("/api/accounts")
async def get_accounts(mode: str = Query(None, description="real | demo | contest | all")):
    """รายชื่อ accounts ทั้งหมด (กรองตามประเภทบัญชีได้)"""
    m = _mode_filter(mode)
    async with db.pool.acquire() as conn:
        if m:
            rows = await conn.fetch(
                "SELECT * FROM accounts WHERE account_type = $1 ORDER BY alias", m
            )
        else:
            rows = await conn.fetch("SELECT * FROM accounts ORDER BY alias")
    return [dict(r) for r in rows]

from datetime import datetime, timedelta
import time
import asyncio

@router.get("/api/latest")
async def get_latest(request: Request, mode: str = Query(None, description="real | demo | contest | all")):
    """ข้อมูลล่าสุดของทุก account สำหรับ overview (Fast) — กรองตามประเภทบัญชีได้"""
    m = _mode_filter(mode)
    types = await db.get_account_types() if m else None
    offsets = await db.get_broker_offsets()   # ใช้จัดหน้าต่างเวลาให้ตรงกับ ts ของบัญชี

    result = []
    for alias, data in db.latest_cache.items():
        if m:
            acc_type = data.get("account_type") or types.get(alias, "unknown")
            if acc_type != m:
                continue
        entry = dict(data)
        # แนบ realized profit ที่คำนวณไว้แล้ว (ไม่ต้อง query เพิ่ม) เพื่อให้หน้าเว็บแสดงได้ทันที
        rc = _realized_cache.get(alias) or {}
        entry["realized_today"] = rc.get("realized_today")
        entry["realized_week"]  = rc.get("realized_week")
        entry["realized_all"]   = rc.get("realized_all")
        entry["net_withdrawal"] = rc.get("net_withdrawal")
        entry["net_deposit_since"] = rc.get("net_deposit_since")
        entry["baseline_withdrawal"] = rc.get("baseline_withdrawal")
        entry["broker_offset"] = offsets.get(alias, 0)   # วินาที (broker_time - UTC)
        # ไม่ใส่ broker_time ในรายการนี้ (เปลี่ยนทุกวินาที จะทำให้ ETag เปลี่ยนตลอด → 304 ไม่ทำงาน)
        # frontend คำนวณนาฬิกา server เองจาก broker_offset + Date.now()
        result.append(entry)
    return cached_json(request, result)

# =====================================================================
# REALIZED PROFIT (baseline ต่อ alias)
# - query เดียวต่อ alias (11 index lookups) แทน 4 query แยก
# - cache แยกต่อ alias + TTL 30 วิ → สลับโหมดไม่ทำให้แคชพัง
# - แนบผลเข้า db.latest_cache เพื่อให้ /api/latest ตอบได้ทันที
# =====================================================================
_cached_historical = {}           # alias -> baseline (เก็บไว้ debug/อ้างอิง)
_realized_cache = {}              # alias -> ผลลัพธ์ realized
_realized_ts = {}                 # alias -> เวลาที่คำนวณ (epoch)
_REALIZED_TTL = 20.0

_BASELINE_SQL = """
SELECT
  (SELECT balance     FROM snapshots WHERE alias=$1 ORDER BY ts ASC  LIMIT 1) AS bf,
  (SELECT withdrawal  FROM snapshots WHERE alias=$1 ORDER BY ts ASC  LIMIT 1) AS wf0,
  (SELECT net_deposit FROM snapshots WHERE alias=$1 ORDER BY ts ASC  LIMIT 1) AS df0,
  (SELECT balance     FROM snapshots WHERE alias=$1 AND ts < $2 ORDER BY ts DESC LIMIT 1) AS bt,
  (SELECT withdrawal  FROM snapshots WHERE alias=$1 AND ts < $2 ORDER BY ts DESC LIMIT 1) AS wt0,
  (SELECT net_deposit FROM snapshots WHERE alias=$1 AND ts < $2 ORDER BY ts DESC LIMIT 1) AS dt0,
  (SELECT balance     FROM snapshots WHERE alias=$1 AND ts < $3 ORDER BY ts DESC LIMIT 1) AS bw,
  (SELECT withdrawal  FROM snapshots WHERE alias=$1 AND ts < $3 ORDER BY ts DESC LIMIT 1) AS ww0,
  (SELECT net_deposit FROM snapshots WHERE alias=$1 AND ts < $3 ORDER BY ts DESC LIMIT 1) AS dw0
"""

def _broker_bounds(offsets, alias, now_utc):
    """ขอบเขต Today/Week ตามเวล broker ของ alias"""
    off = offsets.get(alias, 0)
    bnow = now_utc + timedelta(seconds=off)
    day_start = bnow.replace(hour=0, minute=0, second=0, microsecond=0)
    week_start = day_start - timedelta(days=bnow.weekday())
    return (day_start.strftime('%Y-%m-%dT%H:%M:%S'),
            week_start.strftime('%Y-%m-%dT%H:%M:%S'))

def _calc_realized(row, cur_bal, cur_w, cur_d):
    bf = row["bf"]
    if bf is None:
        return None
    # ใช้ค่า withdrawal/net_deposit ที่ EA ส่งมาตรง ๆ (เป็นยอดสะสมตั้งแต่เปิดบัญชี)
    # ไม่ใช้ heuristic "0 → ยอดแรกที่ >0" อีกแล้ว เพราะถ้าบัญชีถอน/โอนเงินครั้งแรก
    # หลัง baseline (เช่นถอน 1000 เมื่อวาน) heuristic จะเอายอดนั้นไปเป็นค่าตั้งต้นด้วย
    # ทำให้ยอดถอนถูกนับเป็นการขาดทุน (กำไรหายไป 1000)
    wf = row["wf0"] or 0.0
    df = row["df0"] or 0.0

    # ไม่มี snapshot ก่อนต้นวัน/สัปดาห์ (บัญชีเริ่มวันนี้/สัปดาห์นี้) → ใช้ snapshot แรกเป็น baseline
    bt = row["bt"] if row["bt"] is not None else bf
    wt = row["wt0"] if row["wt0"] is not None else wf
    dt = row["dt0"] if row["dt0"] is not None else df
    bw = row["bw"] if row["bw"] is not None else bf
    ww = row["ww0"] if row["ww0"] is not None else wf
    dw = row["dw0"] if row["dw0"] is not None else df

    net = cur_bal + cur_w - cur_d
    return {
        "realized_today": net - (bt + wt - dt),
        "realized_week":  net - (bw + ww - dw),
        "realized_all":   net - (bf + wf - df),
        "net_withdrawal":    cur_w - wf,
        "net_deposit_since": cur_d - df,
        "baseline_withdrawal": wf,
    }

async def refresh_realized(force: bool = False):
    """คำนวณเฉพาะ alias ที่ยังไม่มี/หมดอายุ (ทำแบบขนาน) แล้วแนบผลเข้า latest_cache"""
    now_utc = datetime.utcnow()
    tnow = time.time()
    offsets = await db.get_broker_offsets()

    todo = []
    for alias in db.latest_cache.keys():
        if not force and alias in _realized_cache and (tnow - _realized_ts.get(alias, 0)) < _REALIZED_TTL:
            continue
        todo.append(alias)

    if todo and db.pool is not None:
        sem = asyncio.Semaphore(4)

        async def _one(alias):
            async with sem:
                data = db.latest_cache.get(alias) or {}
                t_start, w_start = _broker_bounds(offsets, alias, now_utc)
                try:
                    async with db.pool.acquire() as conn:
                        row = await conn.fetchrow(_BASELINE_SQL, alias, t_start, w_start)
                    val = _calc_realized(row, data.get("balance") or 0.0,
                                         data.get("withdrawal") or 0.0,
                                         data.get("net_deposit") or 0.0) if row else None
                except Exception as e:
                    print("[realized] error", alias, e)
                    return
                if val is None:
                    val = {"realized_today": None, "realized_week": None, "realized_all": None}
                _realized_cache[alias] = val
                _realized_ts[alias] = tnow
                if alias in db.latest_cache:
                    db.latest_cache[alias]["realized_today"] = val["realized_today"]
                    db.latest_cache[alias]["realized_week"]  = val["realized_week"]
                    db.latest_cache[alias]["realized_all"]   = val["realized_all"]

        await asyncio.gather(*[_one(a) for a in todo])

    for gone in [a for a in list(_realized_cache) if a not in db.latest_cache]:
        _realized_cache.pop(gone, None)
        _realized_ts.pop(gone, None)
    return _realized_cache

def invalidate_realized(alias: str = None):
    if alias is None:
        _realized_cache.clear(); _realized_ts.clear()
    else:
        _realized_cache.pop(alias, None); _realized_ts.pop(alias, None)

@router.get("/api/realized-profits")
async def get_stats_realized(request: Request, mode: str = Query(None, description="real | demo | contest | all")):
    """กำไร realized — ตอบจากแคชทันที (background loop อัปเดตให้ทุก ~10 วิ)"""
    # คำนวณเฉพาะกรณีแคชยังไม่มี alias ใหม่ (เช่น EA เพิ่งส่งครั้งแรก)
    if db.latest_cache and any(a not in _realized_cache for a in db.latest_cache):
        try:
            await refresh_realized()
        except Exception as e:
            print("[realized] refresh error:", e)

    m = _mode_filter(mode)
    types = await db.get_account_types() if m else {}

    result = {}
    for alias, data in db.latest_cache.items():
        if m:
            t = data.get("account_type") or types.get(alias, "unknown")
            if t != m:
                continue
        result[alias] = _realized_cache.get(alias) or {
            "realized_today": None, "realized_week": None, "realized_all": None
        }
    return cached_json(request, result)

@router.get("/api/latest/{alias}")
async def get_latest_one(alias: str):
    """ข้อมูลล่าสุดของ account เดียว"""
    if alias in db.latest_cache:
        entry = dict(db.latest_cache[alias])
        rc = _realized_cache.get(alias) or {}
        for k in ("realized_today", "realized_week", "realized_all",
                  "net_withdrawal", "net_deposit_since", "baseline_withdrawal"):
            entry[k] = rc.get(k)
        offsets = await db.get_broker_offsets()
        off = offsets.get(alias, 0)
        entry["broker_offset"] = off
        entry["broker_time"] = (datetime.utcnow() + timedelta(seconds=off)).strftime('%Y-%m-%dT%H:%M:%S')
        return entry
    async with db.pool.acquire() as conn:
        row = await conn.fetchrow(
            "SELECT * FROM snapshots WHERE alias=$1 ORDER BY ts DESC LIMIT 1",
            alias
        )
    if not row:
        raise HTTPException(status_code=404, detail="Account not found")
    return dict(row)

@router.patch("/api/accounts/{alias}")
async def update_account(alias: str, config: AccountConfig):
    """อัพเดท config ของ account"""
    async with db.pool.acquire() as conn:
        await conn.execute(
            "UPDATE accounts SET initial_balance=$1, note=$2 WHERE alias=$3",
            config.initial_balance, config.note, alias
        )
        if config.account_type:
            from routers.data import normalize_account_type
            t = normalize_account_type(config.account_type)
            await conn.execute(
                "UPDATE accounts SET account_type=$1 WHERE alias=$2", t, alias
            )
            db.invalidate_account_types()
    if alias in db.latest_cache:
        db.latest_cache[alias]["initial_balance"] = config.initial_balance
        if config.account_type:
            from routers.data import normalize_account_type
            db.latest_cache[alias]["account_type"] = normalize_account_type(config.account_type)
    return {"status": "updated", "alias": alias}

@router.put("/api/accounts/{alias}/rename")
async def rename_account(alias: str, body: AccountRename):
    """เปลี่ยนชื่อที่แสดงของ account"""
    async with db.pool.acquire() as conn:
        await conn.execute(
            "UPDATE accounts SET display_name=$1 WHERE alias=$2",
            body.display_name, alias
        )
    if alias in db.latest_cache:
        db.latest_cache[alias]["display_name"] = body.display_name
    return {"status": "renamed", "alias": alias}

@router.put("/api/accounts/{alias}/toggle")
async def toggle_account(alias: str):
    """สลับสถานะแสดง/ซ่อน account"""
    async with db.pool.acquire() as conn:
        row = await conn.fetchrow("SELECT active FROM accounts WHERE alias=$1", alias)
        if not row:
            raise HTTPException(status_code=404, detail="Account not found")
        new_active = 0 if row["active"] == 1 else 1
        await conn.execute(
            "UPDATE accounts SET active=$1 WHERE alias=$2",
            new_active, alias
        )
    if alias in db.latest_cache:
        db.latest_cache[alias]["active"] = new_active
    return {"status": "ok", "alias": alias, "active": new_active}

@router.delete("/api/accounts/{alias}")
async def delete_account(alias: str):
    """ลบ account และ snapshots ทั้งหมด"""
    async with db.pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("DELETE FROM snapshots WHERE alias=$1", alias)
            await conn.execute("DELETE FROM accounts WHERE alias=$1", alias)
    if alias in db.latest_cache:
        del db.latest_cache[alias]
    invalidate_realized(alias)
    return {"status": "deleted", "alias": alias}
