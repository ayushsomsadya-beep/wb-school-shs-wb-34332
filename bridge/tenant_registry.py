"""
WB School AI — Multi-School Encrypted Tenant Registry (Turso Free + AES-256-GCM)

Stores ONLY minimal tenant routing records (NO student, teacher, marks, or PDF data!):
  - schools: school_code, school_name, drive_email, refresh_token_enc (AES-256-GCM),
             token_nonce, setup_completed, is_active, created_at_ist, updated_at_ist
  - oauth_tickets: 60-second single-use tickets for Admin Drive relinking (NO JWT in URL!)

All school data (SQLite DB, photos, PDFs, archives, .jwt_secret) lives 100% inside
each school's own Google Drive. Plaintext Google refresh tokens are NEVER stored in Turso!
"""

import base64
import datetime
import hashlib
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_log = logging.getLogger("wb_school.registry")

TURSO_DATABASE_URL = os.getenv("TURSO_DATABASE_URL", "").strip()
TURSO_AUTH_TOKEN = os.getenv("TURSO_AUTH_TOKEN", "").strip()
TENANT_MASTER_KEY_RAW = os.getenv("TENANT_MASTER_KEY", "").strip()
LOCAL_DEV_STORAGE_DIR = os.getenv("LOCAL_DEV_STORAGE_DIR", "").strip()

SCHOOL_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9\-]{2,23}$")
IST_TZ = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
INCOMPLETE_RESERVATION_TTL_SEC = 900  # 15 minutes (Q41 = A)


def now_ist() -> datetime.datetime:
    return datetime.datetime.now(IST_TZ)


def now_ist_str() -> str:
    return now_ist().strftime("%Y-%m-%d %H:%M:%S")


def _parse_ist_age_sec(ts_str: str) -> float:
    try:
        dt = datetime.datetime.strptime(str(ts_str or "").strip(), "%Y-%m-%d %H:%M:%S").replace(tzinfo=IST_TZ)
        return max(0.0, (now_ist() - dt).total_seconds())
    except Exception:
        return float(INCOMPLETE_RESERVATION_TTL_SEC + 1)


def normalize_school_code(code: str) -> str:
    return re.sub(r"[^A-Z0-9\-]", "", str(code or "").strip().upper())[:24]


def is_valid_school_code(code: str) -> bool:
    return bool(SCHOOL_CODE_RE.match(str(code or "")))


class RegistryNotConfiguredError(RuntimeError):
    """Raised when Turso / TENANT_MASTER_KEY (or local dev storage) is not configured."""


def _derive_aes_key(raw_secret: str) -> bytes:
    """Derive a deterministic 256-bit AES key from TENANT_MASTER_KEY."""
    return hashlib.sha256(raw_secret.encode("utf-8")).digest()


def _encrypt_token(plaintext: str, key: bytes) -> tuple:
    nonce = secrets.token_bytes(12)
    ct = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), None)
    return (
        base64.b64encode(ct).decode("ascii"),
        base64.b64encode(nonce).decode("ascii"),
    )


def _decrypt_token(ct_b64: str, nonce_b64: str, key: bytes) -> str:
    ct = base64.b64decode(ct_b64.encode("ascii"))
    nonce = base64.b64decode(nonce_b64.encode("ascii"))
    pt = AESGCM(key).decrypt(nonce, ct, None)
    return pt.decode("utf-8")


def _turso_http_url(raw_url: str) -> str:
    url = str(raw_url or "").strip().strip('"').strip("'").rstrip("/")
    low = url.lower()
    if low.startswith("libsql://"):
        url = "https://" + url[len("libsql://"):]
    elif low.startswith("wss://"):
        url = "https://" + url[len("wss://"):]
    elif low.startswith("ws://"):
        url = "http://" + url[len("ws://"):]
    elif not low.startswith("https://") and not low.startswith("http://"):
        url = "https://" + url
    return f"{url}/v2/pipeline"


def _to_turso_arg(val: Any) -> Dict[str, Any]:
    if val is None:
        return {"type": "null"}
    if isinstance(val, bool):
        return {"type": "integer", "value": "1" if val else "0"}
    if isinstance(val, int):
        return {"type": "integer", "value": str(val)}
    if isinstance(val, float):
        return {"type": "float", "value": val}
    return {"type": "text", "value": str(val)}


def _from_turso_val(cell: Dict[str, Any]) -> Any:
    ctype = cell.get("type")
    if ctype == "null":
        return None
    val = cell.get("value")
    if ctype == "integer":
        return int(val)
    if ctype == "float":
        return float(val)
    return val


class TenantRegistry:
    """Thread-safe encrypted multi-school registry backed by Turso Free over HTTPS."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._client_lock = threading.Lock()
        self._initialized = False
        self._http_client: Optional[httpx.Client] = None

    @property
    def master_key_configured(self) -> bool:
        return len(self._master_key_raw()) >= 16

    def _master_key_raw(self) -> str:
        return os.getenv("TENANT_MASTER_KEY", "").strip() or TENANT_MASTER_KEY_RAW

    @property
    def turso_configured(self) -> bool:
        url = os.getenv("TURSO_DATABASE_URL", "").strip() or TURSO_DATABASE_URL
        tok = os.getenv("TURSO_AUTH_TOKEN", "").strip() or TURSO_AUTH_TOKEN
        return bool(url and tok and self.master_key_configured)

    @property
    def local_dev_mode(self) -> bool:
        dev_dir = os.getenv("LOCAL_DEV_STORAGE_DIR", "").strip() or LOCAL_DEV_STORAGE_DIR
        return (not self.turso_configured) and bool(dev_dir)

    @property
    def is_configured(self) -> bool:
        return self.turso_configured or self.local_dev_mode

    @property
    def mode(self) -> str:
        if self.turso_configured:
            return "turso"
        if self.local_dev_mode:
            return "local_dev"
        return "unconfigured"

    def _require_configured(self) -> None:
        if not self.is_configured:
            raise RegistryNotConfiguredError(
                "Multi-school registry is not configured. Set TURSO_DATABASE_URL, "
                "TURSO_AUTH_TOKEN, and TENANT_MASTER_KEY (min 16 chars) in Render Environment Variables."
            )

    def _aes_key(self) -> bytes:
        raw = self._master_key_raw()
        if len(raw) < 16:
            if self.local_dev_mode:
                return _derive_aes_key("local-dev-only-test-key-0123456789")
            raise RegistryNotConfiguredError("TENANT_MASTER_KEY must be at least 16 characters.")
        return _derive_aes_key(raw)

    def _local_db_path(self) -> Path:
        dev_dir = os.getenv("LOCAL_DEV_STORAGE_DIR", "").strip() or LOCAL_DEV_STORAGE_DIR
        root = Path(dev_dir)
        root.mkdir(parents=True, exist_ok=True)
        return root / "registry_dev.sqlite"

    def _client(self) -> httpx.Client:
        with self._client_lock:
            if self._http_client is None:
                self._http_client = httpx.Client(
                    timeout=25.0,
                    limits=httpx.Limits(max_keepalive_connections=4, keepalive_expiry=10.0),
                )
            return self._http_client

    def _reset_client(self, failed_client: Optional[httpx.Client] = None) -> None:
        with self._client_lock:
            if failed_client is not None and self._http_client is not failed_client:
                return
            old = self._http_client
            self._http_client = None
        if old is not None:
            try:
                old.close()
            except Exception:
                pass

    def close(self) -> None:
        with self._lock, self._client_lock:
            if self._http_client is not None:
                try:
                    self._http_client.close()
                except Exception:
                    pass
                self._http_client = None

    def _execute_sql(self, sql: str, params: tuple = ()) -> List[Dict[str, Any]]:
        self._require_configured()
        if self.local_dev_mode:
            conn = sqlite3.connect(str(self._local_db_path()), timeout=20.0)
            conn.row_factory = sqlite3.Row
            try:
                cur = conn.execute(sql, params)
                rows = [dict(r) for r in cur.fetchall()] if cur.description else []
                conn.commit()
                return rows
            finally:
                conn.close()

        url = _turso_http_url(os.getenv("TURSO_DATABASE_URL", "").strip() or TURSO_DATABASE_URL)
        tok = os.getenv("TURSO_AUTH_TOKEN", "").strip() or TURSO_AUTH_TOKEN
        payload = {
            "requests": [
                {
                    "type": "execute",
                    "stmt": {
                        "sql": sql,
                        "args": [_to_turso_arg(v) for v in params],
                    },
                },
                {"type": "close"},
            ]
        }
        resp = None
        last_exc: Optional[Exception] = None
        for attempt in range(2):
            client = self._client()
            try:
                resp = client.post(
                    url,
                    headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"},
                    json=payload,
                )
                break
            except (
                httpx.RemoteProtocolError,
                httpx.ReadError,
                httpx.WriteError,
                httpx.ConnectError,
                httpx.PoolTimeout,
                httpx.ReadTimeout,
            ) as exc:
                last_exc = exc
                self._reset_client(client)
                if attempt == 0:
                    _log.warning("Turso connection reset (%s); retrying once on fresh connection.", type(exc).__name__)
                    continue
                raise
        if resp is None:
            raise last_exc or RuntimeError("Turso registry request failed.")
        if resp.status_code != 200:
            raise RuntimeError(f"Turso registry error ({resp.status_code}).")
        data = resp.json()
        res0 = (data.get("results") or [{}])[0]
        if res0.get("type") == "error":
            msg = (res0.get("error") or {}).get("message", "Unknown Turso SQL error")
            raise RuntimeError(f"Turso SQL error: {msg}")
        inner = (res0.get("response") or {}).get("result") or {}
        cols = [c["name"] for c in inner.get("cols", [])]
        out: List[Dict[str, Any]] = []
        for r in inner.get("rows", []):
            out.append({cols[i]: _from_turso_val(r[i]) for i in range(len(cols))})
        return out

    def ensure_schema(self) -> None:
        with self._lock:
            if self._initialized:
                return
            self._require_configured()
            self._execute_sql(
                """CREATE TABLE IF NOT EXISTS schools (
                    school_code TEXT PRIMARY KEY,
                    school_name TEXT NOT NULL DEFAULT '',
                    drive_email TEXT NOT NULL DEFAULT '',
                    refresh_token_enc TEXT NOT NULL,
                    token_nonce TEXT NOT NULL,
                    setup_completed INTEGER NOT NULL DEFAULT 0,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at_ist TEXT NOT NULL,
                    updated_at_ist TEXT NOT NULL
                )"""
            )
            self._execute_sql(
                """CREATE TABLE IF NOT EXISTS oauth_tickets (
                    ticket_hash TEXT PRIMARY KEY,
                    school_code TEXT NOT NULL,
                    actor_user_id INTEGER NOT NULL,
                    expires_ts INTEGER NOT NULL,
                    used INTEGER NOT NULL DEFAULT 0
                )"""
            )
            self._initialized = True

    # ------------------------------------------------------------------
    # School CRUD (refresh tokens strictly AES-256-GCM encrypted!)
    # ------------------------------------------------------------------
    def get_school_public(self, school_code: str) -> Optional[Dict[str, Any]]:
        sc = normalize_school_code(school_code)
        if not is_valid_school_code(sc):
            return None
        self.ensure_schema()
        rows = self._execute_sql(
            """SELECT school_code, school_name, drive_email, setup_completed, is_active, created_at_ist, updated_at_ist
               FROM schools WHERE school_code = ?""",
            (sc,),
        )
        if not rows:
            return None
        r = rows[0]
        return {
            "school_code": r["school_code"],
            "school_name": r["school_name"] or "",
            "drive_email": r["drive_email"] or "",
            "setup_completed": bool(r["setup_completed"]),
            "is_active": bool(r["is_active"]),
            "updated_at_ist": r.get("updated_at_ist") or "",
        }

    def get_school_refresh_token(self, school_code: str) -> Optional[str]:
        sc = normalize_school_code(school_code)
        if not is_valid_school_code(sc):
            return None
        self.ensure_schema()
        rows = self._execute_sql(
            "SELECT refresh_token_enc, token_nonce, is_active FROM schools WHERE school_code = ?",
            (sc,),
        )
        if not rows or not rows[0]["is_active"]:
            return None
        return _decrypt_token(rows[0]["refresh_token_enc"], rows[0]["token_nonce"], self._aes_key())

    def register_school(
        self,
        school_code: str,
        refresh_token: str,
        drive_email: str = "",
        school_name: str = "",
        setup_completed: bool = False,
        allow_overwrite_incomplete: bool = True,
    ) -> Dict[str, Any]:
        sc = normalize_school_code(school_code)
        if not is_valid_school_code(sc):
            raise ValueError("School code must be 3–24 characters (A–Z, 0–9, hyphen).")
        if not refresh_token:
            raise ValueError("Refresh token is required.")
        self.ensure_schema()
        ct_b64, nonce_b64 = _encrypt_token(refresh_token.strip(), self._aes_key())
        ts = now_ist_str()
        clean_name = school_name.strip()[:120]
        clean_email = drive_email.strip()[:160]
        try:
            self._execute_sql(
                """INSERT INTO schools
                   (school_code, school_name, drive_email, refresh_token_enc, token_nonce, setup_completed, is_active, created_at_ist, updated_at_ist)
                   VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)""",
                (sc, clean_name, clean_email, ct_b64, nonce_b64, int(bool(setup_completed)), ts, ts),
            )
        except Exception as exc:
            msg = str(exc).lower()
            if "unique" not in msg and "constraint" not in msg and "primary key" not in msg:
                raise
            existing = self.get_school_public(sc)
            if not existing:
                raise
            if existing["setup_completed"]:
                raise FileExistsError(f"School code '{sc}' is already registered.")
            if not allow_overwrite_incomplete:
                raise FileExistsError(f"School code '{sc}' is already reserved.")
            ex_email = (existing.get("drive_email") or "").strip().lower()
            in_email = clean_email.lower()
            age_sec = _parse_ist_age_sec(existing.get("updated_at_ist", ""))
            # Block overwriting an unfinished reservation for 15 min unless same non-empty Google email resumes (Q41=A)
            same_owner = bool(ex_email and in_email and ex_email == in_email)
            if not same_owner and age_sec < INCOMPLETE_RESERVATION_TTL_SEC:
                raise PermissionError(f"School code '{sc}' is temporarily reserved for another signup (retry in a few minutes).")
            updated = self._execute_sql(
                """UPDATE schools
                   SET school_name=?, drive_email=?, refresh_token_enc=?, token_nonce=?,
                       setup_completed=?, is_active=1, updated_at_ist=?
                   WHERE school_code=? AND setup_completed=0
                   RETURNING school_code""",
                (clean_name, clean_email, ct_b64, nonce_b64, int(bool(setup_completed)), ts, sc),
            )
            if not updated:
                raise FileExistsError(f"School code '{sc}' is already registered.")
        return self.get_school_public(sc) or {"school_code": sc}

    def update_school_drive_token(self, school_code: str, refresh_token: str, drive_email: str = "") -> None:
        sc = normalize_school_code(school_code)
        if not is_valid_school_code(sc):
            raise ValueError("Invalid school code.")
        self.ensure_schema()
        ct_b64, nonce_b64 = _encrypt_token(refresh_token.strip(), self._aes_key())
        self._execute_sql(
            """UPDATE schools
               SET refresh_token_enc=?, token_nonce=?, drive_email=?, updated_at_ist=?
               WHERE school_code=?""",
            (ct_b64, nonce_b64, drive_email.strip()[:160], now_ist_str(), sc),
        )

    def mark_setup_completed(self, school_code: str, school_name: str) -> None:
        sc = normalize_school_code(school_code)
        self.ensure_schema()
        self._execute_sql(
            "UPDATE schools SET school_name=?, setup_completed=1, updated_at_ist=? WHERE school_code=?",
            (school_name.strip()[:120], now_ist_str(), sc),
        )

    # ------------------------------------------------------------------
    # Single-use 60s OAuth tickets (replaces JWT-in-URL vulnerability!)
    # ------------------------------------------------------------------
    def create_oauth_ticket(self, school_code: str, actor_user_id: int, ttl_sec: int = 60) -> str:
        sc = normalize_school_code(school_code)
        self.ensure_schema()
        # Clean expired tickets opportunistically
        now_ts = int(time.time())
        self._execute_sql("DELETE FROM oauth_tickets WHERE expires_ts < ? OR used = 1", (now_ts - 300,))
        raw_ticket = secrets.token_urlsafe(24)
        thash = hashlib.sha256(raw_ticket.encode("utf-8")).hexdigest()
        self._execute_sql(
            "INSERT INTO oauth_tickets (ticket_hash, school_code, actor_user_id, expires_ts, used) VALUES (?, ?, ?, ?, 0)",
            (thash, sc, int(actor_user_id), now_ts + max(30, int(ttl_sec))),
        )
        return raw_ticket

    def consume_oauth_ticket(self, raw_ticket: str) -> Optional[Dict[str, Any]]:
        if not raw_ticket or len(raw_ticket) < 16:
            return None
        self.ensure_schema()
        thash = hashlib.sha256(raw_ticket.encode("utf-8")).hexdigest()
        now_ts = int(time.time())
        rows = self._execute_sql(
            """UPDATE oauth_tickets
               SET used = 1
               WHERE ticket_hash = ? AND used = 0 AND expires_ts >= ?
               RETURNING school_code, actor_user_id""",
            (thash, now_ts),
        )
        if not rows:
            return None
        r = rows[0]
        return {"school_code": r["school_code"], "actor_user_id": int(r["actor_user_id"])}


tenant_registry = TenantRegistry()
