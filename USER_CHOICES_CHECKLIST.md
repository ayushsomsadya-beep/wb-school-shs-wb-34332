# WB School AI Manager — Your Confirmed Choices Checklist

> **Status:** ✅ **ALL 24 DECISIONS LOCKED (Zero Assumptions)**  
> Root-level single source of truth recording every option you selected.

---

## Core Architecture & Hosting (₹0 / $0 Forever)
- **Website Link (Fixed Forever):** `https://ayushsomsadya-beep.github.io/wb-school-shs-wb-34332/` (GitHub Pages from `main` → `/docs`, HTTPS enforced)
- **Bridge Backend (Fixed Forever):** `https://wb-school-bridge.onrender.com` (Render Free, Docker, `BRIDGE_SECRET`, CORS locked to `https://ayushsomsadya-beep.github.io`)
- **AI Brain & Compute:** Your Google Colab (**CPU works — no T4 GPU required!**) using **API-key AI only** (**Gemini Flash**, **Groq**, **OpenRouter**, or any OpenAI-compatible provider key stored safely in Colab Secrets — **Ollama / local `qwen2.5:7b` download completely removed** for ~20s fast boot!)
- **Live Wake-Up Status:** Website displays real-time **`% awakened` + ETA countdown** while Colab boots (`Run All` each morning)
- **Data Storage:** School's Google Drive (`My Drive/WB_School_AI/sessions/<session_year>/`) — testing used your personal Gmail/Drive; production uses the school's Gmail/Drive on Colab
- **UI Language:** **English only** (generated PDF notices still support Bengali Unicode text via `fonts-noto-core`)
- **UI Design:** Exact **Loam o03** palette (`12/12` tokens), split-capsule arrow buttons (`.split-cta`), 5-slot motion grammar (`cubic-bezier` curves), zero gradients/blur/drop shadows
- **Search Engine Blocking:** Full `noindex, nofollow, noarchive, nosnippet, noimageindex` meta tags, `robots.txt` blocking all search & AI crawlers, and `X-Robots-Tag` headers on both Render Bridge and Colab Brain

---

## Confirmed Answers (Q1 – Q24)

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

---

## Additional Core Requirements Locked
- **Supreme `Admin` Post** above `HM` and `TIC` — can edit, reset credentials, disable, or remove **any** post, user, or teacher account (**including `HM` and `TIC`**).
- **Mandatory personal account** for every teacher (`login_username` + `bcrypt`-hashed `login_password`), with **subjects displayed beside each teacher**.
- **Default Posts:** `Admin`, `HM`, `TIC`, `Assistant Teacher`, `Para-Teacher`, `Exam Secretary`, `MDM In-Charge`, `Clerk` + **`+ Create Custom Post`**.
- **Dedicated Students Record Directory** organized by **Class → Section**.
- **Complete Silent Audit Log** of every database change & login — visible **exclusively** to `Admin`, `HM`, and `TIC` (`403 Forbidden` for all others).
- **Previous Session Archives** on Google Drive — accessible **exclusively** to `Admin`, `HM`, and `TIC` (read-only).
