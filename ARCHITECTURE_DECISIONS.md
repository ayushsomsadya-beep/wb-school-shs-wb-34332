# WB School AI Manager — Saved Architecture Decisions

> Status: **Confirmed by User** (₹0 / $0 Forever Plan)

---

## 1. Hosting & Network (₹0 / $0, Fixed URLs Forever, PC Always OFF)

| Layer | Technology | URL Type | Cost |
|---|---|---|---|
| **Frontend Website (PWA → APK)** | Static Loam o03 HTML/CSS/JS + PWA Manifest | Fixed forever: `https://ayushsomsadya-beep.github.io/wb-school-shs-wb-34332/` (repo: `ayushsomsadya-beep/wb-school-shs-wb-34332`) | ₹0 |
| **Always-On Bridge API (Fixed Backend)** | FastAPI (Docker/Python) | Fixed forever (`https://<name>.onrender.com` on **Render Free** — HF Docker Spaces are now paid) | ₹0 |
| **GPU AI Server ("The Brain")** | Google Colab T4 GPU + Ollama + `qwen2.5:7b` | Auto-registered temporary `trycloudflare.com` tunnel pushed to Bridge API on startup | ₹0 |
| **Cloud AI Fallback (Optional Toggle)** | Free **Gemini Flash** or **Groq** API | Official HTTPS API (instant, English + Bengali, works when Colab is sleeping) | ₹0 |
| **Persistent School Storage** | School's **Google Drive** (`/MyDrive/WB_School_AI/{db,photos,pdfs,logs}`) | Mounted directly by Colab (`school_data.db` + photos + PDFs + audit logs) | ₹0 |
| **Android App** | PWA (`Add to Home Screen`) + optional **PWABuilder** `.apk` | Wraps the fixed `pages.dev` / `github.io` URL (zero ads, no shady converters) | ₹0 |

---

## 2. Live Colab "Brain Wake-Up" Progress & ETA

- Whenever someone clicks **Run All** in Google Colab each morning (up to ~12 hrs runtime, PC stays OFF), Colab sends live heartbeat updates to the fixed Bridge API:
  - `status`: `offline` | `waking` | `ready`
  - `stage`: e.g., `Mounting Google Drive` → `Installing dependencies` → `Starting Ollama` → `Loading qwen2.5:7b into T4 VRAM` → `Warming up` → `Ready`
  - `progress_pct`: `0`–`100`
  - `eta_seconds`: live estimated time remaining
  - `tunnel_url`: auto-registered private HTTPS tunnel URL (authenticated with a shared `BRIDGE_SECRET`)
- The website displays this live **% awakened progress bar + ETA**, plus an instant toggle to switch the AI engine between **Local Colab `qwen2.5:7b`** and **Free Gemini Flash / Groq API**.

---

## 3. First-Time Setup Wizard & Empty-by-Default Rule

- **Database starts completely empty** (no fake/demo teachers, students, or attendance logs).
- First launch opens a mandatory **Setup Wizard**:
  1. School Profile (Name, Address, U-DISE Code, Academic Session).
  2. **Mandatory Head Post:** User **must** create either **HM (Headmaster)** *or* **TIC (Teacher-in-Charge)** account (name, login ID/phone, strong password, optional photo). App stays locked until one head post exists.
  3. **Optional Other Posts & Teachers:** Default post options provided + **Create Custom Post** button:
     - `HM` *(mandatory alternative 1)*
     - `TIC` *(mandatory alternative 2)*
     - `Assistant Teacher`
     - `Para-Teacher`
     - `Exam Secretary`
     - `MDM In-Charge`
     - `Clerk`
     - `+ Create Custom Post`
  4. **Teacher Roster:** Shows each teacher's **subjects right beside their name**, designation/post, max periods/week, phone, and uploaded photo.

---

## 4. Private HM / TIC Activity History (Audit Log)

- Silent server-side `audit_logs` table records every action performed inside the app (login, logout, attendance updates, marks entry/edits, routine generation, proxy slips, exam/invigilation changes, MDM logs, syllabus edits, notice/PDF exports, teacher/post edits):
  - `id`, `timestamp`, `actor_user_id`, `actor_name`, `actor_post`, `action`, `target`, `details_json`, `ip_hint`
- **Strictly enforced server-side RBAC:** Only accounts with the **HM** or **TIC** admin role can access the Audit History UI tab and `/api/audit-logs` endpoint.
- Teachers do **not** see the tab, cannot fetch the endpoint, and receive no alerts when HM/TIC reviews history.

---

## 5. Security & Non-Google-Indexed Setup

- **Hidden from search engines:**
  - `<meta name="robots" content="noindex, nofollow, noarchive">`
  - `robots.txt` (`Disallow: /`)
  - `X-Robots-Tag: noindex, nofollow` HTTP response header (on FastAPI backend) + `<meta name="robots" content="noindex, nofollow, noarchive">` & `robots.txt` on GitHub Pages
- **Real external attack protection:**
  - No public signup (accounts created exclusively by HM/TIC).
  - Salted password hashing (`bcrypt` / `argon2`).
  - Short-lived signed JWT / HttpOnly auth tokens + logout invalidation.
  - Server-side role checks on every protected API endpoint.
  - Login & API rate limiting against brute-force attacks.
  - Parameterized SQLite queries (prevents SQL injection).
  - Strict CORS whitelist (only the school's fixed frontend origin allowed).
  - File upload validation (MIME/extension/size checks on teacher photos & CSVs).
  - Secret shared token (`BRIDGE_SECRET`) between the fixed Bridge API and Colab server.
  - **Admin checklist:** Enable **2-Step Verification** on the school's Google Drive account and GitHub/Cloudflare accounts.

---

## 6. UI & Language Decisions

- **Language:** **English only** (note: generated school notice/letterhead PDFs still support Bengali Unicode text via `fonts-noto-core` if a user types Bengali inside a notice).
- **Visual Design System:** Exact **Loam o03** design language from `saas-admin-dashboard-template.zip`:
  - `#1E2A27` Soil · `#2C382F` Moss · `#EEEBE4` Paper · `#E8E1D0` Sand · `#E0E0D6` Bone · `#D4E07D` Chartreuse · `#DD7339` Terracotta · `#E0C0D9` Lilac · `#764135` Oxblood · `#545F5C` Hairline · `#24302A` Sub-footer · `#414D37` Muted
  - Zero gradients · Zero glass/blur · Zero drop-shadow separators
  - Fonts: `Urbanist`, `Newsreader`, `IBM Plex Mono` (+ `Noto Sans Bengali` fallback for printed notices)
  - Uniform `20px` card radii & `9999px` pill controls
