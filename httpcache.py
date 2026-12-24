import hashlib
import json
from fastapi import Request, Response


def cached_json(request: Request, payload) -> Response:
    """
    ส่ง JSON พร้อม ETag + รองรับ If-None-Match
    - ถ้าข้อมูลไม่เปลี่ยน → 304 Not Modified (ไม่มี body) ประหยัด bandwidth
    - ร่วมกับ GZipMiddleware ทำให้ payload ใหญ่ถูกบีบอัดอีกชั้น
    """
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    etag = '"' + hashlib.md5(body).hexdigest() + '"'

    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "no-cache"})

    return Response(
        content=body,
        media_type="application/json; charset=utf-8",
        headers={"ETag": etag, "Cache-Control": "no-cache"},
    )
