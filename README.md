# MT5 Monitor

ระบบติดตามบัญชี MetaTrader 5 แบบเรียลไทม์ — EA (`MT5_DataSender.mq5`) ส่งสถานะบัญชีเข้าสู่ API (FastAPI) เก็บลง **PostgreSQL (Supabase)** แล้วแสดงผลบน Dashboard เว็บ

```
MT5 Terminal ──(HTTP POST /api/data ทุก 60 วิ)──> FastAPI (Render) ──> Supabase Postgres
                                                        │
                                                        └──> Dashboard (HTML/JS)
```

---

## โครงสร้างโปรเจกต์

| ไฟล์ / โฟลเดอร์ | หน้าที่ |
|---|---|
| `server.py` | FastAPI app, startup/shutdown, background alert loop, `/health` |
| `database.py` | ค่า config จาก env, connection pool (asyncpg), schema + seed |
| `models.py` | Pydantic model ของ payload ที่ EA ส่งมา |
| `routers/data.py` | `POST /api/data` — รับข้อมูลจาก EA (ตรวจ secret key) |
| `routers/accounts.py` | รายการ account, latest, rename/toggle/delete |
| `routers/history.py` | ประวัติ, stats, all-time, P&L calendar |
| `routers/alerts.py` | ตั้งค่าแจ้งเตือน Telegram |
| `index.html`, `dashboard.html`, `tabs/`, `static/` | หน้าเว็บ |
| `MT5_DataSender.mq5` | EA ฝั่ง MT5 (คัดลอกไปที่ `MQL5/Experts/`) |
| `render.yaml` | ค่าอ้างอิงสำหรับ deploy บน Render |

> ฐานข้อมูลเป็น **PostgreSQL เท่านั้น** (เดิมเคยใช้ SQLite — เลิกใช้แล้ว)

---

## Environment Variables

| Key | จำเป็น | คำอธิบาย |
|---|---|---|
| `DATABASE_URL` | ✅ | Supabase connection string |
| `SECRET_KEY` | ✅ | รหัสที่ EA ต้องส่งมาให้ตรงกัน |
| `SECRET_KEY_OLD` | — | คีย์เก่าที่ยังรับได้ชั่วคราว (คั่นด้วย `,` ถ้ามีหลายตัว) ใช้ตอน rotate |
| `PYTHON_VERSION` | — | เช่น `3.11.9` |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | — | ค่า fallback ของแจ้งเตือน (ปกติตั้งใน Dashboard แทน) |

สร้างไฟล์ `.env` สำหรับรันในเครื่อง (ถูก gitignore ไว้แล้ว):

```ini
DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
SECRET_KEY=mysecretkey
```

### ค่า `DATABASE_URL` ของ Supabase

ใช้ **Session pooler** (port `5432`) จาก *Supabase → Project Settings → Database → Connection string*

```
postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

- โค้ดจะตรวจจับ URL ที่มี `supabase.co`/`supabase.com` แล้วเปิด SSL + `statement_cache_size=0` ให้อัตโนมัติ (รองรับ PgBouncer)
- ถ้าใช้ **transaction pooler (6543)** ก็ทำงานได้ แต่ session pooler เสถียรกว่าสำหรับ `asyncpg`

---

## รันในเครื่อง (Windows)

```batch
pip install -r requirements.txt
python server.py
```

เปิด http://localhost:8000 — ตรวจสุขภาพระบบที่ http://localhost:8000/health

---

## ติดตั้ง EA

1. คัดลอก `MT5_DataSender.mq5` → `...\MetaQuotes\Terminal\[ID]\MQL5\Experts\`
2. Compile ใน MetaEditor
3. MT5 → Tools → Options → Expert Advisors:
   - ✅ Allow automated trading
   - ✅ Allow WebRequest for listed URL → เพิ่ม `https://richproxmox.tail10c5f6.ts.net` (หรือ `http://127.0.0.1:8000` ถ้ารันในเครื่อง)
4. ลาก EA ลง Chart แล้วตั้งค่า:

| Parameter | ตัวอย่าง | คำอธิบาย |
|---|---|---|
| `InpServerURL` | `https://richproxmox.tail10c5f6.ts.net/api/data` | ปลายทาง |
| `InpAccountAlias` | `BTC_216` | ชื่อบัญชีที่แสดงบน Dashboard (ต้องไม่ซ้ำ) |
| `InpSecretKey` | `mysecretkey` | ต้องตรงกับ `SECRET_KEY` บน server |
| `InpInitialBalance` | `4200.0` | ทุนเริ่มต้น |
| `InpTimerInterval` | `60` | ส่งทุกกี่วินาที |

> หลายบัญชี = ติด EA หลายตัว เปลี่ยนแค่ `InpAccountAlias`

### EA v2.0 — Dashboard บน chart + สถิติเพิ่มเติม

EA (ตั้งแต่ v2.00) รวมความสามารถของ `AccountDashboardPro` ไว้ในตัวเดียว จึง **ไม่ต้องติด indicator บน chart อีก** (ถ้าติดทั้งคู่จะเห็น Dashboard ซ้อนกัน)

| กลุ่ม | Input | ค่า | คำอธิบาย |
|---|---|---|---|
| Statistics | `InpUseStatsStartDate` | `false` | กำหนดวันเริ่มนับสถิติเอง |
| | `InpStatsStartDate` | `2024.01.01` | วันเริ่มนับ (broker time) |
| | `InpUseGlobalVars` | `true` | จำค่า DD ข้ามการรีสตาร์ท MT5 |
| | `InpFullResyncMinutes` | `360` | full resync history ทุกกี่นาที (`0`=ปิด) |
| | `InpSendExtended` | `true` | ส่งสถิติชุดใหม่ไป server |
| Dashboard | `InpShowDashboard` | `true` | แสดง Dashboard บน chart |
| | `InpCorner` / `InpBaseX` / `InpBaseY` | | ตำแหน่ง |
| | `InpLineSpacing` / `InpFontName` / `InpFontSize` | | รูปแบบตัวอักษร |
| | `InpDDAsPercent` / `InpShowDDTime` | | รูปแบบการแสดง DD |
| | `InpShowResetButton` | `true` | ปุ่ม Reset DD |

**Dashboard บน chart แสดง 11 บรรทัด:** Buy / Sell / Total (orders + lots), P/L Today / Week / Total, Max DD Today / Week / Total (floating) + lots + เวลา, Stats Since, สถานะการส่งล่าสุด + ปุ่ม Reset DD

### ฟิลด์ใหม่ที่ EA v2.0 ส่งไป server

| ฟิลด์ | ความหมาย |
|---|---|
| `pl_today` / `pl_week` / `pl_total` | กำไร = closed + floating |
| `closed_pl_today` / `closed_pl_week` / `closed_pl_total` | กำไรจาก deal ที่ปิดแล้ว |
| `vol_today` / `vol_week` / `vol_total` | volume ที่ใช้ผลิตกำไร (closed lots + lots ที่เปิด) |
| `dd_today` / `dd_week` / `dd_total` | Max drawdown จาก **floating loss** |
| `dd_*_at` / `dd_*_lots` | เวลาที่ DD สูงสุด / lots ที่เปิดตอนนั้น |
| `stats_start` | วันเริ่มนับสถิติ (`""` = all-time) |

> EA v1.5 ที่ยังไม่ิปเดตยังส่งข้อมูลได้ปกติ ฟิลด์ใหม่จะเป็น `NULL` (ระบบตรวจ `Optional` ไว้แล้ว)

### การแยกบัญชีจริง (Real) กับบัญชีทดลอง (Demo)

ระบบแยกข้อมูล 2 กลุ่มนี้ออกจากกัน**ทุกส่วน** (overview, สถิติ all-time, realized P/L, รายการ account, หน้าแจ้งเตือน)

| ชั้น | การทำงาน |
|---|---|
| EA v2.01 | ส่ง `account_type` = `real` / `demo` / `contest` (อ่านจาก `ACCOUNT_TRADE_MODE` ของ MT5) |
| DB | `accounts.account_type` และ `snapshots.account_type` (migration อัตโนมัติ) |
| API | ทุก endpoint ที่เป็นรายการรับ `?mode=real\|demo\|contest` (`all` หรือไม่ใส่ = ทั้งหมด) |
| UI | ปุ่มสลับ **🟢 จริง / 🟡 ทดลอง / ทั้งหมด** มุมขวาบน (จำค่าใน localStorage) + ป้าย REAL/DEMO บนการ์ด |

- บัญชีที่ยังไม่ทราบประเภท (EA เก่า) จะเป็น `unknown` และ **ไม่ถูกนับรวม** ในโหมดจริง/ทดลอง (กันข้อมูลปนกัน) — เห็นได้ในโหมด "ทั้งหมด"
- กำหนดประเภทเองได้ที่ **ตั้งค่า → ประเภทบัญชี** (`PATCH /api/accounts/{alias}` ด้วย `account_type`)
- ตั้ง **สีพื้นหลังแยกตามโหมด** ได้ที่ ตั้งค่า → 🎨 สีพื้นหลังตามโหมด (เก็บใน `localStorage` ฝั่งเบราว์เซอร์)

### ปฏิทินกำไร/ขาดทุน + DD รายวัน

แท็บ **💰 ผลกำไร ขาดทุน** แสดงปฏิทินรายเดือน/รายปี ของแต่ละ account

| บนช่องวัน | ความหมาย |
|---|---|
| ตัวเลขใหญ่ | กำไร/ขาดทุนของวันนั้น (คำนวณจาก balance + ถอน − ฝาก) |
| `DD: x` | **Max DD จาก floating loss** ที่ EA ส่งมา (`MAX(dd_today)` ของวันนั้น) |
| `L: x` | lots ที่เปิดตอน DD สูงสุด (`dd_today_lots`) |
| tooltip | balance, ถอน, ฝาก, floating DD, balance DD |

- ถ้ายังไม่มีข้อมูล DD จาก EA จะ fallback ไปใช้ balance DD (`drawdown_amount`/`drawdown_pct`)
- การ์ดสรุปรายเดือนเพิ่ม **Max DD (floating) เดือนนี้** พร้อมวันที่และ lots
- ขอบเขต Today/Week ของ `realized-profits` ใช้ **เวลา broker** ของแต่ละบัญชี (คำนวณ offset จาก `ts` เทียบ `received_at` แล้วปัดเป็น 15 นาที) ไม่ใช้เวลา Bangkok แล้ว
- **กำไร/ขาดทุน** คิดเป็น `(balance + withdrawal − net_deposit)` เทียบกับ baseline เสมอ → **การถอน/โอนเงินออกไม่ถูกนับเป็นการขาดทุน** และการฝาก/โอนเข้าไม่ถูกนับเป็นกำไร

### ประสิทธิภาพ (ทำไมกินทรัพยากรน้อย)

- **Timer เดียว 1 วินาที** (เดิม indicator + EA ใช้ timer คนละตัว) — งานต่อวินาทีคือวนเฉพาะ positions ที่เปิดอยู่
- **History อ่านแบบ incremental** ด้วย watermark (deal time + ticket): 1 รอบส่งข้อมูลวนเฉพาะ deal ใหม่ ไม่วนทั้ง history
- **Full resync เป็นรอบ** (ค่าเริ่มต้นทุก 6 ชม.) กันข้อมูลคลาดเคลื่อนจากการโหลด history ย้อนหลัง
- **Bucket Today/Week** คำนวณใหม่เฉพาะตอนเปลี่ยนวัน/สัปดาห์
- **UI อัปเดตเมื่อข้อความเปลี่ยน** + `ChartRedraw()` เฉพาะตอนเปลี่ยน
- **GlobalVariable** เขียนเมื่อค่าเปลี่ยน (เดิมเขียน 10 ตัวทุกวินาที)
- ฝั่ง server ใช้ `warm_latest_cache()` เติม cache จาก snapshot ล่าสุดตอน startup → dashboard ไม่ว่างหลัง deploy


---

## API Endpoints

| Method | URL | คำอธิบาย |
|---|---|---|
| POST | `/api/data` | รับข้อมูลจาก EA (ต้องมี `secret`) |
| GET | `/health` | ตรวจสถานะ server + DB (`503` ถ้า DB ล่ม) |
| GET | `/api/accounts` | รายชื่อ accounts |
| GET | `/api/latest` | ข้อมูลล่าสุดทุก account |
| GET | `/api/latest/{alias}` | ข้อมูลล่าสุด 1 account |
| PATCH | `/api/accounts/{alias}` | แก้ไข config account |
| PUT | `/api/accounts/{alias}/rename` | เปลี่ยนชื่อที่แสดง |
| PUT | `/api/accounts/{alias}/toggle` | เปิด/ปิด account |
| DELETE | `/api/accounts/{alias}` | ลบ account |
| GET | `/api/history/{alias}` | ข้อมูลย้อนหลัง (`?start=&end=&limit=`) |
| GET | `/api/stats/{alias}` | สถิติสรุป (`?days=7`) |
| GET | `/api/alltime` , `/api/alltime/{alias}` | สรุปผลรวมทั้งหมด |
| GET | `/api/pnl/calendar/{alias}` | P&L รายวัน (ปฏิทิน) |
| GET | `/api/realized-profits` | กำไรที่ปิดแล้ว |
| GET/POST | `/api/alerts/settings` | ตั้งค่า Telegram |
| POST | `/api/alerts/account` | เปิด/ปิดแจ้งเตือนราย account |
| POST | `/api/alerts/test` | ทดสอบส่งข้อความ |
| GET | `/api/alerts/status` | สถานะการแจ้งเตือน |

---

## Deploy บน Proxmox + Tailscale Funnel (ปัจจุบัน)

โฮสต์จริง: Proxmox VE 9.2.2 — `rich` (Tailscale `100.99.9.55` / LAN `192.168.30.55`)

> **ฐานข้อมูลปัจจุบัน: PostgreSQL 16 บน CT 202 `mt5-db` (`192.168.30.202:5432`, db `mt5server`, user `mt5`)** — ย้ายข้อมูลจาก Supabase เมื่อ 29 ธ.ค. 2026 (Supabase เก็บไว้เป็นสำเนาเย็น; `DATABASE_URL` เดิมสำรองที่ `/root/mt5server.env.supabase.bak` ใน CT 201)
> Backup อัตโนมัติ: `pg_dump -Fc | gzip` รายวัน 03:15 → `/var/backups/mt5db/` เก็บ 7 วัน (`/etc/cron.d/mt5db-backup`, script `/usr/local/bin/mt5-db-backup.sh`)

| รายการ | ค่า |
|---|---|
| Container | CT **201** `mt5server` — Ubuntu 24.04, 1 vCPU, 512MB RAM, 4GB disk, IP `192.168.30.201/24` |
| โค้ด | `/opt/mt5server` (clone จาก GitHub repo นี้, รันด้วย user `mt5server`) |
| Virtualenv | `/opt/mt5server/.venv` (Python 3.12) |
| Service | `mt5server.service` (systemd, enabled, Restart=always, MemoryMax=400M) |
| พอร์ต | `0.0.0.0:8000` (LAN) |
| Env | `/etc/mt5server.env` (chmod 600) — `DATABASE_URL`, `SECRET_KEY`, `SECRET_KEY_OLD` |
| Public URL | **https://richproxmox.tail10c5f6.ts.net** (Tailscale Funnel บน host → `http://192.168.30.201:8000`) |
| EA URL | `https://richproxmox.tail10c5f6.ts.net/api/data` |

### คำสั่งจัดการ (รันบน Proxmox host ผ่าน SSH)

```bash
# ดูสถานะ / log
pct exec 201 -- systemctl status mt5server
pct exec 201 -- journalctl -u mt5server -f

# อัปเดตโค้ดจาก GitHub + restart + รอ health (สคริปต์ที่เตรียมไว้)
mt5server-update

# restart อย่างเดียว
pct exec 201 -- systemctl restart mt5server

# Shell เข้า CT
pct enter 201
```

### Tailscale Funnel

```bash
tailscale funnel status                       # ดู config (443 -> http://192.168.30.201:8000)
tailscale funnel --bg --yes http://192.168.30.201:8000
tailscale funnel reset                        # ปิด funnel
```

> หมายเหตุ:
> - CGNAT → ใช้ Funnel (outbound tunnel) ไม่ต้อง forward port; Funnel มี bandwidth limit แบบไม่เปิดเผยแต่ทราฟฟิกแอปนี้เบา (~1–1.5 GB/เดือน)
> - CT 200 `mt5ctl-central` เป็นบริการแยกต่างหาก (Funnel `https://mt5ctl-central.tail10c5f6.ts.net`) ไม่เกี่ยวกับ repo นี้
> - หลัง deploy/restart แอปใช้เวลา ~8 วิ ในการ warm cache + DB pool ก่อนตอบ `/health`
> - ถ้า host reboot: CT `onboot: 1`, systemd `enabled` → กลับมาเอง; Funnel ของ tailscaled ยังอยู่
> - แก้ `SECRET_KEY`/`DATABASE_URL` ใน CT: `pct exec 201 -- nano /etc/mt5server.env` แล้ว `systemctl restart mt5server`

---

## Deploy บน Render

ค่าที่ใช้จริง (service ถูกสร้างด้วยมือ ไม่ได้ผูกกับ Blueprint):

| Setting | ค่า |
|---|---|
| Repository | `https://github.com/krulovedev/mt5server` (branch `main`, auto-deploy) |
| Runtime | Python 3.11.9 |
| Build Command | `pip install -r requirements.txt` |
| Start Command | `uvicorn server:app --host 0.0.0.0 --port $PORT` |
| Health Check Path | `/health` |
| Plan / Region | free / oregon |

ตั้ง `DATABASE_URL` และ `SECRET_KEY` ใน **Dashboard → Environment**

### คำสั่งที่ใช้บ่อย (Render CLI)

```bash
render login
render workspace set tea-d8h31sjtqb8s739c4pp0
render services                                  # ดู service + ID
render deploys list srv-d99k3o28qa3s73d61fgg     # ประวัติ deploy
render deploys create srv-d99k3o28qa3s73d61fgg   # สั่ง deploy ใหม่
render logs --resources srv-d99k3o28qa3s73d61fgg --tail
```

> ⚠️ Render Hobby ฟรี 5 GB bandwidth/เดือน — เกินแล้ว workspace ถูก suspend (ดูหัวข้อ "ประหยัด bandwidth")

---

## Deploy บน Back4App Containers (ทดลองเท่านั้น — Free หยุดหลัง 60 นาที)

repo มี `Dockerfile` และ `.dockerignore` พร้อมแล้ว (พอร์ต 8080, 1 worker)

### ขั้นตอน

1. เข้า https://www.back4app.com → **Create new app** → เลือก **Containers / Web Deployment**
2. เชื่อม GitHub repo `krulovedev/mt5server` (Branch: `main`, Root: `/`)
3. ตั้ง **Environment Variables** (ต้องเป็นตัวพิมพ์ใหญ่ทั้งหมด):
   | Key | Value |
   |---|---|
   | `DATABASE_URL` | Supabase pooler URL (5432) |
   | `SECRET_KEY` | คีย์ล่าสุดของ EA |
   | `SECRET_KEY_OLD` | `mysecretkey` (ถ้ายังมี EA เก่า) |
4. กด **Create App** → รอ build/Deploy
5. เปิด URL ที่ได้: `https://<appname>-<username>.b4a.run`
   - ตรวจ `https://<...>.b4a.run/health` ต้องได้ `{"status":"ok", ...}`
6. แก้ EA ทุกตัว: `InpServerURL = https://<...>.b4a.run/api/data`
   + เพิ่ม URL ใน *Tools → Options → Expert Advisors → Allow WebRequest*
7. (ทางเลือก) ใช้โดเมนเอง: App → Settings → Domain → ใส่โดเมน → ตั้ง CNAME ไปที่ `<id>.custom.b4a.run`

> Free plan: 0.25 CPU / 256 MB RAM / 100 GB transfer · ไม่ต้องใช้บัตร
> แอปใช้ RAM ~66 MB (วัดจาก process) จึงพอใน 256 MB

---

## การเปลี่ยน `SECRET_KEY` (rotate) โดยไม่ให้ EA หลุด

1. ตั้ง `SECRET_KEY` = คีย์ใหม่ ใน Render → Environment
2. ตั้ง `SECRET_KEY_OLD` = `mysecretkey` (คีย์เดิม) — server จะรับทั้งสองคีย์
3. อัปเดต `InpSecretKey` ใน EA ให้เป็นคีย์ใหม่
4. เมื่อ EA ทุกตัวอัปเดตแล้ว → ลบ `SECRET_KEY_OLD` ออก

---

## Troubleshooting

| อาการ | สาเหตุ/วิธีแก้ |
|---|---|
| เว็บค้าง ไม่ตอบสนอง (timeout) นานผิดปกติ | Render free tier **sleep** หลังไม่มีคนใช้ ~15 นาที — request แรกจะปลุก 30–60 วิ (EA ที่ส่งทุก 60 วิช่วย keep-alive) |
| Deploy `Live` แต่เว็บไม่ขึ้น | ดู log: มักเป็น `Application startup failed` เพราะ `DATABASE_URL` ต่อไม่ได้ |
| `asyncpg ... (ENOTFOUND) tenant/user ... not found` | โปรเจกต์ Supabase ถูก **pause** (free tier) → restore ที่ Dashboard หรือ `POST /v1/projects/{ref}/restore` |
| `401 Unauthorized` จาก `/api/data` | `InpSecretKey` ใน EA ไม่ตรงกับ `SECRET_KEY` ของ server |
| `WebRequest not allowed` | ยังไม่ได้เพิ่ม URL ใน Allow WebRequest |
| ข้อมูลหายหลัง redeploy | ตรวจว่า `DATABASE_URL` ยังชี้ Supabase (ไม่ใช่ SQLite ในเครื่อง) |

---

## ประหยัด bandwidth (Render free = 5 GB/เดือน)

Render Hobby workspace ใช้ traffic ขาออกฟรี 5 GB ถ้าเกินจะถูก **suspend ทั้ง workspace** — ระบบจึงลด bandwidth หลายชั้น:

| มาตรการ | ผล |
|---|---|
| `GZipMiddleware` (minimum 400 bytes) | `/api/latest` 18.5 KB → **3.4 KB** (ลด 82%), ปฏิทิน 69.4 KB → **1.7 KB** (ลด 98%) |
| `httpcache.cached_json` + ETag / `If-None-Match` | ถ้าข้อมูลไม่เปลี่ยนตอบ **304 ไม่มี body (0 bytes)** — frontend `fetchJSON()` ส่ง ETag กลับอัตโนมัติ |
| หยุด poll เมื่อแท็บซ่อน (`document.hidden`) | แท็บพื้นหลัง/ปิดหน้าจอ = ไม่มี traffic, กลับมาเปิดจะรีเฟรชทันที |
| กราฟหน้า detail รีเฟรชทุก 60 วิ (overview ยัง 30 วิ) | ลด traffic ของ history endpoint ครึ่งหนึ่ง |
| ไม่ใส่ `broker_time` ใน `/api/latest` | ETag ไม่เปลี่ยนทุกวินาที (frontend คำนวณนาฬิกา server เองจาก `broker_offset`) |

> EA ยัง POST ทุก 60 วิ/บัญชี (~1.3 KB/ครั้ง) — เป็น traffic หลัก unavoidable; ถ้าต้องลดอีกให้เพิ่ม `InpTimerInterval` ใน EA

---

## หมายเหตุ

- `snapshots` เก็บย้อนหลัง `MAX_HISTORY` แถว/บัญชี (ค่า default ในโค้ด 20,000; ที่รันจริงตั้ง `MAX_HISTORY=1000000` ≈ **694 วัน ~1.9 ปี** ต่อบัญชี) — ลบแถวเก่าเกินโดย background `cleanup_old_snapshots()` ทุก 15 นาที (ไม่ลบถ้ายังไม่เกิน)
- CT 202 `mt5-db`: ดิสก์ **28 GB** (ขยายจาก 8 GB เมื่อ 29 ธ.ค. 2026) — พอสำหรับ 15M แถว (~10 GB) + backup 7 วัน (~4 GB)
- ถ้าดิสก์เริ่มตึง: `pct resize 202 rootfs +10G` แล้ว `resize2fs` (Proxmox ทำให้อัตโนมัติ) และ/หรือลด `MAX_HISTORY` ใน `/etc/mt5server.env` ของ CT 201
- Supabase free tier จะ pause ถ้าไม่มี activity ~7 วัน — EA ที่ส่งข้อมูลสม่ำเสมอป้องกันเรื่องนี้ได้
- อย่า commit `.env` หรือ `DATABASE_URL` ลง git

### เปลี่ยน Username / Password ของ Dashboard

- หน้าเว็บ -> **ตั้งค่า** -> การ์ด **🔐 Username / Password (เข้า Dashboard)** (กรอกรหัสผ่านปัจจุบัน + ชื่อ/รหัสใหม่)
- เก็บในตาราง pp_settings ของ Supabase เป็น salt + SHA-256 (ไม่เก็บ plaintext)
- API: GET /api/settings/auth (ดู username ปัจจุบัน), POST /api/settings/auth {current_password, username, password}
- ค่าใน DB มาก่อน DASH_USER/DASH_PASS (env ใช้เป็นค่าเริ่มต้นถ้ายังไม่เคยเปลี่ยนผ่านหน้าเว็บ)
- หลังเปลี่ยนแล้ว เบราว์เซอร์จะถูกถามล็อกอินใหม่ด้วยรหัสใหม่
- /api/data (EA) และ /health ไม่ต้อง Basic Auth