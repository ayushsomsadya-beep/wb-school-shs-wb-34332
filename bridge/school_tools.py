"""
WB School AI — Deterministic School Management Tools (Modules A–I)
Zero persistent Render storage: photos and PDFs sync directly to Google Drive,
and pandas / ortools / weasyprint are lazy-imported to keep Render Free RAM low.
"""
import os
import io
import gc
import re
import html
import json
import math
import base64
import shutil
import secrets
import sqlite3
import datetime
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

from drive_store import get_active_store, today_ist_iso
from tenant_registry import now_ist
from school_db import (
    DEFAULT_DISE_CODE,
    DEFAULT_SCHOOL_ADDRESS,
    DEFAULT_SCHOOL_NAME,
    MDM_RATE_PRIMARY,
    MDM_RATE_UPPER_PRIMARY,
    get_conn,
    get_current_session,
)

# ==============================================================================
# SHARED HELPERS & NORMALIZATION
# ==============================================================================
DAYS_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
DAY_NAME_MAP = {
    "mon": "Mon", "monday": "Mon",
    "tue": "Tue", "tues": "Tue", "tuesday": "Tue",
    "wed": "Wed", "wednesday": "Wed",
    "thu": "Thu", "thur": "Thu", "thurs": "Thu", "thursday": "Thu",
    "fri": "Fri", "friday": "Fri",
    "sat": "Sat", "saturday": "Sat",
    "sun": "Sun", "sunday": "Sun",
}

SUBJECT_ALIASES = {
    "beng": "Bengali", "bengali": "Bengali", "bangla": "Bengali", "বাংলা": "Bengali",
    "eng": "English", "english": "English", "ইংরেজি": "English",
    "math": "Mathematics", "maths": "Mathematics", "mathematics": "Mathematics", "গণিত": "Mathematics",
    "ps": "Physical Science", "phy": "Physical Science", "physics": "Physical Science",
    "physical science": "Physical Science", "phys sci": "Physical Science", "ভৌত বিজ্ঞান": "Physical Science",
    "ls": "Life Science", "bio": "Life Science", "biology": "Life Science",
    "life science": "Life Science", "জীবন বিজ্ঞান": "Life Science",
    "hist": "History", "history": "History", "ইতিহাস": "History",
    "geo": "Geography", "geography": "Geography", "ভূগোল": "Geography",
    "comp": "Computer", "computer": "Computer", "cs": "Computer", "computer science": "Computer",
    "sans": "Sanskrit", "sanskrit": "Sanskrit", "সংস্কৃত": "Sanskrit",
    "sci": "Science", "science": "Science",
    "pe": "Physical Education", "work ed": "Work Education",
}

ROMAN_CLASS_MAP = {
    "1": "I", "2": "II", "3": "III", "4": "IV", "5": "V", "6": "VI",
    "7": "VII", "8": "VIII", "9": "IX", "10": "X", "11": "XI", "12": "XII",
}

def _canonical_subject(subj: str) -> str:
    s = str(subj or "").strip()
    if not s:
        return ""
    return SUBJECT_ALIASES.get(s.lower(), s)

def _parse_subjects_list(subjects: Union[str, List[str]]) -> List[str]:
    if isinstance(subjects, list):
        items = subjects
    elif isinstance(subjects, str):
        raw = subjects.strip()
        if raw.startswith("["):
            try:
                parsed = json.loads(raw)
                items = parsed if isinstance(parsed, list) else [raw]
            except Exception:
                items = [x.strip() for x in raw.strip("[]").split(",")]
        else:
            items = [x.strip() for x in re.split(r"[,;/]", raw)]
    else:
        items = []
    seen = set()
    cleaned = []
    for item in items:
        c = _canonical_subject(item)
        if c and c.lower() not in seen:
            seen.add(c.lower())
            cleaned.append(c)
    return cleaned

def _normalize_class_query(class_name: str, section: str = "") -> Tuple[str, str]:
    raw = str(class_name or "").strip()
    sec = str(section or "").strip().upper()
    if not sec and "-" in raw:
        parts = raw.rsplit("-", 1)
        # Keep stream names like XII-Sci intact when no section letter
        if len(parts[1].strip()) == 1 and parts[1].strip().isalpha():
            raw, sec = parts[0].strip(), parts[1].strip().upper()
    low = raw.lower()
    if low.startswith("class "):
        label = raw[6:].strip()
    elif low.startswith("cls "):
        label = raw[4:].strip()
    else:
        label = raw
    if label in ROMAN_CLASS_MAP:
        label = ROMAN_CLASS_MAP[label]
    if label.upper() in ("V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "I", "II", "III", "IV"):
        label = label.upper()
    norm_class = f"Class {label}" if label and not label.lower().startswith("class ") else raw
    return norm_class, (sec or "A")

_TRUSTED_SVG_URIS: set = set()
_TRUSTED_SVG_LOCK = threading.Lock()

def _register_trusted_svg_uri(uri: str) -> str:
    with _TRUSTED_SVG_LOCK:
        if len(_TRUSTED_SVG_URIS) > 256:
            _TRUSTED_SVG_URIS.clear()
        _TRUSTED_SVG_URIS.add(uri)
    return uri

def _is_trusted_svg_uri(uri: str) -> bool:
    with _TRUSTED_SVG_LOCK:
        return uri in _TRUSTED_SVG_URIS

def _parse_strict_int(val: Any, min_val: Optional[int] = None, max_val: Optional[int] = None) -> int:
    if isinstance(val, bool):
        raise ValueError("Boolean is not a valid integer.")
    if isinstance(val, float):
        if not math.isfinite(val) or not val.is_integer():
            raise ValueError(f"Invalid integer '{val}'.")
        n = int(val)
    elif isinstance(val, int):
        n = val
    elif isinstance(val, str):
        s = val.strip()
        if not s:
            raise ValueError("Empty string is not a valid integer.")
        if s.startswith(("+", "-")):
            digits = s[1:]
            if not (digits.isascii() and digits.isdigit()):
                raise ValueError(f"Invalid integer '{val}'.")
        elif not (s.isascii() and s.isdigit()):
            raise ValueError(f"Invalid integer '{val}'.")
        n = int(s)
    else:
        raise ValueError(f"Invalid integer '{val}'.")
    if min_val is not None and n < min_val:
        raise ValueError(f"Value {n} must be >= {min_val}.")
    if max_val is not None and n > max_val:
        raise ValueError(f"Value {n} must be <= {max_val}.")
    return n

def _parse_time_minutes(time_str: Any) -> int:
    """Parse 24h HH:MM or 12h HH:MM AM/PM strictly into minutes since midnight."""
    s = str(time_str if time_str is not None else "").strip()
    if not s:
        raise ValueError("Time cannot be empty.")
    m24 = re.fullmatch(r"(\d{1,2}):(\d{2})", s)
    if m24 and s[0].isascii():
        hh, mm = int(m24.group(1)), int(m24.group(2))
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return hh * 60 + mm
        raise ValueError(f"Invalid 24-hour time '{s}'. Use HH:MM (00:00–23:59).")
    m12 = re.fullmatch(r"(\d{1,2}):(\d{2})\s*([AaPp][Mm])", s)
    if m12 and s[0].isascii():
        hh, mm, mer = int(m12.group(1)), int(m12.group(2)), m12.group(3).upper()
        if 1 <= hh <= 12 and 0 <= mm <= 59:
            hh24 = (hh % 12) + (12 if mer == "PM" else 0)
            return hh24 * 60 + mm
    raise ValueError(f"Invalid time format '{s}'. Use HH:MM (e.g., '11:00' or '13:30').")

def _format_minutes_hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"

def _find_class_row(conn: sqlite3.Connection, class_name: str, section: str = "") -> Optional[sqlite3.Row]:
    raw_c = str(class_name or "").strip()
    section_clean = str(section or "").strip().upper()
    norm_c, norm_s = _normalize_class_query(raw_c, section_clean)
    row = conn.execute(
        "SELECT * FROM classes WHERE LOWER(class_name) = LOWER(?) AND UPPER(section) = UPPER(?) AND is_active = 1",
        (norm_c, norm_s),
    ).fetchone()
    if row:
        return row
    # Also match raw (class_name, section) directly so classes saved as "X" / "10" / "XI-Sci" always resolve!
    raw_s = section_clean or norm_s
    row = conn.execute(
        "SELECT * FROM classes WHERE LOWER(class_name) = LOWER(?) AND UPPER(section) = UPPER(?) AND is_active = 1",
        (raw_c, raw_s),
    ).fetchone()
    if row:
        return row
    # Try matching combined string directly (e.g., "X-A" or "Class X-A") only when no conflicting section given
    row = conn.execute(
        "SELECT * FROM classes WHERE is_active = 1 AND (LOWER(class_name || '-' || section) = LOWER(?) OR LOWER(class_name || ' ' || section) = LOWER(?))",
        (raw_c, raw_c),
    ).fetchone()
    if row and (not section_clean or str(row["section"] or "").upper() == section_clean):
        return row
    if not section_clean:
        rows = conn.execute("SELECT * FROM classes WHERE LOWER(class_name) IN (LOWER(?), LOWER(?)) AND is_active = 1", (norm_c, raw_c)).fetchall()
        if len(rows) == 1:
            return rows[0]
    return None

def _find_teacher_row(
    conn: sqlite3.Connection,
    identifier: str,
    active_only: bool = False,
    exclude_admin: bool = False,
) -> Optional[sqlite3.Row]:
    q = str(identifier or "").strip()
    if not q:
        return None
    clauses = []
    if active_only:
        clauses.append("is_active = 1")
    if exclude_admin:
        clauses.append("UPPER(designation) != 'ADMIN'")
    extra_sql = (" AND " + " AND ".join(clauses)) if clauses else ""
    if q.isascii() and q.isdigit():
        row = conn.execute(f"SELECT * FROM teachers WHERE id = ?{extra_sql}", (int(q),)).fetchone()
        if row:
            return row
    # Exact short_code match
    row = conn.execute(f"SELECT * FROM teachers WHERE UPPER(short_code) = UPPER(?){extra_sql}", (q,)).fetchone()
    if row:
        return row
    # Exact name match
    row = conn.execute(f"SELECT * FROM teachers WHERE LOWER(name) = LOWER(?){extra_sql}", (q,)).fetchone()
    if row:
        return row
    # Partial name match (reject ambiguity when >1 active match!)
    rows = conn.execute(f"SELECT * FROM teachers WHERE LOWER(name) LIKE LOWER(?){extra_sql}", (f"%{q}%",)).fetchall()
    if len(rows) == 1:
        return rows[0]
    if len(rows) > 1:
        active = [r for r in rows if r["is_active"]]
        if len(active) == 1:
            return active[0]
        if len(active) > 1:
            matches = ", ".join(f"{r['name']} ({r['short_code']})" for r in active[:6])
            raise ValueError(f"Ambiguous teacher '{q}' matches multiple active teachers: {matches}. Specify short_code or full name.")
        matches = ", ".join(f"{r['name']} ({r['short_code']})" for r in rows[:6])
        raise ValueError(f"Ambiguous teacher '{q}' matches multiple teachers: {matches}. Specify short_code or full name.")
    return None

def _safe_filename(text: str, max_len: int = 60) -> str:
    cleaned = re.sub(r"[^\w\-]+", "_", str(text or "file").strip(), flags=re.ASCII)
    cleaned = re.sub(r"_+", "_", cleaned).strip("_")
    return (cleaned[:max_len] or "document")

def _validate_date(date_str: str) -> str:
    s = str(date_str or "").strip()
    if s.lower() in ("today", "now", ""):
        return today_ist_iso()
    if s.lower() == "tomorrow":
        return (now_ist().date() + datetime.timedelta(days=1)).isoformat()
    try:
        return datetime.date.fromisoformat(s).isoformat()
    except ValueError:
        for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%d %b %Y", "%d %B %Y"):
            try:
                return datetime.datetime.strptime(s, fmt).date().isoformat()
            except ValueError:
                continue
    raise ValueError(f"Invalid date format '{date_str}'. Use YYYY-MM-DD (e.g., 2026-12-26).")

def _wbbse_grade(percentage: float) -> Tuple[str, str]:
    """Return official WBBSE Madhyamik grade & performance remark."""
    if percentage >= 90:
        return "AA", "Outstanding"
    if percentage >= 80:
        return "A+", "Excellent"
    if percentage >= 60:
        return "A", "Very Good"
    if percentage >= 45:
        return "B+", "Good"
    if percentage >= 35:
        return "B", "Satisfactory"
    if percentage >= 25:
        return "C", "Marginal"
    return "D", "Disqualified"

def _store_teacher_photo(photo_path: str, short_code: str) -> str:
    """Persist a validated Drive photo reference ('drive:<filename>') or base64 image data URI."""
    if not photo_path:
        return ""
    raw_val = str(photo_path).strip()
    if raw_val.startswith("drive:"):
        tail = raw_val[6:].strip()
        if not tail or "/" in tail or "\\" in tail or tail in (".", ".."):
            raise ValueError("Invalid Drive photo reference.")
        return Path(tail).name
    m = re.match(r"^data:image/(png|jpeg|jpg|webp);base64,(.+)$", raw_val, flags=re.IGNORECASE | re.DOTALL)
    if m:
        fmt = m.group(1).lower()
        ext = ".jpg" if fmt in ("jpeg", "jpg") else f".{fmt}"
        try:
            img_bytes = base64.b64decode(m.group(2).strip(), validate=True)
        except Exception:
            raise ValueError("Invalid base64 image data URI.")
        if not img_bytes or len(img_bytes) > 5 * 1024 * 1024:
            raise ValueError("Photo image must be non-empty and at most 5 MB.")
        try:
            from PIL import Image
            with Image.open(io.BytesIO(img_bytes)) as im:
                im.verify()
        except Exception:
            raise ValueError("Photo data URI is not a valid image.")
        fname = f"{_safe_filename(short_code.upper(), 20)}{ext}"
        get_active_store().upload_photo(fname, img_bytes)
        return fname
    raise ValueError(
        "Unsupported photo_path. Provide a 'drive:<filename>' reference or a "
        "data:image/(png|jpeg|jpg|webp);base64, URI."
    )

def _image_to_data_uri(photo_path: str, fallback_code: str = "T", photo_cache: Optional[Dict[str, Optional[bytes]]] = None) -> str:
    """Embed a teacher photo as a resized/compressed thumbnail data URI (with per-render cache)."""
    if photo_path:
        fname = Path(str(photo_path).replace("drive:", "")).name
        if photo_cache is not None and fname in photo_cache:
            raw_bytes = photo_cache[fname]
        else:
            try:
                raw_bytes = get_active_store().download_photo_bytes(fname)
            except Exception:
                raw_bytes = None
            if photo_cache is not None:
                photo_cache[fname] = raw_bytes
        if raw_bytes and len(raw_bytes) <= 10 * 1024 * 1024:
            try:
                from PIL import Image, ImageOps
                with Image.open(io.BytesIO(raw_bytes)) as img:
                    img = ImageOps.exif_transpose(img)
                    img.thumbnail((120, 140))
                    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                        rgba = img.convert("RGBA")
                        bg = Image.new("RGB", rgba.size, (255, 255, 255))
                        bg.paste(rgba, mask=rgba.split()[-1])
                        out_img = bg
                    elif img.mode != "RGB":
                        out_img = img.convert("RGB")
                    else:
                        out_img = img
                    buf = io.BytesIO()
                    out_img.save(buf, format="JPEG", quality=82, optimize=True)
                    thumb_bytes = buf.getvalue()
                b64 = base64.b64encode(thumb_bytes).decode("ascii")
                return f"data:image/jpeg;base64,{b64}"
            except Exception:
                pass
    label = html.escape((fallback_code or "T")[:3].upper())
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="92" viewBox="0 0 80 92">'
        f'<rect width="80" height="92" rx="6" fill="#e2e8f0" stroke="#94a3b8" stroke-width="2"/>'
        f'<circle cx="40" cy="34" r="16" fill="#64748b"/>'
        f'<path d="M14 82 C14 58, 66 58, 66 82 Z" fill="#64748b"/>'
        f'<text x="40" y="39" font-family="DejaVu Sans,sans-serif" font-size="13" font-weight="bold" '
        f'fill="#ffffff" text-anchor="middle">{label}</text>'
        f'</svg>'
    )
    b64_svg = base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return _register_trusted_svg_uri(f"data:image/svg+xml;base64,{b64_svg}")

# ==============================================================================
# MODULE A: TEACHER MANAGEMENT & PHOTO UPLOAD
# ==============================================================================
def add_teacher_profile(
    name: str,
    short_code: str,
    designation: str,
    subjects: Union[List[str], str],
    max_periods_per_week: int = 28,
    photo_path: str = "",
    phone: str = "",
) -> dict:
    """Create or update a teacher profile and persist their uploaded photo."""
    name = str(name or "").strip()
    short_code = str(short_code or "").strip().upper()
    if not name or not short_code:
        return {"status": "error", "error": "Both 'name' and 'short_code' are required."}

    desig_map = {
        "at": "AT", "assistant teacher": "AT",
        "hm": "HM", "headmaster": "HM", "headmistress": "HM",
        "tic": "TIC", "teacher-in-charge": "TIC", "teacher in charge": "TIC",
        "para-teacher": "Para-Teacher", "para teacher": "Para-Teacher", "para": "Para-Teacher",
    }
    raw_desig = str(designation or "Assistant Teacher").strip()
    norm_desig = desig_map.get(raw_desig.lower(), raw_desig)
    if not norm_desig:
        return {"status": "error", "error": "Designation/Post cannot be empty."}
    if norm_desig.lower() == "admin":
        return {"status": "error", "error": "Admin is a pure management post and cannot be added as a teacher."}

    subj_list = _parse_subjects_list(subjects)
    if not subj_list:
        return {"status": "error", "error": "At least one subject must be specified."}

    try:
        max_p = _parse_strict_int(max_periods_per_week, 1, 48)
    except Exception:
        return {"status": "error", "error": "'max_periods_per_week' must be an integer between 1 and 48."}

    try:
        saved_photo = _store_teacher_photo(photo_path, short_code) if photo_path else ""
    except ValueError as e:
        return {"status": "error", "error": str(e)}

    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM teachers WHERE UPPER(short_code) = UPPER(?)", (short_code,)
        ).fetchone()
        if existing:
            final_photo = saved_photo if saved_photo else (existing["photo_path"] or "")
            conn.execute(
                """UPDATE teachers
                   SET name = ?, designation = ?, subjects = ?, max_periods_per_week = ?,
                       photo_path = ?, phone = ?, is_active = 1
                   WHERE id = ?""",
                (name, norm_desig, json.dumps(subj_list), max_p, final_photo, str(phone or existing["phone"] or "").strip(), existing["id"]),
            )
            conn.commit()
            action = "updated"
            tid = existing["id"]
        else:
            cur = conn.execute(
                """INSERT INTO teachers
                   (name, short_code, designation, subjects, max_periods_per_week, photo_path, phone, is_active)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 1)""",
                (name, short_code, norm_desig, json.dumps(subj_list), max_p, saved_photo, str(phone or "").strip()),
            )
            conn.commit()
            action = "created"
            tid = cur.lastrowid
            final_photo = saved_photo

    return {
        "status": "ok",
        "action": action,
        "teacher": {
            "id": tid,
            "name": name,
            "short_code": short_code,
            "designation": norm_desig,
            "subjects": subj_list,
            "max_periods_per_week": max_p,
            "phone": str(phone or "").strip(),
            "photo_uploaded": bool(final_photo),
            "photo_path": final_photo,
        },
    }

def list_teachers(include_inactive: bool = False) -> dict:
    """Return all active teachers, their subjects, workload cap, and photo status."""
    with get_conn() as conn:
        sql = "SELECT * FROM teachers" + ("" if include_inactive else " WHERE is_active = 1") + " ORDER BY id"
        rows = conn.execute(sql).fetchall()

    photo_check_error = ""
    try:
        drive_photos = get_active_store().list_photos()
    except Exception as e:
        drive_photos = set()
        photo_check_error = f"{type(e).__name__}: {e}"
    teachers = []
    missing_photos = []
    for r in rows:
        p = r["photo_path"] or ""
        fname = Path(p.replace("drive:", "")).name if p else ""
        has_photo = bool(fname and fname in drive_photos)
        if not has_photo and r["is_active"]:
            missing_photos.append(f"{r['name']} ({r['short_code']})")
        teachers.append({
            "id": r["id"],
            "name": r["name"],
            "short_code": r["short_code"],
            "designation": r["designation"],
            "subjects": _parse_subjects_list(r["subjects"]),
            "max_periods_per_week": r["max_periods_per_week"],
            "phone": r["phone"] or "",
            "photo_uploaded": has_photo,
            "photo_path": p if has_photo else "",
            "is_active": bool(r["is_active"]),
        })

    result = {
        "status": "ok",
        "total_teachers": len(teachers),
        "photos_uploaded_count": sum(1 for t in teachers if t["photo_uploaded"]),
        "missing_photos": missing_photos,
        "teachers": teachers,
    }
    if photo_check_error:
        result["photo_check_error"] = photo_check_error
    return result

# ==============================================================================
# MODULE B: CLASH-FREE ROUTINE MAKER (GOOGLE OR-TOOLS CP-SAT)
# ==============================================================================
DEFAULT_WBBSE_WEEKLY_PERIODS = {
    "Class V":   {"Bengali": 5, "English": 5, "Mathematics": 5, "Physical Science": 3, "Life Science": 3, "History": 4, "Geography": 4, "Computer": 3},
    "Class VI":  {"Bengali": 5, "English": 5, "Mathematics": 5, "Physical Science": 3, "Life Science": 3, "History": 4, "Geography": 4, "Computer": 3},
    "Class VII": {"Bengali": 5, "English": 5, "Mathematics": 5, "Physical Science": 4, "Life Science": 4, "History": 4, "Geography": 4, "Computer": 3},
    "Class VIII":{"Bengali": 5, "English": 5, "Mathematics": 5, "Physical Science": 4, "Life Science": 4, "History": 4, "Geography": 4, "Computer": 3},
    "Class IX":  {"Bengali": 5, "English": 5, "Mathematics": 6, "Physical Science": 5, "Life Science": 4, "History": 4, "Geography": 4, "Computer": 3},
    "Class X":   {"Bengali": 5, "English": 5, "Mathematics": 6, "Physical Science": 5, "Life Science": 4, "History": 4, "Geography": 4, "Computer": 3},
}

def generate_master_routine(
    classes_config: Optional[Union[Dict[str, Dict[str, int]], List[Dict[str, Any]]]] = None,
    working_days: Optional[List[str]] = None,
    periods_per_day: int = 8,
    saturday_periods: int = 4,
) -> dict:
    """Solve a mathematically clash-free WB school master routine via OR-Tools CP-SAT.

    Guarantees:
      - Zero teacher clashes (no teacher in 2 rooms at the same day & period)
      - Zero class clashes (no class has 2 subjects at the same day & period)
      - Teacher weekly cap respected (<= max_periods_per_week)
      - Saturday half-day support for WBBSE/WBCHSE schools
    """
    # Normalize working days
    if not working_days:
        days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    else:
        days = []
        for d in working_days:
            nd = DAY_NAME_MAP.get(str(d).strip().lower())
            if nd and nd != "Sun" and nd not in days:
                days.append(nd)
        if not days:
            days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

    try:
        periods_per_day = _parse_strict_int(periods_per_day, 1, 8)
    except ValueError:
        return {"status": "error", "error": "'periods_per_day' must be an integer between 1 and 8."}
    try:
        saturday_periods = _parse_strict_int(saturday_periods, 0, periods_per_day)
    except ValueError:
        return {"status": "error", "error": f"'saturday_periods' must be an integer between 0 and {periods_per_day}."}

    # Build available slots list
    slots_by_day: Dict[str, List[int]] = {}
    all_slots: List[Tuple[str, int]] = []
    for d in days:
        p_count = saturday_periods if d == "Sat" else periods_per_day
        if p_count > 0:
            slots_by_day[d] = list(range(1, p_count + 1))
            for p in slots_by_day[d]:
                all_slots.append((d, p))
    total_slots_per_class = len(all_slots)
    if total_slots_per_class <= 0:
        return {"status": "error", "error": "No available timetable slots (total_slots_per_class <= 0). Existing routines preserved."}

    with get_conn() as conn:
        t_rows = conn.execute("SELECT * FROM teachers WHERE is_active = 1 AND UPPER(designation) != 'ADMIN' ORDER BY id").fetchall()
        c_rows = conn.execute("SELECT * FROM classes WHERE is_active = 1 ORDER BY id").fetchall()

        if not t_rows:
            return {"status": "error", "error": "No active teachers found. Add teachers first."}
        if not c_rows:
            return {"status": "error", "error": "No classes found in database."}

        teachers = {}
        teachers_by_subject: Dict[str, List[int]] = {}
        for r in t_rows:
            subs = _parse_subjects_list(r["subjects"])
            teachers[r["id"]] = {
                "id": r["id"],
                "name": r["name"],
                "short_code": r["short_code"],
                "subjects": subs,
                "max_periods": int(r["max_periods_per_week"]),
            }
            for s in subs:
                teachers_by_subject.setdefault(s.lower(), []).append(r["id"])

        # Normalize classes_config into {class_id: {"label": str, "subjects": {subj: count}}}
        resolved_classes: Dict[int, Dict[str, Any]] = {}
        if isinstance(classes_config, str) and classes_config.strip():
            try:
                classes_config = json.loads(classes_config)
            except Exception:
                return {"status": "error", "error": "classes_config must be valid JSON."}
        if not classes_config:
            for r in c_rows:
                base_plan = DEFAULT_WBBSE_WEEKLY_PERIODS.get(
                    r["class_name"],
                    {"Bengali": 5, "English": 5, "Mathematics": 5, "Physical Science": 3,
                     "Life Science": 3, "History": 4, "Geography": 4, "Computer": 3},
                )
                # Filter down only if class slots < default total
                plan = dict(base_plan)
                while sum(plan.values()) > total_slots_per_class and plan:
                    # Trim the subject with highest count first
                    heaviest = max(plan, key=lambda k: plan[k])
                    if plan[heaviest] <= 1:
                        del plan[heaviest]
                    else:
                        plan[heaviest] -= 1
                resolved_classes[r["id"]] = {
                    "class_id": r["id"],
                    "label": f"{r['class_name']}-{r['section']}",
                    "subjects": plan,
                }
        elif isinstance(classes_config, dict):
            for cname_key, subj_map in classes_config.items():
                if not isinstance(subj_map, dict):
                    return {"status": "error", "error": f"Subject allocation for class '{cname_key}' must be a JSON object."}
                crow = _find_class_row(conn, cname_key)
                if not crow:
                    return {"status": "error", "error": f"Class '{cname_key}' not found in database."}
                clean_map: Dict[str, int] = {}
                seen_canon: set = set()
                for k, v in subj_map.items():
                    canon = _canonical_subject(k)
                    if not canon:
                        return {"status": "error", "error": f"Empty subject name in class '{cname_key}'."}
                    ck = canon.lower()
                    if ck in seen_canon:
                        return {
                            "status": "error",
                            "error": f"Duplicate canonical subject '{canon}' in class '{crow['class_name']}-{crow['section']}'. Combine aliases into one entry.",
                        }
                    seen_canon.add(ck)
                    try:
                        cnt = _parse_strict_int(v, 0, total_slots_per_class)
                    except ValueError as e:
                        return {"status": "error", "error": f"Invalid period count for '{canon}' in class '{cname_key}': {e}"}
                    if cnt > 0:
                        clean_map[canon] = cnt
                if not clean_map:
                    return {"status": "error", "error": f"Class '{crow['class_name']}-{crow['section']}' has 0 requested periods. Existing routines preserved."}
                resolved_classes[crow["id"]] = {
                    "class_id": crow["id"],
                    "label": f"{crow['class_name']}-{crow['section']}",
                    "subjects": clean_map,
                }
        elif isinstance(classes_config, list):
            for entry in classes_config:
                if not isinstance(entry, dict):
                    return {"status": "error", "error": "Each item in classes_config list must be an object."}
                subj_map = entry.get("subjects")
                if not isinstance(subj_map, dict):
                    return {"status": "error", "error": f"'subjects' for class '{entry.get('class_name')}' must be a JSON object."}
                crow = _find_class_row(conn, entry.get("class_name", ""), entry.get("section", ""))
                if not crow:
                    return {"status": "error", "error": f"Class '{entry.get('class_name')}' not found in database."}
                clean_map = {}
                seen_canon = set()
                for k, v in subj_map.items():
                    canon = _canonical_subject(k)
                    if not canon:
                        return {"status": "error", "error": f"Empty subject name in class '{crow['class_name']}-{crow['section']}'."}
                    ck = canon.lower()
                    if ck in seen_canon:
                        return {
                            "status": "error",
                            "error": f"Duplicate canonical subject '{canon}' in class '{crow['class_name']}-{crow['section']}'. Combine aliases into one entry.",
                        }
                    seen_canon.add(ck)
                    try:
                        cnt = _parse_strict_int(v, 0, total_slots_per_class)
                    except ValueError as e:
                        return {"status": "error", "error": f"Invalid period count for '{canon}' in class '{crow['class_name']}-{crow['section']}': {e}"}
                    if cnt > 0:
                        clean_map[canon] = cnt
                if not clean_map:
                    return {"status": "error", "error": f"Class '{crow['class_name']}-{crow['section']}' has 0 requested periods. Existing routines preserved."}
                resolved_classes[crow["id"]] = {
                    "class_id": crow["id"],
                    "label": f"{crow['class_name']}-{crow['section']}",
                    "subjects": clean_map,
                }
        else:
            return {"status": "error", "error": "Invalid classes_config format."}

    # ------------------------------------------------------------------
    # PRE-SOLVE FEASIBILITY DIAGNOSTICS (Clear human-readable errors!)
    # ------------------------------------------------------------------
    issues = []
    missing_subjects = {}
    subject_demand: Dict[str, int] = {}
    subject_display: Dict[str, str] = {}
    total_demand = 0

    for cid, cinfo in resolved_classes.items():
        # Skip any subject that has no active teacher assigned (reported clearly in warnings)
        kept_subjects: Dict[str, int] = {}
        for subj, cnt in cinfo["subjects"].items():
            skey = subj.lower()
            if not teachers_by_subject.get(skey):
                missing_subjects.setdefault(subj, []).append(cinfo["label"])
                continue
            kept_subjects[subj] = cnt
        cinfo["subjects"] = kept_subjects

        c_total = sum(cinfo["subjects"].values())
        total_demand += c_total
        if c_total <= 0:
            issues.append(f"Class {cinfo['label']} has 0 schedulable periods left after skipping unassigned subjects.")
        if c_total > total_slots_per_class:
            issues.append(
                f"Class {cinfo['label']} requires {c_total} periods/week, "
                f"but only {total_slots_per_class} slots exist ({days}, {periods_per_day}/day, Sat={saturday_periods})."
            )
        for subj, cnt in cinfo["subjects"].items():
            skey = subj.lower()
            subject_demand[skey] = subject_demand.get(skey, 0) + cnt
            subject_display.setdefault(skey, subj)

    skipped_warnings = [
        f"Skipped '{subj}' (no active teacher assigned) for {', '.join(clist)}."
        for subj, clist in missing_subjects.items()
    ]

    total_capacity = sum(t["max_periods"] for t in teachers.values())
    if total_demand > total_capacity:
        issues.append(
            f"School-wide demand ({total_demand} periods) exceeds total teacher capacity ({total_capacity} periods/week). "
            f"Deficit: {total_demand - total_capacity} periods."
        )

    for skey, dem in subject_demand.items():
        eligible = teachers_by_subject.get(skey, [])
        if eligible:
            cap = sum(teachers[tid]["max_periods"] for tid in eligible)
            if dem > cap:
                t_names = ", ".join(f"{teachers[tid]['short_code']}({teachers[tid]['max_periods']})" for tid in eligible)
                issues.append(
                    f"Subject '{subject_display[skey]}' needs {dem} periods/week, but eligible teachers [{t_names}] "
                    f"have combined max capacity of only {cap} periods."
                )

    if issues:
        return {
            "status": "infeasible",
            "error": "Routine cannot be solved due to capacity/configuration issues.",
            "diagnostics": issues,
        }

    # ------------------------------------------------------------------
    # FAST STAGE 1: Assign 1 consistent eligible teacher per (class, subject)
    # Reduces variables ~10x so Render Free single-CPU solves in <1 second!
    # ------------------------------------------------------------------
    from ortools.sat.python import cp_model
    def _solve_with_fixed_teachers(fixed_map: Optional[Dict[Tuple[int, str], int]], time_limit: float):
        m = cp_model.CpModel()
        xv: Dict[Tuple[int, str, int, str, int], cp_model.IntVar] = {}
        uv: Dict[Tuple[int, str, int], cp_model.IntVar] = {}
        for cid, cinfo in resolved_classes.items():
            for subj, req_count in cinfo["subjects"].items():
                elig_tids = [fixed_map[(cid, subj)]] if (fixed_map and (cid, subj) in fixed_map) else teachers_by_subject[subj.lower()]
                for tid in elig_tids:
                    uvar = m.NewBoolVar(f"use_c{cid}_{subj}_t{tid}")
                    uv[(cid, subj, tid)] = uvar
                    slot_vars = []
                    for d, p in all_slots:
                        var = m.NewBoolVar(f"x_c{cid}_{d}_p{p}_{subj}_t{tid}")
                        xv[(cid, d, p, subj, tid)] = var
                        slot_vars.append(var)
                    # Single implied bound avoids 10,000+ redundant var <= uvar constraints!
                    if len(elig_tids) > 1:
                        m.Add(sum(slot_vars) <= req_count * uvar)
                    else:
                        m.Add(uvar == 1)
        for cid, cinfo in resolved_classes.items():
            for subj, req_count in cinfo["subjects"].items():
                elig_tids = [fixed_map[(cid, subj)]] if (fixed_map and (cid, subj) in fixed_map) else teachers_by_subject[subj.lower()]
                m.Add(sum(xv[(cid, d, p, subj, tid)] for d, p in all_slots for tid in elig_tids) == req_count)
        for cid, cinfo in resolved_classes.items():
            for d, p in all_slots:
                cv = [
                    xv[(cid, d, p, subj, tid)]
                    for subj in cinfo["subjects"]
                    for tid in ([fixed_map[(cid, subj)]] if (fixed_map and (cid, subj) in fixed_map) else teachers_by_subject[subj.lower()])
                ]
                if cv:
                    m.Add(sum(cv) <= 1)
        for tid in teachers:
            for d, p in all_slots:
                tv = [
                    xv[(cid, d, p, subj, tid)]
                    for cid, cinfo in resolved_classes.items()
                    for subj in cinfo["subjects"]
                    if (fixed_map and fixed_map.get((cid, subj)) == tid) or ((not fixed_map) and tid in teachers_by_subject[subj.lower()])
                ]
                if len(tv) > 1:
                    m.Add(sum(tv) <= 1)
        for tid, tinfo in teachers.items():
            all_t = [
                xv[(cid, d, p, subj, tid)]
                for cid, cinfo in resolved_classes.items()
                for subj in cinfo["subjects"]
                if (fixed_map and fixed_map.get((cid, subj)) == tid) or ((not fixed_map) and tid in teachers_by_subject[subj.lower()])
                for d, p in all_slots
            ]
            if all_t:
                m.Add(sum(all_t) <= tinfo["max_periods"])
        excess_vars = []
        for cid, cinfo in resolved_classes.items():
            for subj in cinfo["subjects"]:
                elig_tids = [fixed_map[(cid, subj)]] if (fixed_map and (cid, subj) in fixed_map) else teachers_by_subject[subj.lower()]
                for d in slots_by_day:
                    dv = [xv[(cid, d, p, subj, tid)] for p in slots_by_day[d] for tid in elig_tids]
                    if len(dv) > 2:
                        m.Add(sum(dv) <= 2)
                    if len(dv) > 1:
                        exc = m.NewIntVar(0, 1, f"exc_c{cid}_{d}_{subj}")
                        m.Add(sum(dv) - 1 <= exc)
                        excess_vars.append(exc)
        obj = []
        if not fixed_map:
            obj.extend(10 * uvar for uvar in uv.values())
        obj.extend(6 * exc for exc in excess_vars)
        obj.extend((p - 5) * var for (cid, d, p, subj, tid), var in xv.items() if p >= 7)
        m.Minimize(sum(obj))
        sv = cp_model.CpSolver()
        sv.parameters.max_time_in_seconds = time_limit
        sv.parameters.num_search_workers = max(1, int(os.getenv("ORTOOLS_WORKERS", "1")))
        return sv, sv.Solve(m), xv

    # Pre-assign 1 consistent teacher per (class, subject) greedily by lowest load ratio
    pre_assign: Dict[Tuple[int, str], int] = {}
    t_load = {tid: 0 for tid in teachers}
    pre_ok = True
    pairs = sorted(
        [(cid, subj, cnt) for cid, cinfo in resolved_classes.items() for subj, cnt in cinfo["subjects"].items()],
        key=lambda item: (len(teachers_by_subject[item[1].lower()]), -item[2]),
    )
    for cid, subj, cnt in pairs:
        elig = [tid for tid in teachers_by_subject[subj.lower()] if t_load[tid] + cnt <= teachers[tid]["max_periods"]]
        if not elig:
            pre_ok = False
            break
        pick = min(elig, key=lambda tid: (t_load[tid] / max(1, teachers[tid]["max_periods"]), t_load[tid], tid))
        pre_assign[(cid, subj)] = pick
        t_load[pick] += cnt

    solver = None
    status = cp_model.UNKNOWN
    x = {}
    if pre_ok:
        solver, status, x = _solve_with_fixed_teachers(pre_assign, 8.0)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        solver, status, x = _solve_with_fixed_teachers(None, 22.0)

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        # Provide diagnostic breakdown of tightest teachers/subjects
        tight = []
        for skey, dem in sorted(subject_demand.items(), key=lambda kv: -kv[1]):
            elig = teachers_by_subject[skey]
            cap = sum(teachers[tid]["max_periods"] for tid in elig)
            if cap > 0 and dem / cap >= 0.7:
                tight.append(f"{subject_display[skey]}: demand {dem} vs eligible teacher capacity {cap} ({len(elig)} teachers)")
        return {
            "status": "infeasible",
            "solver_status": solver.StatusName(status),
            "error": "No clash-free timetable exists under the current constraints (e.g., max 2 same-subject/day or teacher caps).",
            "tight_bottlenecks": tight or ["Try increasing max_periods_per_week, adding a teacher, or reducing weekly subject counts."],
        }

    # Extract solved assignments & save to SQLite atomically
    rows_to_insert = []
    teacher_loads: Dict[int, int] = {tid: 0 for tid in teachers}
    class_counts: Dict[str, int] = {cinfo["label"]: 0 for cinfo in resolved_classes.values()}

    # Independent clash verification counters
    seen_teacher_slots = set()
    seen_class_slots = set()
    teacher_clashes = 0
    class_clashes = 0

    for (cid, d, p, subj, tid), var in x.items():
        if solver.Value(var) == 1:
            if (tid, d, p) in seen_teacher_slots:
                teacher_clashes += 1
            seen_teacher_slots.add((tid, d, p))
            if (cid, d, p) in seen_class_slots:
                class_clashes += 1
            seen_class_slots.add((cid, d, p))
            rows_to_insert.append((cid, d, p, subj, tid))
            teacher_loads[tid] += 1
            class_counts[resolved_classes[cid]["label"]] += 1

    empty_classes = [lbl for lbl, cnt in class_counts.items() if cnt == 0]
    if not rows_to_insert or empty_classes:
        return {
            "status": "error",
            "error": f"Refusing to overwrite existing routines because class(es) ended up with 0 scheduled periods: {empty_classes}.",
        }

    used_teacher_ids = sorted({r[4] for r in rows_to_insert})
    target_class_ids = sorted(resolved_classes.keys())
    with get_conn() as conn:
        c_ph = ",".join("?" * len(target_class_ids))
        active_cids = {
            r[0] for r in conn.execute(
                f"SELECT id FROM classes WHERE id IN ({c_ph}) AND is_active = 1",
                target_class_ids,
            ).fetchall()
        }
        if len(active_cids) != len(target_class_ids):
            return {
                "status": "error",
                "error": "One or more target classes were archived while solving. Existing routines preserved; please retry.",
            }
        t_ph = ",".join("?" * len(used_teacher_ids))
        active_tids = {
            r[0] for r in conn.execute(
                f"SELECT id FROM teachers WHERE id IN ({t_ph}) AND is_active = 1 AND UPPER(designation) != 'ADMIN'",
                used_teacher_ids,
            ).fetchall()
        }
        if len(active_tids) != len(used_teacher_ids):
            return {
                "status": "error",
                "error": "One or more assigned teachers changed status while solving. Existing routines preserved; please retry.",
            }
        for cid in target_class_ids:
            conn.execute("DELETE FROM routines WHERE class_id = ?", (cid,))
        conn.executemany(
            """INSERT INTO routines (class_id, day_of_week, period_no, subject, teacher_id)
               VALUES (?, ?, ?, ?, ?)""",
            rows_to_insert,
        )
        conn.commit()

    workload_summary = [
        {
            "teacher": teachers[tid]["name"],
            "short_code": teachers[tid]["short_code"],
            "assigned_periods": teacher_loads[tid],
            "max_periods_per_week": teachers[tid]["max_periods"],
        }
        for tid in sorted(teachers)
    ]

    return {
        "status": "ok",
        "solver_status": solver.StatusName(status),
        "solve_time_seconds": round(solver.WallTime(), 3),
        "total_periods_scheduled": len(rows_to_insert),
        "working_days": list(slots_by_day.keys()),
        "periods_per_day": periods_per_day,
        "saturday_periods": saturday_periods,
        "verified_teacher_clashes": teacher_clashes,
        "verified_class_clashes": class_clashes,
        "periods_per_class": class_counts,
        "teacher_workload": workload_summary,
        "skipped_subjects": [{"subject": subj, "classes": clist} for subj, clist in missing_subjects.items()],
        "warnings": skipped_warnings,
    }

def get_routine(filter_type: str = "class", filter_value: str = "") -> dict:
    """Fetch exact routine from SQLite for a class/section, a teacher, or all classes."""
    ftype = str(filter_type or "class").strip().lower()
    fval = str(filter_value or "").strip()

    with get_conn() as conn:
        if ftype == "class":
            crow = _find_class_row(conn, fval)
            if not crow:
                avail = [f"{r['class_name']}-{r['section']}" for r in conn.execute("SELECT class_name, section FROM classes WHERE is_active = 1 ORDER BY id").fetchall()]
                return {"status": "error", "error": f"Class '{fval}' not found. Available: {avail}"}
            rows = conn.execute(
                """SELECT r.day_of_week, r.period_no, r.subject,
                          t.name AS teacher_name, t.short_code AS teacher_code,
                          t.is_active AS teacher_active, c.room_no
                   FROM routines r
                   JOIN teachers t ON r.teacher_id = t.id
                   JOIN classes c ON r.class_id = c.id
                   WHERE r.class_id = ?
                   ORDER BY r.period_no""",
                (crow["id"],),
            ).fetchall()
            grid = {d: {} for d in DAYS_ORDER}
            raw_entries = []
            for r in rows:
                entry = dict(r)
                if not r["teacher_active"]:
                    entry["teacher_name"] = f"{r['teacher_name']} (Archived)"
                    entry["teacher_code"] = f"{r['teacher_code']} (Archived)"
                grid[r["day_of_week"]][f"P{r['period_no']}"] = f"{entry['subject']} ({entry['teacher_code']})"
                raw_entries.append(entry)
            return {
                "status": "ok",
                "filter_type": "class",
                "title": f"{crow['class_name']}-{crow['section']}",
                "room_no": crow["room_no"],
                "total_periods": len(rows),
                "routine": {d: grid[d] for d in DAYS_ORDER if grid[d]},
                "raw_entries": raw_entries,
            }

        elif ftype == "teacher":
            try:
                trow = _find_teacher_row(conn, fval)
            except ValueError as e:
                return {"status": "error", "error": str(e)}
            if not trow:
                avail = [f"{r['name']} ({r['short_code']})" for r in conn.execute("SELECT name, short_code FROM teachers WHERE is_active=1 AND UPPER(designation)!='ADMIN' ORDER BY id").fetchall()]
                return {"status": "error", "error": f"Teacher '{fval}' not found. Available: {avail}"}
            rows = conn.execute(
                """SELECT r.day_of_week, r.period_no, r.subject,
                          c.class_name, c.section, c.room_no
                   FROM routines r
                   JOIN classes c ON r.class_id = c.id
                   WHERE r.teacher_id = ? AND c.is_active = 1
                   ORDER BY r.period_no""",
                (trow["id"],),
            ).fetchall()
            grid = {d: {} for d in DAYS_ORDER}
            for r in rows:
                grid[r["day_of_week"]][f"P{r['period_no']}"] = f"{r['class_name']}-{r['section']} | {r['subject']} ({r['room_no']})"
            return {
                "status": "ok",
                "filter_type": "teacher",
                "title": f"{trow['name']} ({trow['short_code']})",
                "designation": trow["designation"],
                "total_periods": len(rows),
                "max_periods_per_week": trow["max_periods_per_week"],
                "routine": {d: grid[d] for d in DAYS_ORDER if grid[d]},
                "raw_entries": [dict(r) for r in rows],
            }

        elif ftype == "all":
            rows = conn.execute(
                """SELECT c.class_name, c.section, r.day_of_week, r.period_no, r.subject, t.short_code
                   FROM routines r
                   JOIN classes c ON r.class_id = c.id
                   JOIN teachers t ON r.teacher_id = t.id
                   WHERE c.is_active = 1
                   ORDER BY c.id, r.day_of_week, r.period_no"""
            ).fetchall()
            by_class: Dict[str, int] = {}
            for r in rows:
                key = f"{r['class_name']}-{r['section']}"
                by_class[key] = by_class.get(key, 0) + 1
            return {
                "status": "ok",
                "filter_type": "all",
                "total_scheduled_slots": len(rows),
                "periods_per_class": by_class,
            }
        else:
            return {"status": "error", "error": "filter_type must be 'class', 'teacher', or 'all'."}

# ==============================================================================
# MODULE C: DAILY PROXY / SUBSTITUTION MANAGER
# ==============================================================================
def mark_teacher_absent_and_find_proxies(
    teacher_name: str,
    date: str,
    leave_status: str = "CL",
    school_name: str = "",
) -> dict:
    """Mark a teacher absent in teacher_attendance and assign clash-free proxy teachers."""
    try:
        iso_date = _validate_date(date)
    except ValueError as e:
        return {"status": "error", "error": str(e)}

    status_map = {"cl": "CL", "ml": "ML", "duty": "Duty"}
    raw_ls = str(leave_status if leave_status is not None else "CL").strip().lower()
    if raw_ls not in status_map:
        return {"status": "error", "error": f"Invalid leave_status '{leave_status}'. Must be one of: CL, ML, Duty."}
    norm_status = status_map[raw_ls]

    dt = datetime.date.fromisoformat(iso_date)
    day_abbr = dt.strftime("%a")  # Mon, Tue, ..., Sun

    with get_conn() as conn:
        try:
            trow = _find_teacher_row(conn, teacher_name, active_only=True, exclude_admin=True)
        except ValueError as e:
            return {"status": "error", "error": str(e)}
        if not trow:
            return {"status": "error", "error": f"Active teaching staff '{teacher_name}' not found."}

        conn.execute(
            """CREATE TABLE IF NOT EXISTS substitutions (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   date TEXT NOT NULL,
                   period_no INTEGER NOT NULL,
                   class_id INTEGER NOT NULL,
                   absent_teacher_id INTEGER NOT NULL,
                   proxy_teacher_id INTEGER NOT NULL,
                   created_at TEXT NOT NULL,
                   UNIQUE(date, period_no, proxy_teacher_id)
               )"""
        )
        conn.execute(
            """INSERT INTO teacher_attendance (date, teacher_id, status)
               VALUES (?, ?, ?)
               ON CONFLICT(date, teacher_id) DO UPDATE SET status = excluded.status""",
            (iso_date, trow["id"], norm_status),
        )
        # Clear previous proxy rows for this absent teacher on this date so re-runs stay idempotent
        conn.execute(
            "DELETE FROM substitutions WHERE date = ? AND absent_teacher_id = ?",
            (iso_date, trow["id"]),
        )
        conn.commit()

        if day_abbr == "Sun":
            return {
                "status": "ok",
                "teacher": f"{trow['name']} ({trow['short_code']})",
                "date": iso_date,
                "day_of_week": "Sun",
                "leave_status": norm_status,
                "message": "Marked absent, but Sunday is a holiday — no proxy classes required.",
                "substitutions": [],
            }

        absent_periods = conn.execute(
            """SELECT r.period_no, r.subject, r.class_id, c.class_name, c.section, c.room_no
               FROM routines r
               JOIN classes c ON r.class_id = c.id
               WHERE r.teacher_id = ? AND r.day_of_week = ? AND c.is_active = 1
               ORDER BY r.period_no""",
            (trow["id"], day_abbr),
        ).fetchall()

        if not absent_periods:
            return {
                "status": "ok",
                "teacher": f"{trow['name']} ({trow['short_code']})",
                "date": iso_date,
                "day_of_week": day_abbr,
                "leave_status": norm_status,
                "message": f"Teacher marked {norm_status}, and has no scheduled periods on {day_abbr}.",
                "substitutions": [],
            }

        # Teachers absent on this date
        absent_ids = {
            r["teacher_id"]
            for r in conn.execute(
                "SELECT teacher_id FROM teacher_attendance WHERE date = ? AND status IN ('CL', 'ML', 'Duty')",
                (iso_date,),
            ).fetchall()
        }
        absent_ids.add(trow["id"])

        active_teachers = {
            r["id"]: {
                "id": r["id"],
                "name": r["name"],
                "short_code": r["short_code"],
                "designation": r["designation"],
                "subjects": [s.lower() for s in _parse_subjects_list(r["subjects"])],
            }
            for r in conn.execute("SELECT * FROM teachers WHERE is_active = 1 AND UPPER(designation) != 'ADMIN'").fetchall()
        }

        # Busy map on this day: period_no -> set(teacher_id), restricted to active classes
        busy_by_period: Dict[int, set] = {}
        daily_load: Dict[int, int] = {tid: 0 for tid in active_teachers}
        for r in conn.execute(
            """SELECT r.teacher_id, r.period_no
               FROM routines r
               JOIN classes c ON r.class_id = c.id
               WHERE r.day_of_week = ? AND c.is_active = 1""",
            (day_abbr,),
        ).fetchall():
            busy_by_period.setdefault(r["period_no"], set()).add(r["teacher_id"])
            if r["teacher_id"] in daily_load:
                daily_load[r["teacher_id"]] += 1

        # Exclude teachers already booked as proxies on this date/period for other absent teachers
        proxy_load: Dict[int, int] = {tid: 0 for tid in active_teachers}
        for r in conn.execute(
            "SELECT period_no, proxy_teacher_id FROM substitutions WHERE date = ?",
            (iso_date,),
        ).fetchall():
            busy_by_period.setdefault(r["period_no"], set()).add(r["proxy_teacher_id"])
            if r["proxy_teacher_id"] in proxy_load:
                proxy_load[r["proxy_teacher_id"]] += 1

        weekly_load: Dict[int, int] = {tid: 0 for tid in active_teachers}
        for r in conn.execute(
            """SELECT r.teacher_id, COUNT(*) AS cnt
               FROM routines r
               JOIN classes c ON r.class_id = c.id
               WHERE c.is_active = 1
               GROUP BY r.teacher_id"""
        ).fetchall():
            if r["teacher_id"] in weekly_load:
                weekly_load[r["teacher_id"]] = r["cnt"]

        substitutions = []
        new_sub_rows = []
        created_ts = now_ist().isoformat()

        for ap in absent_periods:
            pno = ap["period_no"]
            subj = ap["subject"]
            busy_now = busy_by_period.get(pno, set())
            free_candidates = [
                t for tid, t in active_teachers.items()
                if tid not in absent_ids and tid not in busy_now
            ]
            # Sort: same-subject match first, then lowest daily load (+proxies), then lowest weekly load
            free_candidates.sort(
                key=lambda t: (
                    0 if subj.lower() in t["subjects"] else 1,
                    daily_load[t["id"]] + proxy_load[t["id"]],
                    proxy_load[t["id"]],
                    weekly_load[t["id"]],
                    t["short_code"],
                )
            )
            if free_candidates:
                chosen = free_candidates[0]
                proxy_load[chosen["id"]] += 1
                busy_by_period.setdefault(pno, set()).add(chosen["id"])
                new_sub_rows.append((iso_date, pno, ap["class_id"], trow["id"], chosen["id"], created_ts))
                same_subj = subj.lower() in chosen["subjects"]
                reason = "Same subject + free" if same_subj else "Free teacher (lowest daily load)"
                backups = [f"{c['name']} ({c['short_code']})" for c in free_candidates[1:4]]
                substitutions.append({
                    "period_no": pno,
                    "class": f"{ap['class_name']}-{ap['section']}",
                    "room_no": ap["room_no"] or "",
                    "subject": subj,
                    "assigned_proxy": f"{chosen['name']} ({chosen['short_code']})",
                    "proxy_code": chosen["short_code"],
                    "match_reason": reason,
                    "proxy_daily_load_after": daily_load[chosen["id"]] + proxy_load[chosen["id"]],
                    "backup_free_teachers": backups,
                })
            else:
                substitutions.append({
                    "period_no": pno,
                    "class": f"{ap['class_name']}-{ap['section']}",
                    "room_no": ap["room_no"] or "",
                    "subject": subj,
                    "assigned_proxy": "UNASSIGNED — No free teacher available",
                    "proxy_code": "N/A",
                    "match_reason": "All active present teachers are busy or absent",
                    "backup_free_teachers": [],
                })

        if new_sub_rows:
            conn.executemany(
                """INSERT INTO substitutions
                   (date, period_no, class_id, absent_teacher_id, proxy_teacher_id, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                new_sub_rows,
            )
            conn.commit()

    # Generate printable Substitution Slip PDF automatically if WeasyPrint available
    pdf_path = ""
    pdf_error = ""
    try:
        slip_res = export_substitution_slip_pdf(
            absent_teacher=f"{trow['name']} ({trow['short_code']})",
            leave_status=norm_status,
            date=iso_date,
            day_of_week=day_abbr,
            substitutions=substitutions,
            school_name=school_name or _get_school_profile()["name"],
        )
        if slip_res.get("status") == "ok":
            pdf_path = slip_res["pdf_path"]
        else:
            pdf_error = str(slip_res.get("error") or "Substitution slip PDF generation failed.")
    except Exception as exc:
        pdf_error = f"{type(exc).__name__}: {exc}"

    result = {
        "status": "ok",
        "absent_teacher": f"{trow['name']} ({trow['short_code']})",
        "date": iso_date,
        "day_of_week": day_abbr,
        "leave_status": norm_status,
        "total_periods_covered": sum(1 for s in substitutions if s["proxy_code"] != "N/A"),
        "total_periods_needed": len(substitutions),
        "substitutions": substitutions,
    }
    if pdf_path:
        result["pdf_path"] = pdf_path
        result["substitution_slip_pdf"] = Path(pdf_path).name
    if pdf_error:
        result["pdf_error"] = pdf_error
    return result

# ==============================================================================
# MODULE D: EXAM PLANNER & INVIGILATOR ALLOTMENT (WITH PHOTOS)
# ==============================================================================
def create_exam_schedule(exam_name: str, schedule_list: List[Dict[str, Any]]) -> dict:
    """Save exam dates, times, subjects, classes, and room numbers to SQLite."""
    exam_name = str(exam_name or "").strip()
    if not exam_name:
        return {"status": "error", "error": "'exam_name' is required."}
    if not isinstance(schedule_list, list) or not schedule_list:
        return {"status": "error", "error": "'schedule_list' must be a non-empty list of exam entries."}

    saved = []
    errors = []
    with get_conn() as conn:
        for idx, item in enumerate(schedule_list, start=1):
            if not isinstance(item, dict):
                errors.append(f"Row {idx}: Expected an object with class_name, subject, and exam_date.")
                continue
            cname = str(item.get("class_name") or "").strip()
            sec = str(item.get("section") or "").strip()
            crow = _find_class_row(conn, cname, sec)
            if not crow:
                errors.append(f"Row {idx}: Class '{cname} {sec}' not found.")
                continue
            subj = _canonical_subject(str(item.get("subject") or ""))
            if not subj:
                errors.append(f"Row {idx}: Missing subject.")
                continue
            try:
                edate = _validate_date(str(item.get("exam_date") or ""))
            except ValueError as e:
                errors.append(f"Row {idx}: {e}")
                continue
            raw_st = item.get("start_time")
            raw_et = item.get("end_time")
            stime_in = "11:00" if raw_st is None else str(raw_st).strip()
            etime_in = "12:30" if raw_et is None else str(raw_et).strip()
            try:
                s_min = _parse_time_minutes(stime_in)
                e_min = _parse_time_minutes(etime_in)
            except ValueError as e:
                errors.append(f"Row {idx}: {e}")
                continue
            if s_min >= e_min:
                errors.append(f"Row {idx}: start_time '{stime_in}' must be earlier than end_time '{etime_in}'.")
                continue
            stime = _format_minutes_hhmm(s_min)
            etime = _format_minutes_hhmm(e_min)
            room = str(item.get("room_no") or crow["room_no"] or "Room 101").strip()

            # Check same-class and same-room overlapping exams on the same date
            same_day_rows = conn.execute(
                """SELECT e.exam_name, e.class_id, e.subject, e.start_time, e.end_time, e.room_no,
                          c.class_name, c.section
                   FROM exams e
                   JOIN classes c ON e.class_id = c.id
                   WHERE e.exam_date = ? AND c.is_active = 1
                     AND NOT (LOWER(e.exam_name) = LOWER(?) AND e.class_id = ? AND LOWER(e.subject) = LOWER(?))""",
                (edate, exam_name, crow["id"], subj),
            ).fetchall()
            conflict_msg = ""
            for ex in same_day_rows:
                try:
                    ex_s = _parse_time_minutes(ex["start_time"])
                    ex_e = _parse_time_minutes(ex["end_time"])
                except ValueError:
                    continue
                if s_min < ex_e and ex_s < e_min:
                    if ex["class_id"] == crow["id"]:
                        conflict_msg = (
                            f"Row {idx}: Class {crow['class_name']}-{crow['section']} already has "
                            f"'{ex['exam_name']} - {ex['subject']}' on {edate} ({ex['start_time']}–{ex['end_time']})."
                        )
                        break
                    if str(ex["room_no"] or "").strip().lower() == room.lower():
                        conflict_msg = (
                            f"Row {idx}: Room '{room}' is already booked on {edate} "
                            f"({ex['start_time']}–{ex['end_time']}) for {ex['class_name']}-{ex['section']} ({ex['subject']})."
                        )
                        break
            if conflict_msg:
                errors.append(conflict_msg)
                continue

            conn.execute(
                """INSERT INTO exams (exam_name, class_id, subject, exam_date, start_time, end_time, room_no)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(exam_name, class_id, subject)
                   DO UPDATE SET exam_date=excluded.exam_date, start_time=excluded.start_time,
                                 end_time=excluded.end_time, room_no=excluded.room_no""",
                (exam_name, crow["id"], subj, edate, stime, etime, room),
            )
            saved.append({
                "class": f"{crow['class_name']}-{crow['section']}",
                "subject": subj,
                "exam_date": edate,
                "time": f"{stime}–{etime}",
                "room_no": room,
            })
        conn.commit()

    if saved and errors:
        st = "partial"
    elif saved:
        st = "ok"
    else:
        st = "error"
    return {
        "status": st,
        "exam_name": exam_name,
        "saved_count": len(saved),
        "schedule": saved,
        "errors": errors,
    }

def allot_invigilators(
    exam_name: str,
    rooms_list: Optional[List[str]] = None,
    teachers_per_room: int = 2,
) -> dict:
    """Fairly allot active teachers to exam rooms with zero double-booking.

    Avoids assigning a subject teacher to their own exam subject whenever possible,
    skips teachers marked absent on that exam date, and links teacher photo paths.
    """
    exam_name = str(exam_name or "").strip()
    try:
        teachers_per_room = _parse_strict_int(teachers_per_room, 1, 5)
    except ValueError:
        return {"status": "error", "error": "'teachers_per_room' must be an integer between 1 and 5."}

    clean_rooms: Optional[List[str]] = None
    if rooms_list is not None:
        if not isinstance(rooms_list, list):
            return {"status": "error", "error": "'rooms_list' must be a list of room names."}
        seen_rooms: set = set()
        clean_rooms = []
        for rm in rooms_list:
            rm_str = str(rm if rm is not None else "").strip()
            if rm_str and rm_str.lower() not in seen_rooms:
                seen_rooms.add(rm_str.lower())
                clean_rooms.append(rm_str)
        if not clean_rooms:
            return {"status": "error", "error": "'rooms_list' must contain at least one non-empty room name."}

    with get_conn() as conn:
        exam_rows = conn.execute(
            """SELECT e.*, c.class_name, c.section
               FROM exams e
               JOIN classes c ON e.class_id = c.id
               WHERE LOWER(e.exam_name) = LOWER(?) AND c.is_active = 1
               ORDER BY e.exam_date, e.start_time, e.room_no""",
            (exam_name,),
        ).fetchall()
        if not exam_rows:
            avail = [r[0] for r in conn.execute("SELECT DISTINCT exam_name FROM exams ORDER BY exam_name").fetchall()]
            return {"status": "error", "error": f"No exam schedule found for '{exam_name}'. Available: {avail}"}

        t_rows = conn.execute("SELECT * FROM teachers WHERE is_active = 1 AND UPPER(designation) != 'ADMIN' ORDER BY id").fetchall()
        if not t_rows:
            return {"status": "error", "error": "No active teachers found."}

        teachers = {
            r["id"]: {
                "id": r["id"],
                "name": r["name"],
                "short_code": r["short_code"],
                "designation": r["designation"],
                "subjects": {s.lower() for s in _parse_subjects_list(r["subjects"])},
                "photo_path": r["photo_path"] or "",
            }
            for r in t_rows
        }

        # Clear previous invigilation for this exam name
        exam_ids = [r["id"] for r in exam_rows]
        placeholders = ",".join("?" * len(exam_ids))
        conn.execute(f"DELETE FROM invigilation WHERE exam_id IN ({placeholders})", exam_ids)

        # Cluster exams on the same exam_date by overlapping time intervals (start1 < end2 and start2 < end1)
        by_date: Dict[str, List[sqlite3.Row]] = {}
        for r in exam_rows:
            by_date.setdefault(r["exam_date"], []).append(r)

        clustered_slots: List[Tuple[str, str, str, List[sqlite3.Row]]] = []
        for edate in sorted(by_date.keys()):
            parsed_items: List[Tuple[int, int, sqlite3.Row]] = []
            unparsed_buckets: Dict[Tuple[str, str], List[sqlite3.Row]] = {}
            for er in by_date[edate]:
                try:
                    sm = _parse_time_minutes(er["start_time"])
                    em = _parse_time_minutes(er["end_time"])
                    if sm >= em:
                        raise ValueError("inverted time range")
                    parsed_items.append((sm, em, er))
                except ValueError:
                    unparsed_buckets.setdefault((er["start_time"], er["end_time"]), []).append(er)

            parsed_items.sort(key=lambda tup: (tup[0], tup[1], str(tup[2]["room_no"] or "")))
            cur_cluster: List[sqlite3.Row] = []
            cur_start = -1
            cur_end = -1
            for sm, em, er in parsed_items:
                if cur_cluster and sm < cur_end:
                    cur_cluster.append(er)
                    cur_end = max(cur_end, em)
                else:
                    if cur_cluster:
                        clustered_slots.append((edate, _format_minutes_hhmm(cur_start), _format_minutes_hhmm(cur_end), cur_cluster))
                    cur_cluster = [er]
                    cur_start, cur_end = sm, em
            if cur_cluster:
                clustered_slots.append((edate, _format_minutes_hhmm(cur_start), _format_minutes_hhmm(cur_end), cur_cluster))
            for (st_raw, et_raw), u_rows in sorted(unparsed_buckets.items()):
                clustered_slots.append((edate, st_raw, et_raw, u_rows))

        duty_counts: Dict[int, int] = {tid: 0 for tid in teachers}
        same_subj_fallbacks = 0
        shortage_warnings = []
        photo_check_error = ""
        try:
            _drive_photos_cache = get_active_store().list_photos()
        except Exception as e:
            _drive_photos_cache = set()
            photo_check_error = f"{type(e).__name__}: {e}"
        roster_output = []
        insert_rows = []

        for slot_idx, (edate, stime, etime, slot_exams) in enumerate(clustered_slots):
            absent_ids = {
                r["teacher_id"]
                for r in conn.execute(
                    "SELECT teacher_id FROM teacher_attendance WHERE date = ? AND status IN ('CL', 'ML', 'Duty')",
                    (edate,),
                ).fetchall()
            }
            assigned_in_slot = set()

            # Map room -> list[exam_row] so shared rooms preserve all exams & subjects
            room_to_exams: Dict[str, List[sqlite3.Row]] = {}
            for er in slot_exams:
                room_key = str(er["room_no"] or "").strip() or "Unassigned"
                room_to_exams.setdefault(room_key, []).append(er)

            target_rooms = clean_rooms if clean_rooms is not None else list(room_to_exams.keys())
            for r_idx, room in enumerate(target_rooms):
                room_exams = room_to_exams.get(room, [slot_exams[0]])
                er = room_exams[0]
                exam_subjs = {e["subject"].lower() for e in room_exams}
                classes_label = ", ".join(dict.fromkeys(f"{e['class_name']}-{e['section']}" for e in room_exams))
                subjects_label = ", ".join(dict.fromkeys(e["subject"] for e in room_exams))

                picked = []
                for _seat in range(teachers_per_room):
                    candidates = [
                        t for tid, t in teachers.items()
                        if tid not in absent_ids and tid not in assigned_in_slot
                    ]
                    if not candidates:
                        shortage_warnings.append(
                            f"{edate} {stime}–{etime} {room}: needed {teachers_per_room}, assigned only {len(picked)}."
                        )
                        break
                    # Sort: avoid teaching ANY subject in that (possibly shared) room, then fewest duties, then rotation
                    candidates.sort(
                        key=lambda t: (
                            1 if (exam_subjs & t["subjects"]) else 0,
                            duty_counts[t["id"]],
                            (t["id"] + slot_idx + r_idx) % max(len(teachers), 1),
                        )
                    )
                    chosen = candidates[0]
                    is_own_subj = bool(exam_subjs & chosen["subjects"])
                    if is_own_subj:
                        same_subj_fallbacks += 1
                    assigned_in_slot.add(chosen["id"])
                    duty_counts[chosen["id"]] += 1
                    picked.append(chosen)
                    insert_rows.append((er["id"], room, chosen["id"]))
                    roster_output.append({
                        "exam_date": edate,
                        "time": f"{stime}–{etime}",
                        "room_no": room,
                        "class": classes_label,
                        "subject": subjects_label,
                        "invigilator": f"{chosen['name']} ({chosen['short_code']})",
                        "designation": chosen["designation"],
                        "photo_uploaded": bool(chosen["photo_path"] and Path(str(chosen["photo_path"]).replace("drive:", "")).name in _drive_photos_cache),
                        "own_subject_warning": is_own_subj,
                    })

        inserted_count = 0
        for row_vals in insert_rows:
            cur = conn.execute(
                "INSERT OR IGNORE INTO invigilation (exam_id, room_no, teacher_id) VALUES (?, ?, ?)",
                row_vals,
            )
            if cur.rowcount and cur.rowcount > 0:
                inserted_count += cur.rowcount
        conn.commit()

    result = {
        "status": "ok",
        "exam_name": exam_name,
        "total_duties_assigned": inserted_count,
        "teachers_per_room": teachers_per_room,
        "own_subject_fallbacks": same_subj_fallbacks,
        "shortage_warnings": shortage_warnings,
        "duty_distribution": {
            f"{teachers[tid]['short_code']} ({teachers[tid]['name']})": cnt
            for tid, cnt in sorted(duty_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        },
        "roster": roster_output,
    }
    if photo_check_error:
        result["photo_check_error"] = photo_check_error
    return result

# ==============================================================================
# MODULE E: ATTENDANCE MANAGEMENT & ANALYTICS
# ==============================================================================
def _parse_rolls_list(rolls: Union[List[Any], str, None]) -> List[int]:
    if rolls is None:
        return []
    if isinstance(rolls, bool):
        raise ValueError("Roll numbers cannot be boolean values.")
    if isinstance(rolls, (list, tuple, set)):
        raw_items: List[Any] = list(rolls)
    elif isinstance(rolls, str):
        stripped = rolls.strip()
        if not stripped:
            return []
        raw_items = [x.strip() for x in re.split(r"[,;\s]+", stripped) if x.strip()]
    else:
        raise ValueError(f"Invalid roll list value '{rolls}'. Provide a list of positive integer roll numbers.")

    out: List[int] = []
    for item in raw_items:
        if isinstance(item, bool):
            raise ValueError("Roll numbers cannot be boolean values.")
        if isinstance(item, int):
            if item <= 0:
                raise ValueError(f"Invalid roll number {item}. Roll numbers must be positive integers.")
            out.append(item)
        elif isinstance(item, float):
            if not math.isfinite(item) or not item.is_integer() or int(item) <= 0:
                raise ValueError(f"Invalid roll number {item}. Fractional or non-positive numbers are not allowed.")
            out.append(int(item))
        elif isinstance(item, str):
            s = item.strip()
            if not (s and s.isascii() and s.isdigit()):
                raise ValueError(f"Invalid roll number '{item}'. Use ASCII positive integers.")
            val = int(s)
            if val <= 0:
                raise ValueError(f"Invalid roll number '{item}'. Roll numbers must be positive integers.")
            out.append(val)
        else:
            raise ValueError(f"Invalid roll number '{item}'. Use positive integers.")
    return out

def record_student_attendance(
    class_name: str,
    section: str,
    date: str,
    absent_rolls: Union[List[int], str, None] = None,
    late_rolls: Union[List[int], str, None] = None,
) -> dict:
    """Fast roll-based entry: marks all students Present except absent_rolls (A) and late_rolls (L)."""
    try:
        iso_date = _validate_date(date)
    except ValueError as e:
        return {"status": "error", "error": str(e)}

    try:
        absent_set = set(_parse_rolls_list(absent_rolls))
        late_set = set(_parse_rolls_list(late_rolls)) - absent_set
    except ValueError as e:
        return {"status": "error", "error": str(e)}

    with get_conn() as conn:
        crow = _find_class_row(conn, class_name, section)
        if not crow:
            return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}
        students = conn.execute(
            "SELECT id, roll_no, name FROM students WHERE class_id = ? AND is_active = 1 ORDER BY roll_no",
            (crow["id"],),
        ).fetchall()
        if not students:
            return {"status": "error", "error": f"No students found in {crow['class_name']}-{crow['section']}."}

        existing_rolls = {s["roll_no"] for s in students}
        unknown_rolls = sorted((absent_set | late_set) - existing_rolls)
        counts = {"P": 0, "A": 0, "L": 0}
        absent_names = []

        for s in students:
            if s["roll_no"] in absent_set:
                st = "A"
                absent_names.append(f"Roll {s['roll_no']} ({s['name']})")
            elif s["roll_no"] in late_set:
                st = "L"
            else:
                st = "P"
            counts[st] += 1
            conn.execute(
                """INSERT INTO attendance (date, student_id, status)
                   VALUES (?, ?, ?)
                   ON CONFLICT(date, student_id) DO UPDATE SET status = excluded.status""",
                (iso_date, s["id"], st),
            )
        conn.commit()

    return {
        "status": "ok",
        "class": f"{crow['class_name']}-{crow['section']}",
        "date": iso_date,
        "total_students": len(students),
        "present": counts["P"],
        "absent": counts["A"],
        "late": counts["L"],
        "absent_students": absent_names,
        "unknown_roll_numbers_ignored": unknown_rolls,
    }

def get_attendance_report(
    class_name: str,
    section: str = "",
    start_date: str = "",
    end_date: str = "",
) -> dict:
    """Calculate exact attendance percentages via Pandas & flag chronic absentees (<75%)."""
    if not end_date:
        end_iso = today_ist_iso()
    else:
        try:
            end_iso = _validate_date(end_date)
        except ValueError as e:
            return {"status": "error", "error": str(e)}
    if not start_date:
        start_iso = (datetime.date.fromisoformat(end_iso) - datetime.timedelta(days=30)).isoformat()
    else:
        try:
            start_iso = _validate_date(start_date)
        except ValueError as e:
            return {"status": "error", "error": str(e)}
    if start_iso > end_iso:
        return {"status": "error", "error": f"start_date ({start_iso}) cannot be after end_date ({end_iso})."}

    with get_conn() as conn:
        crow = _find_class_row(conn, class_name, section)
        if not crow:
            return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}
        import pandas as pd
        df = pd.read_sql_query(
            """SELECT s.id AS student_id, s.roll_no, s.name, s.guardian_phone,
                      a.date, a.status
               FROM students s
               LEFT JOIN attendance a
                 ON s.id = a.student_id AND a.date BETWEEN ? AND ?
               WHERE s.class_id = ? AND s.is_active = 1
               ORDER BY s.roll_no, a.date""",
            conn,
            params=(start_iso, end_iso, crow["id"]),
        )

    if df.empty:
        return {"status": "error", "error": f"No students found in {crow['class_name']}-{crow['section']}."}

    valid_att = df.dropna(subset=["date"]).copy()
    if valid_att.empty:
        return {
            "status": "ok",
            "class": f"{crow['class_name']}-{crow['section']}",
            "period": f"{start_iso} to {end_iso}",
            "total_working_days_recorded": 0,
            "class_average_pct": 0.0,
            "chronic_absentees_count": 0,
            "chronic_absentees": [],
            "chronic_absentees_below_75pct": [],
            "students": [],
            "message": "No attendance records logged in this date range.",
        }

    valid_att["guardian_phone"] = valid_att["guardian_phone"].fillna("")
    records = []
    chronic = []
    for (sid, roll, name, gphone), grp in valid_att.groupby(["student_id", "roll_no", "name", "guardian_phone"], dropna=False):
        total_days = len(grp)
        p_cnt = int((grp["status"] == "P").sum())
        a_cnt = int((grp["status"] == "A").sum())
        l_cnt = int((grp["status"] == "L").sum())
        # Standard rule: Late counts as attended, reported transparently alongside P/A/L
        pct = round(((p_cnt + l_cnt) / total_days) * 100.0, 2) if total_days > 0 else 0.0
        flagged = pct < 75.0
        rec = {
            "roll_no": int(roll),
            "name": name,
            "total_days": total_days,
            "present": p_cnt,
            "absent": a_cnt,
            "late": l_cnt,
            "attendance_pct": pct,
            "chronic_absentee": flagged,
            "guardian_phone": gphone or "",
        }
        records.append(rec)
        if flagged:
            chronic.append(rec)

    records.sort(key=lambda r: r["roll_no"])
    class_avg = round(sum(r["attendance_pct"] for r in records) / len(records), 2) if records else 0.0

    return {
        "status": "ok",
        "class": f"{crow['class_name']}-{crow['section']}",
        "period": f"{start_iso} to {end_iso}",
        "total_working_days_recorded": int(valid_att["date"].nunique()),
        "class_average_pct": class_avg,
        "chronic_absentees_count": len(chronic),
        "chronic_absentees": chronic,
        "chronic_absentees_below_75pct": chronic,
        "students": records,
    }

# ==============================================================================
# MODULE F: MARKS ENTRY & WBBSE MERIT LIST GENERATOR
# ==============================================================================
def record_marks(
    exam_name: str,
    class_name: str,
    section: str,
    subject: str,
    marks_dict: Dict[str, float],
    full_marks: float = 100.0,
) -> dict:
    """Safely record marks keyed by roll number or student name for an exam & subject."""
    import math
    exam_name = str(exam_name or "").strip()
    norm_subj = _canonical_subject(subject)
    if isinstance(full_marks, bool):
        return {"status": "error", "error": "'full_marks' must be a valid number."}
    try:
        full_marks = float(full_marks)
    except Exception:
        return {"status": "error", "error": "'full_marks' must be a valid number."}
    if isinstance(marks_dict, str):
        try:
            marks_dict = json.loads(marks_dict)
        except Exception:
            return {"status": "error", "error": "marks_dict must be valid JSON."}
    if not isinstance(marks_dict, dict):
        return {"status": "error", "error": "marks_dict must be a JSON object mapping roll_no/name to marks."}
    if not math.isfinite(full_marks) or full_marks <= 0:
        return {"status": "error", "error": "'full_marks' must be a finite number greater than 0."}

    with get_conn() as conn:
        crow = _find_class_row(conn, class_name, section)
        if not crow:
            return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}

        erow = conn.execute(
            """SELECT * FROM exams
               WHERE LOWER(exam_name) = LOWER(?) AND class_id = ? AND LOWER(subject) = LOWER(?)""",
            (exam_name, crow["id"], norm_subj),
        ).fetchone()
        if not erow:
            avail = conn.execute(
                "SELECT DISTINCT exam_name, subject FROM exams WHERE class_id = ?",
                (crow["id"],),
            ).fetchall()
            avail_list = [f"{r['exam_name']} - {r['subject']}" for r in avail]
            return {
                "status": "error",
                "error": f"No exam found for '{exam_name}' ({crow['class_name']}-{crow['section']}, {norm_subj}). "
                         f"Existing exams for this class: {avail_list}",
            }

        students = conn.execute(
            "SELECT id, roll_no, name FROM students WHERE class_id = ? AND is_active = 1",
            (crow["id"],),
        ).fetchall()
        by_roll = {str(s["roll_no"]): s for s in students}
        name_counts: Dict[str, int] = {}
        by_name: Dict[str, sqlite3.Row] = {}
        for s in students:
            nl = s["name"].strip().lower()
            name_counts[nl] = name_counts.get(nl, 0) + 1
            by_name[nl] = s
        dup_names = {nl for nl, cnt in name_counts.items() if cnt > 1}

        saved = 0
        errors = []
        for key, val in marks_dict.items():
            k = str(key).strip()
            srow = by_roll.get(k)
            if srow is None:
                kl = k.lower()
                if kl in dup_names:
                    errors.append(
                        f"Ambiguous student name '{key}' matches {name_counts[kl]} students in "
                        f"{crow['class_name']}-{crow['section']}; use roll_no instead."
                    )
                    continue
                srow = by_name.get(kl)
            if not srow:
                errors.append(f"Student '{key}' not found in {crow['class_name']}-{crow['section']}.")
                continue
            if isinstance(val, bool):
                errors.append(f"Invalid mark '{val}' for '{key}'.")
                continue
            try:
                m = float(val)
            except Exception:
                errors.append(f"Invalid mark '{val}' for '{key}'.")
                continue
            if not math.isfinite(m) or m < 0 or m > full_marks:
                errors.append(f"Mark {m} out of range [0, {full_marks}] for Roll {srow['roll_no']} ({srow['name']}).")
                continue
            conn.execute(
                """INSERT INTO marks (exam_id, student_id, marks_obtained, full_marks)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(exam_id, student_id)
                   DO UPDATE SET marks_obtained = excluded.marks_obtained, full_marks = excluded.full_marks""",
                (erow["id"], srow["id"], m, full_marks),
            )
            saved += 1
        conn.commit()
        existing_fms = [
            float(r[0]) for r in conn.execute(
                "SELECT DISTINCT full_marks FROM marks WHERE exam_id = ?",
                (erow["id"],),
            ).fetchall()
        ]

    warnings = []
    if len({round(fm, 4) for fm in existing_fms}) > 1:
        warnings.append(
            f"Mixed full_marks detected for '{exam_name}' ({crow['class_name']}-{crow['section']}, {norm_subj}): "
            f"{sorted({round(fm, 2) for fm in existing_fms})}."
        )

    if saved > 0 and errors:
        st = "partial"
    elif saved > 0:
        st = "ok"
    else:
        st = "error"
    res = {
        "status": st,
        "exam_name": exam_name,
        "class": f"{crow['class_name']}-{crow['section']}",
        "subject": norm_subj,
        "full_marks": full_marks,
        "marks_saved": saved,
        "errors": errors,
    }
    if warnings:
        res["warnings"] = warnings
    return res

def generate_merit_list(exam_name: str, class_name: str, section: str = "") -> dict:
    """Compute exact totals, percentages, WBBSE grades (AA..D), and ranks using Pandas."""
    with get_conn() as conn:
        crow = _find_class_row(conn, class_name, section)
        if not crow:
            return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}
        import pandas as pd
        df = pd.read_sql_query(
            """SELECT s.id AS student_id, s.roll_no, s.name, s.banglar_shiksha_id,
                      e.subject, m.marks_obtained, m.full_marks
               FROM marks m
               JOIN exams e ON m.exam_id = e.id
               JOIN students s ON m.student_id = s.id
               WHERE LOWER(e.exam_name) = LOWER(?) AND e.class_id = ? AND s.is_active = 1
               ORDER BY s.roll_no, e.subject""",
            conn,
            params=(exam_name.strip(), crow["id"]),
        )
        exam_subj_row = conn.execute(
            "SELECT COUNT(DISTINCT subject) FROM exams WHERE LOWER(exam_name) = LOWER(?) AND class_id = ?",
            (exam_name.strip(), crow["id"]),
        ).fetchone()
        scheduled_subjects = int(exam_subj_row[0] or 0) if exam_subj_row else 0

    if df.empty:
        return {
            "status": "error",
            "error": f"No marks recorded yet for '{exam_name}' in {crow['class_name']}-{crow['section']}.",
        }

    df["banglar_shiksha_id"] = df["banglar_shiksha_id"].fillna("")
    grouped = (
        df.groupby(["student_id", "roll_no", "name", "banglar_shiksha_id"], as_index=False, dropna=False)
        .agg(
            subjects_appeared=("subject", "count"),
            total_obtained=("marks_obtained", "sum"),
            total_full=("full_marks", "sum"),
        )
    )
    grouped["percentage"] = grouped.apply(
        lambda r: round((float(r["total_obtained"]) / float(r["total_full"])) * 100.0, 2) if float(r["total_full"]) > 0 else 0.0,
        axis=1,
    )
    mixed_full = int(grouped["total_full"].nunique()) > 1
    ranked_by = "percentage" if mixed_full else "total_obtained"
    grouped["rank"] = grouped[ranked_by].rank(ascending=False, method="min").astype(int)
    grouped = grouped.sort_values(["rank", "roll_no"]).reset_index(drop=True)

    expected_subjects = max(scheduled_subjects, int(grouped["subjects_appeared"].max()))
    merit_list = []
    incomplete_count = 0
    for _, row in grouped.iterrows():
        grade, remark = _wbbse_grade(float(row["percentage"]))
        is_incomplete = int(row["subjects_appeared"]) < expected_subjects
        if is_incomplete:
            incomplete_count += 1
        merit_list.append({
            "rank": int(row["rank"]),
            "student_id": int(row["student_id"]),
            "roll_no": int(row["roll_no"]),
            "name": row["name"],
            "banglar_shiksha_id": row["banglar_shiksha_id"] or "",
            "subjects_appeared": int(row["subjects_appeared"]),
            "incomplete": is_incomplete,
            "total_obtained": round(float(row["total_obtained"]), 2),
            "total_full": round(float(row["total_full"]), 2),
            "percentage": float(row["percentage"]),
            "wbbse_grade": grade,
            "result": "PASS" if float(row["percentage"]) >= 25.0 else "NEEDS IMPROVEMENT",
            "remark": remark,
        })

    subj_avg = (
        df.groupby("subject")["marks_obtained"].mean().round(2).to_dict()
    )

    return {
        "status": "ok",
        "exam_name": exam_name,
        "class": f"{crow['class_name']}-{crow['section']}",
        "ranked_by": ranked_by,
        "expected_subjects": expected_subjects,
        "incomplete_entrants_count": incomplete_count,
        "total_students_ranked": len(merit_list),
        "class_topper": merit_list[0]["name"] if merit_list else "",
        "subject_averages": subj_avg,
        "merit_list": merit_list,
    }

# ==============================================================================
# MODULE G: MID-DAY MEAL (MDM) & WB COMPLIANCE TRACKER
# ==============================================================================
def log_mid_day_meal(
    date: str,
    primary_count: int,
    upper_primary_count: int,
    menu: str,
) -> dict:
    """Log daily WB Mid-Day Meal (PM-POSHAN) & auto-calculate exact rice allocation.

    Allocation norm:
      - Primary (Classes I–V)       : 100g rice / student (0.100 kg)
      - Upper Primary (Classes VI–VIII): 150g rice / student (0.150 kg)
    """
    try:
        iso_date = _validate_date(date)
    except ValueError as e:
        return {"status": "error", "error": str(e)}

    try:
        prim = _parse_strict_int(primary_count, 0, 10000)
        u_prim = _parse_strict_int(upper_primary_count, 0, 10000)
    except ValueError:
        return {"status": "error", "error": "'primary_count' and 'upper_primary_count' must be whole numbers between 0 and 10000."}
    menu = str(menu or "").strip()
    if not menu:
        return {"status": "error", "error": "Menu description is required."}

    rice_primary_kg = round(prim * 0.100, 3)
    rice_upper_kg = round(u_prim * 0.150, 3)
    total_rice_kg = round(rice_primary_kg + rice_upper_kg, 3)
    est_cost_inr = round(prim * MDM_RATE_PRIMARY + u_prim * MDM_RATE_UPPER_PRIMARY, 2)

    with get_conn() as conn:
        conn.execute(
            """INSERT INTO mdm_logs (date, students_fed_primary, students_fed_upper_primary, rice_kg_used, menu)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(date) DO UPDATE SET
                   students_fed_primary = excluded.students_fed_primary,
                   students_fed_upper_primary = excluded.students_fed_upper_primary,
                   rice_kg_used = excluded.rice_kg_used,
                   menu = excluded.menu""",
            (iso_date, prim, u_prim, total_rice_kg, menu),
        )
        conn.commit()

    return {
        "status": "ok",
        "date": iso_date,
        "primary_students_fed": prim,
        "upper_primary_students_fed": u_prim,
        "total_students_fed": prim + u_prim,
        "rice_primary_kg": rice_primary_kg,
        "rice_upper_primary_kg": rice_upper_kg,
        "total_rice_kg_used": total_rice_kg,
        "estimated_cooking_cost_inr": est_cost_inr,
        "rates_used_inr": {"primary": MDM_RATE_PRIMARY, "upper_primary": MDM_RATE_UPPER_PRIMARY},
        "menu": menu,
    }

def get_monthly_mdm_summary(month: int, year: int) -> dict:
    """Return exact monthly WB MDM compliance summary (meals, rice kg, cooking cost)."""
    try:
        month = _parse_strict_int(month, 1, 12)
        year = _parse_strict_int(year, 2000, 2100)
    except ValueError as e:
        return {"status": "error", "error": str(e)}
    prefix = f"{year:04d}-{month:02d}-%"

    with get_conn() as conn:
        import pandas as pd
        df = pd.read_sql_query(
            "SELECT * FROM mdm_logs WHERE date LIKE ? ORDER BY date",
            conn,
            params=(prefix,),
        )

    if df.empty:
        return {
            "status": "ok",
            "month": f"{year:04d}-{month:02d}",
            "operating_days": 0,
            "message": f"No Mid-Day Meal logs found for {year:04d}-{month:02d}.",
        }

    total_prim = int(df["students_fed_primary"].sum())
    total_upper = int(df["students_fed_upper_primary"].sum())
    total_rice = round(float(df["rice_kg_used"].sum()), 3)
    rice_prim = round(total_prim * 0.100, 3)
    rice_upper = round(total_upper * 0.150, 3)
    cost_prim = round(total_prim * MDM_RATE_PRIMARY, 2)
    cost_upper = round(total_upper * MDM_RATE_UPPER_PRIMARY, 2)

    return {
        "status": "ok",
        "month": f"{year:04d}-{month:02d}",
        "operating_days": int(len(df)),
        "total_primary_meals": total_prim,
        "total_upper_primary_meals": total_upper,
        "grand_total_meals": total_prim + total_upper,
        "daily_avg_students": round((total_prim + total_upper) / len(df), 1),
        "rice_primary_kg": rice_prim,
        "rice_upper_primary_kg": rice_upper,
        "total_rice_kg": total_rice,
        "estimated_cost_primary_inr": cost_prim,
        "estimated_cost_upper_primary_inr": cost_upper,
        "estimated_total_cooking_cost_inr": round(cost_prim + cost_upper, 2),
        "daily_logs": df.to_dict(orient="records"),
    }

# ==============================================================================
# MODULE H: SYLLABUS & ACADEMIC TRACKER
# ==============================================================================
def update_syllabus_progress(
    class_name: str,
    subject: str,
    chapter_name: str,
    status: str,
    section: str = "",
) -> dict:
    """Update syllabus completion status and return subject completion percentage."""
    norm_subj = _canonical_subject(subject)
    chapter_name = str(chapter_name or "").strip()
    if not chapter_name or not norm_subj:
        return {"status": "error", "error": "Both 'subject' and 'chapter_name' are required."}
    if len(chapter_name) > 200:
        return {"status": "error", "error": "'chapter_name' exceeds maximum length of 200 characters."}

    st_map = {
        "pending": "Pending", "not started": "Pending", "todo": "Pending",
        "in-progress": "In-Progress", "in progress": "In-Progress", "ongoing": "In-Progress", "started": "In-Progress",
        "completed": "Completed", "done": "Completed", "finished": "Completed",
    }
    norm_status = st_map.get(str(status or "").strip().lower())
    if not norm_status:
        return {"status": "error", "error": "status must be 'Pending', 'In-Progress', or 'Completed'."}

    today_iso = today_ist_iso()
    with get_conn() as conn:
        crow = _find_class_row(conn, class_name, section)
        if not crow:
            return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}
        existing_row = conn.execute(
            """SELECT id, subject, chapter_name FROM syllabus_tracker
               WHERE class_id = ? AND LOWER(subject) = LOWER(?) AND LOWER(chapter_name) = LOWER(?)""",
            (crow["id"], norm_subj, chapter_name),
        ).fetchone()
        if existing_row:
            conn.execute(
                "UPDATE syllabus_tracker SET status = ?, updated_date = ? WHERE id = ?",
                (norm_status, today_iso, existing_row["id"]),
            )
            norm_subj = existing_row["subject"]
            chapter_name = existing_row["chapter_name"]
        else:
            conn.execute(
                """INSERT INTO syllabus_tracker (class_id, subject, chapter_name, status, updated_date)
                   VALUES (?, ?, ?, ?, ?)""",
                (crow["id"], norm_subj, chapter_name, norm_status, today_iso),
            )
        conn.commit()
        rows = conn.execute(
            """SELECT chapter_name, status, updated_date FROM syllabus_tracker
               WHERE class_id = ? AND LOWER(subject) = LOWER(?)
               ORDER BY id""",
            (crow["id"], norm_subj),
        ).fetchall()

    total = len(rows)
    completed = sum(1 for r in rows if r["status"] == "Completed")
    in_prog = sum(1 for r in rows if r["status"] == "In-Progress")
    pct = round((completed / total) * 100.0, 1) if total else 0.0

    return {
        "status": "ok",
        "class": f"{crow['class_name']}-{crow['section']}",
        "subject": norm_subj,
        "updated_chapter": chapter_name,
        "new_status": norm_status,
        "updated_date": today_iso,
        "completion_summary": {
            "total_chapters": total,
            "completed": completed,
            "in_progress": in_prog,
            "pending": total - completed - in_prog,
            "completion_pct": pct,
        },
        "chapters": [dict(r) for r in rows],
    }

def get_syllabus_summary(class_name: str = "", subject: str = "", section: str = "") -> dict:
    """Fetch syllabus completion status across classes and subjects."""
    with get_conn() as conn:
        sql = """
            SELECT c.class_name, c.section, s.subject, s.chapter_name, s.status, s.updated_date
            FROM syllabus_tracker s
            JOIN classes c ON s.class_id = c.id
            WHERE c.is_active = 1
        """
        params: List[Any] = []
        if class_name:
            crow = _find_class_row(conn, class_name, section)
            if not crow:
                return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}
            sql += " AND s.class_id = ?"
            params.append(crow["id"])
        if subject:
            sql += " AND LOWER(s.subject) = LOWER(?)"
            params.append(_canonical_subject(subject))
        sql += " ORDER BY c.id, s.subject, s.id"
        rows = conn.execute(sql, params).fetchall()

    total = len(rows)
    done = sum(1 for r in rows if r["status"] == "Completed")
    return {
        "status": "ok",
        "total_chapters": total,
        "completed": done,
        "completion_pct": round((done / total) * 100.0, 1) if total else 0.0,
        "records": [dict(r) for r in rows],
    }

# ==============================================================================
# MODULE I: OFFICIAL PDF GENERATION ENGINE (BENGALI & ENGLISH VIA WEASYPRINT)
# ==============================================================================
PDF_COMMON_CSS = """
@page {
    size: %(page_size)s;
    margin: %(margin)s;
    @bottom-left {
        content: "Generated by WB School AI Manager • %(school_footer)s";
        font-family: "Noto Sans Bengali", "Lohit Bengali", "DejaVu Sans", sans-serif;
        font-size: 7.5pt;
        color: #64748b;
    }
    @bottom-right {
        content: "Page " counter(page) " of " counter(pages);
        font-family: "DejaVu Sans", sans-serif;
        font-size: 7.5pt;
        color: #64748b;
    }
}
* { box-sizing: border-box; }
body {
    font-family: "Noto Sans Bengali", "Noto Serif Bengali", "Lohit Bengali", "Noto Sans", "DejaVu Sans", sans-serif;
    color: #0f172a;
    font-size: 9.5pt;
    line-height: 1.45;
    margin: 0;
}
.header {
    text-align: center;
    border-bottom: 2.5px solid #0f4c5c;
    padding-bottom: 8px;
    margin-bottom: 14px;
}
.header .gov-tag {
    font-size: 8pt;
    letter-spacing: 0.8px;
    text-transform: uppercase;
    color: #0f766e;
    font-weight: 700;
}
.header h1 {
    font-size: 16.5pt;
    margin: 2px 0;
    color: #0f172a;
}
.header .sub {
    font-size: 8.5pt;
    color: #475569;
}
.badge {
    display: inline-block;
    background: #0f4c5c;
    color: #ffffff;
    padding: 3px 12px;
    border-radius: 12px;
    font-size: 9pt;
    font-weight: 700;
    margin-top: 6px;
}
table.data {
    width: 100%%;
    border-collapse: collapse;
    margin-top: 8px;
}
table.data th {
    background: #0f4c5c;
    color: #ffffff;
    padding: 6px 6px;
    font-size: 8.5pt;
    border: 1px solid #0f4c5c;
    text-align: center;
}
table.data td {
    border: 1px solid #cbd5e1;
    padding: 5px 6px;
    font-size: 8.3pt;
    vertical-align: middle;
}
table.data tbody tr:nth-child(even) { background: #f8fafc; }
.sig-row {
    display: table;
    width: 100%%;
    margin-top: 34px;
}
.sig-box {
    display: table-cell;
    width: 33.3%%;
    text-align: center;
    vertical-align: bottom;
    padding: 0 12px;
}
.sig-line {
    border-top: 1px solid #334155;
    padding-top: 4px;
    font-size: 8.5pt;
    font-weight: 700;
    color: #1e293b;
}
.sig-sub { font-size: 7.5pt; color: #64748b; font-weight: 400; }
.meta-bar {
    display: table;
    width: 100%%;
    background: #f1f5f9;
    border: 1px solid #cbd5e1;
    border-radius: 4px;
    padding: 6px 10px;
    margin-bottom: 12px;
    font-size: 8.8pt;
}
.meta-cell { display: table-cell; }
.photo-thumb {
    width: 44px;
    height: 52px;
    object-fit: cover;
    border-radius: 4px;
    border: 1px solid #94a3b8;
    display: block;
    margin: 0 auto;
}
"""

def _render_html_to_pdf(html_content: str, output_name: Union[str, Path]) -> dict:
    """Render HTML string to PDF via lazy WeasyPrint, upload straight to Google Drive, and free RAM!"""
    fname = Path(str(output_name)).name
    try:
        from weasyprint import HTML
    except Exception as e:
        return {
            "status": "error",
            "error": f"WeasyPrint is unavailable in this environment ({e}).",
        }
    def _is_allowed_pdf_url(url: str) -> bool:
        s = str(url or "").strip()
        low = s.lower()
        if re.match(r"^data:image/(png|jpeg|jpg|webp);base64,", low):
            return True
        if low.startswith("data:image/svg+xml;base64,"):
            return _is_trusted_svg_uri(s)
        return False

    try:
        # WeasyPrint 68+ requires a URLFetcher object (with _fail_on_errors / fetch method)
        from weasyprint.urls import URLFetcher

        class _SafeDataImageURLFetcher(URLFetcher):
            def fetch(self, url: str, headers=None):
                if not _is_allowed_pdf_url(url):
                    raise ValueError(f"Blocked external/non-image URL inside PDF renderer: {str(url or '')[:32]}")
                return super().fetch(url, headers=headers)

        safe_fetcher: Any = _SafeDataImageURLFetcher()
    except Exception:
        # WeasyPrint <66 compatibility: plain callable url_fetcher
        def safe_fetcher(url: str, *args: Any, **kwargs: Any) -> Dict[str, Any]:
            if not _is_allowed_pdf_url(url):
                raise ValueError(f"Blocked external/non-image URL inside PDF renderer: {str(url or '')[:32]}")
            from weasyprint import default_url_fetcher
            return default_url_fetcher(url, *args, **kwargs)

    html_obj = None
    pdf_bytes = None
    try:
        html_obj = HTML(string=html_content, url_fetcher=safe_fetcher)
        pdf_bytes = html_obj.write_pdf()
        size_bytes = len(pdf_bytes)
        get_active_store().upload_pdf(fname, pdf_bytes)
        return {
            "status": "ok",
            "pdf_path": fname,
            "filename": fname,
            "download_url": f"/api/pdfs/download/{fname}",
            "size_bytes": size_bytes,
        }
    except Exception as e:
        return {
            "status": "error",
            "error": f"PDF generation/upload failed ({type(e).__name__}): {e}",
        }
    finally:
        html_obj = None
        pdf_bytes = None
        del HTML
        gc.collect()


def _get_school_profile() -> dict:
    try:
        with get_conn() as _c:
            _r = _c.execute("SELECT school_name, address, dise_code, academic_session FROM school_settings WHERE id=1").fetchone()
        if _r:
            return {
                "name": _r["school_name"] or DEFAULT_SCHOOL_NAME,
                "address": _r["address"] or DEFAULT_SCHOOL_ADDRESS,
                "dise_code": _r["dise_code"] or DEFAULT_DISE_CODE,
                "session": _r["academic_session"] or str(now_ist().year),
            }
    except Exception:
        pass
    return {"name": DEFAULT_SCHOOL_NAME, "address": DEFAULT_SCHOOL_ADDRESS, "dise_code": DEFAULT_DISE_CODE, "session": str(now_ist().year)}

def _css_safe(text: str) -> str:
    s = str(text or "")
    s = re.sub(r"</\s*style", "", s, flags=re.IGNORECASE)
    s = s.replace("\\", "").replace('"', "'").replace("\n", " ").replace("\r", " ")
    s = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return s

def _school_header_html(school_name: str, badge_text: str) -> str:
    _prof = _get_school_profile()
    sname = html.escape(school_name or _prof["name"])
    addr = html.escape(_prof["address"])
    dise = html.escape(_prof["dise_code"])
    return f"""
    <div class="header">
        <div class="gov-tag">West Bengal Board of Secondary Education (WBBSE) / WBCHSE</div>
        <h1>{sname}</h1>
        <div class="sub">{addr} &nbsp;|&nbsp; U-DISE Code: {dise}</div>
        <div class="badge">{html.escape(badge_text)}</div>
    </div>
    """

def export_routine_pdf(
    filter_type: str = "class",
    filter_value: str = "Class X-A",
    school_name: str = "",
) -> dict:
    """Generate a formatted Landscape A4 routine PDF for a class or teacher."""
    ftype = str(filter_type or "").strip().lower()
    if ftype not in ("class", "teacher"):
        return {"status": "error", "error": "export_routine_pdf supports filter_type 'class' or 'teacher'."}
    school_name = school_name or _get_school_profile()["name"]
    data = get_routine(ftype, filter_value)
    if data.get("status") != "ok":
        return data

    entries = data["raw_entries"]
    if not entries:
        return {"status": "error", "error": f"No routine entries found for {ftype} '{filter_value}'. Run generate_master_routine first."}

    max_p = max(r["period_no"] for r in entries)
    active_days = [d for d in DAYS_ORDER if any(r["day_of_week"] == d for r in entries)]
    cell_map = {(r["day_of_week"], r["period_no"]): r for r in entries}

    # Build HTML table
    th_cols = "".join(f"<th>Period {p}</th>" for p in range(1, max_p + 1))
    tbody_rows = []
    for d in active_days:
        tds = [f"<td style='font-weight:700;text-align:center;background:#e2e8f0;'>{html.escape(str(d or ''))}</td>"]
        for p in range(1, max_p + 1):
            cell = cell_map.get((d, p))
            if cell:
                if ftype == "class":
                    tds.append(
                        f"<td style='text-align:center;'>"
                        f"<div style='font-weight:700;color:#0f4c5c;'>{html.escape(str(cell.get('subject') or ''))}</div>"
                        f"<div style='font-size:7.6pt;color:#475569;'>{html.escape(str(cell.get('teacher_code') or ''))}</div>"
                        f"</td>"
                    )
                else:
                    tds.append(
                        f"<td style='text-align:center;'>"
                        f"<div style='font-weight:700;color:#0f4c5c;'>{html.escape(str(cell.get('class_name') or ''))}-{html.escape(str(cell.get('section') or ''))}</div>"
                        f"<div style='font-size:7.6pt;color:#334155;'>{html.escape(str(cell.get('subject') or ''))}</div>"
                        f"<div style='font-size:7pt;color:#64748b;'>{html.escape(str(cell.get('room_no') or ''))}</div>"
                        f"</td>"
                    )
            else:
                tds.append("<td style='text-align:center;color:#94a3b8;font-size:7.5pt;'>—</td>")
        tbody_rows.append("<tr>" + "".join(tds) + "</tr>")

    subtitle = (
        f"Class Routine: {data['title']} (Room: {data.get('room_no') or 'N/A'})"
        if ftype == "class"
        else f"Teacher Routine: {data['title']} ({data.get('designation') or ''})"
    )
    css = PDF_COMMON_CSS % {
        "page_size": "A4 landscape",
        "margin": "14mm 14mm 16mm 14mm",
        "school_footer": _css_safe(school_name),
    }
    today_str = now_ist().strftime("%d %b %Y")
    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><style>{css}</style></head>
<body>
    {_school_header_html(school_name, subtitle)}
    <div class="meta-bar">
        <div class="meta-cell"><strong>Academic Session:</strong> {html.escape(str(_get_school_profile()['session'] or ''))}</div>
        <div class="meta-cell" style="text-align:center;"><strong>Total Weekly Periods:</strong> {data['total_periods']}</div>
        <div class="meta-cell" style="text-align:right;"><strong>Printed On:</strong> {today_str}</div>
    </div>
    <table class="data">
        <thead><tr><th style="width:72px;">Day</th>{th_cols}</tr></thead>
        <tbody>{''.join(tbody_rows)}</tbody>
    </table>
    <div class="sig-row">
        <div class="sig-box"><div class="sig-line">Routine In-Charge<div class="sig-sub">Academic Committee</div></div></div>
        <div class="sig-box"></div>
        <div class="sig-box"><div class="sig-line">Headmaster / TIC<div class="sig-sub">{html.escape(str(school_name or ''))}</div></div></div>
    </div>
</body></html>"""

    ts = now_ist().strftime("%Y%m%d_%H%M%S")
    nonce = secrets.token_hex(3)
    fname = f"routine_{_safe_filename(ftype)}_{_safe_filename(data['title'], 30)}_{ts}_{nonce}.pdf"
    res = _render_html_to_pdf(html_doc, fname)
    if res["status"] == "ok":
        res["title"] = subtitle
    return res

def export_invigilation_roster_pdf(exam_name: str, school_name: str = "", include_phone: bool = False) -> dict:
    """Generate an official Exam Invigilation Duty Roster PDF with embedded teacher photos.
    Q42 = A: teacher personal phone numbers are included ONLY when exported by Admin/HM/TIC.
    """
    school_name = school_name or _get_school_profile()["name"]
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT e.exam_date, e.start_time, e.end_time, e.subject,
                      c.class_name, c.section, i.room_no,
                      t.name AS teacher_name, t.short_code, t.designation, t.photo_path, t.phone
               FROM invigilation i
               JOIN exams e ON i.exam_id = e.id
               JOIN classes c ON e.class_id = c.id
               JOIN teachers t ON i.teacher_id = t.id
               WHERE LOWER(e.exam_name) = LOWER(?)
               ORDER BY e.exam_date, e.start_time, i.room_no, t.short_code""",
            (str(exam_name or "").strip(),),
        ).fetchall()

    if not rows:
        return {"status": "error", "error": f"No invigilation roster found for '{exam_name}'. Run allot_invigilators first."}

    _pdf_photo_cache: Dict[str, Optional[bytes]] = {}
    tbody_rows = []
    for idx, r in enumerate(rows, start=1):
        img_uri = _image_to_data_uri(r["photo_path"], r["short_code"], photo_cache=_pdf_photo_cache)
        tbody_rows.append(
            f"<tr>"
            f"<td style='text-align:center;'>{idx}</td>"
            f"<td style='text-align:center;'><strong>{html.escape(str(r['exam_date'] or ''))}</strong><br>"
            f"<span style='font-size:7.6pt;color:#475569;'>{html.escape(str(r['start_time'] or ''))}–{html.escape(str(r['end_time'] or ''))}</span></td>"
            f"<td style='text-align:center;'><strong>{html.escape(str(r['room_no'] or ''))}</strong><br>"
            f"<span style='font-size:7.5pt;color:#475569;'>{html.escape(str(r['class_name'] or ''))}-{html.escape(str(r['section'] or ''))}</span></td>"
            f"<td style='text-align:center;'>{html.escape(str(r['subject'] or ''))}</td>"
            f"<td style='text-align:center;width:58px;'><img class='photo-thumb' src='{img_uri}' alt='{html.escape(str(r['short_code'] or ''))}'></td>"
            f"<td><strong>{html.escape(str(r['teacher_name'] or ''))}</strong> ({html.escape(str(r['short_code'] or ''))})<br>"
            f"<span style='font-size:7.6pt;color:#475569;'>{html.escape(str(r['designation'] or ''))}"
            f"{(' • ' + html.escape(str(r['phone'] or ''))) if (include_phone and r['phone']) else ''}</span></td>"
            f"<td style='width:95px;height:56px;'>&nbsp;</td>"
            f"</tr>"
        )

    css = PDF_COMMON_CSS % {
        "page_size": "A4 portrait",
        "margin": "13mm 12mm 16mm 12mm",
        "school_footer": _css_safe(school_name),
    }
    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><style>{css}</style></head>
<body>
    {_school_header_html(school_name, f"Invigilation Duty Roster — {exam_name}")}
    <div class="meta-bar">
        <div class="meta-cell"><strong>Examination:</strong> {html.escape(str(exam_name or ''))}</div>
        <div class="meta-cell" style="text-align:center;"><strong>Total Duties:</strong> {len(rows)}</div>
        <div class="meta-cell" style="text-align:right;"><strong>Date Issued:</strong> {now_ist().strftime('%d %b %Y')}</div>
    </div>
    <table class="data">
        <thead>
            <tr>
                <th style="width:28px;">#</th>
                <th style="width:82px;">Date / Time</th>
                <th style="width:70px;">Room / Class</th>
                <th style="width:82px;">Subject</th>
                <th style="width:58px;">Photo</th>
                <th>Invigilator Name &amp; Designation</th>
                <th style="width:95px;">Signature</th>
            </tr>
        </thead>
        <tbody>{''.join(tbody_rows)}</tbody>
    </table>
    <p style="font-size:8pt;color:#475569;margin-top:10px;">
        <strong>Note:</strong> All invigilators are requested to report to the Examination Control Room at least 20 minutes before the scheduled start time and collect the question packet &amp; attendance sheet.
    </p>
    <div class="sig-row">
        <div class="sig-box"><div class="sig-line">Exam Secretary<div class="sig-sub">Examination Committee</div></div></div>
        <div class="sig-box"></div>
        <div class="sig-box"><div class="sig-line">Headmaster / Officer-in-Charge<div class="sig-sub">{html.escape(str(school_name or ''))}</div></div></div>
    </div>
</body></html>"""

    ts = now_ist().strftime("%Y%m%d_%H%M%S")
    nonce = secrets.token_hex(3)
    fname = f"invigilation_roster_{_safe_filename(exam_name, 30)}_{ts}_{nonce}.pdf"
    res = _render_html_to_pdf(html_doc, fname)
    if res["status"] == "ok":
        res["total_duties"] = len(rows)
    return res

def export_notice_pdf(
    title: str,
    body_text: str,
    notice_no: str,
    date: str,
    school_name: str = "",
) -> dict:
    """Format an official bilingual (Bengali/English) school circular/notice PDF."""
    title_str = str(title if title is not None else "")
    notice_no_str = str(notice_no if notice_no is not None else "")
    body_str = str(body_text if body_text is not None else "")
    if len(title_str) > 200:
        return {"status": "error", "error": "'title' exceeds maximum length of 200 characters."}
    if len(notice_no_str) > 60:
        return {"status": "error", "error": "'notice_no' exceeds maximum length of 60 characters."}
    if len(body_str) > 20000:
        return {"status": "error", "error": "'body_text' exceeds maximum length of 20,000 characters."}
    lines = body_str.strip().splitlines()
    if len(lines) > 300:
        return {"status": "error", "error": "'body_text' exceeds maximum of 300 lines."}

    school_name = school_name or _get_school_profile()["name"]
    try:
        iso_date = _validate_date(date)
        disp_date = datetime.date.fromisoformat(iso_date).strftime("%d/%m/%Y")
    except ValueError as e:
        return {"status": "error", "error": str(e)}

    paragraphs = []
    for block in lines:
        if block.strip():
            paragraphs.append(f"<p style='margin:0 0 10px 0;text-align:justify;font-size:10.8pt;line-height:1.7;'>{html.escape(block)}</p>")
        else:
            paragraphs.append("<div style='height:6px;'></div>")

    css = PDF_COMMON_CSS % {
        "page_size": "A4 portrait",
        "margin": "16mm 16mm 18mm 16mm",
        "school_footer": _css_safe(school_name),
    }
    html_doc = f"""<!DOCTYPE html>
<html lang="bn">
<head><meta charset="utf-8"><style>{css}
.letter-frame {{
    border: 1.5px solid #0f4c5c;
    padding: 20px 24px 28px 24px;
    min-height: 245mm;
    position: relative;
}}
.notice-title {{
    text-align: center;
    font-size: 14pt;
    font-weight: 700;
    text-decoration: underline;
    color: #0f4c5c;
    margin: 18px 0 18px 0;
}}
</style></head>
<body>
    <div class="letter-frame">
        {_school_header_html(school_name, "OFFICIAL NOTICE / বিজ্ঞপ্তি")}
        <div class="meta-bar" style="background:#ffffff;border:none;border-bottom:1px dashed #94a3b8;padding:4px 0 8px 0;">
            <div class="meta-cell"><strong>Memo / Notice No.:</strong> {html.escape(notice_no_str)}</div>
            <div class="meta-cell" style="text-align:right;"><strong>Date / তারিখ:</strong> {html.escape(disp_date)}</div>
        </div>
        <div class="notice-title">{html.escape(title_str)}</div>
        <div style="min-height:120mm;">{''.join(paragraphs)}</div>
        <div class="sig-row" style="margin-top:42px;">
            <div class="sig-box" style="text-align:left;">
                <div style="font-size:8pt;color:#475569;">
                    <strong>Copy forwarded to:</strong><br>
                    1. Staff Notice Board<br>
                    2. Students' Notice Board<br>
                    3. Office Guard File
                </div>
            </div>
            <div class="sig-box"></div>
            <div class="sig-box">
                <div style="height:36px;"></div>
                <div class="sig-line">Headmaster / TIC<div class="sig-sub">{html.escape(str(school_name or ''))}<br>Signature &amp; School Seal</div></div>
            </div>
        </div>
    </div>
</body></html>"""

    ts = now_ist().strftime("%Y%m%d_%H%M%S")
    nonce = secrets.token_hex(3)
    fname = f"notice_{_safe_filename(notice_no_str or title_str, 28)}_{ts}_{nonce}.pdf"
    res = _render_html_to_pdf(html_doc, fname)
    if res["status"] == "ok":
        res["notice_no"] = notice_no_str
        res["title"] = title_str
    return res

def export_report_card_pdf(student_id: int, exam_name: str, school_name: str = "") -> dict:
    """Generate an individual WBBSE-style Progress Report Card PDF for a student."""
    try:
        sid = _parse_strict_int(student_id, 1)
    except ValueError as e:
        return {"status": "error", "error": f"Invalid student_id: {e}"}
    exam_name = str(exam_name or "").strip()
    if not exam_name:
        return {"status": "error", "error": "'exam_name' is required."}
    school_name = school_name or _get_school_profile()["name"]
    with get_conn() as conn:
        srow = conn.execute(
            """SELECT s.*, c.class_name, c.section, c.room_no,
                      t.name AS class_teacher_name
               FROM students s
               JOIN classes c ON s.class_id = c.id
               LEFT JOIN teachers t ON c.class_teacher_id = t.id
               WHERE s.id = ? AND s.is_active = 1""",
            (sid,),
        ).fetchone()
        if not srow:
            return {"status": "error", "error": f"Student ID {sid} not found."}

        mark_rows = conn.execute(
            """SELECT e.subject, e.exam_date, m.marks_obtained, m.full_marks
               FROM marks m
               JOIN exams e ON m.exam_id = e.id
               WHERE m.student_id = ? AND LOWER(e.exam_name) = LOWER(?)
               ORDER BY e.subject""",
            (sid, exam_name),
        ).fetchall()
        if not mark_rows:
            return {
                "status": "error",
                "error": f"No marks found for {srow['name']} (ID {sid}) in exam '{exam_name}'.",
            }

        att_row = conn.execute(
            """SELECT COUNT(*) AS total,
                      SUM(CASE WHEN status IN ('P', 'L') THEN 1 ELSE 0 END) AS present
               FROM attendance WHERE student_id = ?""",
            (sid,),
        ).fetchone()

    merit = generate_merit_list(exam_name, srow["class_name"], srow["section"])
    rank_info = next((m for m in merit.get("merit_list", []) if m["student_id"] == sid), None)
    rank_str = f"{rank_info['rank']} / {merit['total_students_ranked']}" if rank_info else "N/A"

    total_obt = sum(float(r["marks_obtained"]) for r in mark_rows)
    total_full = sum(float(r["full_marks"]) for r in mark_rows)
    overall_pct = round((total_obt / total_full) * 100.0, 2) if total_full else 0.0
    overall_grade, overall_remark = _wbbse_grade(overall_pct)

    att_total = int(att_row["total"] or 0)
    att_present = int(att_row["present"] or 0)
    att_pct = f"{(att_present / att_total * 100):.1f}% ({att_present}/{att_total} days)" if att_total else "No data"

    tbody = []
    for r in mark_rows:
        m_obt = float(r["marks_obtained"])
        m_full = float(r["full_marks"])
        pct = round((m_obt / m_full) * 100.0, 1) if m_full else 0.0
        g, rem = _wbbse_grade(pct)
        tbody.append(
            f"<tr>"
            f"<td><strong>{html.escape(str(r['subject'] or ''))}</strong></td>"
            f"<td style='text-align:center;'>{m_full:g}</td>"
            f"<td style='text-align:center;font-weight:700;'>{m_obt:g}</td>"
            f"<td style='text-align:center;'>{pct:.1f}%</td>"
            f"<td style='text-align:center;font-weight:700;color:#0f4c5c;'>{html.escape(g)}</td>"
            f"<td style='text-align:center;'>{html.escape(rem)}</td>"
            f"</tr>"
        )

    css = PDF_COMMON_CSS % {
        "page_size": "A4 portrait",
        "margin": "14mm 14mm 16mm 14mm",
        "school_footer": _css_safe(school_name),
    }
    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><style>{css}
.card-box {{ border: 2px solid #0f4c5c; padding: 18px 20px; border-radius: 6px; }}
.kpi-strip {{ display: table; width: 100%; margin-top: 14px; border-collapse: separate; border-spacing: 8px 0; }}
.kpi {{ display: table-cell; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px; padding: 8px; text-align: center; width: 25%; }}
.kpi .val {{ font-size: 13pt; font-weight: 700; color: #0f4c5c; }}
.kpi .lbl {{ font-size: 7.5pt; color: #475569; text-transform: uppercase; }}
.scale {{ font-size: 7.4pt; color: #475569; background: #f8fafc; border: 1px solid #e2e8f0; padding: 6px 8px; margin-top: 14px; text-align: center; }}
</style></head>
<body>
    <div class="card-box">
        {_school_header_html(school_name, f"Progress Report Card — {exam_name}")}
        <table class="data" style="margin-bottom:14px;">
            <tr>
                <td style="width:20%;"><strong>Student Name</strong></td>
                <td style="width:35%;font-weight:700;">{html.escape(str(srow['name'] or ''))}</td>
                <td style="width:20%;"><strong>Class &amp; Section</strong></td>
                <td style="width:25%;">{html.escape(str(srow['class_name'] or ''))}-{html.escape(str(srow['section'] or ''))}</td>
            </tr>
            <tr>
                <td><strong>Roll Number</strong></td>
                <td>{srow['roll_no']}</td>
                <td><strong>Banglar Shiksha ID</strong></td>
                <td>{html.escape(str(srow['banglar_shiksha_id'] or 'N/A'))}</td>
            </tr>
            <tr>
                <td><strong>Class Teacher</strong></td>
                <td>{html.escape(str(srow['class_teacher_name'] or 'N/A'))}</td>
                <td><strong>Attendance</strong></td>
                <td>{html.escape(att_pct)}</td>
            </tr>
        </table>
        <table class="data">
            <thead>
                <tr>
                    <th style="text-align:left;">Subject</th>
                    <th>Full Marks</th>
                    <th>Marks Obtained</th>
                    <th>Percentage</th>
                    <th>WBBSE Grade</th>
                    <th>Remarks</th>
                </tr>
            </thead>
            <tbody>
                {''.join(tbody)}
                <tr style="background:#e2e8f0;font-weight:700;">
                    <td>GRAND TOTAL</td>
                    <td style="text-align:center;">{total_full:g}</td>
                    <td style="text-align:center;">{total_obt:g}</td>
                    <td style="text-align:center;">{overall_pct:.2f}%</td>
                    <td style="text-align:center;color:#0f4c5c;">{html.escape(overall_grade)}</td>
                    <td style="text-align:center;">{html.escape(overall_remark)}</td>
                </tr>
            </tbody>
        </table>
        <div class="kpi-strip">
            <div class="kpi"><div class="val">{total_obt:g} / {total_full:g}</div><div class="lbl">Total Score</div></div>
            <div class="kpi"><div class="val">{overall_pct:.2f}%</div><div class="lbl">Percentage</div></div>
            <div class="kpi"><div class="val">{html.escape(overall_grade)}</div><div class="lbl">Overall Grade</div></div>
            <div class="kpi"><div class="val">{html.escape(rank_str)}</div><div class="lbl">Class Rank</div></div>
        </div>
        <div class="scale">
            <strong>WBBSE Grading Scale:</strong> &nbsp;
            AA (90–100): Outstanding &nbsp;|&nbsp; A+ (80–89): Excellent &nbsp;|&nbsp; A (60–79): Very Good &nbsp;|&nbsp;
            B+ (45–59): Good &nbsp;|&nbsp; B (35–44): Satisfactory &nbsp;|&nbsp; C (25–34): Marginal &nbsp;|&nbsp; D (&lt;25): Disqualified
        </div>
        <div class="sig-row" style="margin-top:46px;">
            <div class="sig-box"><div class="sig-line">Class Teacher<div class="sig-sub">{html.escape(str(srow['class_teacher_name'] or ''))}</div></div></div>
            <div class="sig-box"><div class="sig-line">Guardian's Signature<div class="sig-sub">Phone: {html.escape(str(srow['guardian_phone'] or 'N/A'))}</div></div></div>
            <div class="sig-box"><div class="sig-line">Headmaster / TIC<div class="sig-sub">Signature &amp; Seal</div></div></div>
        </div>
    </div>
</body></html>"""

    ts = now_ist().strftime("%Y%m%d_%H%M%S")
    nonce = secrets.token_hex(3)
    fname = f"report_card_{sid}_{_safe_filename(srow['name'], 24)}_{_safe_filename(exam_name, 20)}_{ts}_{nonce}.pdf"
    res = _render_html_to_pdf(html_doc, fname)
    if res["status"] == "ok":
        res["student"] = srow["name"]
        res["overall_grade"] = overall_grade
        res["percentage"] = overall_pct
    return res

def export_substitution_slip_pdf(
    absent_teacher: str,
    leave_status: str,
    date: str,
    day_of_week: str,
    substitutions: List[Dict[str, Any]],
    school_name: str = "",
) -> dict:
    """Internal helper to export a ready-to-print Proxy / Substitution Slip PDF."""
    school_name = school_name or _get_school_profile()["name"]
    tbody = []
    for s in substitutions:
        tbody.append(
            f"<tr>"
            f"<td style='text-align:center;font-weight:700;'>P{html.escape(str(s.get('period_no') if s.get('period_no') is not None else ''))}</td>"
            f"<td style='text-align:center;'>{html.escape(str(s.get('class') or ''))} ({html.escape(str(s.get('room_no') or ''))})</td>"
            f"<td style='text-align:center;'>{html.escape(str(s.get('subject') or ''))}</td>"
            f"<td><strong>{html.escape(str(s.get('assigned_proxy') or ''))}</strong><br>"
            f"<span style='font-size:7.5pt;color:#475569;'>{html.escape(str(s.get('match_reason') or ''))}</span></td>"
            f"<td style='width:95px;height:38px;'>&nbsp;</td>"
            f"</tr>"
        )

    css = PDF_COMMON_CSS % {
        "page_size": "A4 portrait",
        "margin": "14mm 14mm 16mm 14mm",
        "school_footer": _css_safe(school_name),
    }
    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><style>{css}</style></head>
<body>
    {_school_header_html(school_name, "Daily Proxy / Substitution Slip")}
    <div class="meta-bar">
        <div class="meta-cell"><strong>Absent Teacher:</strong> {html.escape(str(absent_teacher or ''))} ({html.escape(str(leave_status or ''))})</div>
        <div class="meta-cell" style="text-align:right;"><strong>Date:</strong> {html.escape(str(date or ''))} ({html.escape(str(day_of_week or ''))})</div>
    </div>
    <table class="data">
        <thead>
            <tr>
                <th style="width:55px;">Period</th>
                <th style="width:110px;">Class (Room)</th>
                <th style="width:105px;">Subject</th>
                <th>Assigned Proxy Teacher &amp; Reason</th>
                <th style="width:95px;">Proxy Sign</th>
            </tr>
        </thead>
        <tbody>{''.join(tbody)}</tbody>
    </table>
    <div class="sig-row" style="margin-top:40px;">
        <div class="sig-box"><div class="sig-line">Substitution In-Charge</div></div>
        <div class="sig-box"></div>
        <div class="sig-box"><div class="sig-line">Headmaster / TIC<div class="sig-sub">{html.escape(str(school_name or ''))}</div></div></div>
    </div>
</body></html>"""

    ts = now_ist().strftime("%Y%m%d_%H%M%S")
    nonce = secrets.token_hex(3)
    fname = f"substitution_slip_{_safe_filename(date, 12)}_{_safe_filename(absent_teacher, 20)}_{ts}_{nonce}.pdf"
    return _render_html_to_pdf(html_doc, fname)

def list_students(class_name: str = "", section: str = "") -> dict:
    """Helper tool to look up student IDs, roll numbers, and Banglar Shiksha IDs."""
    with get_conn() as conn:
        if class_name:
            crow = _find_class_row(conn, class_name, section)
            if not crow:
                return {"status": "error", "error": f"Class '{class_name}-{section}' not found."}
            rows = conn.execute(
                """SELECT s.id, s.roll_no, s.name, c.class_name, c.section, s.banglar_shiksha_id, s.guardian_phone
                   FROM students s JOIN classes c ON s.class_id = c.id
                   WHERE s.class_id = ? AND s.is_active = 1 ORDER BY s.roll_no""",
                (crow["id"],),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT s.id, s.roll_no, s.name, c.class_name, c.section, s.banglar_shiksha_id, s.guardian_phone
                   FROM students s JOIN classes c ON s.class_id = c.id
                   WHERE s.is_active = 1 AND c.is_active = 1
                   ORDER BY c.id, s.roll_no"""
            ).fetchall()
    return {"status": "ok", "total_students": len(rows), "students": [dict(r) for r in rows]}

print("✅ Loaded all deterministic WB School Management tools (Modules A–I).")
