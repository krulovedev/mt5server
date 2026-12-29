import asyncpg
import pytz
from datetime import datetime, timedelta
from typing import Dict
from pydantic import BaseModel
import os
import time
from dotenv import load_dotenv

load_dotenv()

# ===========================
# GLOBALS & CONSTANTS
# ===========================
SECRET_KEY = os.getenv("SECRET_KEY", "MY_SUPER_SECRET_KEY")
DATABASE_URL = os.getenv("DATABASE_URL", "postgres://postgres:123456@localhost:5432/postgres")

# คีย์ที่ยังรับได้ระหว่างการ rotate (คั่นด้วย comma) — ใช้ชั่วคราวเพื่อไม่ให้ EA หลุด
# ตั้ง SECRET_KEY=คีย์ใหม่ + SECRET_KEY_OLD=คีย์เก่า แล้วลบ SECRET_KEY_OLD เมื่อ EA อัปเดตครบ
SECRET_KEYS = {k.strip() for k in [SECRET_KEY, *os.getenv("SECRET_KEY_OLD", "").split(",")] if k.strip()}

# Fallback Telegram (จะถูกแทนที่ด้วยค่าจาก DB ถ้ามี)
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "")

MAX_HISTORY = int(os.getenv("MAX_HISTORY", "20000"))   # ต่อ alias (~14 วันที่ส่งทุก 1 นาที) — เผื่อ headroom ให้ DB ไม่เกิน 500MB free tier
TZ_BANGKOK = pytz.timezone('Asia/Bangkok')

pool: asyncpg.Pool = None

latest_cache: Dict[str, Dict] = {}
alert_state: Dict[str, Dict] = {}

async def init_db(conn: asyncpg.Connection):
    """สร้างตาราง/คอลัมน์ที่ยังไม่มี — รวมเป็นชุดคำสั่งเพื่อลด round trip (startup เร็ว)"""
    # 1) สร้างตารางทั้งหมดในครั้งเดียว
    await conn.execute("""
        CREATE TABLE IF NOT EXISTS accounts (
            alias           TEXT PRIMARY KEY,
            display_name    TEXT DEFAULT '',
            account_number  BIGINT,
            broker          TEXT DEFAULT '',
            server          TEXT DEFAULT '',
            currency        TEXT DEFAULT 'USD',
            leverage        INTEGER DEFAULT 100,
            initial_balance DOUBLE PRECISION DEFAULT 10000.0,
            note            TEXT DEFAULT '',
            active          INTEGER DEFAULT 1,
            account_type    TEXT DEFAULT 'unknown',
            created_at      TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS snapshots (
            id              BIGSERIAL PRIMARY KEY,
            alias           TEXT NOT NULL,
            account_number  BIGINT,
            balance         DOUBLE PRECISION,
            equity          DOUBLE PRECISION,
            margin          DOUBLE PRECISION,
            free_margin     DOUBLE PRECISION,
            margin_level    DOUBLE PRECISION,
            profit          DOUBLE PRECISION,
            credit          DOUBLE PRECISION,
            initial_balance DOUBLE PRECISION,
            drawdown_amount DOUBLE PRECISION,
            drawdown_pct    DOUBLE PRECISION,
            equity_dd_pct   DOUBLE PRECISION,
            open_orders     INTEGER,
            buy_orders      INTEGER DEFAULT 0,
            sell_orders     INTEGER DEFAULT 0,
            total_lots      DOUBLE PRECISION,
            buy_lots        DOUBLE PRECISION DEFAULT 0.0,
            sell_lots       DOUBLE PRECISION DEFAULT 0.0,
            withdrawal      DOUBLE PRECISION DEFAULT 0.0,
            net_deposit     DOUBLE PRECISION DEFAULT 0.0,
            pl_today        DOUBLE PRECISION,
            pl_week         DOUBLE PRECISION,
            pl_total        DOUBLE PRECISION,
            closed_pl_today DOUBLE PRECISION,
            closed_pl_week  DOUBLE PRECISION,
            closed_pl_total DOUBLE PRECISION,
            vol_today       DOUBLE PRECISION,
            vol_week        DOUBLE PRECISION,
            vol_total       DOUBLE PRECISION,
            dd_today        DOUBLE PRECISION,
            dd_today_at     TEXT,
            dd_today_lots   DOUBLE PRECISION,
            dd_week         DOUBLE PRECISION,
            dd_week_at      TEXT,
            dd_week_lots    DOUBLE PRECISION,
            dd_total        DOUBLE PRECISION,
            dd_total_at     TEXT,
            dd_total_lots   DOUBLE PRECISION,
            stats_start     TEXT,
            account_type    TEXT DEFAULT 'unknown',
            ts              TEXT NOT NULL,
            received_at     TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS alert_settings (
            id              SERIAL PRIMARY KEY,
            global_enabled  BOOLEAN DEFAULT TRUE,
            bot_token       TEXT DEFAULT '',
            chat_id         TEXT DEFAULT '',
            updated_at      TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS account_alert_settings (
            alias       TEXT PRIMARY KEY,
            enabled     BOOLEAN DEFAULT TRUE,
            updated_at  TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS app_settings (
            key         TEXT PRIMARY KEY,
            value       TEXT NOT NULL
        );
    """)

    # 2) migrations — เช็กคอลัมน์ทั้งหมดครั้งเดียว แล้ว ALTER เฉพาะที่ขาด
    migrations = [
        ("snapshots", "buy_orders",  "INTEGER DEFAULT 0"),
        ("snapshots", "sell_orders", "INTEGER DEFAULT 0"),
        ("snapshots", "buy_lots",    "DOUBLE PRECISION DEFAULT 0.0"),
        ("snapshots", "sell_lots",   "DOUBLE PRECISION DEFAULT 0.0"),
        ("snapshots", "withdrawal",  "DOUBLE PRECISION DEFAULT 0.0"),
        ("snapshots", "net_deposit", "DOUBLE PRECISION DEFAULT 0.0"),
        ("accounts",  "display_name","TEXT DEFAULT ''"),
    ]
    # คอลัมน์สถิติชุดใหม่ (EA v2.0)
    for col, col_def in [
        ("pl_today", "DOUBLE PRECISION"), ("pl_week", "DOUBLE PRECISION"), ("pl_total", "DOUBLE PRECISION"),
        ("closed_pl_today", "DOUBLE PRECISION"), ("closed_pl_week", "DOUBLE PRECISION"), ("closed_pl_total", "DOUBLE PRECISION"),
        ("vol_today", "DOUBLE PRECISION"), ("vol_week", "DOUBLE PRECISION"), ("vol_total", "DOUBLE PRECISION"),
        ("dd_today", "DOUBLE PRECISION"), ("dd_today_at", "TEXT"), ("dd_today_lots", "DOUBLE PRECISION"),
        ("dd_week", "DOUBLE PRECISION"), ("dd_week_at", "TEXT"), ("dd_week_lots", "DOUBLE PRECISION"),
        ("dd_total", "DOUBLE PRECISION"), ("dd_total_at", "TEXT"), ("dd_total_lots", "DOUBLE PRECISION"),
        ("stats_start", "TEXT"),
        ("account_type", "TEXT DEFAULT 'unknown'"),
    ]:
        migrations.append(("snapshots", col, col_def))
    migrations.append(("accounts", "account_type", "TEXT DEFAULT 'unknown'"))

    existing = await conn.fetch("""
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_name IN ('snapshots','accounts')
    """)
    have = {(r["table_name"], r["column_name"]) for r in existing}
    for table, col, col_def in migrations:
        if (table, col) in have:
            continue
        try:
            await conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")
        except Exception:
            pass

    # 3) normalize ts (เฉพาะเมื่อมีข้อมูลผิดรูปแบบ — เช็คถูก ๆ ก่อน)
    bad_ts = await conn.fetchval(
        "SELECT 1 FROM snapshots WHERE ts LIKE '% %' OR ts LIKE '%.%' LIMIT 1"
    )
    if bad_ts:
        try:
            await conn.execute("UPDATE snapshots SET ts = REPLACE(REPLACE(ts, '.', '-'), ' ', 'T') WHERE ts LIKE '% %' OR ts LIKE '%.%'")
        except Exception as e:
            print("Migration error on ts:", e)

    # 4) index — สร้างทั้งหมดในครั้งเดียว
    #    (idx_snap_acct_num ไม่มี query ไหนใช้ → drop เพื่อประหยัด ~18MB + ลด write cost)
    await conn.execute("""
        CREATE INDEX IF NOT EXISTS idx_snap_alias_ts ON snapshots(alias, ts DESC);
        CREATE INDEX IF NOT EXISTS idx_snap_ts ON snapshots(ts DESC);
        CREATE INDEX IF NOT EXISTS idx_snap_alias_id ON snapshots(alias, id);
        DROP INDEX IF EXISTS idx_snap_acct_num;
    """)

    # 5) unique index กัน account_number ซ้ำ (ถ้าสร้างไม่ได้ให้ข้าม)
    try:
        await conn.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_acct_num
            ON accounts(account_number)
            WHERE account_number IS NOT NULL
        """)
    except Exception as e:
        print("[DB] Note: account_number unique index:", e)

    # 6) seed alert settings
    exists = await conn.fetchval("SELECT COUNT(*) FROM alert_settings")
    if not exists:
        await conn.execute(
            "INSERT INTO alert_settings (global_enabled, bot_token, chat_id) VALUES (TRUE, $1, $2)",
            TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
        )

    print("[DB] ฐานข้อมูล PostgreSQL พร้อมใช้งาน")

async def get_db_pool():
    global pool
    import ssl
    # ไม่ผูก init=init_db กับทุก connection (เดิม migration รันซ้ำทุกครั้งที่เปิด connection ใหม่)
    # max_size 5 — Supabase session pooler (free) จำกัด clients รวม 15 ต่อโปรเจกต์
    # timeout กัน transaction/connection ค้าง (เคยเกิด idle in transaction ถือ lock จนระบบค้าง)
    kwargs = {
        "min_size": 1,
        "max_size": 5,
        "timeout": 15,                        # connect timeout
        "command_timeout": 30,                # คำสั่งค้างเกิน 30 วิ → ยกเลิกฝั่ง client
        "max_inactive_connection_lifetime": 120.0,  # รีไซเคิล connection ที่ว่าง
        "server_settings": {
            "application_name": "mt5server",
            "statement_timeout": "25000",     # query ค้างเกิน 25 วิ → ยกเลิก
            "idle_in_transaction_session_timeout": "20000",  # กัน idle in transaction ค้างถือ lock
        },
    }
    if "supabase.co" in DATABASE_URL or "supabase.com" in DATABASE_URL:
        kwargs["statement_cache_size"] = 0
        ssl_ctx = ssl.create_default_context()
        ssl_ctx.check_hostname = False
        ssl_ctx.verify_mode    = ssl.CERT_NONE
        kwargs["ssl"] = ssl_ctx
        print("[DB] ตรวจพบ Supabase URL → เปิด SSL + statement_cache_size=0")
    pool = await asyncpg.create_pool(DATABASE_URL, **kwargs)

    # migration/schema ทำครั้งเดียวตอน startup
    async with pool.acquire() as conn:
        await init_db(conn)
    return pool

# ---- คอลัมน์สถิติชุดใหม่ (ต้องตรงกับ routers/data.py: EXT_COLS) ----
_EXT_COLS = [
    "pl_today", "pl_week", "pl_total",
    "closed_pl_today", "closed_pl_week", "closed_pl_total",
    "vol_today", "vol_week", "vol_total",
    "dd_today", "dd_today_at", "dd_today_lots",
    "dd_week", "dd_week_at", "dd_week_lots",
    "dd_total", "dd_total_at", "dd_total_lots",
    "stats_start",
    "account_type",
]

async def warm_latest_cache():
    """
    เติม latest_cache จาก snapshot ล่าสุดใน DB ตอน startup
    เพื่อให้ dashboard แสดงข้อมูลล่าสุดได้ทันทีหลัง deploy (ไม่ต้องรอ EA ส่งรอบใหม่)
    รายการที่โหลดแบบนี้จะถูกทำเครื่องหมาย _warm=True → alert loop จะข้ามไม่แจ้งเตือน
    """
    if pool is None:
        return
    ext = ", ".join(f"s.{c}" for c in _EXT_COLS)
    async with pool.acquire() as conn:
        rows = await conn.fetch(f"""
            SELECT DISTINCT ON (s.alias)
                   s.alias, s.account_number, s.balance, s.equity, s.margin, s.free_margin,
                   s.margin_level, s.profit, s.credit, s.initial_balance,
                   s.drawdown_amount, s.drawdown_pct, s.equity_dd_pct,
                   s.open_orders, s.buy_orders, s.sell_orders, s.total_lots, s.buy_lots, s.sell_lots,
                   s.withdrawal, s.net_deposit, s.ts, s.received_at,
                   {ext},
                   a.display_name, a.active, a.leverage, a.currency, a.broker, a.server, a.account_type
            FROM snapshots s
            LEFT JOIN accounts a ON a.alias = s.alias
            ORDER BY s.alias, s.ts DESC
        """)

    for r in rows:
        d = dict(r)
        ra = d.get("received_at")
        if ra is not None:
            d["received_at"] = ra.strftime('%Y-%m-%dT%H:%M:%S')
        d["display_name"] = d.get("display_name") or d["alias"]
        d["active"]       = d.get("active") if d.get("active") is not None else 1
        d["leverage"]     = d.get("leverage") or 100
        d["currency"]     = d.get("currency") or "USD"
        d["account_type"] = d.get("account_type") or "unknown"
        d["_warm"]        = True
        latest_cache[d["alias"]] = d

    print(f"[DB] warm latest_cache: {len(rows)} accounts")

# ---- ประเภทบัญชี (real / demo / contest) -------------------------------
# ใช้แยกข้อมูลบัญชีจริงกับบัญชีทดลองไม่ให้ปนกัน (cache 60 วิ)
_type_cache = {"ts": 0.0, "map": {}}

async def get_account_types(force: bool = False) -> Dict[str, str]:
    """คืน map alias -> account_type"""
    now = time.time()
    if not force and _type_cache["map"] and (now - _type_cache["ts"] < 60):
        return _type_cache["map"]
    if pool is None:
        return _type_cache["map"]
    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch("SELECT alias, account_type FROM accounts")
    except Exception as e:
        print("[DB] get_account_types failed, ใช้ค่า cache เดิม:", e)
        return _type_cache["map"]
    m = {r["alias"]: (r["account_type"] or "unknown") for r in rows}
    _type_cache["ts"]  = now
    _type_cache["map"] = m
    return m

def invalidate_account_types():
    _type_cache["ts"]  = 0.0
    _type_cache["map"] = {}

# ---- เวลา broker ของแต่ละบัญชี --------------------------------------
# snapshot.ts เป็น "เวลา broker" (MT5) ไม่ใช่เวลา UTC/Bangkok
# หา offset ต่อ alias จาก ts ล่าสุดเทียบกับ received_at (เวลา server) แล้วปัดเป็น 15 นาที
_broker_cache = {"ts": 0.0, "map": {}}

async def get_broker_offsets(force: bool = False) -> Dict[str, int]:
    """คืน map alias -> offset วินาที (broker_time - UTC)"""
    now = time.time()
    if not force and _broker_cache["map"] and (now - _broker_cache["ts"] < 300):
        return _broker_cache["map"]
    if pool is None:
        return _broker_cache["map"]
    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch("""
                SELECT DISTINCT ON (alias) alias, ts, extract(epoch FROM received_at) AS recv_epoch
                FROM snapshots
                ORDER BY alias, ts DESC
            """)
    except Exception as e:
        print("[DB] get_broker_offsets failed, ใช้ค่า cache เดิม:", e)
        return _broker_cache["map"]
    m = {}
    for r in rows:
        try:
            broker_ts = datetime.strptime(r["ts"], '%Y-%m-%dT%H:%M:%S')
            server_utc = datetime.utcfromtimestamp(float(r["recv_epoch"]))
            off = (broker_ts - server_utc).total_seconds()
            m[r["alias"]] = int(round(off / 900.0) * 900)   # ปัดเป็น 15 นาที
        except Exception:
            continue
    _broker_cache["ts"]  = now
    _broker_cache["map"] = m
    return m

def invalidate_broker_offsets():
    _broker_cache["ts"]  = 0.0
    _broker_cache["map"] = {}

async def cleanup_old_snapshots():
    """
    ลบ snapshot เก่าเกิน MAX_HISTORY ต่อ alias — ทำเป็นงาน background เป็นรอบ
    (เดิมทำในทุก POST /api/data ภายใน transaction เดียวกับ insert ทำให้ transaction ยาว/ถือ lock นาน)
    """
    if pool is None:
        return
    try:
        async with pool.acquire() as conn:
            aliases = [r["alias"] for r in await conn.fetch("SELECT DISTINCT alias FROM snapshots")]
            for alias in aliases:
                cnt = await conn.fetchval("SELECT count(*) FROM snapshots WHERE alias=$1", alias)
                excess = int(cnt or 0) - MAX_HISTORY
                if excess <= 0:
                    continue
                # ลบทีละชุดเล็ก ๆ กัน transaction ยาว/bloat
                while excess > 0:
                    status = await conn.execute(
                        """DELETE FROM snapshots WHERE id IN (
                               SELECT id FROM snapshots WHERE alias=$1 ORDER BY id ASC LIMIT $2
                           )""",
                        alias, min(excess, 5000)
                    )
                    try:
                        deleted = int((status or "DELETE 0").split()[-1])
                    except Exception:
                        deleted = 0
                    if deleted <= 0:
                        break
                    excess -= deleted
    except Exception as e:
        print("[DB] cleanup_old_snapshots error:", e)

# ---- Dashboard credentials (Basic Auth) เก็บใน app_settings ----
async def get_auth_settings():
    """คืน (username, salt, pass_hash) ถ้ามีใน DB ไม่งั้น None"""
    if pool is None:
        return None
    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT key, value FROM app_settings WHERE key IN ('dash_user','dash_salt','dash_pass_hash')"
            )
        m = {r["key"]: r["value"] for r in rows}
        if m.get("dash_user") and m.get("dash_salt") and m.get("dash_pass_hash"):
            return m["dash_user"], m["dash_salt"], m["dash_pass_hash"]
    except Exception as e:
        print("[DB] get_auth_settings error:", e)
    return None

async def save_auth_settings(username: str, password: str):
    """บันทึก credentials ใหม่ (salt + sha256) คืน (username, salt, hash)"""
    import hashlib, secrets
    salt = secrets.token_hex(16)
    h = hashlib.sha256((salt + password).encode("utf-8")).hexdigest()
    async with pool.acquire() as conn:
        await conn.executemany(
            """INSERT INTO app_settings(key, value) VALUES($1, $2)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value""",
            [("dash_user", username), ("dash_salt", salt), ("dash_pass_hash", h)],
        )
    return username, salt, h

async def close_db_pool():
    global pool
    if pool:
        await pool.close()
