# Back4App Containers — MT5 Monitor (FastAPI + uvicorn)
FROM python:3.11-slim

# ประหยัด memory/ให้ log ออกทันทีใน Back4App Logs
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MALLOC_ARENA_MAX=2 \
    PORT=8080

WORKDIR /app

# ติดตั้ง dependencies ก่อน (layer cache)
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# คัดลอกเฉพาะไฟล์ที่แอปต้องใช้ (ไม่คัดลอก .env / .git / ฐานข้อมูล)
COPY server.py database.py models.py httpcache.py ./
COPY routers ./routers
COPY static ./static
COPY tabs ./tabs
COPY index.html dashboard.html ./

# Back4App ตรวจพอร์ตจาก EXPOSE แล้ว route HTTPS มาที่พอร์ตนี้
EXPOSE 8080

# 1 worker — free tier ให้ 0.25 CPU / 256 MB RAM
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1", "--timeout-keep-alive", "65"]
