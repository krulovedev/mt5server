from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import database as db
import authsvc

router = APIRouter()

ALLOWED_USER_CHARS = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")


class AuthChange(BaseModel):
    current_password: str
    username: str
    password: str


@router.get("/api/settings/auth")
async def get_auth_info():
    return {"username": authsvc.current_user(), "enabled": authsvc.enabled()}


@router.post("/api/settings/auth")
async def change_auth(body: AuthChange):
    if not authsvc.check(authsvc.current_user(), body.current_password):
        # ใช้ 400 (ไม่ส่ง WWW-Authenticate) เพื่อไม่ให้เบราว์เซอร์เด้ง dialog
        raise HTTPException(status_code=400, detail="รหัสผ่านปัจจุบันไม่ถูกต้อง")

    u = (body.username or "").strip()
    p = body.password or ""
    if len(u) < 3 or len(u) > 32 or any(c not in ALLOWED_USER_CHARS for c in u):
        raise HTTPException(status_code=400, detail="Username ใช้ได้ 3-32 ตัวอักษร (a-z A-Z 0-9 . _ -)")
    if len(p) < 6 or len(p) > 64:
        raise HTTPException(status_code=400, detail="Password ต้องยาว 6-64 ตัวอักษร")

    await authsvc.set_credentials(db, u, p)
    return {"status": "ok", "username": u}
