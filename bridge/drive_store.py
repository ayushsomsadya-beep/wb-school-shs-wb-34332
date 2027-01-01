"""
WB School AI — Multi-School Isolated Google Drive API v3 Storage Layer
(Zero Persistent Data on Render! Zero RENDER_API_KEY!)

Every school has its own isolated DriveStore instance bound strictly to that
school's own Google Drive folder:
  WB_School_AI/
    active_session.json
    .jwt_secret                   (unique per school — cross-school JWTs impossible!)
    sessions/<session_label>/
      db/school_data.db
      photos/<short_code>.<ext>
      pdfs/<filename>.pdf
      logs/

On Render Free:
  - Temp scratch DBs live under /tmp/wb_ephemeral_<SCHOOL_CODE>/db/ (NEVER inside /app!).
  - Every write holds store.db_op_lock() across open -> commit -> checkpoint -> Drive sync.
  - Temp DBs are wiped automatically after TEMP_IDLE_TTL_SEC (default 30s) & LRU-capped
    to keep Render Free 512 MB RAM spotless even across dozens of schools.
"""

import atexit
import contextlib
import contextvars
import datetime
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

from tenant_registry import (
    normalize_school_code,
    now_ist,
    tenant_registry,
)

_log = logging.getLogger("wb_school.drive")


def _env_int(name: str, default: int, min_val: int) -> int:
    raw = os.getenv(name, "").strip()
    try:
        val = int(raw) if raw else default
    except (TypeError, ValueError):
        val = default
    return max(min_val, val)


DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"
OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
FOLDER_MIME = "application/vnd.google-apps.folder"
_SQLITE_HEADER = b"SQLite format 3\x00"
_FORBIDDEN_FILENAME_CHARS = ("/", "\\", "\x00", '"', ";", "\r", "\n")

ROOT_FOLDER_NAME = os.getenv("DRIVE_ROOT_FOLDER_NAME", "WB_School_AI").strip() or "WB_School_AI"
TEMP_IDLE_TTL_SEC = _env_int("TEMP_IDLE_TTL_SEC", 30, 5)
DB_META_CHECK_TTL_SEC = _env_int("DB_META_CHECK_TTL_SEC", 15, 2)
MAX_CACHED_TENANTS = _env_int("MAX_CACHED_TENANTS", 4, 1)

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
GOOGLE_REDIRECT_URI = os.getenv("GOOGLE_REDIRECT_URI", "").strip()
LOCAL_DEV_STORAGE_DIR = os.getenv("LOCAL_DEV_STORAGE_DIR", "").strip()

# Active per-request tenant context (strict isolation across async/sync requests!)
_ACTIVE_TENANT_STORE: contextvars.ContextVar[Optional["DriveStore"]] = contextvars.ContextVar(
    "wb_active_tenant_store", default=None
)


def today_ist_iso() -> str:
    return now_ist().date().isoformat()


def safe_session_label(lbl: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_\-]", "-", str(lbl or "").strip()).strip("-_")
    return cleaned[:32] or str(now_ist().year)


def _validate_filename(filename: str) -> str:
    raw = str(filename or "")
    if not raw or raw in (".", "..") or any(ch in raw for ch in _FORBIDDEN_FILENAME_CHARS):
        raise ValueError("Invalid filename.")
    if Path(raw).name != raw:
        raise ValueError("Invalid filename.")
    return raw


def _escape_drive_q(value: str) -> str:
    return str(value).replace("\\", "\\\\").replace("'", "\\'")


def _guess_mime(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    return {
        ".db": "application/octet-stream",
        ".json": "application/json",
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".txt": "text/plain",
    }.get(ext, "application/octet-stream")


class StorageNotConfiguredError(RuntimeError):
    """Raised when no school tenant Drive store is bound or configured."""


def oauth_app_configured() -> bool:
    cid = os.getenv("GOOGLE_CLIENT_ID", "").strip() or GOOGLE_CLIENT_ID
    csec = os.getenv("GOOGLE_CLIENT_SECRET", "").strip() or GOOGLE_CLIENT_SECRET
    return bool(cid and csec)


class DriveStore:
    """Thread-safe per-school Google Drive storage adapter with zero persistent local storage."""

    def __init__(self, school_code: str, refresh_token: str = "", linked_email: str = "", local_dev_root: Optional[Path] = None) -> None:
        sc = normalize_school_code(school_code)
        if not sc:
            raise ValueError("Valid school_code is required for DriveStore.")
        self.school_code = sc
        self._lock = threading.RLock()
        self._db_lock = threading.RLock()
        self._token_lock = threading.Lock()
        self._client_lock = threading.Lock()
        self._refresh_token: str = str(refresh_token or "").strip()
        self._linked_email: str = str(linked_email or "").strip()
        self._local_dev_root = local_dev_root
        self._access_token: str = ""
        self._token_expires_at: float = 0.0
        self._folder_cache: Dict[Tuple[str, str], str] = {}
        self._root_folder_id: str = ""
        self._sessions_folder_id: str = ""

        # Isolated ephemeral OS /tmp scratch directory (NEVER inside /app!)
        self._tmp_root = Path(tempfile.mkdtemp(prefix=f"wb_ephemeral_{self.school_code}_"))
        self._tmp_db_dir = self._tmp_root / "db"
        self._tmp_db_dir.mkdir(parents=True, exist_ok=True)
        self._tmp_db_path = self._tmp_db_dir / "school_data.db"
        self._tmp_db_synced_path = self._tmp_db_dir / "school_data.db.synced"
        self._tmp_db_synced_session: str = ""
        self._tmp_db_session: str = ""
        self._tmp_db_file_id: str = ""
        self._tmp_db_remote_mtime: str = ""
        self._tmp_db_remote_md5: str = ""
        self._tmp_db_last_check_ts: float = 0.0
        self._last_activity_ts: float = time.time()
        self._db_dirty: bool = False
        self._db_poisoned: bool = False
        self._active_session: str = ""
        self._jwt_secret: str = ""
        self._session_meta_cache: Optional[Dict[str, Any]] = None
        self._session_meta_ts: float = 0.0
        self._active_ops: int = 0
        self._http_client: Optional[httpx.Client] = None

    # ------------------------------------------------------------------
    # Mode detection
    # ------------------------------------------------------------------
    @property
    def local_dev_mode(self) -> bool:
        return (not self._refresh_token) and (self._local_dev_root is not None)

    @property
    def drive_configured(self) -> bool:
        return bool(oauth_app_configured() and self._refresh_token)

    @property
    def is_configured(self) -> bool:
        return self.drive_configured or self.local_dev_mode

    @property
    def linked_email(self) -> str:
        return self._linked_email

    @property
    def mode(self) -> str:
        if self.drive_configured:
            return "google_drive"
        if self.local_dev_mode:
            return "local_dev"
        return "unconfigured"

    def _require_configured(self) -> None:
        if not self.is_configured:
            raise StorageNotConfiguredError(
                f"Google Drive is not configured for school '{self.school_code}'."
            )

    def _local_root(self) -> Path:
        assert self._local_dev_root is not None
        root = self._local_dev_root / "schools" / self.school_code
        root.mkdir(parents=True, exist_ok=True)
        return root

    def _client(self) -> httpx.Client:
        with self._client_lock:
            if self._http_client is None:
                self._http_client = httpx.Client(timeout=60.0)
            return self._http_client

    def update_credentials(self, refresh_token: str, linked_email: str = "") -> None:
        """Hot-update credentials when Admin relinks Drive (never shares caches across accounts!)."""
        with self._db_lock, self._lock, self._token_lock:
            self._refresh_token = str(refresh_token or "").strip()
            self._linked_email = str(linked_email or "").strip()
            self._access_token = ""
            self._token_expires_at = 0.0
            self._folder_cache = {}
            self._root_folder_id = ""
            self._sessions_folder_id = ""
            self._active_session = ""
            self._jwt_secret = ""
            self._session_meta_cache = None
            self._session_meta_ts = 0.0
            self._tmp_db_session = ""
            self._tmp_db_synced_session = ""
            self._tmp_db_file_id = ""
            self._tmp_db_remote_mtime = ""
            self._tmp_db_remote_md5 = ""
            self._tmp_db_last_check_ts = 0.0
            self._db_dirty = False
            self._db_poisoned = False
            for ext in ("", "-wal", "-shm", ".synced"):
                p = Path(f"{self._tmp_db_path}{ext}")
                if p.exists():
                    try:
                        p.unlink()
                    except Exception:
                        pass

    # ------------------------------------------------------------------
    # Locking & ephemeral scratch lifecycle (fixes concurrent SQLite race!)
    # ------------------------------------------------------------------
    @contextlib.contextmanager
    def db_op_lock(self):
        with self._db_lock:
            self.enter_op()
            try:
                yield
            finally:
                self.exit_op()

    def touch(self) -> None:
        self._last_activity_ts = time.time()

    def enter_op(self) -> None:
        with self._lock:
            self._active_ops += 1
            self.touch()

    def exit_op(self) -> None:
        with self._lock:
            self._active_ops = max(0, self._active_ops - 1)
            self.touch()

    def wipe_temp_dir(self) -> None:
        with self._db_lock, self._lock, self._client_lock:
            try:
                if self._http_client is not None:
                    self._http_client.close()
                    self._http_client = None
            except Exception:
                pass
            try:
                if self._tmp_root.exists():
                    shutil.rmtree(str(self._tmp_root), ignore_errors=True)
            except Exception:
                pass

    def purge_temp_db_if_idle(self) -> bool:
        if not self._db_lock.acquire(blocking=False):
            return False
        try:
            with self._lock:
                if self._active_ops > 0 or self._db_dirty:
                    return False
                if (time.time() - self._last_activity_ts) < TEMP_IDLE_TTL_SEC:
                    return False
                removed = False
                for ext in ("", "-wal", "-shm", ".synced"):
                    p = Path(f"{self._tmp_db_path}{ext}")
                    if p.exists():
                        try:
                            p.unlink()
                            removed = True
                        except Exception:
                            pass
                if removed:
                    self._tmp_db_session = ""
                    self._tmp_db_synced_session = ""
                    self._tmp_db_file_id = ""
                    self._tmp_db_remote_mtime = ""
                    self._tmp_db_remote_md5 = ""
                    self._tmp_db_last_check_ts = 0.0
                    self._db_poisoned = False
                for child in list(self._tmp_root.glob("*")):
                    if child.name == "db":
                        continue
                    try:
                        if child.is_dir():
                            shutil.rmtree(str(child), ignore_errors=True)
                        else:
                            child.unlink()
                    except Exception:
                        pass
                return removed
        finally:
            self._db_lock.release()

    # ------------------------------------------------------------------
    # OAuth2 token handling
    # ------------------------------------------------------------------
    def _get_access_token(self, force_refresh: bool = False, failed_token: str = "") -> str:
        with self._token_lock:
            now = time.time()
            if not force_refresh and self._access_token and now < self._token_expires_at - 60:
                return self._access_token
            # Avoid refresh stampede if another thread already refreshed past `failed_token`.
            if (
                force_refresh
                and failed_token
                and self._access_token
                and self._access_token != failed_token
                and now < self._token_expires_at - 60
            ):
                return self._access_token
            cid = os.getenv("GOOGLE_CLIENT_ID", "").strip() or GOOGLE_CLIENT_ID
            csec = os.getenv("GOOGLE_CLIENT_SECRET", "").strip() or GOOGLE_CLIENT_SECRET
            resp = self._client().post(
                OAUTH_TOKEN_URL,
                data={
                    "client_id": cid,
                    "client_secret": csec,
                    "refresh_token": self._refresh_token,
                    "grant_type": "refresh_token",
                },
                timeout=20.0,
            )
            if resp.status_code != 200:
                raise RuntimeError(f"Google OAuth2 refresh failed ({resp.status_code}) for school '{self.school_code}'.")
            data = resp.json()
            self._access_token = str(data["access_token"])
            self._token_expires_at = now + int(data.get("expires_in", 3600))
            return self._access_token

    def _drive_request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        is_idempotent = method.upper() in ("GET", "HEAD")
        max_retries = 2 if is_idempotent else 0
        token = self._get_access_token()
        base_headers = dict(kwargs.pop("headers", {}) or {})
        refreshed_401 = False
        attempt = 0
        while True:
            headers = dict(base_headers)
            headers["Authorization"] = f"Bearer {token}"
            resp = self._client().request(method, url, headers=headers, **kwargs)
            if resp.status_code == 401 and not refreshed_401:
                refreshed_401 = True
                token = self._get_access_token(force_refresh=True, failed_token=token)
                continue
            if is_idempotent and attempt < max_retries and (resp.status_code == 429 or 500 <= resp.status_code < 600):
                retry_after_raw = resp.headers.get("Retry-After", "").strip()
                try:
                    delay = min(4.0, max(0.2, float(retry_after_raw))) if retry_after_raw else (0.4 * (2 ** attempt))
                except ValueError:
                    delay = 0.4 * (2 ** attempt)
                attempt += 1
                time.sleep(delay)
                continue
            return resp

    # ------------------------------------------------------------------
    # Low-level Google Drive v3 helpers
    # ------------------------------------------------------------------
    def _find_child(self, parent_id: str, name: str, is_folder: Optional[bool] = None) -> Optional[Dict[str, Any]]:
        q_parts = [
            f"'{_escape_drive_q(parent_id)}' in parents",
            f"name = '{_escape_drive_q(name)}'",
            "trashed = false",
        ]
        if is_folder is True:
            q_parts.append(f"mimeType = '{FOLDER_MIME}'")
        elif is_folder is False:
            q_parts.append(f"mimeType != '{FOLDER_MIME}'")
        r = self._drive_request(
            "GET",
            f"{DRIVE_API_BASE}/files",
            params={
                "q": " and ".join(q_parts),
                "fields": "files(id, name, mimeType, modifiedTime, size, md5Checksum)",
                "orderBy": "createdTime asc",
                "pageSize": 10,
                "spaces": "drive",
            },
        )
        r.raise_for_status()
        files = r.json().get("files", [])
        if len(files) > 1:
            _log.warning(
                "Duplicate Drive entries found for '%s' in parent '%s' (%d matches); using oldest.",
                name, parent_id, len(files),
            )
        return files[0] if files else None

    def _list_children(
        self,
        parent_id: str,
        is_folder: Optional[bool] = None,
        page_size: int = 1000,
        max_items: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        q_parts = [f"'{_escape_drive_q(parent_id)}' in parents", "trashed = false"]
        if is_folder is True:
            q_parts.append(f"mimeType = '{FOLDER_MIME}'")
        elif is_folder is False:
            q_parts.append(f"mimeType != '{FOLDER_MIME}'")
        items: List[Dict[str, Any]] = []
        page_token: Optional[str] = None
        while True:
            params: Dict[str, Any] = {
                "q": " and ".join(q_parts),
                "fields": "nextPageToken, files(id, name, mimeType, modifiedTime, size, md5Checksum)",
                "pageSize": min(1000, max(1, page_size)),
                "spaces": "drive",
            }
            if page_token:
                params["pageToken"] = page_token
            r = self._drive_request("GET", f"{DRIVE_API_BASE}/files", params=params)
            r.raise_for_status()
            data = r.json()
            items.extend(data.get("files", []))
            page_token = data.get("nextPageToken")
            if not page_token or (max_items is not None and len(items) >= max_items):
                break
        return items[:max_items] if max_items is not None else items

    def _ensure_folder(self, parent_id: str, name: str) -> str:
        cache_key = (parent_id, name)
        if cache_key in self._folder_cache:
            return self._folder_cache[cache_key]
        existing = self._find_child(parent_id, name, is_folder=True)
        if existing:
            fid = existing["id"]
            self._folder_cache[cache_key] = fid
            return fid
        r = self._drive_request(
            "POST",
            f"{DRIVE_API_BASE}/files",
            params={"fields": "id, name"},
            json={"name": name, "mimeType": FOLDER_MIME, "parents": [parent_id]},
        )
        r.raise_for_status()
        fid = r.json()["id"]
        self._folder_cache[cache_key] = fid
        return fid

    def _upload_multipart(self, parent_id: str, name: str, data: bytes, mime_type: Optional[str] = None) -> Dict[str, Any]:
        mime = mime_type or _guess_mime(name)
        meta = json.dumps({"name": name, "parents": [parent_id]})
        boundary = f"wb_boundary_{secrets.token_hex(12)}"
        body = (
            f"--{boundary}\r\n"
            "Content-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{meta}\r\n"
            f"--{boundary}\r\n"
            f"Content-Type: {mime}\r\n\r\n"
        ).encode("utf-8") + data + f"\r\n--{boundary}--\r\n".encode("utf-8")
        r = self._drive_request(
            "POST",
            f"{DRIVE_UPLOAD_BASE}/files",
            params={"uploadType": "multipart", "fields": "id, name, modifiedTime, size, md5Checksum"},
            headers={"Content-Type": f"multipart/related; boundary={boundary}"},
            content=body,
        )
        r.raise_for_status()
        return r.json()

    def _update_file_media(self, file_id: str, data: bytes, mime_type: str) -> Dict[str, Any]:
        r = self._drive_request(
            "PATCH",
            f"{DRIVE_UPLOAD_BASE}/files/{file_id}",
            params={"uploadType": "media", "fields": "id, name, modifiedTime, size, md5Checksum"},
            headers={"Content-Type": mime_type},
            content=data,
        )
        r.raise_for_status()
        return r.json()

    def _upsert_bytes(self, parent_id: str, name: str, data: bytes, mime_type: Optional[str] = None) -> Dict[str, Any]:
        mime = mime_type or _guess_mime(name)
        existing = self._find_child(parent_id, name, is_folder=False)
        if existing:
            return self._update_file_media(existing["id"], data, mime)
        return self._upload_multipart(parent_id, name, data, mime)

    def _download_bytes(self, file_id: str) -> bytes:
        r = self._drive_request("GET", f"{DRIVE_API_BASE}/files/{file_id}", params={"alt": "media"})
        r.raise_for_status()
        return r.content

    def _get_file_meta(self, file_id: str) -> Optional[Dict[str, Any]]:
        r = self._drive_request("GET", f"{DRIVE_API_BASE}/files/{file_id}", params={"fields": "id, name, modifiedTime, size, md5Checksum, trashed"})
        if r.status_code == 404:
            return None
        r.raise_for_status()
        d = r.json()
        return None if d.get("trashed") else d

    def _ensure_root_folders(self) -> Tuple[str, str]:
        if self._root_folder_id and self._sessions_folder_id:
            return self._root_folder_id, self._sessions_folder_id
        if not self._root_folder_id:
            existing = self._find_child("root", ROOT_FOLDER_NAME, is_folder=True)
            if existing:
                self._root_folder_id = existing["id"]
            else:
                r = self._drive_request(
                    "POST",
                    f"{DRIVE_API_BASE}/files",
                    params={"fields": "id, name"},
                    json={"name": ROOT_FOLDER_NAME, "mimeType": FOLDER_MIME},
                )
                r.raise_for_status()
                self._root_folder_id = r.json()["id"]
        self._sessions_folder_id = self._ensure_folder(self._root_folder_id, "sessions")
        return self._root_folder_id, self._sessions_folder_id

    def _ensure_session_subfolders(self, label: str) -> Dict[str, str]:
        lbl = safe_session_label(label)
        _, sessions_id = self._ensure_root_folders()
        sess_id = self._ensure_folder(sessions_id, lbl)
        return {
            "session": sess_id,
            "db": self._ensure_folder(sess_id, "db"),
            "photos": self._ensure_folder(sess_id, "photos"),
            "pdfs": self._ensure_folder(sess_id, "pdfs"),
            "diary": self._ensure_folder(sess_id, "diary"),
            "mdm_photos": self._ensure_folder(sess_id, "mdm_photos"),
            "logs": self._ensure_folder(sess_id, "logs"),
        }

    # ------------------------------------------------------------------
    # Per-school JWT secret & session metadata (stored strictly in Drive!)
    # ------------------------------------------------------------------
    def get_jwt_secret(self) -> str:
        with self._lock:
            if self._jwt_secret:
                return self._jwt_secret
            self._require_configured()
            if self.local_dev_mode:
                f = self._local_root() / ".jwt_secret"
                if f.exists():
                    secret = f.read_text(encoding="utf-8").strip()
                    if len(secret) < 32:
                        raise RuntimeError(f"Invalid or weak .jwt_secret for school '{self.school_code}'.")
                    self._jwt_secret = secret
                else:
                    self._jwt_secret = secrets.token_urlsafe(48)
                    f.write_text(self._jwt_secret, encoding="utf-8")
                return self._jwt_secret

            root_id, _ = self._ensure_root_folders()
            existing = self._find_child(root_id, ".jwt_secret", is_folder=False)
            if existing:
                secret = self._download_bytes(existing["id"]).decode("utf-8").strip()
                if len(secret) < 32:
                    raise RuntimeError(f"Invalid or weak Drive .jwt_secret for school '{self.school_code}'.")
                self._jwt_secret = secret
            else:
                self._jwt_secret = secrets.token_urlsafe(48)
                self._upload_multipart(root_id, ".jwt_secret", self._jwt_secret.encode("utf-8"), "text/plain")
            return self._jwt_secret

    def load_session_meta(self, force_refresh: bool = False) -> Dict[str, Any]:
        with self._lock:
            self._require_configured()
            now = time.time()
            if not force_refresh and self._session_meta_cache and (now - self._session_meta_ts < 30.0):
                return json.loads(json.dumps(self._session_meta_cache))

            if self.local_dev_mode:
                meta_file = self._local_root() / "active_session.json"
                if meta_file.exists():
                    data = json.loads(meta_file.read_text(encoding="utf-8"))
                    if not isinstance(data, dict) or not data.get("current_session"):
                        raise RuntimeError(f"Corrupt active_session.json for school '{self.school_code}'; refusing to overwrite.")
                    self._session_meta_cache = data
                    self._session_meta_ts = now
                    self._active_session = safe_session_label(data["current_session"])
                    return json.loads(json.dumps(data))
                default_lbl = safe_session_label(str(now_ist().year))
                meta = {
                    "current_session": default_lbl,
                    "sessions": [{"label": default_lbl, "status": "active", "created_at": today_ist_iso()}],
                }
                meta_file.write_text(json.dumps(meta, indent=2), encoding="utf-8")
                self._session_meta_cache = meta
                self._session_meta_ts = now
                self._active_session = default_lbl
                return json.loads(json.dumps(meta))

            root_id, _ = self._ensure_root_folders()
            existing = self._find_child(root_id, "active_session.json", is_folder=False)
            if existing is not None:
                data = json.loads(self._download_bytes(existing["id"]).decode("utf-8"))
                if not isinstance(data, dict) or not data.get("current_session"):
                    raise RuntimeError(f"Corrupt Drive active_session.json for school '{self.school_code}'; refusing to overwrite.")
                self._session_meta_cache = data
                self._session_meta_ts = now
                self._active_session = safe_session_label(data["current_session"])
                return json.loads(json.dumps(data))
            default_lbl = safe_session_label(str(now_ist().year))
            meta = {
                "current_session": default_lbl,
                "sessions": [{"label": default_lbl, "status": "active", "created_at": today_ist_iso()}],
            }
            self._upsert_bytes(root_id, "active_session.json", json.dumps(meta, indent=2).encode("utf-8"), "application/json")
            self._session_meta_cache = meta
            self._session_meta_ts = now
            self._active_session = default_lbl
            return json.loads(json.dumps(meta))

    def save_session_meta(self, meta: Dict[str, Any]) -> None:
        with self._db_lock, self._lock:
            self._require_configured()
            payload = json.dumps(meta, indent=2).encode("utf-8")
            if self.local_dev_mode:
                (self._local_root() / "active_session.json").write_bytes(payload)
            else:
                root_id, _ = self._ensure_root_folders()
                self._upsert_bytes(root_id, "active_session.json", payload, "application/json")
            self._session_meta_cache = json.loads(json.dumps(meta))
            self._session_meta_ts = time.time()
            if meta.get("current_session"):
                self._active_session = safe_session_label(meta["current_session"])

    def get_current_session(self) -> str:
        with self._lock:
            if not self._active_session:
                self.load_session_meta()
            return self._active_session

    def session_exists(self, label: str) -> bool:
        lbl = safe_session_label(label)
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                return (self._local_root() / "sessions" / lbl).exists()
            _, sessions_id = self._ensure_root_folders()
            return self._find_child(sessions_id, lbl, is_folder=True) is not None

    # ------------------------------------------------------------------
    # Active SQLite DB sync (ephemeral /tmp while working, ALWAYS persisted to Drive!)
    # ------------------------------------------------------------------
    def _local_db_file(self, label: str) -> Path:
        lbl = safe_session_label(label)
        d = self._local_root() / "sessions" / lbl / "db"
        d.mkdir(parents=True, exist_ok=True)
        return d / "school_data.db"

    def _checkpoint_sqlite(self, target: Path) -> bool:
        """Checkpoint WAL up to 3 times; return True if cleanly flushed (busy == 0)."""
        conn = sqlite3.connect(str(target), timeout=30.0)
        try:
            for attempt in range(3):
                row = conn.execute("PRAGMA wal_checkpoint(TRUNCATE);").fetchone()
                busy = int(row[0]) if row else 0
                if busy == 0:
                    return True
                if attempt < 2:
                    time.sleep(0.1 * (attempt + 1))
            return False
        finally:
            conn.close()

    def _snapshot_sqlite_bytes(self, target: Path) -> bytes:
        """Checkpoint WAL cleanly, or fall back to SQLite Online Backup API if busy."""
        conn = sqlite3.connect(str(target), timeout=30.0)
        try:
            busy = 1
            for attempt in range(3):
                row = conn.execute("PRAGMA wal_checkpoint(TRUNCATE);").fetchone()
                busy = int(row[0]) if row else 0
                if busy == 0:
                    break
                if attempt < 2:
                    time.sleep(0.1 * (attempt + 1))
            if busy == 0:
                return target.read_bytes()
            _log.warning("WAL checkpoint busy for school '%s'; falling back to SQLite backup snapshot.", self.school_code)
            fd, snap_name = tempfile.mkstemp(prefix="wb_snap_", suffix=".db", dir=str(self._tmp_root))
            os.close(fd)
            snap_path = Path(snap_name)
            try:
                dest_conn = sqlite3.connect(str(snap_path), timeout=30.0)
                try:
                    conn.backup(dest_conn)
                    dest_conn.commit()
                finally:
                    dest_conn.close()
                return snap_path.read_bytes()
            finally:
                try:
                    if snap_path.exists():
                        snap_path.unlink()
                except Exception:
                    pass
        finally:
            conn.close()

    def _atomic_write_synced_snapshot(self, raw: bytes) -> None:
        part_synced = self._tmp_db_dir / "school_data.db.synced.part"
        try:
            part_synced.write_bytes(raw)
            os.replace(str(part_synced), str(self._tmp_db_synced_path))
        finally:
            if part_synced.exists():
                try:
                    part_synced.unlink()
                except Exception:
                    pass

    def _unlink_wal_shm(self) -> bool:
        ok = True
        for ext in ("-wal", "-shm"):
            wp = Path(f"{self._tmp_db_path}{ext}")
            if wp.exists():
                try:
                    wp.unlink()
                except Exception:
                    ok = False
        return ok

    def ensure_local_db(self, label: Optional[str] = None, force_pull: bool = False) -> Path:
        with self._lock:
            self._require_configured()
            self.touch()
            lbl = safe_session_label(label or self.get_current_session())
            if self.local_dev_mode:
                return self._local_db_file(lbl)

            now = time.time()
            self._tmp_db_dir.mkdir(parents=True, exist_ok=True)
            need_pull = (
                force_pull
                or self._db_poisoned
                or (not self._tmp_db_path.exists())
                or (self._tmp_db_session != lbl)
            )

            if not need_pull and (now - self._tmp_db_last_check_ts > DB_META_CHECK_TTL_SEC) and not self._db_dirty:
                if self._tmp_db_file_id:
                    meta = self._get_file_meta(self._tmp_db_file_id)
                    self._tmp_db_last_check_ts = now
                    rem_md5 = str((meta or {}).get("md5Checksum", "") or "")
                    rem_mtime = str((meta or {}).get("modifiedTime", "") or "")
                    if (
                        meta is None
                        or (self._tmp_db_remote_md5 and rem_md5 and rem_md5 != self._tmp_db_remote_md5)
                        or (rem_mtime and rem_mtime != self._tmp_db_remote_mtime)
                    ):
                        need_pull = True
                else:
                    need_pull = True

            if need_pull:
                folders = self._ensure_session_subfolders(lbl)
                existing = self._find_child(folders["db"], "school_data.db", is_folder=False)
                if existing:
                    expected_size_raw = existing.get("size")
                    if expected_size_raw is not None and int(expected_size_raw) == 0:
                        raise RuntimeError(
                            f"Drive database 'school_data.db' is empty (0 bytes) for school '{self.school_code}' session '{lbl}'."
                        )
                    raw = self._download_bytes(existing["id"])
                    if len(raw) == 0:
                        raise RuntimeError(
                            f"Downloaded empty 'school_data.db' for school '{self.school_code}' session '{lbl}'."
                        )
                    if expected_size_raw is not None and len(raw) != int(expected_size_raw):
                        raise RuntimeError(
                            f"Downloaded 'school_data.db' size mismatch for school '{self.school_code}' session '{lbl}'."
                        )
                    if not raw.startswith(_SQLITE_HEADER):
                        raise RuntimeError(
                            f"Downloaded 'school_data.db' is not a valid SQLite file for school '{self.school_code}' session '{lbl}'."
                        )
                    part_db = self._tmp_db_dir / "school_data.db.part"
                    part_synced = self._tmp_db_dir / "school_data.db.synced.part"
                    try:
                        part_db.write_bytes(raw)
                        part_synced.write_bytes(raw)
                        os.replace(str(part_db), str(self._tmp_db_path))
                        os.replace(str(part_synced), str(self._tmp_db_synced_path))
                    finally:
                        for part_p in (part_db, part_synced):
                            if part_p.exists():
                                try:
                                    part_p.unlink()
                                except Exception:
                                    pass
                    self._unlink_wal_shm()
                    self._tmp_db_synced_session = lbl
                    self._tmp_db_file_id = existing["id"]
                    self._tmp_db_remote_mtime = str(existing.get("modifiedTime", "") or "")
                    self._tmp_db_remote_md5 = str(existing.get("md5Checksum", "") or hashlib.md5(raw).hexdigest())
                else:
                    self._unlink_wal_shm()
                    for p_del in (self._tmp_db_path, self._tmp_db_synced_path):
                        if p_del.exists():
                            p_del.unlink()
                    self._tmp_db_synced_session = ""
                    self._tmp_db_file_id = ""
                    self._tmp_db_remote_mtime = ""
                    self._tmp_db_remote_md5 = ""
                self._tmp_db_session = lbl
                self._tmp_db_last_check_ts = now
                self._db_dirty = False
                self._db_poisoned = False

            return self._tmp_db_path

    def checkpoint_and_sync_db(self, db_path: Optional[Path] = None, label: Optional[str] = None) -> None:
        with self._db_lock, self._lock:
            self._require_configured()
            self.touch()
            requested_lbl = safe_session_label(label) if label is not None else ""
            if db_path is not None:
                target = Path(db_path)
            elif self.local_dev_mode:
                target = self._local_db_file(requested_lbl or self.get_current_session())
            else:
                target = self._tmp_db_path

            if not target.exists():
                return

            if self.local_dev_mode:
                self._checkpoint_sqlite(target)
                self._db_dirty = False
                return

            try:
                is_active_tmp = target.resolve() == self._tmp_db_path.resolve()
            except Exception:
                is_active_tmp = target == self._tmp_db_path

            if is_active_tmp:
                if not self._tmp_db_session:
                    raise RuntimeError("Active temp DB session is unset; refusing to sync.")
                if requested_lbl and requested_lbl != self._tmp_db_session:
                    raise RuntimeError(
                        f"Session mismatch: temp DB belongs to '{self._tmp_db_session}', cannot sync to '{requested_lbl}'."
                    )
                if self._db_poisoned:
                    raise RuntimeError(
                        f"Local DB cache for school '{self.school_code}' is poisoned after a prior error; refusing to sync."
                    )
                lbl = self._tmp_db_session
            else:
                lbl = requested_lbl or self.get_current_session()

            raw = self._snapshot_sqlite_bytes(target)
            uploaded_md5 = hashlib.md5(raw).hexdigest()
            self._db_dirty = True
            folders: Optional[Dict[str, str]] = None
            is_conflict = False
            try:
                folders = self._ensure_session_subfolders(lbl)
                if is_active_tmp and self._tmp_db_file_id:
                    remote_meta = self._get_file_meta(self._tmp_db_file_id)
                    if remote_meta is None:
                        is_conflict = True
                        raise RuntimeError(
                            f"Drive DB file disappeared for school '{self.school_code}' session '{lbl}' (conflict)."
                        )
                    rem_md5 = str(remote_meta.get("md5Checksum", "") or "")
                    rem_mtime = str(remote_meta.get("modifiedTime", "") or "")
                    md5_conflict = bool(self._tmp_db_remote_md5 and rem_md5 and rem_md5 != self._tmp_db_remote_md5)
                    mtime_conflict = bool(self._tmp_db_remote_mtime and rem_mtime and rem_mtime != self._tmp_db_remote_mtime)
                    if md5_conflict or mtime_conflict:
                        is_conflict = True
                        raise RuntimeError(
                            f"Concurrent Drive modification detected for school '{self.school_code}' session '{lbl}'. Please retry."
                        )
                    meta = self._update_file_media(self._tmp_db_file_id, raw, "application/octet-stream")
                else:
                    existing = self._find_child(folders["db"], "school_data.db", is_folder=False)
                    if existing:
                        if is_active_tmp and not self._tmp_db_file_id:
                            is_conflict = True
                            raise RuntimeError(
                                f"Concurrent Drive DB creation detected for school '{self.school_code}' session '{lbl}'. Please retry."
                            )
                        meta = self._update_file_media(existing["id"], raw, "application/octet-stream")
                    else:
                        meta = self._upload_multipart(folders["db"], "school_data.db", raw, "application/octet-stream")
            except Exception as upload_exc:
                # For ambiguous network/timeout failures, verify whether Drive actually stored our exact bytes before rolling back.
                if is_active_tmp and (not is_conflict) and isinstance(upload_exc, (httpx.TimeoutException, httpx.TransportError)):
                    check_meta: Optional[Dict[str, Any]] = None
                    try:
                        if self._tmp_db_file_id:
                            check_meta = self._get_file_meta(self._tmp_db_file_id)
                        elif folders is not None:
                            check_meta = self._find_child(folders["db"], "school_data.db", is_folder=False)
                    except Exception:
                        check_meta = None
                    if check_meta and str(check_meta.get("md5Checksum", "") or "").lower() == uploaded_md5.lower():
                        self._tmp_db_file_id = str(check_meta["id"])
                        self._tmp_db_remote_mtime = str(check_meta.get("modifiedTime", "") or "")
                        self._tmp_db_remote_md5 = uploaded_md5
                        self._tmp_db_last_check_ts = time.time()
                        self._atomic_write_synced_snapshot(raw)
                        self._tmp_db_synced_session = lbl
                        self._db_dirty = False
                        self._db_poisoned = False
                        return

                # Roll back local /tmp DB to last successfully synced Drive snapshot so a failed write never lingers.
                rollback_ok = True
                if is_active_tmp:
                    if not self._unlink_wal_shm():
                        rollback_ok = False
                    if self._tmp_db_synced_path.exists() and self._tmp_db_synced_session == lbl:
                        part_rb = self._tmp_db_dir / "school_data.db.rollback.part"
                        try:
                            shutil.copy2(str(self._tmp_db_synced_path), str(part_rb))
                            os.replace(str(part_rb), str(self._tmp_db_path))
                        except Exception:
                            rollback_ok = False
                            if part_rb.exists():
                                try:
                                    part_rb.unlink()
                                except Exception:
                                    pass
                    elif self._tmp_db_path.exists():
                        try:
                            self._tmp_db_path.unlink()
                            self._tmp_db_session = ""
                        except Exception:
                            rollback_ok = False
                if rollback_ok:
                    self._db_dirty = False
                    self._db_poisoned = is_conflict
                else:
                    self._db_dirty = True
                    self._db_poisoned = True
                raise
            if is_active_tmp:
                self._tmp_db_file_id = str(meta["id"])
                self._tmp_db_remote_mtime = str(meta.get("modifiedTime", "") or "")
                self._tmp_db_remote_md5 = str(meta.get("md5Checksum", "") or uploaded_md5)
                self._tmp_db_last_check_ts = time.time()
                self._atomic_write_synced_snapshot(raw)
                self._tmp_db_synced_session = lbl
                self._db_poisoned = False
            self._db_dirty = False

    def rename_session_folder(self, old_label: str, new_label: str) -> None:
        old_l = safe_session_label(old_label)
        new_l = safe_session_label(new_label)
        if old_l == new_l:
            return
        with self._db_lock, self._lock:
            self._require_configured()
            if self.local_dev_mode:
                old_dir = self._local_root() / "sessions" / old_l
                new_dir = self._local_root() / "sessions" / new_l
                if old_dir.exists() and not new_dir.exists():
                    os.rename(str(old_dir), str(new_dir))
                return
            _, sessions_id = self._ensure_root_folders()
            old_folder = self._find_child(sessions_id, old_l, is_folder=True)
            if old_folder:
                r = self._drive_request(
                    "PATCH",
                    f"{DRIVE_API_BASE}/files/{old_folder['id']}",
                    params={"fields": "id, name"},
                    json={"name": new_l},
                )
                r.raise_for_status()
            self._folder_cache.pop((sessions_id, old_l), None)
            self._folder_cache[(sessions_id, new_l)] = old_folder["id"] if old_folder else self._ensure_folder(sessions_id, new_l)
            if self._tmp_db_session == old_l:
                self._tmp_db_session = new_l
            if self._tmp_db_synced_session == old_l:
                self._tmp_db_synced_session = new_l

    def download_archived_db_temp(self, label: str) -> Optional[Path]:
        lbl = safe_session_label(label)
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                src = self._local_root() / "sessions" / lbl / "db" / "school_data.db"
                if not src.exists():
                    return None
                fd, tmp_name = tempfile.mkstemp(prefix=f"wb_arch_{lbl}_", suffix=".db", dir=str(self._tmp_root))
                os.close(fd)
                shutil.copy2(str(src), tmp_name)
                return Path(tmp_name)

            _, sessions_id = self._ensure_root_folders()
            sess_f = self._find_child(sessions_id, lbl, is_folder=True)
            if not sess_f:
                return None
            db_f = self._find_child(sess_f["id"], "db", is_folder=True)
            if not db_f:
                return None
            db_file = self._find_child(db_f["id"], "school_data.db", is_folder=False)
            if not db_file:
                return None
            raw = self._download_bytes(db_file["id"])
            fd, tmp_name = tempfile.mkstemp(prefix=f"wb_arch_{lbl}_", suffix=".db", dir=str(self._tmp_root))
            os.close(fd)
            tmp_path = Path(tmp_name)
            try:
                tmp_path.write_bytes(raw)
                return tmp_path
            except Exception:
                self.remove_temp_file(tmp_path)
                raise

    def create_new_temp_db(self) -> Path:
        self._tmp_root.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix="wb_new_", suffix=".db", dir=str(self._tmp_root))
        os.close(fd)
        return Path(tmp_name)

    def upload_new_session_db(self, label: str, temp_db_path: Path) -> None:
        lbl = safe_session_label(label)
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                self._checkpoint_sqlite(temp_db_path)
                dest = self._local_db_file(lbl)
                shutil.copy2(str(temp_db_path), str(dest))
                return
            raw = self._snapshot_sqlite_bytes(temp_db_path)
            folders = self._ensure_session_subfolders(lbl)
            self._upsert_bytes(folders["db"], "school_data.db", raw, "application/octet-stream")

    def switch_active_session(self, new_label: str) -> None:
        lbl = safe_session_label(new_label)
        with self._db_lock, self._lock:
            self._active_session = lbl
            self._tmp_db_session = ""
            self._tmp_db_synced_session = ""
            self._tmp_db_file_id = ""
            self._tmp_db_remote_mtime = ""
            self._tmp_db_remote_md5 = ""
            self._tmp_db_last_check_ts = 0.0
            self._db_dirty = False
            self._db_poisoned = False
            for ext in ("", "-wal", "-shm", ".synced"):
                p = Path(f"{self._tmp_db_path}{ext}")
                if p.exists():
                    try:
                        p.unlink()
                    except Exception:
                        pass

    # ------------------------------------------------------------------
    # Photos & PDFs (100% stored in this school's Google Drive)
    # ------------------------------------------------------------------
    def upload_photo(self, filename: str, data: bytes, label: Optional[str] = None) -> str:
        safe_name = _validate_filename(filename)
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                d = self._local_root() / "sessions" / lbl / "photos"
                d.mkdir(parents=True, exist_ok=True)
                (d / safe_name).write_bytes(data)
                return safe_name
            folders = self._ensure_session_subfolders(lbl)
            self._upsert_bytes(folders["photos"], safe_name, data, _guess_mime(safe_name))
            return safe_name

    def list_photos(self, label: Optional[str] = None) -> set:
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                d = self._local_root() / "sessions" / lbl / "photos"
                return {p.name for p in d.iterdir() if p.is_file()} if d.exists() else set()
            folders = self._ensure_session_subfolders(lbl)
            return {f["name"] for f in self._list_children(folders["photos"], is_folder=False)}

    def download_photo_bytes(self, filename: str, label: Optional[str] = None) -> Optional[bytes]:
        try:
            safe_name = _validate_filename(filename)
        except ValueError:
            return None
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                p = self._local_root() / "sessions" / lbl / "photos" / safe_name
                return p.read_bytes() if p.exists() else None
            folders = self._ensure_session_subfolders(lbl)
            f = self._find_child(folders["photos"], safe_name, is_folder=False)
            if not f:
                return None
            return self._download_bytes(f["id"])

    def copy_photo_to_session(self, filename: str, old_label: str, new_label: str) -> str:
        try:
            safe_name = _validate_filename(filename)
        except ValueError:
            return ""
        old_l = safe_session_label(old_label)
        new_l = safe_session_label(new_label)
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                src = self._local_root() / "sessions" / old_l / "photos" / safe_name
                if not src.exists():
                    return ""
                dest_dir = self._local_root() / "sessions" / new_l / "photos"
                dest_dir.mkdir(parents=True, exist_ok=True)
                shutil.copy2(str(src), str(dest_dir / safe_name))
                return safe_name
            old_folders = self._ensure_session_subfolders(old_l)
            f = self._find_child(old_folders["photos"], safe_name, is_folder=False)
            if not f:
                return ""
            new_folders = self._ensure_session_subfolders(new_l)
            r = self._drive_request(
                "POST",
                f"{DRIVE_API_BASE}/files/{f['id']}/copy",
                params={"fields": "id, name"},
                json={"name": safe_name, "parents": [new_folders["photos"]]},
            )
            r.raise_for_status()
            return safe_name

    def upload_pdf(self, filename: str, data: bytes, label: Optional[str] = None) -> str:
        safe_name = _validate_filename(filename)
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                d = self._local_root() / "sessions" / lbl / "pdfs"
                d.mkdir(parents=True, exist_ok=True)
                (d / safe_name).write_bytes(data)
                return safe_name
            folders = self._ensure_session_subfolders(lbl)
            self._upsert_bytes(folders["pdfs"], safe_name, data, "application/pdf")
            return safe_name

    def list_pdfs(self, label: Optional[str] = None) -> List[Dict[str, Any]]:
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                d = self._local_root() / "sessions" / lbl / "pdfs"
                if not d.exists():
                    return []
                items = sorted(d.glob("*.pdf"), key=lambda p: p.stat().st_mtime, reverse=True)
                return [
                    {
                        "filename": p.name,
                        "size_kb": round(p.stat().st_size / 1024, 1),
                        "modified": datetime.datetime.fromtimestamp(p.stat().st_mtime, tz=now_ist().tzinfo).strftime("%Y-%m-%d %H:%M"),
                    }
                    for p in items
                ]
            _, sessions_id = self._ensure_root_folders()
            sess_f = self._find_child(sessions_id, lbl, is_folder=True)
            if not sess_f:
                return []
            pdf_f = self._find_child(sess_f["id"], "pdfs", is_folder=True)
            if not pdf_f:
                return []
            files = [f for f in self._list_children(pdf_f["id"], is_folder=False) if f["name"].lower().endswith(".pdf")]
            files.sort(key=lambda x: x.get("modifiedTime", ""), reverse=True)
            out = []
            for f in files:
                raw_mod = str(f.get("modifiedTime", ""))
                try:
                    mod_dt = datetime.datetime.fromisoformat(raw_mod.replace("Z", "+00:00")).astimezone(now_ist().tzinfo)
                    mod = mod_dt.strftime("%Y-%m-%d %H:%M")
                except Exception:
                    mod = raw_mod[:16].replace("T", " ")
                size_kb = round(int(f.get("size", 0) or 0) / 1024, 1)
                out.append({"filename": f["name"], "size_kb": size_kb, "modified": mod})
            return out

    def download_pdf_bytes(self, filename: str, label: Optional[str] = None) -> Optional[bytes]:
        try:
            safe_name = _validate_filename(filename)
        except ValueError:
            return None
        if not safe_name.lower().endswith(".pdf"):
            return None
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                p = self._local_root() / "sessions" / lbl / "pdfs" / safe_name
                return p.read_bytes() if p.exists() else None
            _, sessions_id = self._ensure_root_folders()
            sess_f = self._find_child(sessions_id, lbl, is_folder=True)
            if not sess_f:
                return None
            pdf_f = self._find_child(sess_f["id"], "pdfs", is_folder=True)
            if not pdf_f:
                return None
            f = self._find_child(pdf_f["id"], safe_name, is_folder=False)
            if not f:
                return None
            return self._download_bytes(f["id"])

    def upload_session_file(self, subfolder: str, filename: str, data: bytes, mime_type: Optional[str] = None, label: Optional[str] = None) -> str:
        """Store an arbitrary safe file (diary attachment / compressed MDM WebP) strictly in Google Drive."""
        if subfolder not in ("diary", "mdm_photos", "photos", "pdfs"):
            raise ValueError("Invalid session subfolder.")
        safe_name = _validate_filename(filename)
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                d = self._local_root() / "sessions" / lbl / subfolder
                d.mkdir(parents=True, exist_ok=True)
                (d / safe_name).write_bytes(data)
                return safe_name
            folders = self._ensure_session_subfolders(lbl)
            self._upsert_bytes(folders[subfolder], safe_name, data, mime_type or _guess_mime(safe_name))
            return safe_name

    def download_session_file_bytes(self, subfolder: str, filename: str, label: Optional[str] = None) -> Optional[bytes]:
        if subfolder not in ("diary", "mdm_photos", "photos", "pdfs"):
            return None
        try:
            safe_name = _validate_filename(filename)
        except ValueError:
            return None
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                p = self._local_root() / "sessions" / lbl / subfolder / safe_name
                return p.read_bytes() if p.exists() else None
            _, sessions_id = self._ensure_root_folders()
            sess_f = self._find_child(sessions_id, lbl, is_folder=True)
            if not sess_f:
                return None
            sub_f = self._find_child(sess_f["id"], subfolder, is_folder=True)
            if not sub_f:
                return None
            f = self._find_child(sub_f["id"], safe_name, is_folder=False)
            if not f:
                return None
            return self._download_bytes(f["id"])

    def delete_session_file(self, subfolder: str, filename: str, label: Optional[str] = None) -> bool:
        """Delete a file from Google Drive; returns True only when deleted or already absent (404)."""
        if subfolder not in ("diary", "mdm_photos", "photos", "pdfs"):
            return False
        try:
            safe_name = _validate_filename(filename)
        except ValueError:
            return False
        lbl = safe_session_label(label or self.get_current_session())
        with self._lock:
            self._require_configured()
            if self.local_dev_mode:
                p = self._local_root() / "sessions" / lbl / subfolder / safe_name
                if not p.exists():
                    return True
                try:
                    p.unlink()
                    return True
                except Exception:
                    return False
            try:
                _, sessions_id = self._ensure_root_folders()
                sess_f = self._find_child(sessions_id, lbl, is_folder=True)
                if not sess_f:
                    return True
                sub_f = self._find_child(sess_f["id"], subfolder, is_folder=True)
                if not sub_f:
                    return True
                f = self._find_child(sub_f["id"], safe_name, is_folder=False)
                if not f:
                    return True
                resp = self._drive_request("DELETE", f"{DRIVE_API_BASE}/files/{f['id']}")
                return resp.status_code in (200, 204, 404)
            except Exception:
                return False

    def remove_temp_file(self, path: Optional[Path]) -> None:
        if not path:
            return
        try:
            p = Path(path).resolve()
            root = self._tmp_root.resolve()
            if p.is_relative_to(root) and p != root and p.exists():
                p.unlink()
        except Exception:
            pass


# ==============================================================================
# MULTI-SCHOOL STORE POOL (LRU capped, idle-purged, zero cross-tenant bleed!)
# ==============================================================================
class TenantStoreManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._stores: Dict[str, DriveStore] = {}
        self._stop_event = threading.Event()
        atexit.register(self.wipe_all)
        self._purger = threading.Thread(target=self._idle_purge_loop, daemon=True, name="wb-tenant-purger")
        self._purger.start()

    def _idle_purge_loop(self) -> None:
        while not self._stop_event.wait(10.0):
            try:
                self.purge_idle_all()
            except Exception:
                pass

    def _build_store(self, sc: str) -> DriveStore:
        pub = tenant_registry.get_school_public(sc)
        if not pub or not pub["is_active"]:
            raise StorageNotConfiguredError(f"School '{sc}' not found or disabled.")
        dev_dir = os.getenv("LOCAL_DEV_STORAGE_DIR", "").strip() or LOCAL_DEV_STORAGE_DIR
        if tenant_registry.turso_configured:
            refresh_tok = tenant_registry.get_school_refresh_token(sc)
            if not refresh_tok:
                raise StorageNotConfiguredError(f"Google Drive token missing for school '{sc}'.")
            return DriveStore(sc, refresh_token=refresh_tok, linked_email=pub["drive_email"])
        if tenant_registry.local_dev_mode and dev_dir:
            return DriveStore(sc, refresh_token="", linked_email=pub["drive_email"], local_dev_root=Path(dev_dir))
        raise StorageNotConfiguredError(f"Multi-school storage is not configured for '{sc}'.")

    def purge_idle_all(self) -> int:
        purged = 0
        with self._lock:
            items = list(self._stores.items())
        for _, store in items:
            if store.purge_temp_db_if_idle():
                purged += 1
        # Evict oldest idle stores beyond MAX_CACHED_TENANTS; wipe temp dirs outside manager lock!
        to_wipe: List[DriveStore] = []
        with self._lock:
            overflow = len(self._stores) - MAX_CACHED_TENANTS
            if overflow > 0:
                candidates = sorted((s._last_activity_ts, k, s) for k, s in self._stores.items())
                for _, k, s in candidates:
                    if len(to_wipe) >= overflow:
                        break
                    if not s._db_lock.acquire(blocking=False):
                        continue
                    try:
                        with s._lock:
                            if s._active_ops > 0 or s._db_dirty:
                                continue
                        popped = self._stores.pop(k, None)
                        if popped is not None:
                            to_wipe.append(popped)
                    finally:
                        s._db_lock.release()
        for s in to_wipe:
            s.wipe_temp_dir()
        return purged

    @contextlib.contextmanager
    def acquire_store(self, school_code: str):
        sc = normalize_school_code(school_code)
        if not sc:
            raise StorageNotConfiguredError("School code is required.")
        store: Optional[DriveStore] = None
        discard: Optional[DriveStore] = None
        with self._lock:
            existing = self._stores.get(sc)
            if existing is not None:
                existing.enter_op()
                store = existing
        if store is None:
            candidate = self._build_store(sc)
            with self._lock:
                existing = self._stores.get(sc)
                if existing is not None:
                    existing.enter_op()
                    store = existing
                    discard = candidate
                else:
                    candidate.enter_op()
                    self._stores[sc] = candidate
                    store = candidate
            if discard is not None:
                discard.wipe_temp_dir()
        try:
            yield store
        finally:
            store.exit_op()

    def get_store(self, school_code: str) -> DriveStore:
        sc = normalize_school_code(school_code)
        if not sc:
            raise StorageNotConfiguredError("School code is required.")
        with self._lock:
            if sc in self._stores:
                s = self._stores[sc]
                s.touch()
                return s
        candidate = self._build_store(sc)
        discard: Optional[DriveStore] = None
        with self._lock:
            if sc in self._stores:
                s = self._stores[sc]
                s.touch()
                discard = candidate
            else:
                candidate.touch()
                self._stores[sc] = candidate
                s = candidate
        if discard is not None:
            discard.wipe_temp_dir()
        return s

    def upsert_store(self, school_code: str, refresh_token: str, linked_email: str = "") -> DriveStore:
        sc = normalize_school_code(school_code)
        existing: Optional[DriveStore] = None
        with self._lock:
            if sc in self._stores:
                existing = self._stores[sc]
                existing.enter_op()
            else:
                dev_dir = os.getenv("LOCAL_DEV_STORAGE_DIR", "").strip() or LOCAL_DEV_STORAGE_DIR
                local_root = Path(dev_dir) if (dev_dir and tenant_registry.local_dev_mode and not refresh_token) else None
                store = DriveStore(sc, refresh_token=refresh_token, linked_email=linked_email, local_dev_root=local_root)
                self._stores[sc] = store
                return store
        try:
            existing.update_credentials(refresh_token, linked_email)
        finally:
            existing.exit_op()
        return existing

    def wipe_all(self) -> None:
        self._stop_event.set()
        with self._lock:
            stores = list(self._stores.values())
            self._stores.clear()
        for s in stores:
            s.wipe_temp_dir()
        tenant_registry.close()


store_manager = TenantStoreManager()


def get_active_store() -> DriveStore:
    store = _ACTIVE_TENANT_STORE.get()
    if store is None:
        raise StorageNotConfiguredError("No school tenant bound to this request. Please provide your School Code.")
    return store


@contextlib.contextmanager
def bind_tenant_store(store: DriveStore):
    tok = _ACTIVE_TENANT_STORE.set(store)
    store.enter_op()
    try:
        yield store
    finally:
        store.exit_op()
        try:
            _ACTIVE_TENANT_STORE.reset(tok)
        except ValueError:
            _ACTIVE_TENANT_STORE.set(None)


@contextlib.contextmanager
def bind_school_code(school_code: str):
    with store_manager.acquire_store(school_code) as store:
        tok = _ACTIVE_TENANT_STORE.set(store)
        try:
            yield store
        finally:
            try:
                _ACTIVE_TENANT_STORE.reset(tok)
            except ValueError:
                _ACTIVE_TENANT_STORE.set(None)
