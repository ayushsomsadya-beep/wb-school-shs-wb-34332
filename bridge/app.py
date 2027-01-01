"""
WB School AI — Multi-School Auto-Awake Render Server (Zero Persistent Render Storage!)
- Only these small Python scripts live on Render.
- Multi-school directory: Turso Free (HTTPS) storing ONLY AES-256-GCM encrypted Drive keys.
- School data (SQLite DB, photos, PDFs, archives, .jwt_secret): 100% in EACH school's own Google Drive.
- Zero RENDER_API_KEY! Teachers sign in with School Code + Username + Password.
"""

import asyncio
import base64
import collections
import datetime
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlencode

import bcrypt
import httpx
import jwt
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse

from tenant_registry import (
    RegistryNotConfiguredError,
    _decrypt_token,
    _derive_aes_key,
    _encrypt_token,
    is_valid_school_code,
    normalize_school_code,
    now_ist,
    now_ist_str,
    tenant_registry,
)
from drive_store import (
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI,
    StorageNotConfiguredError,
    bind_school_code,
    bind_tenant_store,
    get_active_store,
    oauth_app_configured,
    safe_session_label,
    store_manager,
    today_ist_iso,
)
from school_db import (
    DEFAULT_SCHOOL_NAME,
    ensure_db_ready,
    get_conn,
    get_current_session,
    get_readonly_conn,
    init_db,
    log_audit,
)
from school_tools import (
    _canonical_subject,
    _find_class_row,
    _safe_filename,
    add_teacher_profile,
    allot_invigilators,
    create_exam_schedule,
    export_invigilation_roster_pdf,
    export_notice_pdf,
    export_report_card_pdf,
    export_routine_pdf,
    generate_master_routine,
    generate_merit_list,
    get_attendance_report,
    get_monthly_mdm_summary,
    get_routine,
    get_syllabus_summary,
    list_students,
    list_teachers,
    log_mid_day_meal,
    mark_teacher_absent_and_find_proxies,
    record_marks,
    record_student_attendance,
    update_syllabus_progress,
)
from agent import AI_PROVIDER, MODEL_NAME, execute_tool, get_ai_client, run_agent
import agent as agent_mod

_safe_session_label = safe_session_label

# ==============================================================================
# CONFIGURATION (Set in Render Environment Variables — NEVER commit secrets!)
# ==============================================================================
ALLOWED_ORIGINS_RAW = os.getenv(
    "ALLOWED_ORIGINS",
    "https://ayushsomsadya-beep.github.io,http://localhost:5500,http://127.0.0.1:5500",
)
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in ALLOWED_ORIGINS_RAW.split(",") if o.strip()]
DEFAULT_FRONTEND_ORIGIN = ALLOWED_ORIGINS[0] if ALLOWED_ORIGINS else "https://ayushsomsadya-beep.github.io"
GOOGLE_OAUTH_SCOPE = "https://www.googleapis.com/auth/drive.file openid email"

# Rate limiter & per-school rollover locks
_rate_buckets: Dict[str, collections.deque] = collections.defaultdict(collections.deque)
_rollover_locks_guard = threading.Lock()
_rollover_locks: Dict[str, threading.Lock] = {}


def _school_rollover_lock(school_code: str) -> threading.Lock:
    sc = normalize_school_code(school_code)
    with _rollover_locks_guard:
        if sc not in _rollover_locks:
            _rollover_locks[sc] = threading.Lock()
        return _rollover_locks[sc]


def _get_state_signing_secret() -> str:
    raw = (
        os.getenv("STATE_SIGNING_SECRET", "").strip()
        or os.getenv("TENANT_MASTER_KEY", "").strip()
    )
    if len(raw) >= 16:
        return raw
    if tenant_registry.local_dev_mode:
        return "local-dev-state-signing-key-0123456789"
    raise HTTPException(status_code=503, detail="TENANT_MASTER_KEY (min 16 chars) is not configured on Render.")


def _check_rate_limit(key: str, max_hits: int, window_sec: int) -> None:
    now = time.time()
    if len(_rate_buckets) > 500:
        stale_keys = [k for k, dq in _rate_buckets.items() if not dq or now - dq[-1] > 300]
        for k in stale_keys:
            _rate_buckets.pop(k, None)
    q = _rate_buckets[key]
    while q and now - q[0] > window_sec:
        q.popleft()
    if len(q) >= max_hits:
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a moment and try again.")
    q.append(now)


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    if fwd:
        # Use rightmost reverse-proxy hop (Render appends the real client IP) so spoofed leftmost headers can't dodge rate limits.
        return fwd.split(",")[-1].strip() or "unknown"
    return request.client.host if request.client else "unknown"


def _effective_status() -> Dict[str, Any]:
    ai_ok = get_ai_client() is not None
    reg_ok = tenant_registry.is_configured
    oa_ok = oauth_app_configured()
    ready = reg_ok and (oa_ok or tenant_registry.local_dev_mode)
    if ready:
        stage = "Server ready — sign in with School Code, Username & Password (or register a new school)."
    elif not reg_ok:
        stage = "Setup needed on Render: set TURSO_DATABASE_URL, TURSO_AUTH_TOKEN & TENANT_MASTER_KEY."
    else:
        stage = "Setup needed on Render: set GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET."
    return {
        "status": "ready",
        "stage": stage,
        "progress_pct": 100,
        "eta_seconds": 0,
        "model_name": f"{AI_PROVIDER}:{MODEL_NAME}" if ai_ok else "no-ai-key",
        "drive_connected": ready,
        "drive": {
            "mode": tenant_registry.mode,
            "registry_configured": reg_ok,
            "oauth_app_configured": oa_ok,
            "multi_school": True,
        },
        "colab_reachable": True,
        "server_mode": "render_multi_school_turso_drive",
        "server_configured": ready,
    }


def _sign_oauth_state(payload: Dict[str, Any]) -> str:
    secret = _get_state_signing_secret()
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(secret.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def _verify_oauth_state(state: str) -> Optional[Dict[str, Any]]:
    if not state or "." not in state:
        return None
    secret = _get_state_signing_secret()
    b64, sig = state.rsplit(".", 1)
    expected = hmac.new(secret.encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        padded = b64 + "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return data
    except Exception:
        return None


def _resolve_redirect_uri(request: Request) -> str:
    if GOOGLE_REDIRECT_URI:
        return GOOGLE_REDIRECT_URI
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    return f"{proto}://{host}/api/drive/oauth/callback"


def _allowed_frontend_origin(candidate: str) -> str:
    cand = str(candidate or "").strip().rstrip("/")
    if cand in ALLOWED_ORIGINS:
        return cand
    return DEFAULT_FRONTEND_ORIGIN


def _redirect_with_drive_result(origin: str, path_prefix: str, params: Dict[str, str], fragment_params: Optional[Dict[str, str]] = None) -> RedirectResponse:
    base = _allowed_frontend_origin(origin)
    prefix = path_prefix if path_prefix.startswith("/") else "/"
    sep = "&" if "?" in prefix else "?"
    frag = f"#{urlencode(fragment_params)}" if fragment_params else ""
    return RedirectResponse(url=f"{base}{prefix}{sep}{urlencode(params)}{frag}", status_code=302)


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield
    store_manager.wipe_all()


app = FastAPI(
    title="The Learners Group (Multi-School SaaS)",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-AI-Engine", "Cache-Control", "Pragma"],
)


def _attach_cors_and_security(resp: JSONResponse, request: Request) -> JSONResponse:
    origin = request.headers.get("origin", "").strip().rstrip("/")
    if origin in ALLOWED_ORIGINS:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Vary"] = "Origin"
    resp.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive, nosnippet, noimageindex"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    resp.headers["Pragma"] = "no-cache"
    resp.headers["Expires"] = "0"
    return resp


@app.exception_handler(StorageNotConfiguredError)
async def storage_unconfigured_handler(request: Request, exc: StorageNotConfiguredError):
    return _attach_cors_and_security(JSONResponse(status_code=503, content={"status": "drive_required", "error": str(exc)}), request)


@app.exception_handler(RegistryNotConfiguredError)
async def registry_unconfigured_handler(request: Request, exc: RegistryNotConfiguredError):
    return _attach_cors_and_security(JSONResponse(status_code=503, content={"status": "registry_required", "error": str(exc)}), request)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    import traceback
    print(f"Unhandled error on {request.method} {request.url.path}:\n{traceback.format_exc()}", flush=True)
    return _attach_cors_and_security(JSONResponse(status_code=500, content={"status": "error", "error": "Internal server error."}), request)


@app.middleware("http")
async def security_and_lifecycle_middleware(request: Request, call_next):
    ip = _client_ip(request)
    path = request.url.path
    try:
        if path.startswith("/api/auth/login") or path.startswith("/api/student/auth/login"):
            _check_rate_limit(f"login:{ip}", max_hits=10, window_sec=60)
        elif path.startswith("/api/setup/") or path.startswith("/api/drive/oauth/") or path.startswith("/api/schools/"):
            _check_rate_limit(f"setup:{ip}", max_hits=20, window_sec=60)
        elif path.startswith("/api/"):
            _check_rate_limit(f"api:{ip}", max_hits=150, window_sec=60)
    except HTTPException as rl_exc:
        return _attach_cors_and_security(JSONResponse(status_code=rl_exc.status_code, content={"status": "error", "detail": rl_exc.detail}), request)

    try:
        response = await call_next(request)
    except Exception:
        import traceback
        print(f"Unhandled middleware error on {request.method} {path}:\n{traceback.format_exc()}", flush=True)
        return _attach_cors_and_security(JSONResponse(status_code=500, content={"status": "error", "error": "Internal server error."}), request)
    response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive, nosnippet, noimageindex"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


# ==============================================================================
# PUBLIC STATUS, ROBOTS & MULTI-SCHOOL REGISTRY CHECK
# ==============================================================================
@app.get("/robots.txt", response_class=PlainTextResponse)
async def robots_txt():
    return (
        "User-agent: *\nDisallow: /\n\n"
        "User-agent: Googlebot\nDisallow: /\n\n"
        "User-agent: Bingbot\nDisallow: /\n\n"
        "User-agent: GPTBot\nDisallow: /\n\n"
        "User-agent: CCBot\nDisallow: /\n"
    )


@app.api_route("/", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def index():
    st = _effective_status()
    dot_color = "#D4E07D" if st["drive_connected"] else "#DD7339"
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>The Learners Group</title>
  <style>
    body {{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
            background:#1E2A27; color:#E0E0D6; font-family:-apple-system,BlinkMacSystemFont,sans-serif; }}
    .card {{ background:#2C382F; border:1px solid #545F5C; border-radius:20px; padding:32px; max-width:460px; width:90%; }}
    .pill {{ display:inline-flex; align-items:center; gap:8px; padding:6px 14px; border-radius:9999px;
             background:#1E2A27; border:1px solid #545F5C; font-size:12px; font-weight:600; text-transform:uppercase; }}
    .dot {{ width:9px; height:9px; border-radius:50%; background:{dot_color}; }}
    h1 {{ font-size:22px; margin:16px 0 6px; color:#EEEBE4; }}
    p {{ font-size:14px; color:rgba(224,224,214,0.75); line-height:1.5; margin:0; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="pill"><span class="dot"></span>{st['status']} · Multi-School SaaS</div>
    <h1>The Learners Group</h1>
    <p>{html.escape(str(st['stage']))}</p>
  </div>
</body>
</html>"""


@app.get("/api/health")
async def health():
    return {"ok": True, "service": "wb-school-saas", "registry": tenant_registry.mode, "ts": int(time.time())}


@app.get("/api/bridge/status")
async def bridge_status():
    return _effective_status()


@app.get("/api/schools/check")
def api_check_school_code(code: str = ""):
    sc = normalize_school_code(code)
    if not is_valid_school_code(sc):
        return {"status": "ok", "valid": False, "school_code": sc, "exists": False, "error": "Use 3–24 characters (A–Z, 0–9, hyphen)."}
    if not tenant_registry.is_configured:
        raise HTTPException(status_code=503, detail="Multi-school registry is not configured on Render.")
    pub = tenant_registry.get_school_public(sc)
    if not pub:
        return {"status": "ok", "valid": True, "school_code": sc, "exists": False, "setup_completed": False}
    return {
        "status": "ok",
        "valid": True,
        "school_code": sc,
        "exists": True,
        "setup_completed": pub["setup_completed"],
        "school_name": pub["school_name"] if pub["setup_completed"] else "",
    }


# ==============================================================================
# IN-APP GOOGLE DRIVE OAUTH2 (Ticket-based Admin relink — NO JWT in URL!)
# ==============================================================================
@app.get("/api/drive/oauth/start")
async def api_drive_oauth_start(
    request: Request,
    school_code: str = "",
    ticket: str = "",
    origin: str = "",
    return_path: str = "/wb-school-shs-wb-34332/",
):
    if not oauth_app_configured():
        raise HTTPException(
            status_code=503,
            detail="Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Render Environment Variables.",
        )
    if not tenant_registry.is_configured:
        raise HTTPException(status_code=503, detail="Turso registry is not configured on Render.")

    safe_origin = _allowed_frontend_origin(origin)
    safe_path = return_path if return_path.startswith("/") and not return_path.startswith("//") and "://" not in return_path and "\\" not in return_path else "/"

    if ticket:
        consumed = await asyncio.to_thread(tenant_registry.consume_oauth_ticket, ticket)
        if not consumed:
            raise HTTPException(status_code=403, detail="Invalid or expired Drive relink ticket. Please retry from Sessions.")
        sc = consumed["school_code"]
        mode = "admin_relink"
        actor_uid = consumed["actor_user_id"]
    else:
        sc = normalize_school_code(school_code)
        if not is_valid_school_code(sc):
            raise HTTPException(status_code=400, detail="Valid School Code (3–24 chars: A–Z, 0–9, hyphen) is required.")
        existing = await asyncio.to_thread(tenant_registry.get_school_public, sc)
        if existing and existing["setup_completed"]:
            raise HTTPException(status_code=409, detail=f"School '{sc}' is already registered. Only its Admin can relink Drive.")
        mode = "register"
        actor_uid = None

    redirect_uri = _resolve_redirect_uri(request)
    state = _sign_oauth_state({
        "n": secrets.token_hex(12),
        "sc": sc,
        "mode": mode,
        "uid": actor_uid,
        "origin": safe_origin,
        "path": safe_path,
        "ruri": redirect_uri,
        "exp": int(time.time()) + 600,
    })
    auth_params = {
        "client_id": os.getenv("GOOGLE_CLIENT_ID", "").strip() or GOOGLE_CLIENT_ID,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": GOOGLE_OAUTH_SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true",
        "state": state,
    }
    return RedirectResponse(url=f"https://accounts.google.com/o/oauth2/v2/auth?{urlencode(auth_params)}", status_code=302)


@app.get("/api/drive/oauth/callback")
async def api_drive_oauth_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    st = _verify_oauth_state(state)
    if not st:
        return HTMLResponse("<h3>Invalid or expired Google sign-in link. Please return to the school app and try again.</h3>", status_code=400)

    sc = normalize_school_code(st.get("sc", ""))
    origin = str(st.get("origin", DEFAULT_FRONTEND_ORIGIN))
    ret_path = str(st.get("path", "/"))
    mode = str(st.get("mode", "register"))
    if error or not code or not is_valid_school_code(sc):
        return _redirect_with_drive_result(origin, ret_path, {"drive": "error", "msg": error or "cancelled", "school": sc})

    # Anti-hijack check before persisting token!
    if mode != "admin_relink":
        existing_pub = await asyncio.to_thread(tenant_registry.get_school_public, sc)
        if existing_pub and existing_pub["setup_completed"]:
            return _redirect_with_drive_result(origin, ret_path, {"drive": "error", "msg": "already_registered", "school": sc})

    redirect_uri = str(st.get("ruri") or _resolve_redirect_uri(request))
    cid = os.getenv("GOOGLE_CLIENT_ID", "").strip() or GOOGLE_CLIENT_ID
    csec = os.getenv("GOOGLE_CLIENT_SECRET", "").strip() or GOOGLE_CLIENT_SECRET
    async with httpx.AsyncClient(timeout=25.0) as client:
        tok_resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": cid,
                "client_secret": csec,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        if tok_resp.status_code != 200:
            return _redirect_with_drive_result(origin, ret_path, {"drive": "error", "msg": "token_exchange_failed", "school": sc})
        tok_data = tok_resp.json()
        refresh_token = str(tok_data.get("refresh_token", "")).strip()
        access_token = str(tok_data.get("access_token", "")).strip()
        if not refresh_token:
            return _redirect_with_drive_result(origin, ret_path, {"drive": "error", "msg": "no_refresh_token", "school": sc})

        email = ""
        try:
            ui = await client.get(
                "https://www.googleapis.com/oauth2/v2/userinfo",
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if ui.status_code == 200:
                email = str(ui.json().get("email", "")).strip()
        except Exception:
            pass
        if not email and tok_data.get("id_token"):
            # Fallback to OIDC id_token received directly from Google's /token endpoint over TLS
            try:
                id_claims = jwt.decode(str(tok_data["id_token"]), options={"verify_signature": False, "verify_exp": False})
                email = str(id_claims.get("email", "")).strip()
            except Exception:
                pass

    def _finish_drive_link():
        if mode == "admin_relink":
            tenant_registry.update_school_drive_token(sc, refresh_token, email)
            store_manager.upsert_store(sc, refresh_token, email)
            return "relinked"
        tenant_registry.register_school(sc, refresh_token, drive_email=email, setup_completed=False)
        store = store_manager.upsert_store(sc, refresh_token, email)
        with bind_tenant_store(store):
            with get_conn() as conn:
                s = conn.execute("SELECT setup_completed, school_name FROM school_settings WHERE id=1").fetchone()
                a = conn.execute("SELECT COUNT(*) FROM users WHERE is_super_admin=1 AND is_active=1").fetchone()[0]
            if s and s[0] and a > 0:
                tenant_registry.mark_setup_completed(sc, s[1] or "")
                return "existing"
        return "linked"

    try:
        outcome = await asyncio.to_thread(_finish_drive_link)
    except FileExistsError:
        return _redirect_with_drive_result(origin, ret_path, {"drive": "error", "msg": "already_registered", "school": sc})
    except PermissionError:
        return _redirect_with_drive_result(origin, ret_path, {"drive": "error", "msg": "code_reserved", "school": sc})

    params = {"drive": outcome, "school": sc}
    if email:
        params["email"] = email
    frag_params = None
    if outcome == "linked":
        frag_params = {
            "setup_token": _sign_oauth_state({
                "mode": "setup",
                "sc": sc,
                "email": email,
                "exp": int(time.time()) + 900,
            })
        }
    return _redirect_with_drive_result(origin, ret_path, params, fragment_params=frag_params)


TOKEN_EXP_HOURS = 12
ALLOWED_IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp"}
MAX_PHOTO_BYTES = 4 * 1024 * 1024

# Tools that MUTATE the database / generate official notices — strictly gated by explicit user approval (Q2)!
# Note: add_teacher_profile is intentionally excluded from AI tools (Q20 — mandatory account form only).
WRITE_TOOLS = {
    "generate_master_routine",
    "mark_teacher_absent_and_find_proxies",
    "create_exam_schedule",
    "allot_invigilators",
    "record_student_attendance",
    "record_marks",
    "log_mid_day_meal",
    "update_syllabus_progress",
    "export_notice_pdf",
    "export_routine_pdf",
    "export_invigilation_roster_pdf",
    "export_report_card_pdf",
}

def _validate_pw_bytes(pw: str, label: str = "Password", min_len: int = 8) -> None:
    if len(pw) < min_len:
        raise HTTPException(status_code=400, detail=f"{label} must be at least {min_len} characters.")
    if len(pw.encode("utf-8")) > 72:
        raise HTTPException(status_code=400, detail=f"{label} is too long (max 72 bytes UTF-8).")


def _is_valid_iso_date(raw: str) -> bool:
    s = str(raw or "").strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return False
    try:
        datetime.date.fromisoformat(s)
        return True
    except ValueError:
        return False


def _hash_password(pw: str) -> str:
    if len(pw.encode("utf-8")) > 72:
        raise HTTPException(status_code=400, detail="Password is too long (max 72 bytes UTF-8).")
    return bcrypt.hashpw(pw.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")

def _verify_password(pw: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode("utf-8"), hashed.encode("utf-8"))
    except Exception:
        return False

def _is_valid_image_bytes(data: bytes) -> bool:
    if len(data) < 12:
        return False
    return (
        data.startswith(b"\x89PNG\r\n\x1a\n")
        or data.startswith(b"\xff\xd8\xff")
        or (data.startswith(b"RIFF") and data[8:12] == b"WEBP")
    )

def _get_global_epoch() -> int:
    with get_conn() as conn:
        r = conn.execute("SELECT global_session_epoch FROM school_settings WHERE id=1").fetchone()
    return int(r[0]) if r else 1

def _issue_jwt(user_id: int, session_version: int, is_admin: bool, is_super_admin: bool, school_code: Optional[str] = None) -> str:
    store = get_active_store()
    sc = normalize_school_code(school_code or store.school_code)
    jti = secrets.token_hex(16)
    now = datetime.datetime.now(datetime.timezone.utc)
    payload = {
        "sub": str(user_id),
        "sc": sc,
        "jti": jti,
        "sv": int(session_version),
        "ge": _get_global_epoch(),
        "is_admin": bool(is_admin),
        "is_super_admin": bool(is_super_admin),
        "iat": int(now.timestamp()),
    }
    return jwt.encode(payload, store.get_jwt_secret(), algorithm="HS256")

def _is_safe_filename_param(raw: str) -> bool:
    s = str(raw or "")
    if not s or s in (".", "..") or "/" in s or "\\" in s or ".." in s or "\x00" in s:
        return False
    if any(ch in s for ch in ('"', ";", "\r", "\n")):
        return False
    return Path(s).name == s


async def _read_json_obj(request: Request) -> dict:
    """Safely parse a JSON request body and reject malformed or non-object payloads with 400."""
    try:
        data = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Request body must be valid JSON.")
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Request body must be a JSON object.")
    return data


def _client_meta(request: Request):
    ip = _client_ip(request)
    ua = request.headers.get("user-agent", "")[:140]
    return ip, ua

async def get_current_user(request: Request):
    """Verify JWT strictly against THAT school's own Drive .jwt_secret and bind tenant context."""
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")
    token = auth[7:].strip()
    try:
        unverified = jwt.decode(token, options={"verify_signature": False, "verify_exp": False})
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid session token.")
    sc = normalize_school_code(unverified.get("sc", ""))
    if not is_valid_school_code(sc):
        raise HTTPException(status_code=401, detail="Session token missing valid school code. Please sign in again.")

    try:
        store_cm = store_manager.acquire_store(sc)
        store = await asyncio.to_thread(store_cm.__enter__)
    except StorageNotConfiguredError as e:
        raise HTTPException(status_code=401, detail=str(e))
    except AttributeError:
        try:
            store = await asyncio.to_thread(store_manager.get_store, sc)
            store_cm = None
        except StorageNotConfiguredError as e:
            raise HTTPException(status_code=401, detail=str(e))

    def _verify_user():
        with bind_tenant_store(store):
            try:
                payload = jwt.decode(token, store.get_jwt_secret(), algorithms=["HS256"], options={"verify_exp": False})
            except jwt.ExpiredSignatureError:
                raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
            except jwt.InvalidTokenError:
                raise HTTPException(status_code=401, detail="Invalid session token.")
            if normalize_school_code(payload.get("sc", "")) != sc:
                raise HTTPException(status_code=401, detail="School code mismatch in session token.")
            if payload.get("role") == "student":
                raise HTTPException(status_code=401, detail="Student logins cannot access the staff workspace.")

            try:
                sub_id = int(payload["sub"])
            except (KeyError, TypeError, ValueError):
                raise HTTPException(status_code=401, detail="Invalid session token.")
            with get_conn() as conn:
                if conn.execute("SELECT 1 FROM revoked_tokens WHERE jti = ?", (payload.get("jti", ""),)).fetchone():
                    raise HTTPException(status_code=401, detail="Signed out.")
                srow = conn.execute("SELECT global_session_epoch FROM school_settings WHERE id=1").fetchone()
                if int(payload.get("ge", -1)) != int(srow[0] if srow else 1):
                    raise HTTPException(status_code=401, detail="Signed out globally by Admin.")
                row = conn.execute(
                    """SELECT u.id, u.username, u.full_name, u.is_admin, u.is_super_admin,
                              u.is_active, u.session_version, u.teacher_id,
                              p.name AS post_name, p.is_head_role, p.is_super_admin AS post_super,
                              COALESCE(p.is_inspector, 0) AS is_inspector
                       FROM users u JOIN posts p ON u.post_id = p.id
                       WHERE u.id = ?""",
                    (sub_id,),
                ).fetchone()
                if not row or not row["is_active"]:
                    raise HTTPException(status_code=401, detail="Account disabled or removed.")
                if int(payload.get("sv", -1)) != int(row["session_version"]):
                    raise HTTPException(status_code=401, detail="Signed in on another device. This session was closed.")

                subjects = []
                ct_class_ids = []
                if row["teacher_id"]:
                    tr = conn.execute("SELECT subjects FROM teachers WHERE id = ? AND is_active = 1", (row["teacher_id"],)).fetchone()
                    if tr:
                        subjects = json.loads(tr["subjects"] or "[]")
                    ct_rows = conn.execute("SELECT id FROM classes WHERE class_teacher_id = ? AND is_active = 1", (row["teacher_id"],)).fetchall()
                    ct_class_ids = [r["id"] for r in ct_rows]

            is_super = bool(row["is_super_admin"] or row["post_super"])
            is_head = bool(is_super or row["is_admin"] or row["is_head_role"])
            is_insp = bool(row["is_inspector"]) and not is_head
            return {
                "id": row["id"],
                "school_code": sc,
                "username": row["username"],
                "full_name": row["full_name"],
                "post_name": row["post_name"],
                "is_admin": is_head,
                "is_super_admin": is_super,
                "is_inspector": is_insp,
                "teacher_id": row["teacher_id"],
                "subjects": subjects,
                "ct_class_ids": ct_class_ids,
                "_jti": payload.get("jti", ""),
            }

    try:
        user_obj = await asyncio.to_thread(_verify_user)
    except Exception:
        if store_cm is not None:
            store_cm.__exit__(None, None, None)
        raise
    try:
        with bind_tenant_store(store):
            yield user_obj
    finally:
        if store_cm is not None:
            store_cm.__exit__(None, None, None)

def _student_aes_key() -> bytes:
    raw = os.getenv("TENANT_MASTER_KEY", "").strip()
    if len(raw) >= 16:
        return _derive_aes_key(raw)
    is_prod = os.getenv("RENDER", "").strip().lower() == "true" or os.getenv("WB_ENV", "").strip().lower() == "production"
    if tenant_registry.local_dev_mode and not is_prod:
        return _derive_aes_key("local-dev-only-test-key-0123456789")
    raise HTTPException(status_code=503, detail="TENANT_MASTER_KEY is not configured.")

DEFAULT_STUDENT_PASSWORD = "learner1234"

_ROMAN_CLASS_MAP = [
    ("XII", 12), ("XI", 11), ("VIII", 8), ("VII", 7), ("IX", 9),
    ("VI", 6), ("IV", 4), ("III", 3), ("II", 2), ("X", 10), ("V", 5), ("I", 1),
]

def _parse_class_number(class_name: str) -> Optional[int]:
    txt = str(class_name or "").strip().upper()
    m = re.search(r"(?<!\d)(1[0-2]|[1-9])(?!\d)", txt)
    if m:
        return int(m.group(1))
    # Match standalone Roman numerals (e.g., "CLASS IX", "XI-SCIENCE", "VIII")
    tokens = re.findall(r"[A-Z]+", txt)
    for tok in tokens:
        for rom, num in _ROMAN_CLASS_MAP:
            if tok == rom:
                return num
    return None

def _parse_stream_letter(class_name: str, section: str) -> str:
    combined = f"{class_name or ''} {section or ''}".upper()
    sec_u = str(section or "").strip().upper()
    # Science: SCI, SCIENCE, PURE SCI, PURESCI, BIO SCI, BIOSCI, MATH SCI, Sci-A, Sci1, or section "S"
    if (
        re.search(r"\b(SCI|SCIENCE|PURE\s*SCI(?:ENCE)?|BIO\s*SCI(?:ENCE)?|MATH\s*SCI(?:ENCE)?)\b", combined)
        or re.search(r"(?<![A-Z])(?:PURE|BIO|MATH)?SCI(?:ENCE)?(?![A-Z]{2,})", combined)
        or sec_u == "S"
    ):
        return "S"
    # Commerce: COM, COMM, COMMERCE, Com-A, CommA, Comm1, or section "C" (avoid matching COMP / COMPUTER / COMBO)
    if (
        re.search(r"\b(COM|COMM|COMMERCE)\b", combined)
        or re.search(r"(?<![A-Z])COMM(?:ERCE)?(?![A-Z]{2,})", combined)
        or re.search(r"(?<![A-Z])COM(?:[0-9]|[-_\s]|$)", combined)
        or sec_u == "C"
    ):
        return "C"
    # Arts / Humanities: ARTS, ART, HUM, HUMANITIES, Arts-A, ArtsA, Arts1, or section "A"
    if (
        re.search(r"\b(ARTS?|HUM|HUMANITIES)\b", combined)
        or re.search(r"(?<![A-Z])ARTS?(?![A-Z]{2,})", combined)
        or re.search(r"(?<![A-Z])HUM(?:ANITIES)?(?![A-Z]{2,})", combined)
        or sec_u == "A"
    ):
        return "A"
    return ""

def _session_two_digits() -> str:
    sess_lbl = ""
    try:
        sess_lbl = get_current_session()
    except Exception:
        pass
    m = re.match(r"^(20\d{2})", str(sess_lbl or "").strip())
    return m.group(1)[-2:] if m else str(now_ist().year)[-2:]

def _gen_student_uid_for_class(class_name: str, section: str, roll_no: int) -> str:
    """Q53 (1A, 2B):
    - Non-stream (1–10): <YY><CC><SECTION><RR>, e.g. 2609A03 (keeps full section for A1/A2 uniqueness!)
    - Stream (11 & 12):  <YY><11|12><A|C|S><RR>, e.g. 2811S03
    """
    yy = _session_two_digits()
    rr = f"{int(roll_no):02d}"
    sec_clean = re.sub(r"[^A-Z0-9]", "", str(section or "").upper())
    sec_tok = sec_clean if sec_clean else "A"
    cnum = _parse_class_number(class_name)
    if cnum is None:
        clean_cls = re.sub(r"[^A-Z0-9]", "", str(class_name or "").upper())[:2] or "00"
        return f"{yy}{clean_cls}{sec_tok}{rr}"
    cc = f"{cnum:02d}"
    if cnum in (11, 12):
        stream = _parse_stream_letter(class_name, section)
        if stream:
            return f"{yy}{cc}{stream}{rr}"
    return f"{yy}{cc}{sec_tok}{rr}"

def _gen_student_password() -> str:
    return DEFAULT_STUDENT_PASSWORD

def _next_student_uid(conn: sqlite3.Connection) -> str:
    sess_lbl = ""
    try:
        sess_lbl = get_current_session()
    except Exception:
        pass
    m = re.match(r"^(20\d{2})", str(sess_lbl or "").strip())
    yy = m.group(1)[-2:] if m else str(now_ist().year)[-2:]
    prefix = f"S{yy}-"
    rows = conn.execute("SELECT student_uid FROM students WHERE student_uid LIKE ?", (f"{prefix}%",)).fetchall()
    max_seq = 0
    for r in rows:
        try:
            seq = int(str(r[0]).split("-", 1)[1])
            if seq > max_seq:
                max_seq = seq
        except Exception:
            pass
    return f"{prefix}{max_seq + 1:04d}"

def require_non_inspector(user: dict = Depends(get_current_user)) -> dict:
    """Block read-only SI / DI inspectors from ALL mutations & private actions (Q37)."""
    if user.get("is_inspector"):
        raise HTTPException(status_code=403, detail="SI / DI accounts have read-only oversight access.")
    return user

def require_head_or_inspector(user: dict = Depends(get_current_user)) -> dict:
    """Admin, HM, TIC, SI, or DI (strictly for read-only reporting / archives)."""
    if not (user.get("is_admin") or user.get("is_inspector")):
        raise HTTPException(status_code=403, detail="Access restricted to Admin / HM / TIC / SI / DI.")
    return user

def require_head_role(user: dict = Depends(get_current_user)) -> dict:
    """Admin, HM, or TIC."""
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="Access restricted to Admin / HM / TIC.")
    return user

def require_super_admin(user: dict = Depends(get_current_user)) -> dict:
    """Admin ONLY (Q4/Q12/Q13)."""
    if not user.get("is_super_admin"):
        raise HTTPException(status_code=403, detail="Access restricted to Admin only.")
    return user

def _can_edit_module(user: dict, module: str, class_id: Optional[int] = None, subject: str = "") -> tuple:
    """Return (allowed: bool, is_override: bool, reason: str) enforcing Q1/Q5/Q6."""
    post_low = (user.get("post_name") or "").lower()
    if user.get("is_super_admin") or user.get("is_admin"):
        if module in ("attendance", "remarks", "promotion") and class_id is not None and class_id not in user.get("ct_class_ids", []):
            return True, True, "EMERGENCY_OVERRIDE"
        return True, False, "HEAD_ROLE"
    if module in ("attendance", "remarks", "promotion"):
        if class_id is not None and class_id in user.get("ct_class_ids", []):
            return True, False, "CLASS_TEACHER"
        return False, False, "Only this section's Class Teacher (CT) — or Admin/HM/TIC on emergency override — can modify this."
    if module in ("marks", "syllabus"):
        user_subs = {s.lower() for s in user.get("subjects", [])}
        if subject and _canonical_subject(subject).lower() in user_subs:
            return True, False, "SUBJECT_TEACHER"
        return False, False, f"You can only update {module} for subjects you teach ({', '.join(user.get('subjects', [])) or 'none'})."
    if module == "mdm" and ("mdm" in post_low or "mid-day" in post_low):
        return True, False, "MDM_POST"
    if module == "exams" and "exam" in post_low:
        return True, False, "EXAM_POST"
    return False, False, f"Permission denied for {module}."

def _school_dict() -> dict:
    with get_conn() as conn:
        r = conn.execute("SELECT * FROM school_settings WHERE id = 1").fetchone()
    return {
        "name": r["school_name"] if r else "",
        "address": r["address"] if r else "",
        "dise_code": r["dise_code"] if r else "",
        "academic_session": r["academic_session"] if r else get_current_session(),
        "setup_completed": bool(r["setup_completed"]) if r else False,
    }

def _safe_user_payload(u: dict) -> dict:
    return {k: v for k, v in u.items() if not k.startswith("_")}

def _compress_mdm_image(raw: bytes, orig_ext: str) -> tuple:
    """Server-side WebP compression (max 1024px, targets ~50-120 KB) so direct API uploads cannot bloat Drive."""
    try:
        import io
        from PIL import Image, ImageOps
        Image.MAX_IMAGE_PIXELS = 25_000_000
        with Image.open(io.BytesIO(raw)) as im:
            if im.size[0] * im.size[1] > 25_000_000:
                raise HTTPException(status_code=400, detail="Image resolution too large (max 25 megapixels).")
            im = ImageOps.exif_transpose(im)
            if im.mode != "RGB":
                im = im.convert("RGB")
            w, h = im.size
            if max(w, h) > 1024:
                im.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, format="WEBP", quality=72, method=4)
            comp = buf.getvalue()
            if len(comp) > 130 * 1024:
                if max(im.size) > 800:
                    im.thumbnail((800, 800), Image.Resampling.LANCZOS)
                buf2 = io.BytesIO()
                im.save(buf2, format="WEBP", quality=54, method=4)
                if len(buf2.getvalue()) < len(comp):
                    comp = buf2.getvalue()
            if comp and len(comp) < len(raw):
                return comp, ".webp", "image/webp"
    except Exception as exc:
        print(f"[MDM] Server-side compression skipped ({type(exc).__name__}): {exc}", flush=True)
    mime = {".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}[orig_ext]
    return raw, orig_ext, mime


def _record_pdf_metadata(tool_name: str, args: dict, res: dict, user: dict) -> None:
    """Persist PDF ownership in pdf_records for strict Q18 download RBAC."""
    if not isinstance(res, dict) or res.get("status") != "ok":
        return
    fname = res.get("filename") or res.get("substitution_slip_pdf")
    if not fname:
        return
    cat_map = {
        "export_report_card_pdf": "report_card",
        "export_invigilation_roster_pdf": "invigilation_roster",
        "export_routine_pdf": "routine",
        "export_notice_pdf": "notice",
        "mark_teacher_absent_and_find_proxies": "substitution_slip",
    }
    category = cat_map.get(tool_name, "other")
    class_id, student_id = None, None
    with get_conn() as conn:
        if category == "report_card" and args.get("student_id"):
            try:
                sid = int(args["student_id"])
                sr = conn.execute("SELECT id, class_id FROM students WHERE id=?", (sid,)).fetchone()
                if sr:
                    student_id, class_id = sr["id"], sr["class_id"]
            except Exception:
                pass
        title_val = ""
        if category == "notice":
            title_val = str(args.get("title") or "").strip()[:160]
        elif category == "routine":
            title_val = str(args.get("class_label") or args.get("title") or "").strip()[:160]
        try:
            conn.execute("ALTER TABLE pdf_records ADD COLUMN title TEXT DEFAULT ''")
        except Exception:
            pass
        conn.execute(
            """INSERT OR REPLACE INTO pdf_records (filename, category, class_id, student_id, created_by, created_at, title)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (Path(str(fname)).name, category, class_id, student_id, user.get("id"), now_ist_str(), title_val),
        )
        conn.commit()

def _can_download_pdf(user: dict, filename: str) -> bool:
    """Enforce strict Q18 PDF download privacy (+ Q37 SI/DI read-only notice/routine only)."""
    if user.get("is_admin"):
        return True
    safe_name = Path(filename).name
    if user.get("is_inspector"):
        with get_conn() as conn:
            rec = conn.execute("SELECT category FROM pdf_records WHERE filename=?", (safe_name,)).fetchone()
        if rec:
            return rec["category"] in ("routine", "notice")
        return safe_name.startswith(("routine_", "notice_"))
    post_low = (user.get("post_name") or "").lower()
    with get_conn() as conn:
        rec = conn.execute("SELECT category, class_id, student_id FROM pdf_records WHERE filename=?", (safe_name,)).fetchone()
    if rec:
        cat = rec["category"]
        if cat in ("routine", "notice"):
            return True
        if cat == "invigilation_roster":
            return "exam" in post_low
        if cat == "report_card":
            return rec["class_id"] is not None and rec["class_id"] in user.get("ct_class_ids", [])
        return False
    # Untracked/legacy files: fail closed except routine/notice prefixes
    if safe_name.startswith(("routine_", "notice_")):
        return True
    if safe_name.startswith("invigilation_roster_") and "exam" in post_low:
        return True
    return False

def _check_tool_permission(user: dict, tool_name: str, args: dict) -> tuple:
    """Centralized RBAC gate for direct tool calls, AI proposals, AND AI approval (Q1/Q2/Q5/Q13/Q18/Q19/Q20)."""
    post_low = (user.get("post_name") or "").lower()
    if tool_name == "add_teacher_profile":
        return False, False, "Teachers must be added via Posts & Teachers → Add Teacher (mandatory username & password)."
    if tool_name == "record_student_attendance":
        cname = str(args.get("class_name", "")).strip()
        sec = str(args.get("section", "") or "").strip()
        with get_conn() as conn:
            crow = _find_class_row(conn, cname, sec)
        if not crow:
            return False, False, f"Class '{cname}{('-' + sec) if sec else ''}' not found."
        return _can_edit_module(user, "attendance", class_id=crow["id"])
    if tool_name == "list_students":
        if user.get("is_admin"):
            return True, False, "HEAD_ROLE"
        ct_ids = set(user.get("ct_class_ids", []))
        if not ct_ids:
            return False, False, "Student directory access via AI/tools is restricted to Admin / HM / TIC and assigned Class Teachers (CT)."
        cname = str(args.get("class_name", "") or "").strip()
        sec = str(args.get("section", "") or "").strip()
        if cname:
            with get_conn() as conn:
                crow = _find_class_row(conn, cname, sec)
            if not crow:
                return False, False, f"Class '{cname}{('-' + sec) if sec else ''}' not found."
            if crow["id"] not in ct_ids:
                return False, False, "You can only list students in your own assigned Class Teacher section(s)."
        return True, False, "CLASS_TEACHER"
    if tool_name in ("get_attendance_report", "generate_merit_list"):
        if user.get("is_admin"):
            return True, False, "HEAD_ROLE"
        cname = str(args.get("class_name", "")).strip()
        sec = str(args.get("section", "") or "").strip()
        with get_conn() as conn:
            crow = _find_class_row(conn, cname, sec)
        if not crow:
            return False, False, f"Class '{cname}{('-' + sec) if sec else ''}' not found."
        if crow["id"] in user.get("ct_class_ids", []):
            return True, False, "CLASS_TEACHER"
        return False, False, "Restricted to Admin / HM / TIC or this section's own Class Teacher (CT)."
    if tool_name == "export_report_card_pdf":
        if user.get("is_admin"):
            return True, False, "HEAD_ROLE"
        try:
            sid = int(args.get("student_id"))
        except Exception:
            return False, False, "Valid student_id is required."
        with get_conn() as conn:
            srow = conn.execute("SELECT class_id FROM students WHERE id=? AND is_active=1", (sid,)).fetchone()
        if not srow:
            return False, False, "Student not found."
        if srow["class_id"] in user.get("ct_class_ids", []):
            return True, False, "CLASS_TEACHER"
        return False, False, "Report Card PDFs are restricted to Admin / HM / TIC and that student's Class Teacher (CT)."
    if tool_name == "export_invigilation_roster_pdf":
        if user.get("is_admin") or "exam" in post_low:
            return True, False, "EXAM_OR_HEAD"
        return False, False, "Invigilation Roster PDFs are restricted to Admin / HM / TIC and Exam Secretary."
    if tool_name in ("record_marks", "update_syllabus_progress"):
        mod = "marks" if tool_name == "record_marks" else "syllabus"
        return _can_edit_module(user, mod, subject=str(args.get("subject", "")))
    if tool_name == "log_mid_day_meal" or tool_name == "get_monthly_mdm_summary":
        return _can_edit_module(user, "mdm")
    if tool_name in ("create_exam_schedule", "allot_invigilators"):
        return _can_edit_module(user, "exams")
    if tool_name in ("generate_master_routine", "mark_teacher_absent_and_find_proxies", "export_notice_pdf", "export_routine_pdf"):
        if not user.get("is_admin"):
            return False, False, "Restricted to Admin / HM / TIC."
        return True, False, "HEAD_ROLE"
    return True, False, "READ_ALLOWED"

# ---------- Setup Wizard (Multi-School! Step 1: School Code + Drive -> Step 2: Admin) ----------
@app.get("/api/setup/status")
def setup_status(school_code: str = ""):
    reg_ok = tenant_registry.is_configured
    oa_ok = oauth_app_configured()
    base_drive = {
        "mode": "google_drive" if oa_ok else ("local_dev" if tenant_registry.local_dev_mode else "unconfigured"),
        "registry_mode": tenant_registry.mode,
        "registry_configured": reg_ok,
        "oauth_app_configured": oa_ok,
        "connected": False,
        "linked_email": "",
    }
    sc = normalize_school_code(school_code)
    if not sc:
        return {
            "setup_required": True,
            "drive_required": True,
            "school_code": "",
            "drive": base_drive,
            "school": {"school_name": "", "address": "", "dise_code": "", "academic_session": "", "setup_completed": False},
            "current_session": "",
        }
    if not reg_ok:
        raise HTTPException(status_code=503, detail="Multi-school registry is not configured on Render.")
    pub = tenant_registry.get_school_public(sc)
    if not pub:
        return {
            "setup_required": True,
            "drive_required": True,
            "school_code": sc,
            "drive": base_drive,
            "school": {"school_name": "", "address": "", "dise_code": "", "academic_session": "", "setup_completed": False},
            "current_session": "",
        }
    with bind_school_code(sc):
        with get_conn() as conn:
            admin_cnt = conn.execute("SELECT COUNT(*) FROM users WHERE is_super_admin = 1 AND is_active = 1").fetchone()[0]
        school = _school_dict()
        done = bool(school["setup_completed"] and admin_cnt > 0)
        if done and not pub["setup_completed"]:
            tenant_registry.mark_setup_completed(sc, school["name"])
        return {
            "setup_required": not done,
            "drive_required": False,
            "school_code": sc,
            "drive": {**base_drive, "connected": True, "linked_email": pub["drive_email"]},
            "school": school,
            "current_session": get_current_session(),
        }

@app.post("/api/setup/complete")
async def setup_complete(request: Request):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    sc = normalize_school_code(body.get("school_code", ""))
    if not is_valid_school_code(sc):
        raise HTTPException(status_code=400, detail="Valid School Code (3–24 chars: A–Z, 0–9, hyphen) is required.")
    pub = await asyncio.to_thread(tenant_registry.get_school_public, sc)
    if not pub:
        raise HTTPException(status_code=400, detail="Please link this school's Google Drive first (Step 1).")

    # Anti-hijack (Q41=A): prove this browser completed Step 1 Google OAuth for this school_code!
    setup_tok = str(body.get("setup_token", "")).strip()
    st_verified = _verify_oauth_state(setup_tok) if setup_tok else None
    if not st_verified or st_verified.get("mode") != "setup" or normalize_school_code(st_verified.get("sc", "")) != sc:
        raise HTTPException(status_code=403, detail="Drive verification token missing or expired. Please click 'Link Google Drive' (Step 1) again to finish setup.")
    pub_email = (pub.get("drive_email") or "").strip().lower()
    tok_email = str(st_verified.get("email", "")).strip().lower()
    if pub_email and tok_email and pub_email != tok_email:
        raise HTTPException(status_code=403, detail="Google Drive link changed during setup. Please retry Step 1.")

    school_name = str(body.get("school_name", "")).strip()
    admin_name = str(body.get("admin_name", "")).strip()
    admin_user = str(body.get("admin_username", "")).strip()
    admin_pass = str(body.get("admin_password", ""))
    custom_posts = body.get("custom_posts") if body.get("custom_posts") is not None else []
    if not isinstance(custom_posts, list):
        raise HTTPException(status_code=400, detail="'custom_posts' must be a list of post names.")
    if not school_name or not admin_name or len(admin_user) < 3 or len(admin_pass) < 8:
        raise HTTPException(status_code=400, detail="School name, Admin name, username (min 3 chars) & password (min 8 chars) are required.")
    _validate_pw_bytes(admin_pass, "Admin password", min_len=8)

    def _run_setup():
        with bind_school_code(sc) as store:
            with get_conn() as conn:
                if conn.execute("SELECT COUNT(*) FROM users WHERE is_super_admin = 1 AND is_active = 1").fetchone()[0] > 0:
                    raise HTTPException(status_code=403, detail="Setup already completed for this school code.")
            session_label = _safe_session_label(body.get("academic_session", get_current_session()))
            cur_sess = get_current_session()
            if session_label != cur_sess and not store.session_exists(session_label):
                meta = store.load_session_meta()
                try:
                    store.checkpoint_and_sync_db()
                    store.rename_session_folder(cur_sess, session_label)
                    meta["current_session"] = session_label
                    meta["sessions"] = [{"label": session_label, "status": "active", "created_at": today_ist_iso()}]
                    store.save_session_meta(meta)
                    store.switch_active_session(session_label)
                except Exception as e:
                    raise HTTPException(status_code=500, detail=f"Could not initialize custom session folder '{session_label}': {type(e).__name__}")

            pw_hash = _hash_password(admin_pass)
            ts = now_ist_str()
            with get_conn() as conn:
                for cp in custom_posts:
                    cp_clean = str(cp).strip()
                    if not cp_clean:
                        continue
                    if not conn.execute("SELECT 1 FROM posts WHERE LOWER(name)=LOWER(?)", (cp_clean,)).fetchone():
                        conn.execute(
                            "INSERT INTO posts (name, description, is_head_role, is_super_admin, is_default, is_active) VALUES (?, 'Custom post', 0, 0, 0, 1)",
                            (cp_clean,),
                        )
                admin_post = conn.execute("SELECT id FROM posts WHERE name = 'Admin'").fetchone()
                conn.execute(
                    """UPDATE school_settings
                       SET school_name=?, address=?, dise_code=?, academic_session=?, setup_completed=1
                       WHERE id=1""",
                    (school_name, str(body.get("address", "")).strip(), str(body.get("dise_code", "")).strip(), session_label),
                )
                cur = conn.execute(
                    """INSERT INTO users (username, full_name, post_id, password_hash, is_admin, is_super_admin, is_active, session_version, teacher_id, last_login_at, created_at)
                       VALUES (?, ?, ?, ?, 1, 1, 1, 1, NULL, ?, ?)""",
                    (admin_user, admin_name, admin_post["id"], pw_hash, ts, ts),
                )
                uid = cur.lastrowid
                user_obj = {
                    "id": uid, "school_code": sc, "username": admin_user, "full_name": admin_name, "post_name": "Admin",
                    "is_admin": True, "is_super_admin": True, "teacher_id": None, "subjects": [], "ct_class_ids": [],
                }
                # Single-upload optimization (Bug #8): audit row shares same commit!
                log_audit(user_obj, "SETUP_COMPLETED", school_name, after={"school_code": sc, "session": session_label, "admin_username": admin_user}, ip_hint=ip, device_hint=ua, conn=conn)
            tenant_registry.mark_setup_completed(sc, school_name)
            tok = _issue_jwt(uid, 1, True, True, school_code=sc)
            return {"status": "ok", "access_token": tok, "user": user_obj, "school_code": sc, "current_session": session_label}

    return await asyncio.to_thread(_run_setup)

# ---------- Auth (1 device per account + Multi-Logout + Login audit!) ----------
@app.post("/api/auth/login")
async def login(request: Request):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    sc = normalize_school_code(body.get("school_code", ""))
    username = str(body.get("username", "")).strip()
    password = str(body.get("password", ""))
    if not is_valid_school_code(sc):
        raise HTTPException(status_code=400, detail="Please enter a valid School Code.")
    _check_rate_limit(f"login_ip_acct:{ip}:{sc}:{username.lower()}", max_hits=10, window_sec=60)
    _check_rate_limit(f"login_acct:{sc}:{username.lower()}", max_hits=30, window_sec=60)
    pub = await asyncio.to_thread(tenant_registry.get_school_public, sc)
    if not pub or not pub["is_active"]:
        raise HTTPException(status_code=401, detail="Invalid School Code, username, or password.")

    def _run_login():
        with bind_school_code(sc):
            with get_conn() as conn:
                row = conn.execute(
                    """SELECT u.*, p.name AS post_name, p.is_head_role, p.is_super_admin AS post_super,
                              COALESCE(p.is_inspector, 0) AS is_inspector
                       FROM users u JOIN posts p ON u.post_id = p.id
                       WHERE LOWER(u.username) = LOWER(?)""",
                    (username,),
                ).fetchone()
                if not row or not row["is_active"] or not _verify_password(password, row["password_hash"]):
                    log_audit(None, "LOGIN_FAILED", username, details={"reason": "bad_credentials_or_disabled"}, ip_hint=ip, device_hint=ua, conn=conn)
                    return None
                new_sv = int(row["session_version"]) + 1
                ts = now_ist_str()
                conn.execute("UPDATE users SET session_version = ?, last_login_at = ? WHERE id = ?", (new_sv, ts, row["id"]))
                subjects, ct_class_ids = [], []
                if row["teacher_id"]:
                    tr = conn.execute("SELECT subjects FROM teachers WHERE id=? AND is_active=1", (row["teacher_id"],)).fetchone()
                    if tr:
                        subjects = json.loads(tr["subjects"] or "[]")
                    ct_class_ids = [r["id"] for r in conn.execute("SELECT id FROM classes WHERE class_teacher_id=? AND is_active=1", (row["teacher_id"],)).fetchall()]
                is_super = bool(row["is_super_admin"] or row["post_super"])
                is_head = bool(is_super or row["is_admin"] or row["is_head_role"])
                is_insp = bool(row["is_inspector"]) and not is_head
                user_obj = {
                    "id": row["id"], "school_code": sc, "username": row["username"], "full_name": row["full_name"],
                    "post_name": row["post_name"], "is_admin": is_head, "is_super_admin": is_super, "is_inspector": is_insp,
                    "teacher_id": row["teacher_id"], "subjects": subjects, "ct_class_ids": ct_class_ids,
                }
                # Single-upload optimization (Bug #8)!
                log_audit(user_obj, "LOGIN", username, details={"session_version": new_sv, "kicked_old_device": new_sv > 2}, ip_hint=ip, device_hint=ua, conn=conn)
            tok = _issue_jwt(row["id"], new_sv, is_head, is_super, school_code=sc)
            return {"status": "ok", "access_token": tok, "user": user_obj, "school_code": sc}

    res = await asyncio.to_thread(_run_login)
    if res is None:
        raise HTTPException(status_code=401, detail="Invalid School Code, username, or password.")
    return res

@app.post("/api/auth/logout")
def logout(request: Request, user: dict = Depends(get_current_user)):
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        conn.execute("INSERT OR IGNORE INTO revoked_tokens (jti, revoked_at) VALUES (?, ?)", (user["_jti"], now_ist_str()))
        log_audit(user, "LOGOUT", user["username"], ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok"}

@app.post("/api/auth/logout-all")
def logout_all_devices(request: Request, user: dict = Depends(require_super_admin)):
    """Admin Multi-Logout: instantly revokes EVERY active session across all devices (Q8)."""
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        conn.execute("UPDATE school_settings SET global_session_epoch = global_session_epoch + 1 WHERE id = 1")
        new_epoch = conn.execute("SELECT global_session_epoch FROM school_settings WHERE id = 1").fetchone()[0]
        log_audit(user, "MULTI_LOGOUT_ALL_DEVICES", "ALL_USERS", details={"new_epoch": new_epoch}, ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok", "message": "All devices signed out immediately.", "global_session_epoch": new_epoch}

@app.get("/api/auth/me")
def me(user: dict = Depends(get_current_user)):
    return {"status": "ok", "user": _safe_user_payload(user), "school_code": user["school_code"], "current_session": get_current_session()}

# ---------- Overview ----------
@app.get("/api/dashboard/overview")
def overview(user: dict = Depends(get_current_user)):
    with get_conn() as conn:
        t_cnt = conn.execute("SELECT COUNT(*) FROM teachers WHERE is_active=1 AND UPPER(designation)!='ADMIN'").fetchone()[0]
        p_cnt = conn.execute("SELECT COUNT(*) FROM teachers WHERE is_active=1 AND photo_path != ''").fetchone()[0]
        c_cnt = conn.execute("SELECT COUNT(*) FROM classes WHERE is_active=1").fetchone()[0]
        s_cnt = conn.execute("SELECT COUNT(*) FROM students WHERE is_active=1").fetchone()[0]
        r_cnt = conn.execute("SELECT COUNT(*) FROM routines").fetchone()[0]
        e_cnt = conn.execute("SELECT COUNT(*) FROM exams").fetchone()[0]
    return {
        "status": "ok",
        "school": _school_dict(),
        "current_session": get_current_session(),
        "stats": {
            "teachers": t_cnt, "photos": p_cnt, "classes": c_cnt,
            "students": s_cnt, "routines": r_cnt, "exams": e_cnt,
            "pdfs": sum(1 for p in get_active_store().list_pdfs() if _can_download_pdf(user, p["filename"])),
        },
    }

# ---------- Posts CRUD (Admin ONLY for write/rename/soft-delete) ----------
@app.get("/api/posts")
def get_posts(user: dict = Depends(get_current_user)):
    with get_conn() as conn:
        rows = conn.execute("SELECT id, name, description, is_head_role, is_super_admin, COALESCE(is_inspector, 0) AS is_inspector, is_default FROM posts WHERE is_active=1 ORDER BY is_super_admin DESC, is_head_role DESC, is_inspector ASC, id").fetchall()
    return {"status": "ok", "posts": [dict(r) for r in rows]}

@app.post("/api/posts")
async def create_post(request: Request, user: dict = Depends(require_super_admin)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    name = str(body.get("name", "")).strip()
    if not name or len(name) > 48:
        raise HTTPException(status_code=400, detail="Post name must be 1–48 characters.")
    desc = str(body.get("description", "Custom school post")).strip()[:120]

    def _run():
        with get_conn() as conn:
            dup = conn.execute("SELECT id, is_active, is_super_admin FROM posts WHERE LOWER(name)=LOWER(?)", (name,)).fetchone()
            if dup:
                if dup["is_super_admin"]:
                    raise HTTPException(status_code=400, detail="The supreme Admin post already exists.")
                if dup["is_active"]:
                    raise HTTPException(status_code=409, detail=f"Post '{name}' already exists.")
                conn.execute("UPDATE posts SET is_active=1, description=? WHERE id=?", (desc, dup["id"]))
            else:
                conn.execute(
                    "INSERT INTO posts (name, description, is_head_role, is_super_admin, is_default, is_active) VALUES (?, ?, 0, 0, 0, 1)",
                    (name, desc),
                )
            log_audit(user, "CREATE_POST", name, after={"name": name}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "name": name}

    return await asyncio.to_thread(_run)

@app.delete("/api/posts/{post_id}")
def archive_post(post_id: int, request: Request, user: dict = Depends(require_super_admin)):
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        p = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="Post not found.")
        if p["is_super_admin"]:
            raise HTTPException(status_code=400, detail="Cannot remove the supreme Admin post.")
        if p["is_default"]:
            raise HTTPException(status_code=400, detail=f"Cannot remove system default post '{p['name']}'.")
        active_users = conn.execute("SELECT COUNT(*) FROM users WHERE post_id=? AND is_active=1", (post_id,)).fetchone()[0]
        if active_users > 0:
            raise HTTPException(status_code=409, detail=f"Cannot archive '{p['name']}' while {active_users} active user(s) hold it. Move them to another post first.")
        conn.execute("UPDATE posts SET is_active = 0 WHERE id = ?", (post_id,))
        log_audit(user, "ARCHIVE_POST", p["name"], before={"is_active": 1}, after={"is_active": 0}, ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok"}

# ---------- Teachers & Users (Admin ONLY can add/edit/soft-delete/reset PW, Q12/Q13!) ----------
@app.get("/api/teachers")
def api_list_teachers(user: dict = Depends(get_current_user)):
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT t.*, u.id AS user_id, u.username, u.is_active AS acct_active,
                      u.is_super_admin, u.last_login_at, p.name AS post_name
               FROM teachers t
               LEFT JOIN users u ON u.teacher_id = t.id
               LEFT JOIN posts p ON u.post_id = p.id
               WHERE t.is_active = 1
               ORDER BY t.id"""
        ).fetchall()
    try:
        _drv_photos = get_active_store().list_photos()
    except Exception:
        _drv_photos = set()
    out = []
    for r in rows:
        item = {
            "id": r["id"],
            "user_id": r["user_id"],
            "name": r["name"],
            "short_code": r["short_code"],
            "designation": r["post_name"] or r["designation"],
            "subjects": json.loads(r["subjects"] or "[]"),
            "max_periods_per_week": r["max_periods_per_week"],
            "photo_uploaded": bool(r["photo_path"] and Path(str(r["photo_path"]).replace("drive:", "")).name in _drv_photos),
            "has_account": bool(r["user_id"]),
            "account_active": bool(r["acct_active"]) if r["user_id"] else False,
        }
        if user.get("is_admin"):
            item["phone"] = r["phone"] or ""
            item["login_username"] = r["username"] or ""
            item["last_login_at"] = r["last_login_at"] or ""
        out.append(item)
    return {"status": "ok", "total_teachers": len(out), "teachers": out}

@app.get("/api/users")
def api_list_users(user: dict = Depends(require_super_admin)):
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT u.id, u.username, u.full_name, u.is_admin, u.is_super_admin, u.is_active,
                      u.teacher_id, u.last_login_at, p.name AS post_name
               FROM users u JOIN posts p ON u.post_id = p.id
               ORDER BY u.is_super_admin DESC, u.is_admin DESC, u.id"""
        ).fetchall()
    return {"status": "ok", "users": [dict(r) for r in rows]}

@app.post("/api/teachers")
async def api_add_teacher(
    request: Request,
    name: str = Form(...),
    short_code: str = Form(...),
    designation: str = Form(...),
    subjects: str = Form(...),
    max_periods_per_week: int = Form(28),
    phone: str = Form(""),
    login_username: str = Form(...),
    login_password: str = Form(...),
    photo: Optional[UploadFile] = File(None),
    user: dict = Depends(require_super_admin),
):
    ip, ua = _client_meta(request)
    if designation.strip().lower() in ("admin", "si", "di"):
        raise HTTPException(status_code=400, detail="Admin, SI, and DI are non-teaching accounts (use Add Inspector for SI/DI).")
    name_clean = name.strip()
    sc_clean = short_code.strip().upper()
    if not name_clean or not (1 <= len(sc_clean) <= 10):
        raise HTTPException(status_code=400, detail="Full name and short code (1–10 chars) are required.")
    uname = login_username.strip()
    if len(uname) < 3 or len(login_password) < 8:
        raise HTTPException(status_code=400, detail="Username (min 3 chars) and password (min 8 chars) are mandatory for every teacher.")
    _validate_pw_bytes(login_password, "Teacher password", min_len=8)
    parsed_subs = [_canonical_subject(s) for s in re.split(r"[,;/]+", subjects or "") if s.strip()]
    if not parsed_subs:
        raise HTTPException(status_code=400, detail="At least one subject is required.")
    max_p = max(1, min(48, int(max_periods_per_week or 28)))

    photo_bytes: Optional[bytes] = None
    photo_fname = ""
    if photo and photo.filename:
        ext = Path(photo.filename).suffix.lower()
        if ext not in ALLOWED_IMAGE_EXT:
            raise HTTPException(status_code=400, detail="Only PNG/JPG/WEBP photos allowed.")
        photo_bytes = await photo.read()
        if len(photo_bytes) > MAX_PHOTO_BYTES or not _is_valid_image_bytes(photo_bytes):
            raise HTTPException(status_code=400, detail="Invalid image file or larger than 4 MB.")
        photo_fname = f"{_safe_filename(sc_clean, 20)}{ext}"

    # Run DB validation + Drive photo upload + atomic insert off the asyncio event loop!
    def _save_teacher_sync():
        with get_conn() as conn:
            prow = conn.execute("SELECT id, is_head_role FROM posts WHERE LOWER(name)=LOWER(?) AND is_active=1", (designation.strip(),)).fetchone()
            if not prow:
                raise HTTPException(status_code=400, detail=f"Post '{designation}' not found.")
            ex_t = conn.execute("SELECT id, is_active FROM teachers WHERE UPPER(short_code)=UPPER(?)", (sc_clean,)).fetchone()
            if ex_t:
                if not ex_t["is_active"]:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Short code '{sc_clean}' belongs to an archived teacher. Choose a unique short code so past chats, diary entries, and routines stay isolated.",
                    )
                raise HTTPException(
                    status_code=409,
                    detail=f"Short code '{sc_clean}' already belongs to an active teacher. Use Edit Profile to update their subjects/photo/max periods, or pick a unique short code.",
                )
            ex_t_id = None
            ex_u = conn.execute("SELECT id, teacher_id FROM users WHERE LOWER(username)=LOWER(?)", (uname,)).fetchone()
            if ex_u and (ex_t_id is None or ex_u["teacher_id"] != ex_t_id):
                raise HTTPException(status_code=409, detail=f"Username '{uname}' is already used by another account.")

        if photo_bytes is not None and photo_fname:
            get_active_store().upload_photo(photo_fname, photo_bytes)

        pw_hash = _hash_password(login_password)
        subs_json = json.dumps(parsed_subs, ensure_ascii=False)
        with get_conn() as conn:
            prow = conn.execute("SELECT id, is_head_role FROM posts WHERE LOWER(name)=LOWER(?) AND is_active=1", (designation.strip(),)).fetchone()
            ex_t = conn.execute("SELECT id, photo_path FROM teachers WHERE UPPER(short_code)=UPPER(?)", (sc_clean,)).fetchone()
            if ex_t:
                final_photo = photo_fname or (ex_t["photo_path"] or "")
                conn.execute(
                    """UPDATE teachers SET name=?, designation=?, subjects=?, max_periods_per_week=?,
                       photo_path=?, phone=?, is_active=1 WHERE id=?""",
                    (name_clean, designation.strip(), subs_json, max_p, final_photo, phone.strip(), ex_t["id"]),
                )
                tid = ex_t["id"]
            else:
                final_photo = photo_fname
                cur = conn.execute(
                    """INSERT INTO teachers (name, short_code, designation, subjects, max_periods_per_week, photo_path, phone, is_active)
                       VALUES (?, ?, ?, ?, ?, ?, ?, 1)""",
                    (name_clean, sc_clean, designation.strip(), subs_json, max_p, final_photo, phone.strip()),
                )
                tid = cur.lastrowid

            ex_by_tid = conn.execute("SELECT id FROM users WHERE teacher_id=?", (tid,)).fetchone()
            if ex_by_tid:
                conn.execute(
                    """UPDATE users SET username=?, full_name=?, post_id=?, password_hash=?, is_admin=?, is_active=1,
                       session_version=session_version+1 WHERE id=?""",
                    (uname, name_clean, prow["id"], pw_hash, int(bool(prow["is_head_role"])), ex_by_tid["id"]),
                )
            else:
                conn.execute(
                    """INSERT INTO users (username, full_name, post_id, password_hash, is_admin, is_super_admin, is_active, session_version, teacher_id, created_at)
                       VALUES (?, ?, ?, ?, ?, 0, 1, 1, ?, ?)""",
                    (uname, name_clean, prow["id"], pw_hash, int(bool(prow["is_head_role"])), tid, now_ist_str()),
                )
            log_audit(user, "SAVE_TEACHER", f"{name_clean} ({sc_clean})", after={"post": designation.strip(), "subjects": parsed_subs, "username": uname}, ip_hint=ip, device_hint=ua, conn=conn)
        return tid, final_photo

    tid, final_photo = await asyncio.to_thread(_save_teacher_sync)

    return {
        "status": "ok",
        "teacher": {
            "id": tid,
            "name": name_clean,
            "short_code": sc_clean,
            "designation": designation.strip(),
            "subjects": parsed_subs,
            "max_periods_per_week": max_p,
            "photo_uploaded": bool(final_photo),
            "photo_path": final_photo,
        },
    }

@app.patch("/api/teachers/{teacher_id}")
async def api_edit_teacher_profile(
    teacher_id: int,
    request: Request,
    subjects: Optional[str] = Form(None),
    max_periods_per_week: Optional[str] = Form(None),
    phone: Optional[str] = Form(None),
    photo: Optional[UploadFile] = File(None),
    user: dict = Depends(require_super_admin),
):
    """Admin-only non-destructive teacher profile update (subjects, max periods, phone, photo) without resetting password or kicking session."""
    ip, ua = _client_meta(request)
    photo_bytes: Optional[bytes] = None
    photo_ext = ""
    if photo and photo.filename:
        photo_ext = Path(photo.filename).suffix.lower()
        if photo_ext not in ALLOWED_IMAGE_EXT:
            raise HTTPException(status_code=400, detail="Only PNG/JPG/WEBP photos allowed.")
        photo_bytes = await photo.read()
        if len(photo_bytes) > MAX_PHOTO_BYTES or not _is_valid_image_bytes(photo_bytes):
            raise HTTPException(status_code=400, detail="Invalid image file or larger than 4 MB.")

    def _update_t_sync():
        with get_conn() as conn:
            t = conn.execute("SELECT * FROM teachers WHERE id=? AND is_active=1", (teacher_id,)).fetchone()
            if not t:
                raise HTTPException(status_code=404, detail="Active teacher not found.")
            before = {
                "subjects": json.loads(t["subjects"] or "[]"),
                "max_periods_per_week": t["max_periods_per_week"],
                "phone": t["phone"] or "",
            }
            new_subs = before["subjects"]
            if subjects is not None and subjects.strip():
                parsed = [_canonical_subject(s) for s in re.split(r"[,;/]+", subjects) if s.strip()]
                if not parsed:
                    raise HTTPException(status_code=400, detail="At least one subject is required.")
                new_subs = parsed
            new_max = t["max_periods_per_week"]
            if max_periods_per_week is not None and max_periods_per_week.strip():
                try:
                    new_max = max(1, min(48, int(max_periods_per_week)))
                except ValueError:
                    raise HTTPException(status_code=400, detail="max_periods_per_week must be a number between 1 and 48.")
            new_phone = phone.strip() if phone is not None else (t["phone"] or "")
            new_photo = t["photo_path"] or ""
            if photo_bytes is not None and photo_ext:
                new_photo = f"{_safe_filename(str(t['short_code']).upper(), 20)}{photo_ext}"
        if photo_bytes is not None and photo_ext:
            get_active_store().upload_photo(new_photo, photo_bytes)
        with get_conn() as conn:
            conn.execute(
                "UPDATE teachers SET subjects=?, max_periods_per_week=?, phone=?, photo_path=? WHERE id=? AND is_active=1",
                (json.dumps(new_subs, ensure_ascii=False), new_max, new_phone, new_photo, teacher_id),
            )
            after = {"subjects": new_subs, "max_periods_per_week": new_max, "phone": new_phone, "photo_updated": photo_bytes is not None}
            log_audit(user, "EDIT_TEACHER_PROFILE", f"{t['name']} ({t['short_code']})", before=before, after=after, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "teacher_id": teacher_id, "subjects": new_subs, "max_periods_per_week": new_max}

    return await asyncio.to_thread(_update_t_sync)

@app.patch("/api/users/{user_id}")
async def api_update_user(user_id: int, request: Request, user: dict = Depends(require_super_admin)):
    """Admin can edit name, username, post (even HM/TIC), active status, or password (Q12/Q13)."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)

    def _run():
        with get_conn() as conn:
            u = conn.execute(
                """SELECT u.*, p.name AS post_name, COALESCE(p.is_inspector, 0) AS post_is_inspector,
                          p.is_active AS post_is_active
                   FROM users u JOIN posts p ON u.post_id=p.id WHERE u.id=?""",
                (user_id,),
            ).fetchone()
            if not u:
                raise HTTPException(status_code=404, detail="User not found.")
            before = {"username": u["username"], "full_name": u["full_name"], "post": u["post_name"], "is_active": bool(u["is_active"])}

            new_name = str(body.get("full_name", u["full_name"])).strip() or u["full_name"]
            new_username = str(body.get("username", u["username"])).strip() or u["username"]
            if len(new_username) < 3:
                raise HTTPException(status_code=400, detail="Username must be at least 3 characters.")
            new_post_id = u["post_id"]
            new_is_admin = u["is_admin"]
            new_is_super = u["is_super_admin"]
            new_post_active = bool(u["post_is_active"])
            if body.get("post_name"):
                prow = conn.execute("SELECT id, is_head_role, is_super_admin, COALESCE(is_inspector, 0) AS is_inspector FROM posts WHERE LOWER(name)=LOWER(?) AND is_active=1", (str(body["post_name"]).strip(),)).fetchone()
                if not prow:
                    raise HTTPException(status_code=400, detail="Selected post not found.")
                if u["id"] == user["id"] and not prow["is_super_admin"]:
                    raise HTTPException(status_code=400, detail="Admin cannot demote their own account.")
                if u["teacher_id"] and prow["is_super_admin"]:
                    raise HTTPException(status_code=400, detail="Admin is a non-teaching account (cannot be assigned to a teacher profile).")
                if u["teacher_id"] and prow["is_inspector"]:
                    raise HTTPException(status_code=400, detail="SI / DI are non-teaching read-only accounts and cannot be assigned to a teacher profile.")
                if bool(u["post_is_inspector"]) and not bool(prow["is_inspector"]):
                    raise HTTPException(status_code=400, detail="SI / DI read-only inspector accounts can only be switched between SI and DI.")
                if not bool(u["post_is_inspector"]) and not u["teacher_id"] and not u["is_super_admin"] and prow["is_inspector"]:
                    raise HTTPException(status_code=400, detail="Use Add Inspector to create dedicated SI / DI oversight accounts.")
                new_post_id = prow["id"]
                new_is_admin = int(bool(prow["is_head_role"] or prow["is_super_admin"]))
                new_is_super = int(bool(prow["is_super_admin"]))
                new_post_active = True

            new_active = int(bool(body["is_active"])) if "is_active" in body else u["is_active"]
            if u["id"] == user["id"] and new_active == 0:
                raise HTTPException(status_code=400, detail="Admin cannot disable their own account.")
            if new_active == 1 and not new_post_active:
                raise HTTPException(status_code=409, detail=f"Cannot restore user because post '{u['post_name']}' is archived. Reactivate that post or assign a new active post first.")

            pw_changed = False
            new_hash = u["password_hash"]
            if body.get("new_password"):
                npw = str(body["new_password"])
                _validate_pw_bytes(npw, "Password", min_len=8)
                new_hash = _hash_password(npw)
                pw_changed = True

            bump_sv = int(u["session_version"]) + (1 if (pw_changed or new_username != u["username"] or new_active == 0 or new_post_id != u["post_id"]) else 0)
            after = {"username": new_username, "full_name": new_name, "post": body.get("post_name", u["post_name"]), "is_active": bool(new_active), "password_reset": pw_changed}
            try:
                conn.execute(
                    """UPDATE users SET full_name=?, username=?, post_id=?, password_hash=?, is_admin=?, is_super_admin=?, is_active=?, session_version=?
                       WHERE id=?""",
                    (new_name, new_username, new_post_id, new_hash, new_is_admin, new_is_super, new_active, bump_sv, user_id),
                )
                if u["teacher_id"] and (body.get("post_name") or body.get("full_name")):
                    new_desig = str(body["post_name"]).strip() if body.get("post_name") else u["post_name"]
                    conn.execute("UPDATE teachers SET designation=?, name=? WHERE id=?", (new_desig, new_name, u["teacher_id"]))
                if u["teacher_id"] and "is_active" in body:
                    conn.execute("UPDATE teachers SET is_active=? WHERE id=?", (new_active, u["teacher_id"]))
                    if new_active == 0:
                        conn.execute("UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id=?", (u["teacher_id"],))
                # Single-upload optimization: share transaction with UPDATE!
                log_audit(user, "UPDATE_USER_ACCOUNT", new_username, before=before, after=after, ip_hint=ip, device_hint=ua, conn=conn)
            except sqlite3.IntegrityError:
                raise HTTPException(status_code=409, detail=f"Username '{new_username}' is already taken.")
        return {"status": "ok", "user": after}

    return await asyncio.to_thread(_run)

@app.delete("/api/users/{user_id}")
def api_soft_delete_user(user_id: int, request: Request, user: dict = Depends(require_super_admin)):
    """Safe archive / soft delete (Q12) — disables login, hides from active roster, keeps history."""
    ip, ua = _client_meta(request)
    if user_id == user["id"]:
        raise HTTPException(status_code=400, detail="Cannot archive your own Admin account.")
    with get_conn() as conn:
        u = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not u:
            raise HTTPException(status_code=404, detail="User not found.")
        conn.execute("UPDATE users SET is_active=0, session_version=session_version+1 WHERE id=?", (user_id,))
        if u["teacher_id"]:
            conn.execute("UPDATE teachers SET is_active=0 WHERE id=?", (u["teacher_id"],))
            conn.execute("UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id=?", (u["teacher_id"],))
        log_audit(user, "ARCHIVE_USER_AND_TEACHER", u["username"], before={"is_active": 1}, after={"is_active": 0}, ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok"}

# ---------- Classes, Sections & CT Assignment (Admin/HM/TIC; 1 CT per section, multi allowed!) ----------
@app.get("/api/classes")
def api_list_classes(user: dict = Depends(get_current_user)):
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT c.*, t.name AS class_teacher_name, t.short_code AS class_teacher_code,
                      (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id AND s.is_active=1) AS student_count
               FROM classes c LEFT JOIN teachers t ON c.class_teacher_id=t.id
               WHERE c.is_active=1 ORDER BY c.id"""
        ).fetchall()
    return {"status": "ok", "classes": [dict(r) for r in rows]}

@app.post("/api/classes")
async def api_save_class(request: Request, user: dict = Depends(require_head_role)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    cname = str(body.get("class_name", "")).strip()
    sec = str(body.get("section", "A")).strip().upper()
    room = str(body.get("room_no", "")).strip()
    next_cls = str(body.get("next_class_label", "Passed Out")).strip() or "Passed Out"
    raw_ct = body.get("class_teacher_id")
    if isinstance(raw_ct, bool):
        raise HTTPException(status_code=400, detail="Valid numeric class_teacher_id is required.")
    try:
        ct_id = int(raw_ct) if raw_ct else None
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Valid numeric class_teacher_id is required.")
    if not cname or not (1 <= len(sec) <= 12):
        raise HTTPException(status_code=400, detail="class_name and section (1–12 chars, e.g. A, B, Science, Commerce, Arts) are required.")

    def _run():
        with get_conn() as conn:
            if ct_id is not None:
                tr = conn.execute("SELECT id, designation FROM teachers WHERE id=? AND is_active=1", (ct_id,)).fetchone()
                if not tr:
                    raise HTTPException(status_code=400, detail="Selected Class Teacher not found.")
                if str(tr["designation"]).upper() == "ADMIN":
                    raise HTTPException(status_code=400, detail="Admin cannot be assigned as Class Teacher.")
            conn.execute(
                """INSERT INTO classes (class_name, section, class_teacher_id, room_no, next_class_label, is_active)
                   VALUES (?, ?, ?, ?, ?, 1)
                   ON CONFLICT(class_name, section) DO UPDATE SET
                     class_teacher_id=excluded.class_teacher_id, room_no=excluded.room_no,
                     next_class_label=excluded.next_class_label, is_active=1""",
                (cname, sec, ct_id, room, next_cls),
            )
            log_audit(user, "SAVE_CLASS_SECTION", f"{cname}-{sec}", after={"room_no": room, "class_teacher_id": ct_id, "next_class_label": next_cls}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "class": f"{cname}-{sec}"}

    return await asyncio.to_thread(_run)

# ---------- Dedicated Students Directory & Remarks (Q11: all read, CT/override write!) ----------
@app.get("/api/students")
def api_list_students(class_id: Optional[int] = None, include_archived: bool = False, user: dict = Depends(get_current_user)):
    with get_conn() as conn:
        show_arch = bool(include_archived and user.get("is_admin"))
        sql = """SELECT s.*, c.class_name, c.section, c.class_teacher_id, c.next_class_label
                 FROM students s JOIN classes c ON s.class_id=c.id
                 WHERE c.is_active=1""" + ("" if show_arch else " AND s.is_active=1")
        params = []
        if class_id is not None:
            sql += " AND s.class_id=?"
            params.append(int(class_id))
        sql += " ORDER BY c.id, s.roll_no"
        rows = conn.execute(sql, params).fetchall()
    # Enforce Q15 (guardian_phone) + Q32=B (student_uid & decrypted student_password) -> strictly own CT + Admin/HM/TIC!
    # Hidden from other teachers and strictly hidden from SI/DI inspectors (Q37)!
    out = []
    can_view_any = not user.get("is_inspector")
    aes_key = _student_aes_key() if can_view_any else b""
    ct_set = set(user.get("ct_class_ids", []))
    for r in rows:
        item = dict(r)
        # Never expose hash/ciphertext/nonce to any client!
        pw_enc = item.pop("student_pw_enc", "")
        pw_nonce = item.pop("student_pw_nonce", "")
        item.pop("student_pw_hash", None)
        item.pop("student_sv", None)
        can_see_private = can_view_any and (user.get("is_admin") or item["class_id"] in ct_set)
        if not can_see_private:
            item["guardian_phone"] = ""
            item["student_uid"] = ""
            item["student_password"] = ""
        else:
            if pw_enc and pw_nonce:
                try:
                    item["student_password"] = _decrypt_token(pw_enc, pw_nonce, aes_key)
                except Exception:
                    item["student_password"] = ""
            else:
                item["student_password"] = ""
        out.append(item)
    return {"status": "ok", "students": out}

@app.post("/api/students")
async def api_save_student(request: Request, user: dict = Depends(require_head_role)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    raw_cid, raw_roll = body.get("class_id"), body.get("roll_no")
    if isinstance(raw_cid, bool) or isinstance(raw_roll, bool):
        raise HTTPException(status_code=400, detail="Valid class_id and numeric roll_no are required.")
    try:
        cid = int(raw_cid)
        roll_no = int(raw_roll)
    except Exception:
        raise HTTPException(status_code=400, detail="Valid class_id and numeric roll_no are required.")
    sname = str(body.get("name", "")).strip()
    bsid = str(body.get("banglar_shiksha_id", "")).strip()
    gphone = str(body.get("guardian_phone", "")).strip()
    if roll_no < 1 or not sname:
        raise HTTPException(status_code=400, detail="Student name and positive roll_no (>= 1) are required.")

    def _run():
        with get_conn() as conn:
            crow = conn.execute("SELECT class_name, section FROM classes WHERE id=? AND is_active=1", (cid,)).fetchone()
            if not crow:
                raise HTTPException(status_code=404, detail="Selected class/section not found or inactive.")
            existing = conn.execute("SELECT id, is_active, student_uid, student_pw_hash FROM students WHERE class_id=? AND roll_no=?", (cid, roll_no)).fetchone()
            if existing and not existing["is_active"]:
                raise HTTPException(
                    status_code=409,
                    detail=f"Roll {roll_no} belongs to an archived student ({existing['student_uid'] or 'legacy'}). Use a different roll number so past student IDs and chats stay isolated.",
                )
            if existing and existing["student_uid"] and existing["student_pw_hash"]:
                raise HTTPException(
                    status_code=409,
                    detail=f"Roll {roll_no} is already assigned to active student ({existing['student_uid']}). Use Edit on that student row or choose a different roll number.",
                )
            if existing and existing["student_uid"]:
                created_uid = existing["student_uid"]
            else:
                created_uid = _gen_student_uid_for_class(crow["class_name"], crow["section"], roll_no)
                dup_uid = conn.execute(
                    "SELECT id FROM students WHERE UPPER(student_uid)=UPPER(?) AND (? IS NULL OR id != ?)",
                    (created_uid, existing["id"] if existing else None, existing["id"] if existing else None),
                ).fetchone()
                if dup_uid:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Student ID '{created_uid}' already exists (Option 2B: roll numbers must be unique across sections in the same class/stream).",
                    )
            custom_pw = str(body.get("password", "") or "").strip()
            if custom_pw:
                if len(custom_pw) < 6 or len(custom_pw) > 64:
                    raise HTTPException(status_code=400, detail="Student password must be 6–64 characters.")
                _validate_pw_bytes(custom_pw, "Student password", min_len=6)
                created_pw = custom_pw
            else:
                created_pw = _gen_student_password()
            pw_hash = _hash_password(created_pw)
            ct_b64, nonce_b64 = _encrypt_token(created_pw, _student_aes_key())
            if existing:
                conn.execute(
                    """UPDATE students SET name=?, banglar_shiksha_id=?, guardian_phone=?, student_uid=?,
                       student_pw_hash=?, student_pw_enc=?, student_pw_nonce=?, is_active=1 WHERE id=?""",
                    (sname, bsid, gphone, created_uid, pw_hash, ct_b64, nonce_b64, existing["id"]),
                )
            else:
                conn.execute(
                    """INSERT INTO students (class_id, roll_no, name, banglar_shiksha_id, guardian_phone,
                       student_uid, student_pw_hash, student_pw_enc, student_pw_nonce, student_sv, is_active)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)""",
                    (cid, roll_no, sname, bsid, gphone, created_uid, pw_hash, ct_b64, nonce_b64),
                )
            log_audit(user, "SAVE_STUDENT", sname, after={"class_id": cid, "roll_no": roll_no, "student_uid": created_uid}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "student_uid": created_uid, "generated_password": created_pw}

    return await asyncio.to_thread(_run)

@app.patch("/api/students/{student_id}/password")
async def api_ct_change_student_password(student_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    """Q31=B: STRICTLY that section's own Class Teacher (CT) can change/reset a student's password!"""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    new_pw = str(body.get("new_password", "")).strip()
    if len(new_pw) < 6 or len(new_pw) > 64:
        raise HTTPException(status_code=400, detail="Student password must be 6–64 characters.")
    _validate_pw_bytes(new_pw, "Student password", min_len=6)

    def _run():
        with get_conn() as conn:
            s = conn.execute("SELECT id, name, class_id, student_uid FROM students WHERE id=? AND is_active=1", (student_id,)).fetchone()
            if not s:
                raise HTTPException(status_code=404, detail="Student not found.")
            if s["class_id"] not in user.get("ct_class_ids", []):
                raise HTTPException(status_code=403, detail="Only this section's own Class Teacher (CT) can change student passwords.")
            pw_hash = _hash_password(new_pw)
            ct_b64, nonce_b64 = _encrypt_token(new_pw, _student_aes_key())
            conn.execute(
                """UPDATE students SET student_pw_hash=?, student_pw_enc=?, student_pw_nonce=?,
                   student_sv=student_sv+1 WHERE id=?""",
                (pw_hash, ct_b64, nonce_b64, student_id),
            )
            # Never record plaintext password in Audit Log!
            log_audit(user, "STUDENT_PASSWORD_CHANGED", f"{s['name']} ({s['student_uid']})", after={"changed_by": "CT"}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "student_id": student_id, "student_uid": s["student_uid"]}

    return await asyncio.to_thread(_run)

@app.patch("/api/students/{student_id}")
async def api_edit_student(student_id: int, request: Request, user: dict = Depends(require_head_role)):
    """Q45=A: Head roles (Admin/HM/TIC) can edit student details or roll number cleanly."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)

    def _run():
        with get_conn() as conn:
            s = conn.execute("SELECT * FROM students WHERE id=?", (student_id,)).fetchone()
            if not s:
                raise HTTPException(status_code=404, detail="Student not found.")
            before = {"roll_no": s["roll_no"], "name": s["name"], "banglar_shiksha_id": s["banglar_shiksha_id"], "guardian_phone": s["guardian_phone"]}
            new_name = str(body.get("name", s["name"])).strip()
            if not new_name:
                raise HTTPException(status_code=400, detail="Student name cannot be empty.")
            raw_r = body.get("roll_no", s["roll_no"])
            if isinstance(raw_r, bool):
                raise HTTPException(status_code=400, detail="Valid positive numeric roll_no is required.")
            try:
                new_roll = int(raw_r)
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="Valid positive numeric roll_no is required.")
            if new_roll < 1:
                raise HTTPException(status_code=400, detail="roll_no must be >= 1.")
            new_bsid = str(body.get("banglar_shiksha_id", s["banglar_shiksha_id"] or "")).strip()
            new_phone = str(body.get("guardian_phone", s["guardian_phone"] or "")).strip()
            if new_roll != s["roll_no"]:
                clash = conn.execute("SELECT id, student_uid FROM students WHERE class_id=? AND roll_no=? AND id!=?", (s["class_id"], new_roll, student_id)).fetchone()
                if clash:
                    raise HTTPException(status_code=409, detail=f"Roll {new_roll} is already used in this section ({clash['student_uid'] or 'existing'}).")
            conn.execute(
                "UPDATE students SET roll_no=?, name=?, banglar_shiksha_id=?, guardian_phone=? WHERE id=?",
                (new_roll, new_name, new_bsid, new_phone, student_id),
            )
            after = {"roll_no": new_roll, "name": new_name, "banglar_shiksha_id": new_bsid, "guardian_phone": new_phone}
            log_audit(user, "EDIT_STUDENT", f"{new_name} ({s['student_uid'] or student_id})", before=before, after=after, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "student_id": student_id}

    return await asyncio.to_thread(_run)

@app.delete("/api/students/{student_id}")
def api_archive_student(student_id: int, request: Request, user: dict = Depends(require_head_role)):
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        s = conn.execute("SELECT * FROM students WHERE id=?", (student_id,)).fetchone()
        if not s:
            raise HTTPException(status_code=404, detail="Student not found.")
        conn.execute("UPDATE students SET is_active=0, student_sv=student_sv+1 WHERE id=?", (student_id,))
        log_audit(user, "ARCHIVE_STUDENT", f"{s['name']} ({s['student_uid'] or student_id})", before={"is_active": 1}, after={"is_active": 0}, ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok"}

@app.post("/api/students/{student_id}/restore")
def api_restore_student(student_id: int, request: Request, user: dict = Depends(require_head_role)):
    """Q45=A: Restore a soft-deleted/TC student cleanly without changing their student_uid."""
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        s = conn.execute("SELECT * FROM students WHERE id=?", (student_id,)).fetchone()
        if not s:
            raise HTTPException(status_code=404, detail="Student not found.")
        conn.execute("UPDATE students SET is_active=1 WHERE id=?", (student_id,))
        log_audit(user, "RESTORE_STUDENT", f"{s['name']} ({s['student_uid'] or student_id})", before={"is_active": 0}, after={"is_active": 1}, ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok", "student_id": student_id}

@app.get("/api/students/{student_id}/remarks")
def api_list_remarks(student_id: int, user: dict = Depends(require_non_inspector)):
    """All school teaching/head staff can read remarks (Q11); blocked for SI/DI inspectors (Q39=A)."""
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM student_remarks WHERE student_id=? ORDER BY id DESC", (student_id,)).fetchall()
    return {"status": "ok", "remarks": [dict(r) for r in rows]}

@app.post("/api/students/{student_id}/remarks")
async def api_add_remark(student_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    """Strictly section CT, or Admin/HM/TIC emergency override (Q1/Q11)."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    remark_text = str(body.get("remark_text", "")).strip()
    if not remark_text:
        raise HTTPException(status_code=400, detail="Remark cannot be empty.")

    def _run():
        with get_conn() as conn:
            s = conn.execute("SELECT id, name, class_id FROM students WHERE id=? AND is_active=1", (student_id,)).fetchone()
            if not s:
                raise HTTPException(status_code=404, detail="Student not found.")
            allowed, is_override, reason = _can_edit_module(user, "remarks", class_id=s["class_id"])
            if not allowed:
                raise HTTPException(status_code=403, detail=reason)
            conn.execute(
                """INSERT INTO student_remarks (student_id, author_user_id, author_name, author_post, remark_text, is_override, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (student_id, user["id"], user["full_name"], user["post_name"], remark_text[:800], int(is_override), now_ist_str()),
            )
            action = "EMERGENCY_OVERRIDE_REMARK" if is_override else "ADD_STUDENT_REMARK"
            log_audit(user, action, s["name"], after={"remark": remark_text, "override": is_override}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "is_override": is_override}

    return await asyncio.to_thread(_run)

# ==============================================================================
# BULK CSV / EXCEL (.xlsx) IMPORT (Q57: A, A, A, A — up to 500 rows, dry-run preview)
# ==============================================================================
MAX_BULK_BYTES = 5 * 1024 * 1024
MAX_BULK_ROWS = 500
MAX_TEACHER_BULK_ROWS = 25
MAX_XLSX_UNZIPPED_BYTES = 25 * 1024 * 1024
MAX_XLSX_ENTRIES = 200
MAX_XLSX_SCAN_ROWS = 2000
_USERNAME_RE = re.compile(r"^[A-Za-z0-9._\-@]{3,40}$")
_FORMULA_PREFIX_RE = re.compile(r"^[=+\-@\t\r]")


def _norm_header(h: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(h or "").strip().lower()).strip("_")


def _cell_str(v: Any) -> str:
    if v is None or isinstance(v, bool):
        return ""
    if isinstance(v, float):
        if not (v == v and abs(v) != float("inf")):
            return ""
        if v.is_integer():
            return str(int(v))
        return str(v).strip()
    if isinstance(v, datetime.datetime):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, datetime.date):
        return v.isoformat()
    return str(v).strip()


def _parse_strict_positive_int(raw: str) -> int:
    s = str(raw or "").strip()
    if not s:
        raise ValueError("empty")
    if re.fullmatch(r"\d+", s):
        val = int(s)
    elif re.fullmatch(r"\d+\.0+", s):
        val = int(s.split(".", 1)[0])
    else:
        raise ValueError("not an integer")
    if val < 1:
        raise ValueError("must be >= 1")
    return val


def _validate_xlsx_zip_safety(raw: bytes) -> None:
    """Block zip bombs and XML entity expansion (<!DOCTYPE / <!ENTITY) before openpyxl parses."""
    import io as _io
    import zipfile as _zf

    try:
        with _zf.ZipFile(_io.BytesIO(raw)) as z:
            infos = z.infolist()
            if len(infos) > MAX_XLSX_ENTRIES:
                raise HTTPException(status_code=400, detail="Excel file contains too many internal entries.")
            total_uncompressed = 0
            for info in infos:
                total_uncompressed += max(0, int(info.file_size or 0))
                if total_uncompressed > MAX_XLSX_UNZIPPED_BYTES:
                    raise HTTPException(status_code=400, detail="Excel file expands too large (max 25 MB uncompressed).")
                lname = info.filename.lower()
                if lname.endswith(".xml") or lname.endswith(".rels"):
                    chunk = z.read(info.filename)[:131072].lower()
                    if b"<!doctype" in chunk or b"<!entity" in chunk:
                        raise HTTPException(status_code=400, detail="Excel file contains disallowed XML declarations.")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=400, detail="Could not read .xlsx file. Make sure it is a valid Excel workbook.")


def _parse_bulk_table_bytes(filename: str, raw: bytes, max_rows: int = MAX_BULK_ROWS) -> List[Tuple[int, Dict[str, str]]]:
    """Parse .csv or .xlsx into [(excel_row_no, {normalized_header: str_val}), ...]."""
    import csv as _csv
    import io as _io

    if len(raw) > MAX_BULK_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 5 MB limit.")
    ext = Path(filename or "").suffix.lower()
    if ext not in (".csv", ".xlsx"):
        raise HTTPException(status_code=400, detail="Only .csv and .xlsx Excel files are supported.")

    hdr_row: Optional[List[str]] = None
    out: List[Tuple[int, Dict[str, str]]] = []

    def _consume_row(row_no: int, vals: List[Any]) -> None:
        nonlocal hdr_row
        if hdr_row is None:
            hdr_row = [_norm_header(c) for c in vals]
            return
        d: Dict[str, str] = {}
        has_any = False
        for i, h in enumerate(hdr_row):
            if not h:
                continue
            v = _cell_str(vals[i]) if i < len(vals) else ""
            if v:
                has_any = True
            # Keep first non-empty value if header names repeat
            if h not in d or (not d[h] and v):
                d[h] = v
        if has_any:
            out.append((row_no, d))
            if len(out) > max_rows:
                raise HTTPException(status_code=400, detail=f"Too many rows (max {max_rows} per upload). Split into smaller files.")

    if ext == ".csv":
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("latin-1", errors="replace")
        reader = _csv.reader(_io.StringIO(text))
        for idx, r in enumerate(reader, 1):
            if idx > MAX_XLSX_SCAN_ROWS:
                raise HTTPException(status_code=400, detail=f"File has too many rows to scan (max {MAX_XLSX_SCAN_ROWS}).")
            _consume_row(idx, list(r))
    else:
        _validate_xlsx_zip_safety(raw)
        try:
            import openpyxl
        except ImportError:
            raise HTTPException(status_code=503, detail="Excel (.xlsx) support requires openpyxl on the server. Use CSV or redeploy.")
        wb = None
        try:
            wb = openpyxl.load_workbook(_io.BytesIO(raw), read_only=True, data_only=True)
            ws = wb.active
            for idx, r in enumerate(ws.iter_rows(values_only=True), 1):
                if idx > MAX_XLSX_SCAN_ROWS:
                    raise HTTPException(status_code=400, detail=f"Excel sheet has too many rows to scan (max {MAX_XLSX_SCAN_ROWS}).")
                _consume_row(idx, list(r))
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Could not read .xlsx file. Make sure it is a valid Excel workbook.")
        finally:
            if wb is not None:
                try:
                    wb.close()
                except Exception:
                    pass

    if hdr_row is None:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if not any(hdr_row):
        raise HTTPException(status_code=400, detail="First row must contain column headers.")
    if not out:
        raise HTTPException(status_code=400, detail="No data rows found below the header row.")
    return out


def _pick_col(d: Dict[str, str], *keys: str) -> str:
    for k in keys:
        if k in d and str(d[k]).strip() != "":
            return str(d[k]).strip()
    return ""


def _build_students_xlsx_template(
    target_class: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Build a real .xlsx student bulk-import template (no password column)."""
    import io as _io
    try:
        import openpyxl
        from openpyxl.styles import Font, PatternFill, Alignment
    except ImportError:
        raise HTTPException(
            status_code=503,
            detail="Excel (.xlsx) template requires openpyxl on the server.",
        )

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Students"

    headers = [
        "class_name",
        "section",
        "roll_no",
        "name",
        "banglar_shiksha_id",
        "guardian_phone",
    ]
    ws.append(headers)
    hdr_fill = PatternFill(start_color="E6E3D8", end_color="E6E3D8", fill_type="solid")
    hdr_font = Font(bold=True, color="1F241E")
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = hdr_fill
        cell.font = hdr_font
        cell.alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[1].height = 22
    ws.freeze_panes = "A2"

    col_widths = {"A": 18, "B": 14, "C": 10, "D": 28, "E": 22, "F": 18}
    for col_l, w in col_widths.items():
        ws.column_dimensions[col_l].width = w

    if target_class:
        cname = str(target_class["class_name"]).strip()
        sec = str(target_class["section"]).strip().upper()
        if _FORMULA_PREFIX_RE.match(cname):
            cname = "'" + cname
        if _FORMULA_PREFIX_RE.match(sec):
            sec = "'" + sec
        for r_idx in range(2, 47):  # 45 ready-to-fill blank rows pre-tagged with section
            c1 = ws.cell(row=r_idx, column=1, value=cname)
            c2 = ws.cell(row=r_idx, column=2, value=sec)
            c1.data_type = "s"
            c2.data_type = "s"
            ws.cell(row=r_idx, column=6).number_format = "@"
    else:
        examples = [
            ["Class IX", "A", 1, "Aarav Sen", "BS123456", "9876500001"],
            ["Class 11", "Science", 3, "Sourav Roy", "", "9876500003"],
        ]
        for ex in examples:
            ws.append(ex)
        for r_idx in range(2, 4):
            ws.cell(row=r_idx, column=6).number_format = "@"

    info = wb.create_sheet("Instructions")
    info.column_dimensions["A"].width = 86
    notes = [
        ["The Learners Group — Bulk Student Import Template"],
        [""],
        ["1. Fill student rows on the 'Students' sheet (up to 500 rows per upload)."],
        ["2. Required columns: class_name, section, roll_no, name. Optional: banglar_shiksha_id, guardian_phone."],
        ["3. Default password: EVERY bulk-uploaded student ALWAYS gets password 'learner1234'."],
        ["   Do NOT add a password column — any password column added manually will be ignored."],
        ["4. Student IDs are auto-generated (e.g. 2609A01 or 2811S03 for Class 11/12 streams)."],
        ["5. Unused blank template rows are ignored automatically when you upload."],
        ["6. Class Teachers (CT) can only upload rows for their own assigned section."],
        ["7. Admin / HM / TIC can upload for any section (missing classes/sections are auto-created)."],
        ["8. Duplicate class+section+roll_no rows are skipped automatically."],
    ]
    if not target_class:
        notes.append(["9. Delete or replace the 2 example rows on 'Students' before uploading."])
    for n_row in notes:
        info.append(n_row)
    info["A1"].font = Font(bold=True, size=13)

    buf = _io.BytesIO()
    wb.save(buf)
    wb.close()
    return buf.getvalue()


@app.get("/api/students/bulk-template")
def api_students_bulk_template(
    class_id: Optional[int] = None,
    user: dict = Depends(require_non_inspector),
):
    """Download a section-wise (or whole-school for Head) .xlsx template with NO password column."""
    is_head = bool(user.get("is_admin"))
    ct_ids = set(int(x) for x in (user.get("ct_class_ids") or []))
    if not is_head and not ct_ids:
        raise HTTPException(
            status_code=403,
            detail="Only Admin/HM/TIC or an assigned Class Teacher can download the student bulk template.",
        )

    eff_cid = class_id
    if not is_head and eff_cid is None:
        if len(ct_ids) == 1:
            eff_cid = next(iter(ct_ids))
        else:
            raise HTTPException(status_code=400, detail="Please select one of your assigned sections.")

    if not is_head and int(eff_cid) not in ct_ids:
        raise HTTPException(
            status_code=403,
            detail="Class Teachers can only download the template for their own assigned section.",
        )

    target_cls = None
    if eff_cid is not None:
        with get_conn(auto_sync=False) as conn:
            row = conn.execute(
                "SELECT id, class_name, section, is_active FROM classes WHERE id=?",
                (int(eff_cid),),
            ).fetchone()
        if not row or not row["is_active"]:
            raise HTTPException(status_code=404, detail="Active class section not found.")
        target_cls = dict(row)

    xlsx_bytes = _build_students_xlsx_template(target_cls)
    if target_cls:
        slug = re.sub(r"[^A-Za-z0-9]+", "_", f"{target_cls['class_name']}_{target_cls['section']}").strip("_")
        fname = f"students_template_{slug}.xlsx"
    else:
        fname = "students_template_all_sections.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.post("/api/students/bulk-import")
async def api_bulk_import_students(
    request: Request,
    file: UploadFile = File(...),
    dry_run: str = Form("0"),
    class_id: str = Form(""),
    user: dict = Depends(require_non_inspector),
):
    """Refined Q57: CT scoped strictly to own section(s); Head whole-school w/ auto-create;
    ALWAYS forces learner1234 with 1-hash-per-batch bcrypt optimization (fast on Render Free)."""
    ip, ua = _client_meta(request)
    is_head = bool(user.get("is_admin"))
    ct_ids = set(int(x) for x in (user.get("ct_class_ids") or []))
    if not is_head and not ct_ids:
        raise HTTPException(
            status_code=403,
            detail="Only Admin/HM/TIC or an assigned Class Teacher can bulk-import students.",
        )

    target_cid: Optional[int] = None
    if str(class_id or "").strip():
        try:
            target_cid = int(str(class_id).strip())
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid class_id.")
        if not is_head and target_cid not in ct_ids:
            raise HTTPException(
                status_code=403,
                detail="Class Teachers can only import students into their own assigned section.",
            )

    is_dry = str(dry_run or "0").strip().lower() in ("1", "true", "yes")
    raw = await file.read()
    rows = _parse_bulk_table_bytes(file.filename or "students.csv", raw)

    def _run():
        t0 = time.monotonic()
        valid_items: List[Dict[str, Any]] = []
        skipped_items: List[Dict[str, Any]] = []
        classes_to_create: List[str] = []
        created_classes_set = set()
        seen_class_roll = set()
        seen_uid = set()
        password_col_ignored = False
        filled_rows_count = 0

        with get_conn(auto_sync=not is_dry) as conn:
            cls_rows = conn.execute("SELECT id, class_name, section, is_active FROM classes").fetchall()
            cls_map = {(r["class_name"].strip().lower(), r["section"].strip().upper()): r for r in cls_rows}
            existing_rolls = set()
            for r in conn.execute("SELECT class_id, roll_no FROM students").fetchall():
                existing_rolls.add((r["class_id"], int(r["roll_no"])))
            existing_uids = {str(r[0]).strip().upper() for r in conn.execute("SELECT student_uid FROM students WHERE student_uid IS NOT NULL").fetchall()}

            for row_no, r in rows:
                cname = _pick_col(r, "class_name", "class", "cls", "grade")
                sec = _pick_col(r, "section", "sec", "stream").upper()
                roll_raw = _pick_col(r, "roll_no", "roll", "roll_number")
                sname = _pick_col(r, "name", "student_name", "full_name")
                bsid = _pick_col(r, "banglar_shiksha_id", "bsid", "banglar_shiksha")
                phone = _pick_col(r, "guardian_phone", "phone", "mobile", "contact")
                pw_raw = _pick_col(r, "password", "pw")

                # Silently skip untouched pre-filled template rows (only class_name/section set)
                if not roll_raw and not sname and not bsid and not phone:
                    continue
                filled_rows_count += 1
                if pw_raw:
                    password_col_ignored = True

                if not cname or not sname or not roll_raw:
                    skipped_items.append({"row": row_no, "name": sname or "—", "reason": "Missing required class_name, roll_no, or name."})
                    continue
                if not sec:
                    skipped_items.append({"row": row_no, "name": sname, "reason": "Missing required section (e.g. A, B, Science, Commerce, Arts)."})
                    continue
                if len(cname) > 60 or len(sname) > 120 or len(bsid) > 40 or len(phone) > 24:
                    skipped_items.append({"row": row_no, "name": sname[:40], "reason": "Field too long (max class 60, name 120, BSID 40, phone 24 chars)."})
                    continue
                if not (1 <= len(sec) <= 12):
                    skipped_items.append({"row": row_no, "name": sname, "reason": f"Section '{sec}' must be 1–12 chars."})
                    continue
                try:
                    roll_no = _parse_strict_positive_int(roll_raw)
                except Exception:
                    skipped_items.append({"row": row_no, "name": sname, "reason": f"Invalid roll_no '{roll_raw}' (must be a positive whole number)."})
                    continue

                ckey = (cname.lower(), sec)
                crow = cls_map.get(ckey)
                cls_lbl = f"{cname}-{sec}"

                # Strict CT section-scoped enforcement (blocks other sections & auto-create)
                if not is_head:
                    if not crow:
                        skipped_items.append({"row": row_no, "name": sname, "reason": f"Blocked: Class '{cls_lbl}' does not exist (CTs cannot create classes)."})
                        continue
                    if int(crow["id"]) not in ct_ids:
                        skipped_items.append({"row": row_no, "name": sname, "reason": f"Blocked: '{cls_lbl}' is not your assigned Class Teacher section."})
                        continue

                if target_cid is not None:
                    if not crow or int(crow["id"]) != target_cid:
                        skipped_items.append({"row": row_no, "name": sname, "reason": f"Skipped: '{cls_lbl}' does not match the selected section template."})
                        continue

                if crow and not crow["is_active"]:
                    skipped_items.append({"row": row_no, "name": sname, "reason": f"Class '{cls_lbl}' is archived."})
                    continue
                if crow and (crow["id"], roll_no) in existing_rolls:
                    skipped_items.append({"row": row_no, "name": sname, "reason": f"Duplicate: {cls_lbl} Roll {roll_no} already exists."})
                    continue
                if (ckey, roll_no) in seen_class_roll:
                    skipped_items.append({"row": row_no, "name": sname, "reason": f"Duplicate in file: {cls_lbl} Roll {roll_no}."})
                    continue

                uid = _gen_student_uid_for_class(cname, sec, roll_no)
                if uid.upper() in existing_uids or uid.upper() in seen_uid:
                    skipped_items.append({"row": row_no, "name": sname, "reason": f"Student ID '{uid}' already exists (Option 2B)."})
                    continue

                if not crow and ckey not in created_classes_set:
                    created_classes_set.add(ckey)
                    classes_to_create.append(cls_lbl)

                seen_class_roll.add((ckey, roll_no))
                seen_uid.add(uid.upper())
                valid_items.append({
                    "row": row_no,
                    "class_name": cname,
                    "section": sec,
                    "class_label": cls_lbl,
                    "roll_no": roll_no,
                    "name": sname,
                    "banglar_shiksha_id": bsid,
                    "guardian_phone": phone,
                    "student_uid": uid,
                })

            if filled_rows_count == 0:
                raise HTTPException(status_code=400, detail="No student rows filled in the file. Enter at least one student's roll number and name.")

        # Compute 1-hash-per-batch bcrypt(12) OUTSIDE the DB lock so concurrent school reads are never blocked!
        batch_pw_hash = ""
        aes_key = b""
        if not is_dry and valid_items:
            batch_pw_hash = _hash_password(DEFAULT_STUDENT_PASSWORD)
            aes_key = _student_aes_key()

        imported_count = 0
        if not is_dry and valid_items:
            with get_conn(auto_sync=True) as conn:
                cls_rows = conn.execute("SELECT id, class_name, section, is_active FROM classes").fetchall()
                cls_map = {(r["class_name"].strip().lower(), r["section"].strip().upper()): r for r in cls_rows}
                for item in valid_items:
                    ckey = (item["class_name"].lower(), item["section"])
                    crow = cls_map.get(ckey)
                    if not crow:
                        cur_c = conn.execute(
                            """INSERT INTO classes (class_name, section, class_teacher_id, room_no, next_class_label, is_active)
                               VALUES (?, ?, NULL, '', 'Passed Out', 1)""",
                            (item["class_name"], item["section"]),
                        )
                        cid = cur_c.lastrowid
                        cls_map[ckey] = {"id": cid, "class_name": item["class_name"], "section": item["section"], "is_active": 1}
                    else:
                        cid = crow["id"]
                    ct_b64, nonce_b64 = _encrypt_token(DEFAULT_STUDENT_PASSWORD, aes_key)
                    try:
                        conn.execute(
                            """INSERT INTO students (class_id, roll_no, name, banglar_shiksha_id, guardian_phone,
                               student_uid, student_pw_hash, student_pw_enc, student_pw_nonce, student_sv, is_active)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)""",
                            (cid, item["roll_no"], item["name"], item["banglar_shiksha_id"], item["guardian_phone"],
                             item["student_uid"], batch_pw_hash, ct_b64, nonce_b64),
                        )
                        imported_count += 1
                    except sqlite3.IntegrityError:
                        skipped_items.append({"row": item["row"], "name": item["name"], "reason": f"Conflict: {item['class_label']} Roll {item['roll_no']} or ID '{item['student_uid']}' already exists."})
                log_audit(
                    user, "BULK_IMPORT_STUDENTS", f"{imported_count} students",
                    after={
                        "imported": imported_count,
                        "skipped": len(skipped_items),
                        "auto_created_classes": classes_to_create,
                        "target_class_id": target_cid,
                        "password_col_ignored": password_col_ignored,
                        "batch_single_hash": True,
                    },
                    ip_hint=ip, device_hint=ua, conn=conn,
                )

        elapsed_ms = int((time.monotonic() - t0) * 1000)
        # Never return plaintext passwords inside bulk preview/response JSON
        preview_valid = [
            {
                "row": it["row"],
                "class_label": it["class_label"],
                "roll_no": it["roll_no"],
                "name": it["name"],
                "student_uid": it["student_uid"],
                "password_mode": "learner1234",
            }
            for it in valid_items
        ]
        return {
            "status": "ok",
            "dry_run": is_dry,
            "total_rows": filled_rows_count,
            "valid_count": len(valid_items),
            "imported_count": imported_count,
            "skipped_count": len(skipped_items),
            "auto_created_classes": classes_to_create,
            "password_forced_default": True,
            "password_column_ignored": password_col_ignored,
            "elapsed_ms": elapsed_ms,
            "valid": preview_valid,
            "skipped": skipped_items,
        }

    return await asyncio.to_thread(_run)


@app.post("/api/teachers/bulk-import")
async def api_bulk_import_teachers(
    request: Request,
    file: UploadFile = File(...),
    dry_run: str = Form("0"),
    user: dict = Depends(require_super_admin),
):
    """Q57/Q58: Admin-ONLY (matches Add Teacher Q12/Q13), max 25 teachers/batch so Render Free stays responsive,
    Q1=A skip duplicates, Q3=A explicit password min 8 chars / <=72 UTF-8 bytes, bcrypt computed outside DB lock."""
    ip, ua = _client_meta(request)
    is_dry = str(dry_run or "0").strip().lower() in ("1", "true", "yes")
    raw = await file.read()
    rows = _parse_bulk_table_bytes(file.filename or "teachers.csv", raw, max_rows=MAX_TEACHER_BULK_ROWS)

    def _run():
        valid_items: List[Dict[str, Any]] = []
        skipped_items: List[Dict[str, Any]] = []
        seen_codes = set()
        seen_users = set()

        with get_conn(auto_sync=False) as conn:
            post_rows = conn.execute(
                "SELECT id, name, is_head_role, is_super_admin, COALESCE(is_inspector, 0) AS is_inspector FROM posts WHERE is_active=1"
            ).fetchall()
            post_map = {r["name"].strip().lower(): r for r in post_rows}
            existing_codes = {str(r[0]).strip().upper() for r in conn.execute("SELECT short_code FROM teachers").fetchall()}
            existing_users = {str(r[0]).strip().lower() for r in conn.execute("SELECT username FROM users").fetchall()}

            for row_no, r in rows:
                name = _pick_col(r, "name", "teacher_name", "full_name")
                sc = _pick_col(r, "short_code", "code").upper()
                desig = _pick_col(r, "designation", "post", "role") or "Assistant Teacher"
                subjects = _pick_col(r, "subjects", "subject")
                uname = _pick_col(r, "username", "login_username", "user")
                pw = _pick_col(r, "password", "login_password", "pass", "pw")
                phone = _pick_col(r, "phone", "mobile", "contact")
                mp_raw = _pick_col(r, "max_periods_per_week", "max_periods") or "28"

                if not name or not (1 <= len(sc) <= 10):
                    skipped_items.append({"row": row_no, "name": name[:40] or "—", "reason": "Missing name or valid short_code (1–10 chars)."})
                    continue
                if len(name) > 120 or len(phone) > 24:
                    skipped_items.append({"row": row_no, "name": name[:40], "reason": "Field too long (max name 120, phone 24 chars)."})
                    continue
                if not _USERNAME_RE.match(uname):
                    skipped_items.append({"row": row_no, "name": name, "reason": "Username must be 3–40 chars (letters, digits, ., _, -, @; no spaces)."})
                    continue
                if len(pw) < 8:
                    skipped_items.append({"row": row_no, "name": name, "reason": "Password is required (min 8 chars, Q3=A)."})
                    continue
                if len(pw.encode("utf-8")) > 72:
                    skipped_items.append({"row": row_no, "name": name, "reason": "Password is too long (max 72 bytes UTF-8)."})
                    continue
                parsed_subs = [_canonical_subject(s) for s in re.split(r"[,;/]+", subjects or "") if s.strip()]
                if not parsed_subs:
                    skipped_items.append({"row": row_no, "name": name, "reason": "At least one subject is required."})
                    continue
                prow = post_map.get(desig.lower())
                if not prow:
                    skipped_items.append({"row": row_no, "name": name, "reason": f"Post '{desig}' not found or inactive."})
                    continue
                if prow["is_super_admin"] or prow["is_inspector"]:
                    skipped_items.append({"row": row_no, "name": name, "reason": f"Cannot assign non-teaching post '{prow['name']}' via teacher import."})
                    continue
                try:
                    max_p = max(1, min(48, int(float(mp_raw))))
                except Exception:
                    max_p = 28
                if sc in existing_codes or sc in seen_codes:
                    skipped_items.append({"row": row_no, "name": name, "reason": f"Duplicate short_code '{sc}'."})
                    continue
                if uname.lower() in existing_users or uname.lower() in seen_users:
                    skipped_items.append({"row": row_no, "name": name, "reason": f"Duplicate username '{uname}'."})
                    continue

                seen_codes.add(sc)
                seen_users.add(uname.lower())
                valid_items.append({
                    "row": row_no,
                    "name": name,
                    "short_code": sc,
                    "post_id": prow["id"],
                    "post_name": prow["name"],
                    "is_head_role": int(bool(prow["is_head_role"])),
                    "subjects": parsed_subs,
                    "max_periods_per_week": max_p,
                    "phone": phone,
                    "username": uname,
                    "password": pw,
                })

        # Compute bcrypt hashes OUTSIDE the DB lock so school reads/writes never stall!
        pw_hashes: List[str] = []
        if not is_dry and valid_items:
            pw_hashes = [_hash_password(it["password"]) for it in valid_items]

        imported_count = 0
        if not is_dry and valid_items:
            with get_conn(auto_sync=True) as conn:
                for it, pw_hash in zip(valid_items, pw_hashes):
                    try:
                        cur_t = conn.execute(
                            """INSERT INTO teachers (name, short_code, designation, subjects, max_periods_per_week, photo_path, phone, is_active)
                               VALUES (?, ?, ?, ?, ?, '', ?, 1)""",
                            (it["name"], it["short_code"], it["post_name"], json.dumps(it["subjects"], ensure_ascii=False),
                             it["max_periods_per_week"], it["phone"]),
                        )
                        tid = cur_t.lastrowid
                        conn.execute(
                            """INSERT INTO users (username, password_hash, full_name, post_id, teacher_id, is_admin, is_super_admin, is_active, session_version, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, 0, 1, 1, ?)""",
                            (it["username"], pw_hash, it["name"], it["post_id"], tid, it["is_head_role"], now_ist_str()),
                        )
                        imported_count += 1
                    except sqlite3.IntegrityError:
                        skipped_items.append({"row": it["row"], "name": it["name"], "reason": f"Conflict: '{it['short_code']}' or username '{it['username']}' already exists."})
                log_audit(
                    user, "BULK_IMPORT_TEACHERS", f"{imported_count} teachers",
                    after={"imported": imported_count, "skipped": len(skipped_items)},
                    ip_hint=ip, device_hint=ua, conn=conn,
                )

        preview_valid = [
            {
                "row": it["row"],
                "name": it["name"],
                "short_code": it["short_code"],
                "post_name": it["post_name"],
                "username": it["username"],
                "subjects": ", ".join(it["subjects"]),
            }
            for it in valid_items
        ]
        return {
            "status": "ok",
            "dry_run": is_dry,
            "total_rows": len(rows),
            "valid_count": len(valid_items),
            "imported_count": imported_count,
            "skipped_count": len(skipped_items),
            "valid": preview_valid,
            "skipped": skipped_items,
        }

    return await asyncio.to_thread(_run)


# ---------- CT-Locked Daily Attendance ----------
@app.get("/api/attendance/sheet")
def api_get_attendance_sheet(class_id: int, date: str, user: dict = Depends(require_non_inspector)):
    """Q57: Load active students for a class/date with saved P/A/L statuses for the 1-tap attendance grid."""
    date_str = str(date or "").strip()
    if not _is_valid_iso_date(date_str):
        raise HTTPException(status_code=400, detail="Valid calendar date (YYYY-MM-DD) is required.")
    allowed, is_override, reason = _can_edit_module(user, "attendance", class_id=class_id)
    with get_conn() as conn:
        crow = conn.execute("SELECT id, class_name, section FROM classes WHERE id=? AND is_active=1", (class_id,)).fetchone()
        if not crow:
            raise HTTPException(status_code=404, detail="Class not found or inactive.")
        rows = conn.execute(
            """SELECT s.id, s.roll_no, s.name, COALESCE(a.status, '') AS status
               FROM students s
               LEFT JOIN attendance a ON a.student_id=s.id AND a.date=?
               WHERE s.class_id=? AND s.is_active=1
               ORDER BY s.roll_no""",
            (date_str, class_id),
        ).fetchall()
    students = [dict(r) for r in rows]
    marked_count = sum(1 for r in students if r["status"])
    return {
        "status": "ok",
        "class_id": class_id,
        "class_label": f"{crow['class_name']}-{crow['section']}",
        "date": date_str,
        "can_edit": bool(allowed),
        "is_override": bool(is_override),
        "edit_reason": "" if allowed else reason,
        "marked_count": marked_count,
        "students": students,
    }


@app.post("/api/attendance/mark")
async def api_mark_attendance(request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    if isinstance(body.get("class_id"), bool):
        raise HTTPException(status_code=400, detail="Valid numeric class_id and date (YYYY-MM-DD) are required.")
    try:
        class_id = int(body["class_id"])
        date_str = str(body["date"]).strip()
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Valid numeric class_id and date (YYYY-MM-DD) are required.")
    if not _is_valid_iso_date(date_str):
        raise HTTPException(status_code=400, detail="Valid calendar date (YYYY-MM-DD) is required.")
    absent_rolls = body.get("absent_rolls") if body.get("absent_rolls") is not None else []
    late_rolls = body.get("late_rolls") if body.get("late_rolls") is not None else []
    if not isinstance(absent_rolls, list) or not isinstance(late_rolls, list):
        raise HTTPException(status_code=400, detail="absent_rolls and late_rolls must be lists of roll numbers.")
    for lst in (absent_rolls, late_rolls):
        for rv in lst:
            if isinstance(rv, bool) or not isinstance(rv, int) or rv < 1:
                raise HTTPException(status_code=400, detail="Roll numbers must be positive whole integers.")
    def _run_att():
        allowed, is_override, reason = _can_edit_module(user, "attendance", class_id=class_id)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)
        with get_conn() as conn:
            crow = conn.execute("SELECT class_name, section FROM classes WHERE id=? AND is_active=1", (class_id,)).fetchone()
            if not crow:
                raise HTTPException(status_code=404, detail="Class not found or inactive.")
        res = record_student_attendance(crow["class_name"], crow["section"], date_str, absent_rolls, late_rolls)
        if res.get("status") != "ok":
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to save attendance."))
        action = "EMERGENCY_OVERRIDE_ATTENDANCE" if is_override else "MARK_ATTENDANCE"
        log_audit(user, action, f"{crow['class_name']}-{crow['section']} @ {date_str}", after={"absent_rolls": absent_rolls, "late_rolls": late_rolls, "override": is_override}, ip_hint=ip, device_hint=ua)
        res["is_override"] = is_override
        return res

    return await asyncio.to_thread(_run_att)

# ---------- Manual First Routine Grid (Q2 — zero silent clashes!) ----------
@app.get("/api/routine/grid")
def api_routine_grid(class_id: int, user: dict = Depends(get_current_user)):
    with get_conn() as conn:
        crow = conn.execute("SELECT id, class_name, section, room_no FROM classes WHERE id=?", (class_id,)).fetchone()
        if not crow:
            raise HTTPException(status_code=404, detail="Class not found.")
        rows = conn.execute(
            """SELECT r.day_of_week, r.period_no, r.subject, r.teacher_id, t.name AS teacher_name, t.short_code, t.is_active AS teacher_active
               FROM routines r JOIN teachers t ON r.teacher_id=t.id WHERE r.class_id=?""",
            (class_id,),
        ).fetchall()
    return {"status": "ok", "class": dict(crow), "cells": [dict(r) for r in rows]}

@app.post("/api/routine/cell")
async def api_save_routine_cell(request: Request, user: dict = Depends(require_head_role)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    if any(isinstance(body.get(k), bool) for k in ("class_id", "period_no", "teacher_id")):
        raise HTTPException(status_code=400, detail="Valid class_id, day_of_week, period_no, and optional teacher_id are required.")
    try:
        class_id = int(body["class_id"])
        day = str(body["day_of_week"]).strip()
        period_no = int(body["period_no"])
        teacher_id = int(body["teacher_id"]) if body.get("teacher_id") else None
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Valid class_id, day_of_week, period_no, and optional teacher_id are required.")
    if day not in ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat"):
        raise HTTPException(status_code=400, detail="day_of_week must be Mon, Tue, Wed, Thu, Fri, or Sat.")
    max_p = 4 if day == "Sat" else 8
    if not (1 <= period_no <= max_p):
        raise HTTPException(status_code=400, detail=f"period_no for {day} must be between 1 and {max_p}.")
    subject = str(body.get("subject", "")).strip()

    def _run():
        with get_conn() as conn:
            if not conn.execute("SELECT 1 FROM classes WHERE id=? AND is_active=1", (class_id,)).fetchone():
                raise HTTPException(status_code=404, detail="Class/Section not found or inactive.")
            old = conn.execute(
                "SELECT subject, teacher_id FROM routines WHERE class_id=? AND day_of_week=? AND period_no=?",
                (class_id, day, period_no),
            ).fetchone()
            before = dict(old) if old else {}
            if not subject or not teacher_id:
                conn.execute("DELETE FROM routines WHERE class_id=? AND day_of_week=? AND period_no=?", (class_id, day, period_no))
                log_audit(user, "ROUTINE_CELL_CLEARED", f"class#{class_id} {day} P{period_no}", before=before, after={}, ip_hint=ip, device_hint=ua, conn=conn)
                return {"status": "ok", "cleared": True}

            trow = conn.execute("SELECT id, designation FROM teachers WHERE id=? AND is_active=1", (teacher_id,)).fetchone()
            if not trow:
                raise HTTPException(status_code=400, detail="Selected teacher not found or inactive.")
            if str(trow["designation"]).upper() == "ADMIN":
                raise HTTPException(status_code=400, detail="Admin is non-teaching and cannot be assigned to routines.")
            clash = conn.execute(
                """SELECT c.class_name, c.section FROM routines r JOIN classes c ON r.class_id=c.id
                   WHERE r.teacher_id=? AND r.day_of_week=? AND r.period_no=? AND r.class_id!=?""",
                (teacher_id, day, period_no, class_id),
            ).fetchone()
            if clash:
                raise HTTPException(
                    status_code=409,
                    detail=f"Teacher clash! Already assigned to {clash['class_name']}-{clash['section']} on {day} Period {period_no}.",
                )
            conn.execute(
                """INSERT INTO routines (class_id, day_of_week, period_no, subject, teacher_id)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(class_id, day_of_week, period_no) DO UPDATE SET
                     subject=excluded.subject, teacher_id=excluded.teacher_id""",
                (class_id, day, period_no, _canonical_subject(subject), teacher_id),
            )
            log_audit(user, "ROUTINE_CELL_UPDATED", f"class#{class_id} {day} P{period_no}", before=before, after={"subject": subject, "teacher_id": teacher_id}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok"}

    return await asyncio.to_thread(_run)

def _redact_sensitive_tool_output(user: dict, tool_name: str, res: dict) -> dict:
    """Enforce teacher phone & guardian_phone privacy (Q15 = A) across direct & AI tool outputs."""
    if not isinstance(res, dict) or user.get("is_admin"):
        return res
    if tool_name == "list_teachers" and isinstance(res.get("teachers"), list):
        for t in res["teachers"]:
            t["phone"] = ""
    elif tool_name == "list_students" and isinstance(res.get("students"), list):
        ct_ids = set(user.get("ct_class_ids", []))
        with get_conn() as conn:
            cmap = {f"{r['class_name']}-{r['section']}".lower(): r["id"] for r in conn.execute("SELECT id, class_name, section FROM classes WHERE is_active=1 ORDER BY id").fetchall()}
        kept_students = []
        for s in res["students"]:
            cid = cmap.get(f"{s.get('class_name','')}-{s.get('section','')}".lower())
            if cid in ct_ids:
                kept_students.append(s)
        res["students"] = kept_students
        res["total_students"] = len(kept_students)
    elif tool_name == "get_attendance_report":
        with get_conn() as conn:
            crow = _find_class_row(conn, str(res.get("class", "")))
        if not crow or crow["id"] not in user.get("ct_class_ids", []):
            for grp_key in ("students", "chronic_absentees_below_75pct"):
                for rec in (res.get(grp_key) or []):
                    if isinstance(rec, dict):
                        rec["guardian_phone"] = ""
    elif tool_name == "get_syllabus_summary" and isinstance(res.get("records"), list):
        # Q19: regular teachers see only their own subjects or CT sections
        user_subs = {_canonical_subject(s).lower() for s in user.get("subjects", [])}
        ct_ids = set(user.get("ct_class_ids", []))
        with get_conn() as conn:
            cmap = {f"{r['class_name']}-{r['section']}".lower(): r["id"] for r in conn.execute("SELECT id, class_name, section FROM classes WHERE is_active=1 ORDER BY id").fetchall()}
        kept = [
            rec for rec in res["records"]
            if _canonical_subject(str(rec.get("subject", ""))).lower() in user_subs
            or cmap.get(f"{rec.get('class_name','')}-{rec.get('section','')}".lower()) in ct_ids
        ]
        res["records"] = kept
        res["total_chapters"] = len(kept)
        res["completed"] = sum(1 for rec in kept if rec.get("status") == "Completed")
        res["completion_pct"] = round((res["completed"] / len(kept)) * 100.0, 1) if kept else 0.0
    return res

def _enforce_server_tool_args(user: dict, tool_name: str, args: dict) -> dict:
    """Enforce server-owned arguments that neither client nor AI may override (Q42 = A, H-C2)."""
    clean = dict(args or {})
    if tool_name == "export_invigilation_roster_pdf":
        # Strictly strip any client/AI-supplied include_phone; only Head roles see teacher phones!
        clean["include_phone"] = bool(user.get("is_admin"))
    if tool_name in ("export_routine_pdf", "export_invigilation_roster_pdf", "export_notice_pdf", "export_report_card_pdf"):
        if not user.get("is_admin"):
            clean.pop("school_name", None)
        elif "school_name" in clean and clean["school_name"] is not None:
            clean["school_name"] = str(clean["school_name"]).strip()[:120]
    return clean


# ---------- Direct Tool Calls (RBAC-checked!) ----------
@app.post("/api/tools/call")
async def api_call_tool(request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    tname = str(body.get("tool", "")).strip()
    args = body.get("args") if body.get("args") is not None else {}
    if not isinstance(args, dict):
        raise HTTPException(status_code=400, detail="'args' must be a JSON object.")

    def _run_tool():
        allowed, is_override, reason = _check_tool_permission(user, tname, args)
        if not allowed:
            raise HTTPException(status_code=403, detail=reason)
        safe_args = _enforce_server_tool_args(user, tname, args)
        res, _ = execute_tool(tname, safe_args)
        _record_pdf_metadata(tname, safe_args, res, user)
        res = _redact_sensitive_tool_output(user, tname, res)
        act_lbl = f"EMERGENCY_OVERRIDE:{tname}" if is_override else f"TOOL:{tname}"
        log_audit(user, act_lbl, str(safe_args.get("class_name") or safe_args.get("exam_name") or ""), after={"status": res.get("status"), "args": safe_args}, ip_hint=ip, device_hint=ua)
        return res

    return await asyncio.to_thread(_run_tool)

# ---------- AI Assistant WITH STRICT PERMISSION GATE (Zero unpermitted writes, Q2!) ----------

@app.post("/api/ai/chat")
async def api_ai_chat(request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    # Per-user AI quota guard (Q44 = A): 12 requests/min per account
    _check_rate_limit(f"ai:{user['school_code']}:{user['id']}", max_hits=12, window_sec=60)
    body = await _read_json_obj(request)
    message = str(body.get("message", "")).strip()
    raw_history = body.get("history")
    if not message:
        raise HTTPException(status_code=400, detail="Message cannot be empty.")
    if len(message) > 4000:
        raise HTTPException(status_code=400, detail="Message is too long (max 4000 characters).")
    if raw_history is not None and not isinstance(raw_history, list):
        raise HTTPException(status_code=400, detail="'history' must be a list.")
    history = [
        {"role": str(m.get("role", "")), "content": str(m.get("content", ""))[:2000]}
        for m in (raw_history or [])[-8:]
        if isinstance(m, dict) and m.get("role") in ("user", "assistant")
    ]

    if get_ai_client() is None:
        raise HTTPException(status_code=503, detail="No AI API key configured in Render Environment Variables (add GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, or AI_API_KEY). All direct school forms still work 100%.")
    pending_proposals = []

    def _gated_exec(name, raw_args):
        if isinstance(raw_args, str):
            try:
                parsed = json.loads(raw_args) if raw_args.strip() else {}
            except Exception as je:
                return {"status": "error", "error": f"Malformed JSON arguments for '{name}': {je}. Please retry with valid JSON."}, []
        elif isinstance(raw_args, dict):
            parsed = dict(raw_args)
        else:
            return {"status": "error", "error": f"Arguments for '{name}' must be a JSON object."}, []
        if not isinstance(parsed, dict):
            return {"status": "error", "error": f"Arguments for '{name}' must be a JSON object."}, []
        # Enforce centralized RBAC + server-owned args on EVERY tool call without mutating globals!
        allowed, is_override, reason = _check_tool_permission(user, name, parsed)
        if not allowed:
            return {"status": "error", "error": f"Permission denied: {reason}"}, []
        parsed = _enforce_server_tool_args(user, name, parsed)
        if name in WRITE_TOOLS:
            if len(pending_proposals) >= 3:
                return {"status": "error", "error": "Max 3 pending proposals allowed per message. Wait for user confirmation."}, []
            pid = secrets.token_urlsafe(10)
            tag = " [EMERGENCY OVERRIDE]" if is_override else ""
            warn = " [REPLACES existing routine for target classes]" if name == "generate_master_routine" else ""
            preview = f"Execute '{name}'{tag}{warn} with arguments: {json.dumps(parsed, ensure_ascii=False)}"
            with get_conn() as conn:
                pend_cnt = conn.execute("SELECT COUNT(*) FROM ai_pending_actions WHERE user_id=? AND status='pending'", (user["id"],)).fetchone()[0]
                if pend_cnt >= 10:
                    return {"status": "error", "error": "You already have 10 pending proposals. Approve or cancel them before creating more."}, []
                conn.execute(
                    """INSERT INTO ai_pending_actions (proposal_id, user_id, tool_name, args_json, preview_text, status, created_at)
                       VALUES (?, ?, ?, ?, ?, 'pending', ?)""",
                    (pid, user["id"], name, json.dumps(parsed, ensure_ascii=False), preview, now_ist_str()),
                )
                conn.commit()
            pending_proposals.append({"proposal_id": pid, "tool": name, "args": parsed, "preview": preview, "is_override": is_override})
            return {
                "status": "pending_approval",
                "message": "STOP! This action modifies school data and has NOT been executed yet. Inform the user it awaits their explicit Approve & Apply click.",
                "proposal_id": pid,
            }, []
        res, files = execute_tool(name, parsed)
        res = _redact_sensitive_tool_output(user, name, res)
        return res, files

    try:
        reply, trace, files = await asyncio.to_thread(run_agent, message, history, 8, 0.1, _gated_exec)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI engine temporarily unavailable ({type(exc).__name__}). Retry in a few seconds.")
    reply = re.sub(r"<think>.*?</think>", "", str(reply or ""), flags=re.DOTALL).strip()
    if not reply:
        reply = "Waiting for your approval on the proposed change below." if pending_proposals else "Done."
    log_audit(user, "AI_CHAT", message[:100], details={"pending_count": len(pending_proposals)}, ip_hint=ip, device_hint=ua)
    return {
        "status": "ok",
        "engine": agent_mod.get_active_model_name() if hasattr(agent_mod, "get_active_model_name") else MODEL_NAME,
        "reply": reply,
        "pending_approvals": pending_proposals,
        "tool_trace": [{k: v for k, v in t.items() if k != "result"} for t in trace],
        "generated_files": [Path(f).name for f in files],
    }

@app.post("/api/ai/approve/{proposal_id}")
def api_ai_approve(proposal_id: str, request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        p = conn.execute("SELECT * FROM ai_pending_actions WHERE proposal_id=?", (proposal_id,)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="Proposal not found.")
        if p["user_id"] != user["id"] and not user.get("is_super_admin"):
            raise HTTPException(status_code=403, detail="Only the requesting user can approve this action.")
        if p["status"] != "pending":
            raise HTTPException(status_code=400, detail=f"Proposal already {p['status']}.")
        # Expire proposals older than 15 minutes (security hardening!)
        try:
            created_dt = datetime.datetime.strptime(p["created_at"], "%Y-%m-%d %H:%M:%S")
            now_dt = now_ist().replace(tzinfo=None)
            if (now_dt - created_dt).total_seconds() > 900:
                conn.execute("UPDATE ai_pending_actions SET status='expired' WHERE proposal_id=?", (proposal_id,))
                conn.commit()
                raise HTTPException(status_code=410, detail="Proposal expired after 15 minutes. Ask the AI again.")
        except HTTPException:
            raise
        except Exception:
            pass
        # Atomically claim pending -> executing so concurrent requests can NEVER double-execute!
        claimed = conn.execute(
            "UPDATE ai_pending_actions SET status='executing' WHERE proposal_id=? AND status='pending' RETURNING tool_name, args_json",
            (proposal_id,),
        ).fetchone()
        if not claimed:
            raise HTTPException(status_code=409, detail="Proposal is already being processed or completed.")
        tname = claimed["tool_name"]
        args = json.loads(claimed["args_json"])

    # Enforce strict centralized RBAC + server-owned args across ALL write tools before execution!
    allowed, is_override, reason = _check_tool_permission(user, tname, args)
    if not allowed:
        with get_conn() as conn:
            conn.execute("UPDATE ai_pending_actions SET status='denied' WHERE proposal_id=?", (proposal_id,))
        raise HTTPException(status_code=403, detail=reason)

    safe_args = _enforce_server_tool_args(user, tname, args)
    try:
        res, files = execute_tool(tname, safe_args)
    except Exception:
        with get_conn() as conn:
            conn.execute("UPDATE ai_pending_actions SET status='failed' WHERE proposal_id=?", (proposal_id,))
        raise
    _record_pdf_metadata(tname, safe_args, res, user)
    res = _redact_sensitive_tool_output(user, tname, res)
    final_status = "failed" if (isinstance(res, dict) and res.get("status") == "error") else "approved"
    with get_conn() as conn:
        conn.execute("UPDATE ai_pending_actions SET status=? WHERE proposal_id=?", (final_status, proposal_id))
        conn.commit()
    act_lbl = f"AI_APPROVED_OVERRIDE:{tname}" if is_override else f"AI_APPROVED:{tname}"
    log_audit(user, act_lbl, proposal_id, after={"args": safe_args, "status": res.get("status"), "override": is_override}, ip_hint=ip, device_hint=ua)
    return {"status": "ok", "tool": tname, "result": res, "generated_files": [Path(f).name for f in files]}

@app.post("/api/ai/cancel/{proposal_id}")
def api_ai_cancel(proposal_id: str, request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        p = conn.execute("SELECT * FROM ai_pending_actions WHERE proposal_id=?", (proposal_id,)).fetchone()
        if not p or (p["user_id"] != user["id"] and not user.get("is_super_admin")):
            raise HTTPException(status_code=404, detail="Proposal not found.")
        updated = conn.execute(
            "UPDATE ai_pending_actions SET status='cancelled' WHERE proposal_id=? AND status='pending' RETURNING proposal_id",
            (proposal_id,),
        ).fetchone()
        if not updated:
            raise HTTPException(status_code=409, detail=f"Proposal already {p['status']} and cannot be cancelled.")
        log_audit(user, "AI_CANCELLED", proposal_id, ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok"}

# ---------- Session Rollover, Promotion & Read-Only Archives (Q3/Q10/Q14!) ----------
@app.get("/api/sessions")
def api_list_sessions(user: dict = Depends(require_head_or_inspector)):
    meta = get_active_store().load_session_meta()
    with get_conn() as conn:
        pending_cnt = conn.execute("SELECT COUNT(*) FROM students WHERE is_active=1 AND promotion_decision='Pending'").fetchone()[0]
    return {"status": "ok", "current_session": meta["current_session"], "sessions": meta["sessions"], "pending_promotion_count": pending_cnt}

@app.post("/api/sessions/promotion-decision")
async def api_promotion_decision(request: Request, user: dict = Depends(require_non_inspector)):
    """CT hand-picks each student's promotion status (Q3)."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    if isinstance(body.get("student_id"), bool):
        raise HTTPException(status_code=400, detail="Valid numeric student_id is required.")
    try:
        student_id = int(body["student_id"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Valid numeric student_id is required.")
    decision = str(body.get("decision", "")).strip()
    if decision not in ("Pending", "Promote", "Retain", "Passed Out"):
        raise HTTPException(status_code=400, detail="Decision must be Pending, Promote, Retain, or Passed Out.")

    def _run():
        with get_conn() as conn:
            s = conn.execute("SELECT id, name, class_id, promotion_decision FROM students WHERE id=? AND is_active=1", (student_id,)).fetchone()
            if not s:
                raise HTTPException(status_code=404, detail="Student not found.")
            allowed, is_override, reason = _can_edit_module(user, "promotion", class_id=s["class_id"])
            if not allowed:
                raise HTTPException(status_code=403, detail=reason)
            conn.execute("UPDATE students SET promotion_decision=? WHERE id=?", (decision, student_id))
            log_audit(user, "PROMOTION_DECISION", s["name"], before={"decision": s["promotion_decision"]}, after={"decision": decision, "override": is_override}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "student_id": student_id, "decision": decision}

    return await asyncio.to_thread(_run)

@app.post("/api/sessions/complete")
async def api_complete_session(request: Request, user: dict = Depends(require_super_admin)):
    """Freeze old session folder untouched in Google Drive & create brand new Drive folder (Q3/Q10/Q14)."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    new_label = _safe_session_label(body.get("new_session_label", ""))
    return await asyncio.to_thread(_execute_session_rollover_sync, user, new_label, ip, ua)


def _execute_session_rollover_sync(user: dict, new_label: str, ip: str, ua: str) -> dict:
    with _school_rollover_lock(user['school_code']):
        old_session = get_current_session()
        meta_check = get_active_store().load_session_meta(force_refresh=True)
        existing_labels = {s.get("label") for s in meta_check.get("sessions", [])}
        if not new_label or new_label == old_session or new_label in existing_labels:
            raise HTTPException(status_code=400, detail="Choose a new unique session label (e.g., 2027 or 2027-28).")

        old_db = ensure_db_ready(old_session)
        get_active_store().checkpoint_and_sync_db(old_db, label=old_session)

        with get_readonly_conn(old_db) as old_conn:
            school_row = dict(old_conn.execute("SELECT * FROM school_settings WHERE id=1").fetchone())
            posts_rows = [dict(r) for r in old_conn.execute("SELECT * FROM posts WHERE is_active=1").fetchall()]
            teachers_rows = [dict(r) for r in old_conn.execute("SELECT * FROM teachers WHERE is_active=1").fetchall()]
            users_rows = [dict(r) for r in old_conn.execute("SELECT * FROM users WHERE is_active=1").fetchall()]
            classes_rows = [dict(r) for r in old_conn.execute("SELECT * FROM classes WHERE is_active=1").fetchall()]
            students_rows = [dict(r) for r in old_conn.execute("SELECT * FROM students WHERE is_active=1").fetchall()]

        # Q22: BLOCK Complete Session until EVERY active student is marked Promote / Retain / Passed Out!
        pending_students = [s for s in students_rows if s["promotion_decision"] == "Pending"]
        if pending_students:
            cls_lbl_map = {c["id"]: f"{c['class_name']}-{c['section']}" for c in classes_rows}
            sample = ", ".join(sorted({cls_lbl_map.get(s["class_id"], "?") for s in pending_students})[:6])
            raise HTTPException(
                status_code=409,
                detail=f"Cannot complete session: {len(pending_students)} student(s) are still marked Pending ({sample}). Have each Class Teacher mark Promote, Retain, or Passed Out first.",
            )

        new_db_tmp = get_active_store().create_new_temp_db()
        try:
            init_db(target_db_path=new_db_tmp, session_label=new_label, sync_to_drive=False)

            with get_conn(new_db_tmp, auto_sync=False) as nc:
                nc.execute(
                    "UPDATE school_settings SET school_name=?, address=?, dise_code=?, academic_session=?, setup_completed=1, global_session_epoch=? WHERE id=1",
                    (school_row["school_name"], school_row["address"], school_row["dise_code"], new_label, int(school_row["global_session_epoch"]) + 1),
                )
                post_id_map = {}
                for p in posts_rows:
                    nc.execute(
                        "INSERT OR IGNORE INTO posts (name, description, is_head_role, is_super_admin, is_inspector, is_default, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
                        (p["name"], p["description"], p["is_head_role"], p["is_super_admin"], p.get("is_inspector", 0), p["is_default"]),
                    )
                    post_id_map[p["id"]] = nc.execute("SELECT id FROM posts WHERE name=?", (p["name"],)).fetchone()["id"]

                teacher_id_map = {}
                for t in teachers_rows:
                    new_photo = ""
                    if t["photo_path"]:
                        raw_pname = Path(str(t["photo_path"]).replace("drive:", "")).name
                        copied_name = get_active_store().copy_photo_to_session(raw_pname, old_session, new_label)
                        if copied_name:
                            new_photo = copied_name
                    cur = nc.execute(
                        "INSERT INTO teachers (name, short_code, designation, subjects, max_periods_per_week, photo_path, phone, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
                        (t["name"], t["short_code"], t["designation"], t["subjects"], t["max_periods_per_week"], new_photo, t["phone"]),
                    )
                    teacher_id_map[t["id"]] = cur.lastrowid

                for u in users_rows:
                    nc.execute(
                        """INSERT INTO users (username, full_name, post_id, password_hash, is_admin, is_super_admin, is_active, session_version, teacher_id, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)""",
                        (u["username"], u["full_name"], post_id_map[u["post_id"]], u["password_hash"], u["is_admin"], u["is_super_admin"], teacher_id_map.get(u["teacher_id"]) if u["teacher_id"] else None, now_ist_str()),
                    )

                def _norm_cls_lbl(lbl: str) -> str:
                    return re.sub(r"\s*-\s*", "-", str(lbl or "").strip().lower())

                class_id_map = {}
                label_to_new_class_id = {}
                for c in classes_rows:
                    cur = nc.execute(
                        "INSERT INTO classes (class_name, section, class_teacher_id, room_no, next_class_label, is_active) VALUES (?, ?, ?, ?, ?, 1)",
                        (c["class_name"], c["section"], teacher_id_map.get(c["class_teacher_id"]) if c["class_teacher_id"] else None, c["room_no"], c["next_class_label"]),
                    )
                    class_id_map[c["id"]] = cur.lastrowid
                    label_to_new_class_id[_norm_cls_lbl(f"{c['class_name']}-{c['section']}")] = cur.lastrowid

                promoted_cnt, retained_cnt, pending_retained_cnt, passed_out_cnt, unmapped_kept = 0, 0, 0, 0, 0
                old_cls_by_id = {c["id"]: c for c in classes_rows}
                next_roll_by_cls = {}
                for s in students_rows:
                    dec = s["promotion_decision"]
                    if dec == "Passed Out":
                        passed_out_cnt += 1
                        continue
                    old_c = old_cls_by_id.get(s["class_id"])
                    if not old_c:
                        continue
                    if dec == "Promote":
                        target_lbl = _norm_cls_lbl(old_c["next_class_label"])
                        if not target_lbl or target_lbl == "passed out":
                            passed_out_cnt += 1
                            continue
                        if target_lbl not in label_to_new_class_id:
                            target_cid = class_id_map[s["class_id"]]
                            unmapped_kept += 1
                        else:
                            target_cid = label_to_new_class_id[target_lbl]
                            promoted_cnt += 1
                    else:
                        target_cid = class_id_map[s["class_id"]]
                        if dec == "Pending":
                            pending_retained_cnt += 1
                        else:
                            retained_cnt += 1
                    next_r = next_roll_by_cls.get(target_cid, 1)
                    next_roll_by_cls[target_cid] = next_r + 1
                    nc.execute(
                        """INSERT INTO students (roll_no, name, class_id, banglar_shiksha_id, guardian_phone,
                           student_uid, student_pw_hash, student_pw_enc, student_pw_nonce, student_sv, promotion_decision, is_active)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'Pending', 1)""",
                        (
                            next_r, s["name"], target_cid, s["banglar_shiksha_id"], s["guardian_phone"],
                            s.get("student_uid"), s.get("student_pw_hash", ""), s.get("student_pw_enc", ""), s.get("student_pw_nonce", ""),
                        ),
                    )

            # Upload brand-new session DB FIRST so a network failure NEVER falsely freezes the old session!
            try:
                get_active_store().upload_new_session_db(new_label, new_db_tmp)
            except Exception as e:
                raise HTTPException(status_code=502, detail=f"Could not upload new session '{new_label}' to Google Drive ({type(e).__name__}). Old session '{old_session}' was left untouched.")

            # Only AFTER new DB succeeded, record closing audit entry inside OLD session DB & sync archive!
            log_audit(
                user, "SESSION_CLOSED", f"{old_session} -> {new_label}",
                after={"promoted": promoted_cnt, "retained": retained_cnt, "pending_retained": pending_retained_cnt, "passed_out": passed_out_cnt, "unmapped_kept": unmapped_kept},
                ip_hint=ip, device_hint=ua, db_path=old_db, auto_sync=False,
            )
            get_active_store().checkpoint_and_sync_db(old_db, label=old_session)
        finally:
            get_active_store().remove_temp_file(new_db_tmp)

        meta = get_active_store().load_session_meta()
        for s_entry in meta["sessions"]:
            if s_entry["label"] == old_session:
                s_entry["status"] = "archived"
                s_entry["closed_at"] = now_ist_str()
        meta["sessions"].append({"label": new_label, "status": "active", "created_at": today_ist_iso()})
        meta["current_session"] = new_label
        get_active_store().save_session_meta(meta)
        get_active_store().switch_active_session(new_label)

        log_audit(user, "SESSION_COMPLETED", f"{old_session} -> {new_label}", after={"promoted": promoted_cnt, "retained": retained_cnt, "pending_retained": pending_retained_cnt, "passed_out": passed_out_cnt, "unmapped_kept": unmapped_kept}, ip_hint=ip, device_hint=ua)
        return {"status": "ok", "old_session": old_session, "new_session": new_label, "promoted": promoted_cnt, "retained": retained_cnt, "pending_retained": pending_retained_cnt, "passed_out": passed_out_cnt, "unmapped_kept": unmapped_kept}

@app.get("/api/sessions/archive/{label}/{resource}")
def api_view_archive(label: str, resource: str, request: Request, user: dict = Depends(require_head_or_inspector)):
    """Read-only archived session inspection (Head roles + limited read-only for SI/DI; Q3, Q37, Q46=A)."""
    ip, ua = _client_meta(request)
    safe_lbl = _safe_session_label(label)
    if resource == "pdfs":
        all_pdfs = get_active_store().list_pdfs(safe_lbl)
        if user.get("is_inspector"):
            all_pdfs = [p for p in all_pdfs if p["filename"].startswith(("notice_", "routine_"))]
        rows = [{"filename": p["filename"], "size_kb": p["size_kb"]} for p in all_pdfs]
        return {"status": "ok", "session": safe_lbl, "read_only": True, "resource": "pdfs", "rows": rows}
    if user.get("is_inspector"):
        if resource in ("audit", "chats"):
            raise HTTPException(status_code=403, detail="Audit logs and private chats are restricted to Admin / HM / TIC.")
        queries = {
            "teachers": "SELECT id, name, short_code, designation, subjects FROM teachers WHERE is_active=1",
            "students": "SELECT s.roll_no, s.name, c.class_name || '-' || c.section AS class, s.promotion_decision FROM students s JOIN classes c ON s.class_id=c.id ORDER BY c.id, s.roll_no",
            "mdm": "SELECT date, students_fed_primary, students_fed_upper_primary, rice_kg_used, menu FROM mdm_logs ORDER BY date DESC",
            "diary": """SELECT d.entry_date, c.class_name || '-' || c.section AS class, d.subject, d.entry_type, d.topic, d.body_text, d.author_name, d.author_post
                        FROM diary_entries d JOIN classes c ON d.class_id=c.id WHERE d.is_active=1 ORDER BY d.entry_date DESC, d.id DESC LIMIT 200""",
        }
    else:
        queries = {
            "teachers": "SELECT id, name, short_code, designation, subjects, phone FROM teachers WHERE is_active=1",
            "students": "SELECT s.roll_no, s.name, c.class_name || '-' || c.section AS class, s.banglar_shiksha_id, s.promotion_decision FROM students s JOIN classes c ON s.class_id=c.id ORDER BY c.id, s.roll_no",
            "audit": "SELECT timestamp, actor_name, actor_post, action, target, before_json, after_json, ip_hint, device_hint FROM audit_logs ORDER BY id DESC LIMIT 300",
            "mdm": "SELECT date, students_fed_primary, students_fed_upper_primary, rice_kg_used, menu FROM mdm_logs ORDER BY date DESC",
            "diary": """SELECT d.entry_date, c.class_name || '-' || c.section AS class, d.subject, d.entry_type, d.topic, d.body_text, d.author_name, d.author_post
                        FROM diary_entries d JOIN classes c ON d.class_id=c.id WHERE d.is_active=1 ORDER BY d.entry_date DESC, d.id DESC LIMIT 200""",
            "chats": """SELECT m.created_at_ist, s.name AS student_name, s.student_uid, c.class_name || '-' || c.section AS class,
                               t.name AS teacher_name, m.sender_role, m.sender_name, m.message_text
                        FROM student_teacher_chats m
                        JOIN students s ON m.student_id=s.id
                        JOIN classes c ON s.class_id=c.id
                        JOIN teachers t ON m.teacher_id=t.id
                        ORDER BY m.id DESC LIMIT 300""",
        }
    if resource not in queries:
        raise HTTPException(status_code=400, detail=f"Resource must be one of: {list(queries) + ['pdfs']}")
    tmp_arch = get_active_store().download_archived_db_temp(safe_lbl)
    if not tmp_arch:
        raise HTTPException(status_code=404, detail="Archived session not found.")
    try:
        with get_readonly_conn(tmp_arch) as rconn:
            try:
                rows = [dict(r) for r in rconn.execute(queries[resource]).fetchall()]
            except sqlite3.OperationalError:
                rows = []
    finally:
        get_active_store().remove_temp_file(tmp_arch)
    if resource == "chats" and not user.get("is_inspector"):
        log_audit(user, "ARCHIVE_CHAT_SAFETY_VIEW", safe_lbl, after={"rows": len(rows)}, ip_hint=ip, device_hint=ua)
    return {"status": "ok", "session": safe_lbl, "read_only": True, "resource": resource, "rows": rows}

@app.get("/api/sessions/archive/{label}/pdf/{filename}")
def api_download_archive_pdf(label: str, filename: str, user: dict = Depends(require_head_or_inspector)):
    safe_lbl = _safe_session_label(label)
    if not _is_safe_filename_param(filename) or not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=404, detail="Archived PDF not found.")
    safe_name = filename
    if user.get("is_inspector") and not safe_name.startswith(("notice_", "routine_")):
        raise HTTPException(status_code=403, detail="SI / DI accounts can only download notice and routine PDFs.")
    pdf_bytes = get_active_store().download_pdf_bytes(safe_name, label=safe_lbl)
    if pdf_bytes is None:
        raise HTTPException(status_code=404, detail="Archived PDF not found.")
    log_audit(user, "DOWNLOAD_ARCHIVED_PDF", f"{safe_lbl}/{safe_name}")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )

# ---------- PDFs & Audit Logs ----------
@app.get("/api/pdfs")
def api_list_pdfs(user: dict = Depends(get_current_user)):
    pdfs = get_active_store().list_pdfs()
    visible = [p for p in pdfs if _can_download_pdf(user, p["filename"])]
    return {"status": "ok", "pdfs": visible}

@app.get("/api/pdfs/download/{filename}")
def api_download_pdf(filename: str, user: dict = Depends(get_current_user)):
    if not _is_safe_filename_param(filename) or not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=404, detail="PDF not found.")
    safe_name = filename
    if not _can_download_pdf(user, safe_name):
        raise HTTPException(status_code=403, detail="You do not have permission to download this PDF.")
    pdf_bytes = get_active_store().download_pdf_bytes(safe_name)
    if pdf_bytes is None:
        raise HTTPException(status_code=404, detail="PDF not found.")
    log_audit(user, "DOWNLOAD_PDF", safe_name)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )

@app.get("/api/audit-logs")
def api_get_audit_logs(limit: int = 200, user: dict = Depends(require_head_role)):
    limit = max(1, min(500, int(limit)))
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return {"status": "ok", "logs": [dict(r) for r in rows]}


@app.get("/api/drive/status")
async def api_drive_status(user: dict = Depends(get_current_user)):
    store = get_active_store()
    return {
        "status": "ok",
        "school_code": user["school_code"],
        "mode": store.mode,
        "connected": store.is_configured,
        "linked_email": store.linked_email,
        "oauth_app_configured": oauth_app_configured(),
    }


@app.post("/api/drive/oauth/ticket")
def api_create_drive_oauth_ticket(user: dict = Depends(require_super_admin)):
    """Issue a 60-second single-use ticket for Admin Drive relinking (fixes JWT-in-URL leak!)."""
    ticket = tenant_registry.create_oauth_ticket(user["school_code"], user["id"], ttl_sec=60)
    return {"status": "ok", "ticket": ticket, "school_code": user["school_code"], "expires_in": 60}


# ==============================================================================
# SI & DI INSPECTOR ACCOUNT CREATION & READ-ONLY OVERSIGHT (Q37 = A)
# ==============================================================================
@app.post("/api/inspectors")
async def api_create_inspector(request: Request, user: dict = Depends(require_super_admin)):
    """Admin creates a non-teaching read-only SI or DI oversight account for this school."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    post_name = str(body.get("post_name", "SI")).strip().upper()
    if post_name not in ("SI", "DI"):
        raise HTTPException(status_code=400, detail="Inspector post must be 'SI' or 'DI'.")
    full_name = str(body.get("full_name", "")).strip()
    username = str(body.get("username", "")).strip()
    password = str(body.get("password", ""))
    if not full_name or len(username) < 3 or len(password) < 8:
        raise HTTPException(status_code=400, detail="Full name, username (min 3 chars), and password (min 8 chars) are required.")
    _validate_pw_bytes(password, "Inspector password", min_len=8)

    def _run():
        pw_hash = _hash_password(password)
        with get_conn() as conn:
            prow = conn.execute("SELECT id FROM posts WHERE UPPER(name)=? AND is_active=1", (post_name,)).fetchone()
            if not prow:
                raise HTTPException(status_code=400, detail=f"Post '{post_name}' not found.")
            if conn.execute("SELECT 1 FROM users WHERE LOWER(username)=LOWER(?)", (username,)).fetchone():
                raise HTTPException(status_code=409, detail=f"Username '{username}' is already taken.")
            cur = conn.execute(
                """INSERT INTO users (username, full_name, post_id, password_hash, is_admin, is_super_admin, is_active, session_version, teacher_id, created_at)
                   VALUES (?, ?, ?, ?, 0, 0, 1, 1, NULL, ?)""",
                (username, full_name, prow["id"], pw_hash, now_ist_str()),
            )
            uid = cur.lastrowid
            log_audit(user, "CREATE_INSPECTOR", f"{full_name} ({post_name})", after={"username": username, "post": post_name}, ip_hint=ip, device_hint=ua, conn=conn)
        return {"status": "ok", "user_id": uid, "username": username, "post_name": post_name}

    return await asyncio.to_thread(_run)


@app.get("/api/inspector/overview")
def api_inspector_overview(user: dict = Depends(require_head_or_inspector)):
    """Read-only oversight dashboard for SI, DI, and Head roles (zero private phones/chats/passwords!)."""
    cutoff = _cleanup_expired_mdm_photos()
    with get_conn() as conn:
        t_cnt = conn.execute("SELECT COUNT(*) FROM teachers WHERE is_active=1 AND UPPER(designation)!='ADMIN'").fetchone()[0]
        s_cnt = conn.execute("SELECT COUNT(*) FROM students WHERE is_active=1").fetchone()[0]
        c_cnt = conn.execute("SELECT COUNT(*) FROM classes WHERE is_active=1").fetchone()[0]
        att_rows = conn.execute("SELECT status, COUNT(*) AS cnt FROM attendance GROUP BY status").fetchall()
        att_map = {r["status"]: r["cnt"] for r in att_rows}
        att_total = sum(att_map.values())
        att_pct = round(((att_map.get("P", 0) + att_map.get("L", 0)) / att_total) * 100.0, 1) if att_total else 0.0
        mdm_logs = [dict(r) for r in conn.execute("SELECT date, students_fed_primary, students_fed_upper_primary, rice_kg_used, menu FROM mdm_logs ORDER BY date DESC LIMIT 60").fetchall()]
        mdm_photos = [dict(r) for r in conn.execute("SELECT id, date, filename, size_kb, caption, uploaded_by_name, created_at_ist FROM mdm_photos WHERE is_active=1 AND date >= ? ORDER BY date DESC, id DESC LIMIT 60", (cutoff,)).fetchall()]
        diary = [dict(r) for r in conn.execute(
            """SELECT d.id, d.class_id, d.subject, d.entry_type, d.entry_date, d.book_name, d.page_no, d.topic, d.subtopic,
                      d.body_text, d.attachment_name, d.author_name, d.author_post, d.created_at_ist,
                      c.class_name, c.section
               FROM diary_entries d JOIN classes c ON d.class_id=c.id
               WHERE d.is_active=1 ORDER BY d.entry_date DESC, d.id DESC LIMIT 60"""
        ).fetchall()]
        rec_map = {r["filename"]: r["category"] for r in conn.execute("SELECT filename, category FROM pdf_records").fetchall()}
    notices = [
        p for p in get_active_store().list_pdfs()
        if ((rec_map.get(p["filename"]) in ("notice", "routine")) if p["filename"] in rec_map else p["filename"].startswith(("notice_", "routine_")))
    ]
    return {
        "status": "ok",
        "school": _school_dict(),
        "current_session": get_current_session(),
        "counts": {"teachers": t_cnt, "students": s_cnt, "classes": c_cnt, "attendance_pct": att_pct},
        "mdm_logs": mdm_logs,
        "mdm_photos": mdm_photos,
        "diary": diary,
        "notices": notices,
    }


# ==============================================================================
# CLASS DIARY (CW / HW / Assignments — Q33, Q34=A read-only for students!)
# ==============================================================================
ALLOWED_DIARY_TYPES = {"Classwork", "Homework", "Assignment", "Project", "General Diary", "Activity"}
ALLOWED_DIARY_EXT = {".pdf", ".png", ".jpg", ".jpeg", ".webp"}
MAX_DIARY_BYTES = 5 * 1024 * 1024


@app.get("/api/diary")
def api_list_diary(class_id: Optional[int] = None, subject: str = "", entry_type: str = "", q: str = "", user: dict = Depends(get_current_user)):
    sql = """SELECT d.*, c.class_name, c.section
             FROM diary_entries d JOIN classes c ON d.class_id=c.id
             WHERE d.is_active=1 AND c.is_active=1"""
    params: List[Any] = []
    if class_id is not None:
        sql += " AND d.class_id=?"
        params.append(int(class_id))
    if subject.strip():
        sql += " AND LOWER(d.subject)=LOWER(?)"
        params.append(subject.strip())
    if entry_type.strip():
        sql += " AND LOWER(d.entry_type)=LOWER(?)"
        params.append(entry_type.strip())
    if q.strip():
        like = f"%{q.strip()}%"
        sql += " AND (d.topic LIKE ? OR d.subtopic LIKE ? OR d.body_text LIKE ? OR d.book_name LIKE ?)"
        params.extend([like, like, like, like])
    sql += " ORDER BY d.entry_date DESC, d.id DESC LIMIT 200"
    with get_conn() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
    return {"status": "ok", "entries": rows}


@app.post("/api/diary")
async def api_create_diary(
    request: Request,
    class_id: int = Form(...),
    subject: str = Form(...),
    entry_type: str = Form("Classwork"),
    entry_date: str = Form(""),
    book_name: str = Form(""),
    page_no: str = Form(""),
    topic: str = Form(""),
    subtopic: str = Form(""),
    body_text: str = Form(...),
    attachment: Optional[UploadFile] = File(None),
    user: dict = Depends(require_non_inspector),
):
    ip, ua = _client_meta(request)
    etype = entry_type.strip()
    if etype not in ALLOWED_DIARY_TYPES:
        raise HTTPException(status_code=400, detail=f"Entry type must be one of: {sorted(ALLOWED_DIARY_TYPES)}")
    subj = _canonical_subject(subject.strip())
    edate = entry_date.strip() or today_ist_iso()
    if not _is_valid_iso_date(edate):
        raise HTTPException(status_code=400, detail="Date must be a valid calendar date (YYYY-MM-DD).")
    body = body_text.strip()
    if not body:
        raise HTTPException(status_code=400, detail="Diary description cannot be empty.")

    # Permission: Admin/HM/TIC can post for any class/subject; teachers only own subjects or own CT class
    if not user.get("is_admin"):
        user_subs = {s.lower() for s in user.get("subjects", [])}
        if subj.lower() not in user_subs and int(class_id) not in user.get("ct_class_ids", []):
            raise HTTPException(status_code=403, detail="You can only post diary entries for your own subjects or CT section.")

    def _check_class():
        with get_conn() as conn:
            if not conn.execute("SELECT 1 FROM classes WHERE id=? AND is_active=1", (int(class_id),)).fetchone():
                raise HTTPException(status_code=404, detail="Class/section not found.")

    await asyncio.to_thread(_check_class)

    att_name = ""
    if attachment and attachment.filename:
        ext = Path(attachment.filename).suffix.lower()
        if ext not in ALLOWED_DIARY_EXT:
            raise HTTPException(status_code=400, detail="Diary attachment must be PDF, PNG, JPG, or WEBP.")
        raw = await attachment.read()
        if len(raw) > MAX_DIARY_BYTES:
            raise HTTPException(status_code=400, detail="Attachment exceeds 5 MB limit.")
        if ext == ".pdf":
            if not raw.startswith(b"%PDF-"):
                raise HTTPException(status_code=400, detail="Invalid PDF file.")
            mime = "application/pdf"
        else:
            if not _is_valid_image_bytes(raw):
                raise HTTPException(status_code=400, detail="Invalid image file.")
            mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}[ext]
        ts = now_ist().strftime("%Y%m%d_%H%M%S")
        att_name = f"diary_{class_id}_{_safe_filename(subj, 16)}_{ts}_{secrets.token_hex(3)}{ext}"
        await asyncio.to_thread(get_active_store().upload_session_file, "diary", att_name, raw, mime)

    def _insert_diary():
        with get_conn() as conn:
            cur = conn.execute(
                """INSERT INTO diary_entries
                   (class_id, subject, entry_type, entry_date, book_name, page_no, topic, subtopic, body_text,
                    attachment_name, author_user_id, author_name, author_post, created_at_ist, is_active)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
                (
                    int(class_id), subj, etype, edate, book_name.strip()[:120], page_no.strip()[:60],
                    topic.strip()[:160], subtopic.strip()[:160], body[:2000], att_name,
                    user["id"], user["full_name"], user["post_name"], now_ist_str(),
                ),
            )
            new_eid = cur.lastrowid
            log_audit(user, "POST_DIARY", f"class#{class_id} {subj} ({etype})", after={"entry_id": new_eid, "date": edate}, ip_hint=ip, device_hint=ua, conn=conn)
        return new_eid

    try:
        eid = await asyncio.to_thread(_insert_diary)
    except Exception:
        if att_name:
            await asyncio.to_thread(get_active_store().delete_session_file, "diary", att_name)
        raise
    return {"status": "ok", "id": eid, "attachment_name": att_name}


@app.delete("/api/diary/{entry_id}")
def api_delete_diary(entry_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM diary_entries WHERE id=? AND is_active=1", (entry_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Diary entry not found.")
        if not user.get("is_admin") and row["author_user_id"] != user["id"]:
            raise HTTPException(status_code=403, detail="Only the author or Admin/HM/TIC can remove this diary entry.")
        conn.execute("UPDATE diary_entries SET is_active=0 WHERE id=?", (entry_id,))
        log_audit(user, "DELETE_DIARY", f"entry#{entry_id}", ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok"}


@app.get("/api/diary/attachment/{filename}")
def api_download_diary_attachment(filename: str, user: dict = Depends(get_current_user)):
    if not _is_safe_filename_param(filename):
        raise HTTPException(status_code=404, detail="Attachment not found.")
    safe_name = filename
    with get_conn() as conn:
        ok = conn.execute("SELECT 1 FROM diary_entries WHERE attachment_name=? AND is_active=1", (safe_name,)).fetchone()
    if not ok:
        raise HTTPException(status_code=404, detail="Attachment not found.")
    data = get_active_store().download_session_file_bytes("diary", safe_name)
    if data is None:
        raise HTTPException(status_code=404, detail="Attachment file missing in Drive.")
    ext = Path(safe_name).suffix.lower()
    mime = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext, "application/octet-stream")
    return Response(content=data, media_type=mime, headers={"Content-Disposition": f'inline; filename="{safe_name}"'})


# ==============================================================================
# MID-DAY MEAL (MDM) AUTO-COMPRESSED PHOTO SHARING (Q36 = A, Q43 = 7-day auto-delete!)
# ==============================================================================
MAX_MDM_PHOTO_BYTES = 2 * 1024 * 1024  # Client auto-compresses to ~60-120 KB crisp WebP
MDM_RETENTION_DAYS = 7  # Keeps today + previous 6 calendar days; older permanently deleted!


def _mdm_cutoff_date() -> str:
    return (now_ist().date() - datetime.timedelta(days=MDM_RETENTION_DAYS - 1)).isoformat()


def _cleanup_expired_mdm_photos() -> str:
    """Permanently delete MDM photos older than 7 days from Drive FIRST, then SQLite (Q43, M2 rollover-safe)."""
    cutoff = _mdm_cutoff_date()
    store = get_active_store()
    lbl = store.get_current_session()
    with get_conn() as conn:
        stale_rows = conn.execute(
            "SELECT id, filename FROM mdm_photos WHERE date < ? ORDER BY date ASC LIMIT 10",
            (cutoff,),
        ).fetchall()
    if stale_rows:
        deleted_fnames: List[str] = []
        for r in stale_rows:
            fn = r["filename"]
            if fn and store.delete_session_file("mdm_photos", fn, label=lbl):
                deleted_fnames.append(fn)
        if deleted_fnames:
            ph = ",".join("?" for _ in deleted_fnames)
            with get_conn() as conn:
                if store.get_current_session() == lbl:
                    conn.execute(f"DELETE FROM mdm_photos WHERE filename IN ({ph}) AND date < ?", tuple(deleted_fnames) + (cutoff,))
    return cutoff


@app.get("/api/mdm/photos")
def api_list_mdm_photos(user: dict = Depends(get_current_user)):
    cutoff = _cleanup_expired_mdm_photos()
    with get_conn() as conn:
        rows = [dict(r) for r in conn.execute(
            "SELECT id, date, filename, size_kb, caption, uploaded_by_name, created_at_ist FROM mdm_photos WHERE is_active=1 AND date >= ? ORDER BY date DESC, id DESC LIMIT 120",
            (cutoff,),
        ).fetchall()]
    return {"status": "ok", "photos": rows, "retention_days": MDM_RETENTION_DAYS, "cutoff_date": cutoff}


@app.post("/api/mdm/photos")
async def api_upload_mdm_photo(
    request: Request,
    date: str = Form(""),
    caption: str = Form(""),
    photo: UploadFile = File(...),
    user: dict = Depends(require_non_inspector),
):
    ip, ua = _client_meta(request)
    post_low = (user.get("post_name") or "").lower()
    if not (user.get("is_admin") or "mdm" in post_low or "mid-day" in post_low):
        raise HTTPException(status_code=403, detail="Only MDM In-Charge or Admin/HM/TIC can upload MDM photos.")
    pdate = date.strip() or today_ist_iso()
    if not _is_valid_iso_date(pdate):
        raise HTTPException(status_code=400, detail="Date must be a valid calendar date (YYYY-MM-DD).")
    cutoff = await asyncio.to_thread(_cleanup_expired_mdm_photos)
    if pdate < cutoff:
        raise HTTPException(status_code=400, detail=f"MDM photos are kept for the last {MDM_RETENTION_DAYS} days only (on or after {cutoff}).")
    if pdate > today_ist_iso():
        raise HTTPException(status_code=400, detail="MDM photo date cannot be in the future.")
    ext = Path(photo.filename or "meal.webp").suffix.lower()
    if ext not in (".webp", ".jpg", ".jpeg", ".png"):
        raise HTTPException(status_code=400, detail="Only WEBP/JPG/PNG images allowed.")
    raw = await photo.read()
    if len(raw) > MAX_MDM_PHOTO_BYTES or not _is_valid_image_bytes(raw):
        raise HTTPException(status_code=400, detail="Invalid or oversized MDM photo (max 2 MB after compression).")
    raw, save_ext, mime = await asyncio.to_thread(_compress_mdm_image, raw, ext)
    ts = now_ist().strftime("%Y%m%d_%H%M%S")
    fname = f"mdm_{pdate}_{ts}_{secrets.token_hex(3)}{save_ext}"
    await asyncio.to_thread(get_active_store().upload_session_file, "mdm_photos", fname, raw, mime)
    size_kb = round(len(raw) / 1024.0, 1)
    def _insert_mdm():
        with get_conn() as conn:
            cur = conn.execute(
                """INSERT INTO mdm_photos (date, filename, size_kb, caption, uploaded_by, uploaded_by_name, created_at_ist, is_active)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 1)""",
                (pdate, fname, size_kb, caption.strip()[:240], user["id"], user["full_name"], now_ist_str()),
            )
            new_pid = cur.lastrowid
            log_audit(user, "UPLOAD_MDM_PHOTO", fname, after={"date": pdate, "size_kb": size_kb}, ip_hint=ip, device_hint=ua, conn=conn)
        return new_pid

    try:
        pid = await asyncio.to_thread(_insert_mdm)
    except Exception:
        await asyncio.to_thread(get_active_store().delete_session_file, "mdm_photos", fname)
        raise
    return {"status": "ok", "id": pid, "filename": fname, "size_kb": size_kb}


@app.get("/api/mdm/photos/file/{filename}")
def api_get_mdm_photo(filename: str, user: dict = Depends(get_current_user)):
    if not _is_safe_filename_param(filename):
        raise HTTPException(status_code=404, detail="MDM photo not found or expired (>7 days).")
    safe_name = filename
    cutoff = _cleanup_expired_mdm_photos()
    with get_conn() as conn:
        ok = conn.execute("SELECT 1 FROM mdm_photos WHERE filename=? AND is_active=1 AND date >= ?", (safe_name, cutoff)).fetchone()
    if not ok:
        raise HTTPException(status_code=404, detail="MDM photo not found or expired (>7 days).")
    data = get_active_store().download_session_file_bytes("mdm_photos", safe_name)
    if data is None:
        raise HTTPException(status_code=404, detail="MDM photo file missing in Drive.")
    ext = Path(safe_name).suffix.lower()
    mime = {".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}.get(ext, "image/webp")
    return Response(content=data, media_type=mime)


# ==============================================================================
# STAFF 1-TO-1 STUDENT CHATS (Q35: Teachers own only, Head read-only safety, SI/DI 403!)
# ==============================================================================
@app.get("/api/teacher/chats/threads")
def api_staff_chat_threads(user: dict = Depends(require_non_inspector)):
    """Teachers see their own threads; Admin/HM/TIC see all threads for child-safety oversight (Q35=3A)."""
    with get_conn() as conn:
        if user.get("is_admin"):
            rows = conn.execute(
                """SELECT m.student_id, m.teacher_id, s.name AS student_name, s.student_uid, s.roll_no,
                          c.class_name, c.section, t.name AS teacher_name, t.short_code AS teacher_code,
                          MAX(m.id) AS last_id, COUNT(*) AS message_count, MAX(m.created_at_ist) AS last_at
                   FROM student_teacher_chats m
                   JOIN students s ON m.student_id=s.id
                   JOIN classes c ON s.class_id=c.id
                   JOIN teachers t ON m.teacher_id=t.id
                   GROUP BY m.student_id, m.teacher_id
                   ORDER BY last_id DESC"""
            ).fetchall()
        elif user.get("teacher_id"):
            rows = conn.execute(
                """SELECT m.student_id, m.teacher_id, s.name AS student_name, s.student_uid, s.roll_no,
                          c.class_name, c.section, t.name AS teacher_name, t.short_code AS teacher_code,
                          MAX(m.id) AS last_id, COUNT(*) AS message_count, MAX(m.created_at_ist) AS last_at
                   FROM student_teacher_chats m
                   JOIN students s ON m.student_id=s.id
                   JOIN classes c ON s.class_id=c.id
                   JOIN teachers t ON m.teacher_id=t.id
                   WHERE m.teacher_id = ?
                   GROUP BY m.student_id, m.teacher_id
                   ORDER BY last_id DESC""",
                (user["teacher_id"],),
            ).fetchall()
        else:
            rows = []
    return {"status": "ok", "threads": [dict(r) for r in rows]}


@app.get("/api/teacher/chats/{student_id}/{teacher_id}")
def api_staff_get_chat(student_id: int, teacher_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    is_own = user.get("teacher_id") == teacher_id
    if not is_own and not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="You can only view your own student conversations.")
    with get_conn() as conn:
        msgs = [dict(r) for r in conn.execute(
            "SELECT * FROM student_teacher_chats WHERE student_id=? AND teacher_id=? ORDER BY id ASC LIMIT 300",
            (student_id, teacher_id),
        ).fetchall()]
        if user.get("is_admin") and not is_own:
            log_audit(user, "CHAT_SAFETY_VIEW", f"student#{student_id}<->teacher#{teacher_id}", ip_hint=ip, device_hint=ua, conn=conn)
    return {"status": "ok", "messages": msgs, "can_reply": is_own}


@app.post("/api/teacher/chats/{student_id}")
async def api_teacher_send_chat(student_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    if not user.get("teacher_id"):
        raise HTTPException(status_code=403, detail="Only teaching staff can reply in student chats (Admin/HM/TIC oversight is read-only).")
    body = await _read_json_obj(request)
    text = str(body.get("message_text", "")).strip()
    if not text or len(text) > 1500:
        raise HTTPException(status_code=400, detail="Message must be 1–1500 characters.")
    tid = int(user["teacher_id"])

    def _run():
        with get_conn() as conn:
            st = conn.execute("SELECT id, name, class_id FROM students WHERE id=? AND is_active=1", (student_id,)).fetchone()
            if not st:
                raise HTTPException(status_code=404, detail="Student not found.")
            allowed = _teacher_ids_for_class(conn, st["class_id"])
            if tid not in allowed:
                raise HTTPException(status_code=403, detail="You can only message students in your own classes or CT section.")
            cur = conn.execute(
                """INSERT INTO student_teacher_chats (student_id, teacher_id, sender_role, sender_name, message_text, created_at_ist)
                   VALUES (?, ?, 'teacher', ?, ?, ?)""",
                (student_id, tid, user["full_name"], text, now_ist_str()),
            )
            return {"status": "ok", "id": cur.lastrowid}

    return await asyncio.to_thread(_run)


# ==============================================================================
# STUDENT & PARENT PORTAL (Strictly Isolated! Q31–Q35, Q38=A!)
# ==============================================================================
def _teacher_ids_for_class(conn: sqlite3.Connection, class_id: int) -> set:
    tids = set()
    ct_row = conn.execute(
        """SELECT c.class_teacher_id
           FROM classes c JOIN teachers t ON c.class_teacher_id = t.id
           WHERE c.id=? AND c.is_active=1 AND t.is_active=1 AND UPPER(t.designation)!='ADMIN'""",
        (class_id,),
    ).fetchone()
    if ct_row and ct_row["class_teacher_id"]:
        tids.add(int(ct_row["class_teacher_id"]))
    for r in conn.execute(
        """SELECT DISTINCT r.teacher_id
           FROM routines r JOIN teachers t ON r.teacher_id = t.id
           WHERE r.class_id=? AND t.is_active=1 AND UPPER(t.designation)!='ADMIN'""",
        (class_id,),
    ).fetchall():
        if r["teacher_id"]:
            tids.add(int(r["teacher_id"]))
    return tids


def _issue_student_jwt(student_id: int, student_sv: int, school_code: str) -> str:
    store = get_active_store()
    now = datetime.datetime.now(datetime.timezone.utc)
    payload = {
        "sub": str(student_id),
        "role": "student",
        "sc": normalize_school_code(school_code),
        "jti": secrets.token_hex(16),
        "sv": int(student_sv),
        "ge": _get_global_epoch(),
        "iat": int(now.timestamp()),
    }
    return jwt.encode(payload, store.get_jwt_secret(), algorithm="HS256")


async def get_current_student(request: Request):
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Student sign-in required.")
    token = auth[7:].strip()
    try:
        unverified = jwt.decode(token, options={"verify_signature": False, "verify_exp": False})
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid student session token.")
    if unverified.get("role") != "student":
        raise HTTPException(status_code=401, detail="Student login required.")
    sc = normalize_school_code(unverified.get("sc", ""))
    if not is_valid_school_code(sc):
        raise HTTPException(status_code=401, detail="Invalid school code in token.")
    try:
        store_cm = store_manager.acquire_store(sc)
        store = await asyncio.to_thread(store_cm.__enter__)
    except StorageNotConfiguredError as e:
        raise HTTPException(status_code=401, detail=str(e))
    except AttributeError:
        try:
            store = await asyncio.to_thread(store_manager.get_store, sc)
            store_cm = None
        except StorageNotConfiguredError as e:
            raise HTTPException(status_code=401, detail=str(e))

    def _verify_student():
        with bind_tenant_store(store):
            try:
                payload = jwt.decode(token, store.get_jwt_secret(), algorithms=["HS256"], options={"verify_exp": False})
            except Exception:
                raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
            if payload.get("role") != "student" or normalize_school_code(payload.get("sc", "")) != sc:
                raise HTTPException(status_code=401, detail="Invalid student token.")
            try:
                sub_sid = int(payload["sub"])
            except (KeyError, TypeError, ValueError):
                raise HTTPException(status_code=401, detail="Invalid student session token.")
            with get_conn() as conn:
                if conn.execute("SELECT 1 FROM revoked_tokens WHERE jti=?", (payload.get("jti", ""),)).fetchone():
                    raise HTTPException(status_code=401, detail="Signed out.")
                srow = conn.execute("SELECT global_session_epoch FROM school_settings WHERE id=1").fetchone()
                if int(payload.get("ge", -1)) != int(srow[0] if srow else 1):
                    raise HTTPException(status_code=401, detail="Session ended.")
                row = conn.execute(
                    """SELECT s.id, s.roll_no, s.name, s.class_id, s.student_uid, s.student_sv,
                              s.is_active, c.class_name, c.section, c.class_teacher_id
                       FROM students s JOIN classes c ON s.class_id=c.id
                       WHERE s.id=?""",
                    (sub_sid,),
                ).fetchone()
                if not row or not row["is_active"]:
                    raise HTTPException(status_code=401, detail="Student account is inactive or passed out.")
                if int(payload.get("sv", -1)) != int(row["student_sv"]):
                    raise HTTPException(status_code=401, detail="Signed in on another device or password updated by Class Teacher.")
            return {
                "id": row["id"],
                "school_code": sc,
                "student_uid": row["student_uid"],
                "name": row["name"],
                "roll_no": row["roll_no"],
                "class_id": row["class_id"],
                "class_name": row["class_name"],
                "section": row["section"],
                "class_teacher_id": row["class_teacher_id"],
                "_jti": payload.get("jti", ""),
            }

    try:
        st_obj = await asyncio.to_thread(_verify_student)
    except Exception:
        if store_cm is not None:
            store_cm.__exit__(None, None, None)
        raise
    try:
        with bind_tenant_store(store):
            yield st_obj
    finally:
        if store_cm is not None:
            store_cm.__exit__(None, None, None)


@app.post("/api/student/auth/login")
async def student_login(request: Request):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    sc = normalize_school_code(body.get("school_code", ""))
    uid = str(body.get("student_uid", "")).strip().upper()
    pw = str(body.get("password", ""))
    if not is_valid_school_code(sc) or not uid or not pw:
        raise HTTPException(status_code=400, detail="School Code, Student ID, and password are required.")
    _check_rate_limit(f"st_login_ip_acct:{ip}:{sc}:{uid}", max_hits=10, window_sec=60)
    _check_rate_limit(f"st_login_acct:{sc}:{uid}", max_hits=30, window_sec=60)
    pub = await asyncio.to_thread(tenant_registry.get_school_public, sc)
    if not pub or not pub["is_active"]:
        raise HTTPException(status_code=401, detail="Invalid School Code, Student ID, or password.")

    def _run_st_login():
        with bind_school_code(sc):
            with get_conn() as conn:
                row = conn.execute(
                    """SELECT s.*, c.class_name, c.section, c.class_teacher_id
                       FROM students s JOIN classes c ON s.class_id=c.id
                       WHERE UPPER(s.student_uid)=UPPER(?)""",
                    (uid,),
                ).fetchone()
                if not row or not row["is_active"] or not row["student_pw_hash"] or not _verify_password(pw, row["student_pw_hash"]):
                    log_audit(None, "STUDENT_LOGIN_FAILED", uid, ip_hint=ip, device_hint=ua, conn=conn)
                    return None
                new_sv = int(row["student_sv"] or 1) + 1
                ts = now_ist_str()
                conn.execute("UPDATE students SET student_sv=?, student_last_login_at=? WHERE id=?", (new_sv, ts, row["id"]))
                st_obj = {
                    "id": row["id"], "school_code": sc, "student_uid": row["student_uid"],
                    "name": row["name"], "roll_no": row["roll_no"], "class_id": row["class_id"],
                    "class_name": row["class_name"], "section": row["section"],
                }
                log_audit({"id": None, "full_name": row["name"], "post_name": "Student"}, "STUDENT_LOGIN", uid, ip_hint=ip, device_hint=ua, conn=conn)
                school = _school_dict()
            tok = _issue_student_jwt(row["id"], new_sv, sc)
            return {"status": "ok", "access_token": tok, "student": st_obj, "school": school, "current_session": get_current_session()}

    res = await asyncio.to_thread(_run_st_login)
    if res is None:
        raise HTTPException(status_code=401, detail="Invalid School Code, Student ID, or password (or Passed Out).")
    return res


@app.post("/api/student/auth/logout")
def student_logout(student: dict = Depends(get_current_student)):
    with get_conn() as conn:
        conn.execute("INSERT OR IGNORE INTO revoked_tokens (jti, revoked_at) VALUES (?, ?)", (student["_jti"], now_ist_str()))
    return {"status": "ok"}


@app.post("/api/student/auth/change-password")
async def student_change_own_password(request: Request, student: dict = Depends(get_current_student)):
    """Student self-service password change — syncs bcrypt hash + encrypted Admin/CT-visible copy."""
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    cur_pw = str(body.get("current_password", ""))
    new_pw = str(body.get("new_password", "")).strip()
    if not cur_pw or not new_pw:
        raise HTTPException(status_code=400, detail="Current password and new password are required.")
    if len(new_pw) < 6 or len(new_pw) > 64:
        raise HTTPException(status_code=400, detail="New password must be 6–64 characters.")
    _validate_pw_bytes(new_pw, "New password", min_len=6)
    if new_pw == cur_pw:
        raise HTTPException(status_code=400, detail="New password must be different from current password.")
    _check_rate_limit(f"st_chpw:{student['school_code']}:{student['id']}", max_hits=6, window_sec=60)

    def _run():
        with get_conn() as conn:
            row = conn.execute(
                "SELECT id, name, student_uid, student_pw_hash, student_sv, is_active FROM students WHERE id=?",
                (student["id"],),
            ).fetchone()
            if not row or not row["is_active"]:
                raise HTTPException(status_code=401, detail="Student account is inactive.")
            if not row["student_pw_hash"] or not _verify_password(cur_pw, row["student_pw_hash"]):
                raise HTTPException(status_code=403, detail="Current password is incorrect.")
            new_hash = _hash_password(new_pw)
            ct_b64, nonce_b64 = _encrypt_token(new_pw, _student_aes_key())
            new_sv = int(row["student_sv"] or 1) + 1
            conn.execute(
                """UPDATE students SET student_pw_hash=?, student_pw_enc=?, student_pw_nonce=?,
                   student_sv=? WHERE id=?""",
                (new_hash, ct_b64, nonce_b64, new_sv, row["id"]),
            )
            conn.execute("INSERT OR IGNORE INTO revoked_tokens (jti, revoked_at) VALUES (?, ?)", (student["_jti"], now_ist_str()))
            # Never store plaintext password inside Audit Log!
            log_audit(
                {"id": None, "full_name": row["name"], "post_name": "Student"},
                "STUDENT_SELF_PASSWORD_CHANGED",
                f"{row['name']} ({row['student_uid']})",
                after={"changed_by": "Student"},
                ip_hint=ip,
                device_hint=ua,
                conn=conn,
            )
        fresh_tok = _issue_student_jwt(student["id"], new_sv, student["school_code"])
        return {"status": "ok", "access_token": fresh_tok, "student_uid": student["student_uid"]}

    return await asyncio.to_thread(_run)


@app.get("/api/student/auth/me")
def student_me(student: dict = Depends(get_current_student)):
    safe = {k: v for k, v in student.items() if not k.startswith("_")}
    return {"status": "ok", "student": safe, "school": _school_dict(), "current_session": get_current_session()}


@app.get("/api/student/diary")
def student_list_diary(subject: str = "", entry_type: str = "", q: str = "", student: dict = Depends(get_current_student)):
    """Read-only class diary strictly scoped to THIS student's section (Q34=A!)."""
    sql = """SELECT id, subject, entry_type, entry_date, book_name, page_no, topic, subtopic,
                    body_text, attachment_name, author_name, author_post, created_at_ist
             FROM diary_entries WHERE class_id=? AND is_active=1"""
    params: List[Any] = [student["class_id"]]
    if subject.strip():
        sql += " AND LOWER(subject)=LOWER(?)"
        params.append(subject.strip())
    if entry_type.strip():
        sql += " AND LOWER(entry_type)=LOWER(?)"
        params.append(entry_type.strip())
    if q.strip():
        like = f"%{q.strip()}%"
        sql += " AND (topic LIKE ? OR subtopic LIKE ? OR body_text LIKE ? OR book_name LIKE ?)"
        params.extend([like, like, like, like])
    sql += " ORDER BY entry_date DESC, id DESC LIMIT 150"
    with get_conn() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
    return {"status": "ok", "entries": rows}


@app.get("/api/student/diary/attachment/{filename}")
def student_diary_attachment(filename: str, student: dict = Depends(get_current_student)):
    if not _is_safe_filename_param(filename):
        raise HTTPException(status_code=404, detail="Attachment not found.")
    safe_name = filename
    with get_conn() as conn:
        ok = conn.execute(
            "SELECT 1 FROM diary_entries WHERE attachment_name=? AND class_id=? AND is_active=1",
            (safe_name, student["class_id"]),
        ).fetchone()
    if not ok:
        raise HTTPException(status_code=404, detail="Attachment not found.")
    data = get_active_store().download_session_file_bytes("diary", safe_name)
    if data is None:
        raise HTTPException(status_code=404, detail="Attachment missing in Drive.")
    ext = Path(safe_name).suffix.lower()
    mime = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext, "application/octet-stream")
    return Response(content=data, media_type=mime, headers={"Content-Disposition": f'inline; filename="{safe_name}"'})


@app.get("/api/student/teachers")
def student_allowed_teachers(student: dict = Depends(get_current_student)):
    """Q35=1A: ONLY teachers teaching this student's class/section + own CT!"""
    with get_conn() as conn:
        tids = _teacher_ids_for_class(conn, student["class_id"])
        if not tids:
            return {"status": "ok", "teachers": []}
        ph = ",".join("?" for _ in tids)
        rows = conn.execute(
            f"SELECT id, name, short_code, designation, subjects FROM teachers WHERE id IN ({ph}) AND is_active=1 AND UPPER(designation)!='ADMIN' ORDER BY name",
            tuple(tids),
        ).fetchall()
    out = []
    for r in rows:
        item = dict(r)
        item["subjects"] = json.loads(item["subjects"] or "[]")
        item["is_ct"] = (item["id"] == student["class_teacher_id"])
        out.append(item)
    return {"status": "ok", "teachers": out}


@app.get("/api/student/chats/{teacher_id}")
def student_get_chat(teacher_id: int, student: dict = Depends(get_current_student)):
    """Strictly isolated 1-to-1 chat — impossible to read any other student's chat!"""
    with get_conn() as conn:
        if teacher_id not in _teacher_ids_for_class(conn, student["class_id"]):
            raise HTTPException(status_code=403, detail="You can only chat with your own class teachers and Class Teacher.")
        msgs = [dict(r) for r in conn.execute(
            "SELECT id, sender_role, sender_name, message_text, created_at_ist FROM student_teacher_chats WHERE student_id=? AND teacher_id=? ORDER BY id ASC LIMIT 300",
            (student["id"], teacher_id),
        ).fetchall()]
    return {"status": "ok", "messages": msgs}


@app.post("/api/student/chats/{teacher_id}")
async def student_send_chat(teacher_id: int, request: Request, student: dict = Depends(get_current_student)):
    """Q35=1A/2A: Text-only isolated message to allowed own-class teacher or CT!"""
    body = await _read_json_obj(request)
    text = str(body.get("message_text", "")).strip()
    if not text or len(text) > 1500:
        raise HTTPException(status_code=400, detail="Message must be 1–1500 characters.")

    def _run():
        with get_conn() as conn:
            if teacher_id not in _teacher_ids_for_class(conn, student["class_id"]):
                raise HTTPException(status_code=403, detail="You can only message your own class teachers and Class Teacher.")
            cur = conn.execute(
                """INSERT INTO student_teacher_chats (student_id, teacher_id, sender_role, sender_name, message_text, created_at_ist)
                   VALUES (?, ?, 'student', ?, ?, ?)""",
                (student["id"], teacher_id, student["name"], text, now_ist_str()),
            )
            return {"status": "ok", "id": cur.lastrowid}

    return await asyncio.to_thread(_run)


@app.get("/api/student/mdm-photos")
def student_mdm_photos(student: dict = Depends(get_current_student)):
    cutoff = _cleanup_expired_mdm_photos()
    with get_conn() as conn:
        rows = [dict(r) for r in conn.execute(
            "SELECT id, date, filename, size_kb, caption, uploaded_by_name, created_at_ist FROM mdm_photos WHERE is_active=1 AND date >= ? ORDER BY date DESC, id DESC LIMIT 120",
            (cutoff,),
        ).fetchall()]
    return {"status": "ok", "photos": rows, "retention_days": MDM_RETENTION_DAYS, "cutoff_date": cutoff}


@app.get("/api/student/mdm-photos/file/{filename}")
def student_mdm_photo_file(filename: str, student: dict = Depends(get_current_student)):
    if not _is_safe_filename_param(filename):
        raise HTTPException(status_code=404, detail="MDM photo not found or expired (>7 days).")
    safe_name = filename
    cutoff = _cleanup_expired_mdm_photos()
    with get_conn() as conn:
        ok = conn.execute("SELECT 1 FROM mdm_photos WHERE filename=? AND is_active=1 AND date >= ?", (safe_name, cutoff)).fetchone()
    if not ok:
        raise HTTPException(status_code=404, detail="MDM photo not found or expired (>7 days).")
    data = get_active_store().download_session_file_bytes("mdm_photos", safe_name)
    if data is None:
        raise HTTPException(status_code=404, detail="MDM photo missing in Drive.")
    ext = Path(safe_name).suffix.lower()
    mime = {".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}.get(ext, "image/webp")
    return Response(content=data, media_type=mime)


@app.get("/api/student/attendance")
def student_own_attendance(student: dict = Depends(get_current_student)):
    with get_conn() as conn:
        rows = [dict(r) for r in conn.execute(
            "SELECT date, status FROM attendance WHERE student_id=? ORDER BY date DESC LIMIT 120",
            (student["id"],),
        ).fetchall()]
    total = len(rows)
    present = sum(1 for r in rows if r["status"] == "P")
    late = sum(1 for r in rows if r["status"] == "L")
    absent = sum(1 for r in rows if r["status"] == "A")
    pct = round(((present + late) / total) * 100.0, 1) if total else 0.0
    return {"status": "ok", "total_days": total, "present": present, "late": late, "absent": absent, "attendance_pct": pct, "records": rows}


@app.get("/api/student/timetable")
def student_class_timetable(student: dict = Depends(get_current_student)):
    with get_conn() as conn:
        rows = [dict(r) for r in conn.execute(
            """SELECT r.day_of_week, r.period_no, r.subject, t.name AS teacher_name, t.short_code, t.is_active AS teacher_active
               FROM routines r JOIN teachers t ON r.teacher_id=t.id
               WHERE r.class_id=? ORDER BY r.day_of_week, r.period_no""",
            (student["class_id"],),
        ).fetchall()]
    return {"status": "ok", "class": f"{student['class_name']}-{student['section']}", "cells": rows}


@app.get("/api/student/notices")
def student_notices(student: dict = Depends(get_current_student)):
    pdfs = get_active_store().list_pdfs()
    with get_conn() as conn:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(pdf_records)").fetchall()}
        if "title" in cols:
            rec_rows = conn.execute("SELECT filename, category, title FROM pdf_records").fetchall()
            rec_map = {r["filename"]: (r["category"], r["title"] or "") for r in rec_rows}
        else:
            rec_rows = conn.execute("SELECT filename, category FROM pdf_records").fetchall()
            rec_map = {r["filename"]: (r["category"], "") for r in rec_rows}
    notices = []
    for p in pdfs:
        fn = p["filename"]
        cat, ttl = rec_map.get(fn, ("", ""))
        if (cat == "notice") if fn in rec_map else fn.startswith("notice_"):
            if not ttl:
                stem = Path(fn).stem
                parts = re.sub(r"_\d{8}_\d{6}$", "", stem).replace("notice_", "", 1)
                ttl = f"School Notice ({parts.replace('_', ' ').strip()})" if parts else fn
            notices.append({**p, "title": ttl})
    return {"status": "ok", "notices": notices}


@app.get("/api/student/notices/download/{filename}")
def student_download_notice(filename: str, student: dict = Depends(get_current_student)):
    if not _is_safe_filename_param(filename) or not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=404, detail="Notice PDF not found.")
    safe_name = filename
    with get_conn() as conn:
        rec = conn.execute("SELECT category FROM pdf_records WHERE filename=?", (safe_name,)).fetchone()
    allowed = (rec["category"] == "notice") if rec else safe_name.startswith("notice_")
    if not allowed:
        raise HTTPException(status_code=403, detail="Only official school notices are accessible here.")
    data = get_active_store().download_pdf_bytes(safe_name)
    if data is None:
        raise HTTPException(status_code=404, detail="Notice PDF not found.")
    return Response(content=data, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{safe_name}"'})


# ==============================================================================
# LECTURES (Embedded Unlisted/Public YouTube Videos — ZERO Drive video upload!)
# - Teachers post for active Class & Section; Head (Admin/HM/TIC) can also post Whole School.
# - Teachers edit/delete only their own lectures; Head manages any.
# - SI / DI Inspectors are strictly BLOCKED (403) & hidden from nav.
# - Students watch ONLY their exact class_id (+ Whole School) inline inside the app.
# ==============================================================================
ALLOWED_LECTURE_STATUSES = {"recorded", "live", "upcoming"}
_YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_YT_HOSTS = {
    "youtube.com", "www.youtube.com", "m.youtube.com",
    "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com",
    "youtu.be", "www.youtu.be",
}


def _extract_youtube_video_id(raw_url: str) -> Optional[str]:
    """Strictly parse and validate an 11-char YouTube video ID from standard YT URL formats."""
    from urllib.parse import parse_qs, urlparse

    s = str(raw_url or "").strip()
    if not s or len(s) > 512:
        return None
    if _YT_ID_RE.match(s):
        return s
    if not re.match(r"^https?://", s, re.I):
        if re.match(r"^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/", s, re.I):
            s = "https://" + s
        else:
            return None
    try:
        parsed = urlparse(s)
    except Exception:
        return None
    if parsed.scheme.lower() not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    if host not in _YT_HOSTS:
        return None
    path_parts = [p for p in parsed.path.split("/") if p]
    candidate = ""
    if host.endswith("youtu.be"):
        candidate = path_parts[0] if path_parts else ""
    else:
        qs = parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            candidate = qs["v"][0]
        elif len(path_parts) >= 2 and path_parts[0] in ("embed", "live", "shorts", "v"):
            candidate = path_parts[1]
    candidate = candidate.strip()
    return candidate if _YT_ID_RE.match(candidate) else None


def _norm_lecture_status(raw: str) -> str:
    st = str(raw or "recorded").strip().lower()
    return st if st in ALLOWED_LECTURE_STATUSES else "recorded"


def _serialize_lecture(r: sqlite3.Row) -> Dict[str, Any]:
    d = dict(r)
    vid = str(d.get("youtube_id", "")).strip()
    d["thumbnail_url"] = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg" if _YT_ID_RE.match(vid) else ""
    d["embed_url"] = f"https://www.youtube-nocookie.com/embed/{vid}?rel=0&modestbranding=1" if _YT_ID_RE.match(vid) else ""
    if d.get("scope") == "all":
        d["class_label"] = "Whole School"
    else:
        cn = str(d.get("class_name") or "").strip()
        sec = str(d.get("section") or "").strip()
        d["class_label"] = f"{cn}-{sec}" if cn else "Section"
    return d


@app.get("/api/lectures")
def api_list_lectures(
    class_id: Optional[str] = None,
    subject: str = "",
    status: str = "",
    q: str = "",
    user: dict = Depends(require_non_inspector),
):
    sql = """SELECT l.*, c.class_name, c.section
             FROM lectures l
             LEFT JOIN classes c ON l.class_id=c.id
             WHERE l.is_active=1 AND (l.scope='all' OR c.is_active=1)"""
    params: List[Any] = []
    if class_id is not None and str(class_id).strip() != "":
        raw_cid = str(class_id).strip().lower()
        if raw_cid == "all":
            sql += " AND l.scope='all'"
        else:
            try:
                sql += " AND l.scope='class' AND l.class_id=?"
                params.append(int(raw_cid))
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid class_id filter.")
    if subject.strip():
        sql += " AND LOWER(l.subject)=LOWER(?)"
        params.append(subject.strip())
    if status.strip() and status.strip().lower() in ALLOWED_LECTURE_STATUSES:
        sql += " AND l.status=?"
        params.append(status.strip().lower())
    if q.strip():
        like = f"%{q.strip()}%"
        sql += " AND (l.title LIKE ? OR l.description LIKE ? OR l.subject LIKE ? OR l.author_name LIKE ?)"
        params.extend([like, like, like, like])
    sql += " ORDER BY CASE l.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END, l.id DESC LIMIT 200"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return {"status": "ok", "lectures": [_serialize_lecture(r) for r in rows]}


@app.post("/api/lectures")
async def api_create_lecture(request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)
    title = str(body.get("title", "")).strip()
    description = str(body.get("description", "")).strip()
    subject = str(body.get("subject", "")).strip()
    yt_url = str(body.get("youtube_url", "")).strip()
    scope = str(body.get("scope", "class")).strip().lower()
    status = _norm_lecture_status(body.get("status", "recorded"))
    raw_cid = body.get("class_id")

    if not title or len(title) > 160:
        raise HTTPException(status_code=400, detail="Title is required (max 160 chars).")
    if len(description) > 2000:
        raise HTTPException(status_code=400, detail="Description must be 2000 characters or fewer.")
    if len(subject) > 80:
        raise HTTPException(status_code=400, detail="Subject must be 80 characters or fewer.")
    vid = _extract_youtube_video_id(yt_url)
    if not vid:
        raise HTTPException(status_code=400, detail="Enter a valid YouTube video URL (youtube.com/watch?v=..., youtu.be/..., live/..., embed/...).")
    if scope not in ("class", "all"):
        raise HTTPException(status_code=400, detail="Invalid scope.")
    if scope == "all":
        if not user.get("is_admin"):
            raise HTTPException(status_code=403, detail="Only Admin/HM/TIC can post Whole School lectures.")
        cid: Optional[int] = None
    else:
        if isinstance(raw_cid, bool) or raw_cid is None or str(raw_cid).strip() == "":
            raise HTTPException(status_code=400, detail="Select a valid Class & Section.")
        try:
            cid = int(raw_cid)
        except Exception:
            raise HTTPException(status_code=400, detail="Select a valid Class & Section.")
        if not user.get("is_admin"):
            user_subs = {_canonical_subject(s).lower() for s in user.get("subjects", [])}
            subj_ok = bool(subject) and _canonical_subject(subject).lower() in user_subs
            ct_ok = cid in set(user.get("ct_class_ids", []))
            if not subj_ok and not ct_ok:
                raise HTTPException(status_code=403, detail="You can only post lectures for your own subjects or assigned Class Teacher section.")

    ts = now_ist_str()

    def _run():
        with get_conn() as conn:
            target_lbl = "Whole School"
            if scope == "class":
                crow = conn.execute("SELECT class_name, section FROM classes WHERE id=? AND is_active=1", (cid,)).fetchone()
                if not crow:
                    raise HTTPException(status_code=404, detail="Selected class/section not found or inactive.")
                target_lbl = f"{crow['class_name']}-{crow['section']}"
            cur = conn.execute(
                """INSERT INTO lectures
                   (class_id, scope, subject, title, description, youtube_id, status,
                    author_user_id, author_name, author_post, created_at_ist, updated_at_ist, is_active)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
                (cid, scope, subject, title, description, vid, status,
                 user.get("id"), user.get("full_name", "Staff"), user.get("post_name", "Teacher"), ts, ts),
            )
            lid = cur.lastrowid
            row = conn.execute(
                "SELECT l.*, c.class_name, c.section FROM lectures l LEFT JOIN classes c ON l.class_id=c.id WHERE l.id=?",
                (lid,),
            ).fetchone()
            log_audit(
                user, "CREATE_LECTURE", f"{title} ({target_lbl})",
                after={"lecture_id": lid, "scope": scope, "class_id": cid, "youtube_id": vid, "status": status},
                ip_hint=ip, device_hint=ua, conn=conn,
            )
        return {"status": "ok", "lecture": _serialize_lecture(row)}

    return await asyncio.to_thread(_run)


@app.patch("/api/lectures/{lecture_id}")
async def api_update_lecture(lecture_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)
    body = await _read_json_obj(request)

    def _run():
        with get_conn() as conn:
            existing = conn.execute("SELECT * FROM lectures WHERE id=? AND is_active=1", (lecture_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Lecture not found.")
            if not user.get("is_admin") and existing["author_user_id"] != user.get("id"):
                raise HTTPException(status_code=403, detail="You can only edit your own lectures.")
            new_title = str(body.get("title", existing["title"])).strip()
            new_desc = str(body.get("description", existing["description"])).strip()
            new_subj = str(body.get("subject", existing["subject"])).strip()
            new_status = _norm_lecture_status(body.get("status", existing["status"]))
            new_scope = str(body.get("scope", existing["scope"])).strip().lower()
            raw_cid = body.get("class_id", existing["class_id"])
            if not new_title or len(new_title) > 160:
                raise HTTPException(status_code=400, detail="Title is required (max 160 chars).")
            if len(new_desc) > 2000:
                raise HTTPException(status_code=400, detail="Description must be 2000 characters or fewer.")
            if len(new_subj) > 80:
                raise HTTPException(status_code=400, detail="Subject must be 80 characters or fewer.")
            new_vid = existing["youtube_id"]
            if "youtube_url" in body and str(body.get("youtube_url", "")).strip():
                parsed_vid = _extract_youtube_video_id(body["youtube_url"])
                if not parsed_vid:
                    raise HTTPException(status_code=400, detail="Enter a valid YouTube video URL.")
                new_vid = parsed_vid
            if new_scope not in ("class", "all"):
                raise HTTPException(status_code=400, detail="Invalid scope.")
            if new_scope == "all":
                if not user.get("is_admin"):
                    raise HTTPException(status_code=403, detail="Only Admin/HM/TIC can set Whole School scope.")
                new_cid: Optional[int] = None
            else:
                try:
                    new_cid = int(raw_cid)
                except Exception:
                    raise HTTPException(status_code=400, detail="Select a valid Class & Section.")
                if not conn.execute("SELECT 1 FROM classes WHERE id=? AND is_active=1", (new_cid,)).fetchone():
                    raise HTTPException(status_code=404, detail="Selected class/section not found or inactive.")
                if not user.get("is_admin"):
                    user_subs = {_canonical_subject(s).lower() for s in user.get("subjects", [])}
                    subj_ok = bool(new_subj) and _canonical_subject(new_subj).lower() in user_subs
                    ct_ok = new_cid in set(user.get("ct_class_ids", []))
                    if not subj_ok and not ct_ok:
                        raise HTTPException(status_code=403, detail="You can only assign lectures to your own subjects or assigned Class Teacher section.")
            ts = now_ist_str()
            conn.execute(
                """UPDATE lectures SET class_id=?, scope=?, subject=?, title=?, description=?,
                   youtube_id=?, status=?, updated_at_ist=? WHERE id=?""",
                (new_cid, new_scope, new_subj, new_title, new_desc, new_vid, new_status, ts, lecture_id),
            )
            row = conn.execute(
                "SELECT l.*, c.class_name, c.section FROM lectures l LEFT JOIN classes c ON l.class_id=c.id WHERE l.id=?",
                (lecture_id,),
            ).fetchone()
            log_audit(
                user, "EDIT_LECTURE", new_title,
                before={"title": existing["title"], "scope": existing["scope"], "class_id": existing["class_id"], "status": existing["status"]},
                after={"title": new_title, "scope": new_scope, "class_id": new_cid, "status": new_status, "youtube_id": new_vid},
                ip_hint=ip, device_hint=ua, conn=conn,
            )
        return {"status": "ok", "lecture": _serialize_lecture(row)}

    return await asyncio.to_thread(_run)


@app.delete("/api/lectures/{lecture_id}")
async def api_delete_lecture(lecture_id: int, request: Request, user: dict = Depends(require_non_inspector)):
    ip, ua = _client_meta(request)

    def _run():
        with get_conn() as conn:
            existing = conn.execute("SELECT * FROM lectures WHERE id=? AND is_active=1", (lecture_id,)).fetchone()
            if not existing:
                raise HTTPException(status_code=404, detail="Lecture not found.")
            if not user.get("is_admin") and existing["author_user_id"] != user.get("id"):
                raise HTTPException(status_code=403, detail="You can only delete your own lectures.")
            conn.execute("UPDATE lectures SET is_active=0, updated_at_ist=? WHERE id=?", (now_ist_str(), lecture_id))
            log_audit(
                user, "DELETE_LECTURE", existing["title"],
                before={"is_active": 1, "youtube_id": existing["youtube_id"]},
                after={"is_active": 0},
                ip_hint=ip, device_hint=ua, conn=conn,
            )
        return {"status": "ok", "deleted_id": lecture_id}

    return await asyncio.to_thread(_run)


@app.get("/api/student/lectures")
def student_list_lectures(
    subject: str = "",
    status: str = "",
    q: str = "",
    student: dict = Depends(get_current_student),
):
    """Strict isolation: returns ONLY active lectures assigned to THIS student's exact class_id or Whole School."""
    sql = """SELECT l.id, l.class_id, l.scope, l.subject, l.title, l.description, l.youtube_id,
                    l.status, l.author_name, l.author_post, l.created_at_ist, c.class_name, c.section
             FROM lectures l
             LEFT JOIN classes c ON l.class_id=c.id
             WHERE l.is_active=1 AND ((l.scope='class' AND l.class_id=? AND c.is_active=1) OR l.scope='all')"""
    params: List[Any] = [student["class_id"]]
    if subject.strip():
        sql += " AND LOWER(l.subject)=LOWER(?)"
        params.append(subject.strip())
    if status.strip() and status.strip().lower() in ALLOWED_LECTURE_STATUSES:
        sql += " AND l.status=?"
        params.append(status.strip().lower())
    if q.strip():
        like = f"%{q.strip()}%"
        sql += " AND (l.title LIKE ? OR l.description LIKE ? OR l.subject LIKE ? OR l.author_name LIKE ?)"
        params.extend([like, like, like, like])
    sql += " ORDER BY CASE l.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END, l.id DESC LIMIT 200"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return {"status": "ok", "lectures": [_serialize_lecture(r) for r in rows]}


