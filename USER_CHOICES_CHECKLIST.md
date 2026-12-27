# The Learners Group (formerly WB School AI Manager) — Your Confirmed Choices Checklist

> **Status:** ✅ **ALL 51 DECISIONS LOCKED (Zero Assumptions)**  
> Root-level single source of truth recording every option you selected.

---

## Core Architecture & Hosting (₹0 / $0 Forever)
- **Website Link (Fixed Forever):** `https://ayushsomsadya-beep.github.io/wb-school-shs-wb-34332/` (GitHub Pages from `main` → `/docs`, HTTPS enforced)
- **Multi-School Auto-Awake Backend (Fixed Forever):** `https://wb-school-bridge.onrender.com` (Render Free, Docker, **only small Python scripts — ZERO persistent data stored on Render!** Auto-wakes on first visit in ~50s, sleeps after 15 min idle, ₹0 / no credit card)
- **Multi-School Encrypted Registry:** **Turso Free** (`5 GB`, `500M` reads/mo, `10M` writes/mo, **no credit card, never pauses**) storing **ONLY** `school_code`, `school_name`, `drive_email`, and **AES-256-GCM encrypted** Google Drive refresh tokens (`TENANT_MASTER_KEY` on Render; zero `RENDER_API_KEY`!)
- **AI Engine (API-Key Only):** **Gemini Flash**, **Groq**, **OpenRouter**, or any OpenAI-compatible provider key stored safely in **Render Environment Variables** (zero local LLM / zero Ollama; Colab v2 archived in `archive/colab-v2/`)
- **Live Wake-Up Status:** Website automatically wakes Render and handles `502`/`503` wake states (`Waking Render Server…` → `Multi-School Server Ready`)
- **Data Storage (100% Each School's Own Google Drive):** `My Drive/WB_School_AI/sessions/<session_year>/{db,photos,pdfs}` + unique per-school `.jwt_secret` — Render isolates temp DBs by `school_code` and wipes automatically after 30s idle & on shutdown!
- **UI Language:** **English only** (generated PDF notices still support Bengali Unicode text via `fonts-noto-core`)
- **UI Design:** Exact **Loam o03** palette (`12/12` tokens), split-capsule arrow buttons (`.split-cta`), 5-slot motion grammar (`cubic-bezier` curves), zero gradients/blur/drop shadows
- **Search Engine Blocking:** Full `noindex, nofollow, noarchive, nosnippet, noimageindex` meta tags, `robots.txt` blocking all search & AI crawlers, and `X-Robots-Tag` headers on the Render backend

---

## Confirmed Answers (Q1 – Q46)

| # | Question | Your Confirmed Choice |
|---|---|---|
| **Q1** | Emergency attendance/remarks override + Login tracking | **Yes** — on emergencies/absences, `Admin`, `HM`, or `TIC` can edit a section's attendance & remarks *(always logged in Audit Log)*. **Every login** (success & failed — who, post, exact IST timestamp, IP & device hint) is permanently saved. |
| **Q2** | First routine & AI edit permission | **First routine is made manually by hand** after adding classes, sections, students, teachers & subjects (clean editable Mon–Sat grid with clash warnings). **Strict AI Permission Gate:** AI can **never** make unpermitted/silent DB changes — it must preview and wait for explicit **`Approve & Apply`** confirmation. |
| **Q3** | What carries over on "Complete Session" (1-year rollover) | **Option B:** Carry over School profile, Posts, `Admin`/`HM`/`TIC`, Teachers & accounts, and Class/Section structure into a **brand new Google Drive folder** for the new year (old year untouched, read-only archive). **Students promoted via hand-chosen list** by each Class Teacher (`Promote → Next Class` / `Retain → Same Class` / `Passed Out / TC`). |
| **Q4** | First-Time Setup Wizard mandatory account | **Option A:** Require **only `Admin`** during the Setup Wizard. Inside the dashboard, `Admin` creates `HM`/`TIC`, Posts, Teachers, Classes/Sections, and Students. |
| **Q5** | Regular teachers' permissions | **Option A:** **Own work only** — CT edits daily attendance & remarks for their assigned section; teachers edit marks & syllabus progress for subjects they teach; special post holders (e.g., `MDM In-Charge`, `Exam Secretary`) unlock only their matching module; everything else is `Admin` / `HM` / `TIC` only. |
| **Q6** | Class Teacher (CT) limit per teacher | **Option B:** Strictly **1 CT per section**, and **one teacher may be CT of multiple sections** if needed. |
| **Q7** | Does `Admin` teach classes? | **Option A:** **Pure management/head account** — excluded from teacher routines, proxies, and invigilation rosters. |
| **Q8** | Simultaneous logins per account | **Strictly 1 active device per account** (logging in on a new device automatically signs out the old device) **AND** `Admin` has a **`Force Sign Out All Devices`** (Multi-Logout) button. |
| **Q9** | Browser cache & refresh behavior | **Option B:** **Zero** school data in browser storage, **zero** `localStorage`, **zero** Service Worker offline cache, strict `Cache-Control: no-store`. Login token stored **only** in temporary tab-only `sessionStorage` (survives F5 refresh, vanishes when tab closes). |
| **Q10** | Student promotion "Next Class" mapping | **Option A:** When creating each class/section, `Admin` picks its **`Next Class`** dropdown (auto-suggested like `V → VI`, `X → Passed Out`, and editable for streams like `XI-Sci → XII-Sci`). |
| **Q11** | Student remarks visibility | **Option B:** All teachers can read remarks, but strictly only that section's **CT** (or `Admin`/`HM`/`TIC` on emergency override) can add/edit them. |
| **Q12** | Removing teachers, HM/TIC, posts, or students | **Option A (Safe Archive / Soft Delete):** Immediately disables login and hides from active lists/routines, while preserving all past attendance, marks, and Audit Log history intact forever. |
| **Q13** | Forgot password recovery | **Option A:** Only **`Admin`** can reset any password *(and if `Admin` forgets their own password, they reset it directly inside a private Google Colab Recovery Cell)*. |
| **Q14** | Academic Session folder naming | **Option B:** **Editable label** typed by `Admin` (default e.g. `2026`, or `2026-27` if April–March). |
| **Q15** | Guardian phone number visibility | **Option A:** Strictly **`Admin`, `HM`, `TIC`, and that section's own Class Teacher (CT)** *(hidden from all other teachers in UI, API, and AI tool outputs)*. |
| **Q16** | `/api/cloud/chat` when Colab sleeps | **Superseded by Q24:** `/api/cloud/chat` and Render LLM keys removed entirely (zero API keys stored on Render; Colab CPU runs API-key AI directly). |
| **Q17** | Local LLM download (`qwen2.5:7b` / Ollama) | **Completely removed.** Colab skips Ollama & model downloads entirely (fast ~20s boot, CPU works!) and runs all 19 school tools via your **API key** (`Gemini Flash`, `Groq`, `OpenRouter`, or custom OpenAI-compatible provider in Colab Secrets). |
| **Q18** | PDF Export & Download Privacy | **Option A:** Report Card PDFs → `Admin`/`HM`/`TIC` + that student's **own CT only** (ownership tracked in `pdf_records`); Invigilation Roster PDFs → `Admin`/`HM`/`TIC` + `Exam Secretary` only; Substitution Slips → `Admin`/`HM`/`TIC` only; Routine & Notice PDFs → downloadable by all teachers (exportable by `Admin`/`HM`/`TIC` only). |
| **Q19** | Cross-Section Read Access | **Restricted** to `Admin`/`HM`/`TIC` + own CT section / own subjects (`get_attendance_report` & `generate_merit_list` require Head or own CT; `get_syllabus_summary` filters to teacher's own subjects/CT sections). |
| **Q20** | AI `add_teacher_profile` tool | **Removed from AI tools** (now 19 tools) so teachers are always added via **Posts & Teachers → Add Teacher** with mandatory username + password (zero password exposure in AI chat). |
| **Q21** | Direct UI Forms | **All added before pushing:** Create/Update Exam Schedule, Export Routine PDF, Export Report Card PDF, Attendance Report (`<75%`), Monthly MDM Summary, and View Syllabus Summary. |
| **Q22** | Pending Students on Session Rollover | **Block `Complete Session`** (`409 Conflict` + disabled UI button) until **every active student** is marked `Promote`, `Retain`, or `Passed Out`. |
| **Q23** | Manual Routine Subject Check | **Flexible:** `Admin`/`HM`/`TIC` may assign any non-Admin teacher to any subject in the manual grid (live teacher clash guard remains enforced). |
| **Q24** | Unwanted / Legacy Cleanup | **Deleted:** removed legacy v1 `wb_school_ai_colab.ipynb` & `wb_school_ai_colab_blueprint.md`, removed redundant Render `/api/cloud/chat` + Gemini/Groq fallback keys from `bridge/app.py` & `bridge/render.yaml`, and removed the Render Draft-Only dropdown from `docs/js/app.js`. |
| **Q25** | Auto-Awake Backend (No Colab) & Zero Render Data Storage | **Option A Selected:** Set aside Colab v2 in `archive/colab-v2/` and merged the small Python backend scripts directly into **Render Free** (`bridge/`) for **true auto-awake (₹0, no card)**. **Strict rule:** *nothing* is stored permanently on Render except the small scripts. |
| **Q26** | No Broad `RENDER_API_KEY` | **Option B (Maximum Safety):** Zero account-wide `RENDER_API_KEY` stored on Render. |
| **Q27** | Multi-School SaaS Architecture | **Turso Free + AES-256-GCM encrypted tenant registry:** multiple schools share this one link; **teachers sign in with `School Code + Username + Password`** (or `...?school=CODE`). Each school's Drive refresh token is AES-256-GCM encrypted in Turso; **100% of each school's DB, photos, PDFs, archives & `.jwt_secret` stay strictly inside that school's own Google Drive.** |
| **Q28** | Native `window.confirm()` Popups | Replaced all 4 browser `window.confirm()` popups with custom **Loam o03** `openConfirmModal()` *(pending final glance)*. |
| **Q29** | All 13 Audited Bugs & Security Fixes | Fixed: single-use 60s OAuth ticket (no JWT in URL), per-school `db_op_lock()`, `asyncio.to_thread()` in OAuth callback, atomic single-upload `api_add_teacher`, safe rollover ordering (`upload_new_session_db` before `SESSION_CLOSED`), strict `TENANT_MASTER_KEY`, IST helpers across all 15 sites, single-upload audit batching, PDF photo cache, `photo_uploaded` fix, cold-start `502`/`503` wake handling, `setup-form` `withBusy()` lock, `#su-cp` label, unused `quote` import removed. |
| **Q30** | Archived Teacher in Existing Routine Cells | Existing manual routine slots remain intact and display **`(Archived)`** warning style so Admin knows to reassign *(never silently deletes timetable history)*. |
| **Q31** | Student Password Changes | **Option B:** Strictly **Class Teacher (CT) only** can change/reset student passwords *(students cannot change their own passwords)*. |
| **Q32** | Who Sees Student Credentials in Students List | **Option B:** Strictly that section's **own CT + Admin / HM / TIC** *(AES-256-GCM encrypted in DB, `bcrypt`-hashed for login; hidden from other teachers & SI/DI)*. |
| **Q33** | Student Portal Menu Items | **Class Diary (CW/HW)** + **1-to-1 Teacher Chat** + **MDM Photos** + **Own Attendance** + **Class Timetable** + **School Notices** *(Report Cards excluded)*. |
| **Q34** | Diary Homework Submissions | **Option A:** **Read-only Diary** — teachers post CW/HW (+ optional attachment); **zero student uploads**. |
| **Q35** | 1-to-1 Student ↔ Teacher Chat Rules | **`1A`:** Only own class subject teachers + own CT · **`2A`:** Text only · **`3A`:** Admin/HM/TIC get logged read-only child-safety oversight. |
| **Q36** | Mid-Day Meal (MDM) Photo Sharing | **Option A:** `MDM In-Charge` + `Admin/HM/TIC` upload auto-compressed crisp **WebP** photos (max 1280px, smallest size); viewable by SI/DI, Head roles, Teachers & Students/Parents. |
| **Q37** | SI & DI Read-Only Access | **Option A:** Per-school read-only `SI` / `DI` logins created by Admin (sign in with `School Code + Username + Password`). Read-only: MDM logs + photos, Attendance %, counts, Class Diary, Notices, Archives. Strictly hidden: guardian phones, student credentials & private chats. |
| **Q38** | Student Portal Location | **Option A:** Separate clean page inside the same GitHub Pages site (`docs/student/`) using the exact same **Loam o03** flat color theme & backend. |
| **Q39** | SI & DI Access to Student Remarks | **Option A:** **Blocked (`403`)** — internal teacher student remarks stay private to school staff only. |
| **Q40** | Teachers Viewing Other Classes' Diary | **Option A:** **Yes, read-only** — teachers can read other classes' diaries to coordinate homework load (posting remains strictly own subjects / own CT section). |
| **Q41** | Unfinished School-Code Reservation Window | **Option A:** **15 minutes** — after Step 1 Drive OAuth, an unfinished `school_code` stays locked for 15 minutes and requires a signed `setup_token` (in URL `#fragment`) to complete Step 2 Admin setup. |
| **Q42** | Teacher Phone Numbers on Invigilation Roster PDF | **Option A:** **Hide** teacher personal phone numbers on `export_invigilation_roster_pdf` unless exported by `Admin` / `HM` / `TIC` (server-enforced; `Exam Secretary` cannot override via API or AI). |
| **Q43** | Monthly MDM Summary RBAC & 7-Day MDM Photo Auto-Delete | **Option A (Optional module):** `get_monthly_mdm_summary` restricted to `Admin` / `HM` / `TIC` / `MDM In-Charge` (+ `SI`/`DI` read-only via Inspector Overview; unrelated teachers blocked `403`). **MDM Photos:** show **today & past 7 days only**; any photo older than 7 days is automatically **permanently deleted** from both SQLite and Google Drive. |
| **Q44** | AI Chat Rate Limit & Marks Entry Form | **Option A:** **`12/min` per-user** rate limit on `/api/ai/chat` + upgraded **roll-number student table** for Marks Entry (keeping optional *Quick JSON Paste* toggle). |
| **Q45** | Student Edit, Archive/TC & Restore UI | **Option A:** Add `Edit`, `Archive / TC` (confirm modal; disables student login immediately), and `Restore` controls in `Classes & Students` for `Admin` / `HM` / `TIC`. |
| **Q46** | Archived Diary & Chats Viewer | **Option A:** Expose read-only **`DIARY`** (`Admin`/`HM`/`TIC` + `SI`/`DI`) and **`CHATS`** (`Admin`/`HM`/`TIC` only, audit-logged as `ARCHIVE_CHAT_SAFETY_VIEW`; `403` for `SI`/`DI`) in `Sessions & Archive`. |
| **Q47** | Mobile "Add to Home Screen" / Install Button | **Yes:** Show a clean **`Add to Home Screen` / `Install App`** button on Staff & Student portals (Android Chrome `beforeinstallprompt` + iOS Safari 2-step Share guide); auto-hides when installed or inside APK. |
| **Q48** | App Branding (`The Learners Group`) | **Option A + B:** Rebrand website, Student Portal, Privacy Policy, Manifest & backend `/` status page to **`The Learners Group`** (`short_name`: **`Learners Group`**). Internal Drive folder `WB_School_AI/`, all existing schools (e.g., `AUDIT26`), PDF school-name headers, and the separate Android APK stay untouched. |
| **Q49** | Persistent Login Across Restarts *(updates Q9)* | **Never expire automatically:** omit JWT `exp` (`verify_exp: False` while strictly verifying signature, `school_code`, `role`, `jti` revocation, `global_session_epoch`, `is_active`, and `session_version` / `student_sv`). Store login tokens + School Code + theme (`wbs_theme`) in **`localStorage`** so website, mobile PWA & PC installed PWA stay signed in until manual Sign Out, another active device login, password change/archive, or Admin Force Sign Out All Devices. *(All other data remains strictly uncached.)* |
| **Q50** | Student Self-Service Change Password *(updates Q31)* | **Yes:** Students can change their own password (`6–64` chars, current password required) inside the Student Portal. Syncs both `bcrypt` login hash & AES-256-GCM encrypted stored copy so the new password **automatically appears to Admin/HM/TIC + that section's own CT** (stays hidden from other teachers & SI/DI). Bumps `student_sv` to sign out other devices while issuing a fresh token for the current device. |
| **Q51** | 20 Themes + Inline PDF Viewer + Logo | Default **Loam o03** + 20 sharp WCAG AA themes (`120/120` pass) saved in `localStorage` (`wbs_theme`); inline PDF viewer inside Student Notices & Staff PDF Archive; new School Manager logo & PWA icons (`?v=3` cache-busted). |

---

## Additional Core Requirements Locked
- **Supreme `Admin` Post** above `HM` and `TIC` — can edit, reset credentials, disable, or remove **any** post, user, or teacher account (**including `HM` and `TIC`**).
- **Mandatory personal account** for every teacher (`login_username` + `bcrypt`-hashed `login_password`), with **subjects displayed beside each teacher**.
- **Default Posts:** `Admin`, `HM`, `TIC`, `Assistant Teacher`, `Para-Teacher`, `Exam Secretary`, `MDM In-Charge`, `Clerk`, `SI` (read-only), `DI` (read-only) + **`+ Create Custom Post`**.
- **Dedicated Students Record Directory** organized by **Class → Section**.
- **Complete Silent Audit Log** of every database change & login — visible **exclusively** to `Admin`, `HM`, and `TIC` (`403 Forbidden` for all others).
- **Previous Session Archives** on Google Drive — accessible to `Admin`, `HM`, and `TIC` (read-only), and limited read-only oversight (`teachers`, `students`, `mdm`, `notice_`/`routine_` PDFs only — no `audit`, no private PDFs) for `SI` / `DI` (Q37=A).
