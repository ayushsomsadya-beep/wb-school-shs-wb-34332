# WB School AI Manager v3 — Architecture Summary

> **Status:** Locked & Aligned with `USER_CHOICES_CHECKLIST.md` (Q1–Q44) · **₹0 / $0 Forever**

---

## 1. Hosting & Storage (Exact Breakdown of Every Byte)

| Layer | Service | What Is Stored There | Cost |
|---|---|---|---|
| **Staff & Inspector Portal** | GitHub Pages (`docs/`) | Static HTML/CSS/JS/icons only. Zero school data, zero API keys. | ₹0 |
| **Student & Parent Portal** | GitHub Pages (`docs/student/`) | Separate static Loam o03 portal (`Class Diary`, `1-to-1 Teacher Chat`, `MDM Photos`, `Attendance`, `Timetable`, `Notices`). Zero school data. | ₹0 |
| **Multi-School Auto-Awake Backend** | Render Free Docker (`bridge/`) | **7 small Python scripts only** (`--workers 1`, sleeps after 15 min idle, auto-wakes ~50s). Ephemeral `/tmp/wb_ephemeral_<SCHOOL_CODE>/` scratch DB wiped after **30s idle** and on shutdown (LRU-capped at 4 schools). Zero `RENDER_API_KEY`. | ₹0 |
| **Encrypted Tenant Registry** | Turso Free (HTTPS `/v2/pipeline`) | **Routing only:** `school_code`, `school_name`, `drive_email`, **AES-256-GCM encrypted** Google Drive refresh tokens + nonce, and hashed 60s single-use OAuth tickets. **Zero** students, teachers, marks, chats, PDFs, or photos. | ₹0 |
| **100% of School Data** | Each school's **own Google Drive** (`WB_School_AI/`) | `active_session.json`, unique per-school `.jwt_secret`, and `sessions/<year>/{db,photos,pdfs,diary,mdm_photos,logs}` (`mdm_photos` auto-purged after **7 days**). | ₹0 |
| **AI Engine (API-Key Only)** | Gemini Flash / Groq / OpenRouter | Transient single-turn prompt + relevant tool output when a staff member sends an AI message (`12/min` per user). Zero Ollama, zero local LLM. | ₹0 |
| **Browser** | Tab-only `sessionStorage` | Current 12h JWT (`wbs_token` / `wbs_st_token`), last school code, and temporary 15-min `setup_token`. **Zero `localStorage`**, **zero Service Worker cache** (`cache: 'no-store'`). | ₹0 |

---

## 2. Authentication, RBAC & Isolation

- **Login:** `School Code + Username + Password` (staff/inspector) or `School Code + Student ID + Password` (student portal).
- **Per-school signing secret:** Every school's JWT is signed with that school's own `.jwt_secret` inside its Google Drive — forged cross-tenant tokens always fail `401`.
- **Single active device:** `session_version` / `student_sv` bumps on every login and password reset; `Admin` also has `Force Sign Out All Devices` (`global_session_epoch`).
- **Role hierarchy:**
  - `Admin` (supreme non-teaching management account)
  - `HM` / `TIC` (head roles; emergency override logged in Audit Log; read-only child-safety chat oversight logged)
  - Teachers / Special Posts (`CT`-locked attendance/remarks/student-password-changes/promotion; subject-locked marks/syllabus; `MDM In-Charge` / `Exam Secretary` modules)
  - `SI` / `DI` (read-only school oversight; zero edits, zero guardian phones, zero student creds, zero private chats, zero internal remarks, zero audit logs, zero private PDFs)
  - Students (strictly isolated per student; read-only diary; text-only 1-to-1 chat with own class teachers & CT; no Report Cards; cannot change own password)

---

## 3. UI & Privacy Rules

- **Loam o03 flat design system** (`12` exact hex tokens, split-capsule `.split-cta`, zero gradients/blur/drop shadows, WCAG 1.4.3 & 1.4.11 compliant).
- **Strict search/crawler blocking:** `noindex, nofollow, noarchive, nosnippet, noimageindex`, `robots.txt`, and `X-Robots-Tag` headers.
- **Colab v2** is archived under `archive/colab-v2/` for reference only (not used by v3).
