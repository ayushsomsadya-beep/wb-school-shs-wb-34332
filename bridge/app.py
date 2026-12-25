# WB School AI — Fixed Always-On Bridge API (Render Free)
# Role: Fixed HTTPS endpoint (*.onrender.com) that:
#   1. Tracks Colab T4 Brain live wake-up status, % awakened & ETA
#   2. Proxies authenticated school requests to Colab's private tunnel
#      so Colab's tunnel URL is never exposed and every request is guarded
#   3. Enforces strict security headers, noindex, CORS, rate limiting

import hmac
import html
import os
import time
import collections
from typing import Any, Dict

import httpx
from fastapi import FastAPI, Request, Response, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse

# ==============================================================================
# CONFIGURATION (Set in Render Environment Variables — NEVER commit secrets!)
# ==============================================================================
BRIDGE_SECRET = os.getenv("BRIDGE_SECRET", "").strip()
ALLOWED_ORIGINS_RAW = os.getenv(
    "ALLOWED_ORIGINS",
    "https://ayushsomsadya-beep.github.io,http://localhost:5500,http://127.0.0.1:5500",
)
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in ALLOWED_ORIGINS_RAW.split(",") if o.strip()]

COLAB_STALE_SECONDS = int(os.getenv("COLAB_STALE_SECONDS", "95"))
MAX_PROXY_BODY_BYTES = 12 * 1024 * 1024  # 12 MB max upload (photos / CSV)

# ==============================================================================
# LIVE COLAB BRAIN STATE (Updated via authenticated heartbeat from Colab)
# ==============================================================================
brain_state: Dict[str, Any] = {
    "status": "offline",          # offline | waking | ready
    "stage": "Colab Brain is offline. Click Run All in Colab to wake it.",
    "progress_pct": 0,
    "eta_seconds": None,
    "model_name": "gemini-2.5-flash",
    "drive_connected": False,
    "tunnel_url": "",             # Kept server-side ONLY (never returned to browser!)
    "last_ping_ts": 0.0,
}

# Sliding-window rate limiter (IP -> deque of timestamps)
_rate_buckets: Dict[str, collections.deque] = collections.defaultdict(collections.deque)

def _check_rate_limit(key: str, max_hits: int, window_sec: int) -> None:
    now = time.time()
    # Prune stale IP buckets periodically so memory stays bounded on free tier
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
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"

def _verify_bridge_secret(supplied: str) -> bool:
    if not BRIDGE_SECRET:
        return False
    return hmac.compare_digest(supplied.encode("utf-8"), BRIDGE_SECRET.encode("utf-8"))

def _effective_status() -> Dict[str, Any]:
    now = time.time()
    last_ts = float(brain_state["last_ping_ts"] or 0.0)
    age = int(now - last_ts) if last_ts > 0 else None
    is_stale = (last_ts == 0.0) or (now - last_ts > COLAB_STALE_SECONDS)

    status = "offline" if is_stale else brain_state["status"]
    stage = (
        "Colab Brain is sleeping. Click Run All in Google Colab to wake it."
        if is_stale
        else brain_state["stage"]
    )
    pct = 0 if is_stale else int(brain_state["progress_pct"])
    eta = None if is_stale else brain_state["eta_seconds"]
    tunnel_ok = (not is_stale) and status == "ready" and bool(brain_state["tunnel_url"])

    return {
        "status": status,
        "stage": stage,
        "progress_pct": pct,
        "eta_seconds": eta,
        "model_name": brain_state["model_name"],
        "drive_connected": bool(brain_state["drive_connected"]) and not is_stale,
        "colab_reachable": tunnel_ok,
        "last_seen_seconds_ago": age,
        "server_configured": bool(BRIDGE_SECRET),
    }

# ==============================================================================
# FASTAPI APP & SECURITY MIDDLEWARE
# ==============================================================================
app = FastAPI(
    title="WB School AI Bridge",
    docs_url=None,     # Disable Swagger docs in production for tighter security
    redoc_url=None,
    openapi_url=None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Bridge-Secret", "X-AI-Engine", "Cache-Control", "Pragma"],
)

@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    # Never expose internal stack traces to external callers
    return JSONResponse(status_code=500, content={"status": "error", "error": "Internal server error."})

@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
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
# PUBLIC STATUS, ROBOTS & HEALTH ROUTES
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
    dot_color = "#D4E07D" if st["status"] == "ready" else ("#DD7339" if st["status"] == "waking" else "#545F5C")
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>WB School AI Bridge</title>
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
    <div class="pill"><span class="dot"></span>{st['status']} · {st['progress_pct']}%</div>
    <h1>WB School AI Bridge</h1>
    <p>{html.escape(str(st['stage']))}</p>
  </div>
</body>
</html>"""

@app.get("/api/health")
async def health():
    return {"ok": True, "service": "wb-school-bridge", "ts": int(time.time())}

@app.get("/api/bridge/status")
async def bridge_status(request: Request):
    _check_rate_limit(f"status:{_client_ip(request)}", max_hits=60, window_sec=60)
    return _effective_status()

# ==============================================================================
# COLAB HEARTBEAT (Authenticated with shared BRIDGE_SECRET)
# ==============================================================================
@app.post("/api/bridge/heartbeat")
async def bridge_heartbeat(request: Request):
    if not BRIDGE_SECRET:
        raise HTTPException(status_code=503, detail="BRIDGE_SECRET is not configured on Render.")
    supplied = request.headers.get("X-Bridge-Secret", "")
    if not _verify_bridge_secret(supplied):
        raise HTTPException(status_code=401, detail="Invalid bridge secret.")

    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("JSON object required")
        pct = max(0, min(100, int(body.get("progress_pct", 0))))
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid heartbeat payload.")
    status = str(body.get("status", "waking")).strip().lower()
    if status not in ("offline", "waking", "ready"):
        status = "waking"
    eta = body.get("eta_seconds")
    eta_val = max(0, int(eta)) if isinstance(eta, (int, float)) else None
    tunnel = str(body.get("tunnel_url", "")).strip().rstrip("/")
    if tunnel and not tunnel.startswith("https://"):
        raise HTTPException(status_code=400, detail="tunnel_url must use https://")

    brain_state.update({
        "status": status,
        "stage": str(body.get("stage", ""))[:220] or brain_state["stage"],
        "progress_pct": pct,
        "eta_seconds": eta_val,
        "model_name": str(body.get("model_name", brain_state["model_name"]))[:60],
        "drive_connected": bool(body.get("drive_connected", brain_state["drive_connected"])),
        "last_ping_ts": time.time(),
    })
    if tunnel:
        brain_state["tunnel_url"] = tunnel
    elif status == "offline":
        brain_state["tunnel_url"] = ""

    return {"ok": True, "recorded_status": status, "progress_pct": pct}

# ==============================================================================
# AUTHENTICATED PROXY TO COLAB BRAIN
# ==============================================================================
@app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def proxy_to_colab(path: str, request: Request):
    ip = _client_ip(request)
    # Stricter rate limiting on login & setup endpoints (brute-force protection)
    if path.startswith("auth/login"):
        _check_rate_limit(f"login:{ip}", max_hits=8, window_sec=60)
    elif path.startswith("setup/"):
        _check_rate_limit(f"setup:{ip}", max_hits=10, window_sec=60)
    else:
        _check_rate_limit(f"api:{ip}", max_hits=120, window_sec=60)

    st = _effective_status()
    if not st["colab_reachable"]:
        return JSONResponse(
            status_code=503,
            content={
                "status": "offline",
                "error": st["stage"],
                "brain_status": st,
            },
        )

    body = await request.body()
    if len(body) > MAX_PROXY_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Request payload exceeds 12 MB limit.")

    target_url = f"{brain_state['tunnel_url']}/api/{path}"
    if request.url.query:
        target_url += f"?{request.url.query}"

    fwd_headers: Dict[str, str] = {
        "X-Bridge-Secret": BRIDGE_SECRET,
        "X-Forwarded-For-Client": ip,
    }
    for hname in ("authorization", "content-type", "accept", "x-ai-engine", "user-agent"):
        val = request.headers.get(hname)
        if val:
            fwd_headers[hname] = val

    async with httpx.AsyncClient(timeout=120.0) as client:
        try:
            upstream = await client.request(
                method=request.method,
                url=target_url,
                headers=fwd_headers,
                content=body,
            )
        except httpx.RequestError:
            brain_state["status"] = "offline"
            brain_state["stage"] = "Lost connection to Colab Brain. Please check Google Colab."
            return JSONResponse(
                status_code=503,
                content={"status": "offline", "error": brain_state["stage"]},
            )

    excluded = {"content-encoding", "transfer-encoding", "connection", "content-length"}
    resp_headers = {k: v for k, v in upstream.headers.items() if k.lower() not in excluded}
    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        headers=resp_headers,
        media_type=upstream.headers.get("content-type"),
    )
