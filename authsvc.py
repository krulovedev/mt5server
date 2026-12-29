"""จัดการ Basic Auth ของ Dashboard (เก็บ hash ใน DB, fallback ไป env DASH_USER/DASH_PASS)"""
import hashlib
import hmac
import os

_state = {"user": "", "salt": "", "hash": ""}


def _hash(salt: str, password: str) -> str:
    return hashlib.sha256((salt + password).encode("utf-8")).hexdigest()


async def load(db):
    """โหลด credentials: DB มาก่อน, ถ้าไม่มีใช้ env"""
    row = await db.get_auth_settings()
    if row:
        _state.update(user=row[0], salt=row[1], hash=row[2])
        return "db"
    env_u = os.getenv("DASH_USER", "")
    env_p = os.getenv("DASH_PASS", "")
    if env_u and env_p:
        _state.update(user=env_u, salt="env", hash=_hash("env", env_p))
        return "env"
    _state.update(user="", salt="", hash="")
    return "none"


def enabled() -> bool:
    return bool(_state["user"] and _state["hash"])


def check(username: str, password: str) -> bool:
    if not enabled():
        return True
    return (
        hmac.compare_digest((username or ""), _state["user"])
        and hmac.compare_digest(_hash(_state["salt"], password or ""), _state["hash"])
    )


def current_user() -> str:
    return _state["user"]


async def set_credentials(db, username: str, password: str):
    row = await db.save_auth_settings(username, password)
    _state.update(user=row[0], salt=row[1], hash=row[2])
