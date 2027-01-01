"""
WB School AI — Multi-School SQLite Schema, Thread-Safe Context Managers & Audit Logging
Every write holds store.db_op_lock() across open -> commit -> checkpoint -> Drive sync,
eliminating concurrent SQLite races and redundant double Drive uploads!
"""

import contextlib
import json
import logging
import os
import re
import sqlite3
from pathlib import Path
from typing import Any, Dict, Optional

from drive_store import get_active_store, safe_session_label
from tenant_registry import now_ist_str

_log = logging.getLogger("wb_school.db")
SCHEMA_VERSION = 4
_SENSITIVE_AUDIT_KEY_RE = re.compile(r"(password|secret|token|hash|enc|nonce)", re.IGNORECASE)


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name, "").strip()
    try:
        return float(raw) if raw else default
    except (TypeError, ValueError):
        return default


DEFAULT_SCHOOL_NAME = os.getenv("DEFAULT_SCHOOL_NAME", "WB School")
DEFAULT_SCHOOL_ADDRESS = os.getenv("DEFAULT_SCHOOL_ADDRESS", "West Bengal")
DEFAULT_DISE_CODE = os.getenv("DEFAULT_DISE_CODE", "")
MDM_RATE_PRIMARY = _env_float("MDM_RATE_PRIMARY", 6.19)
MDM_RATE_UPPER_PRIMARY = _env_float("MDM_RATE_UPPER_PRIMARY", 9.29)

DEFAULT_POSTS = [
    ("Admin", "Supreme System & School Administrator (non-teaching)", 1, 1, 0),
    ("HM", "Headmaster / Headmistress", 1, 0, 0),
    ("TIC", "Teacher-in-Charge", 1, 0, 0),
    ("Assistant Teacher", "Regular Assistant Teacher", 0, 0, 0),
    ("Para-Teacher", "Contractual / Para-Teacher", 0, 0, 0),
    ("Exam Secretary", "Examination & Invigilation Coordinator", 0, 0, 0),
    ("MDM In-Charge", "Mid-Day Meal / PM-POSHAN Coordinator", 0, 0, 0),
    ("Clerk", "Office & Records Clerk", 0, 0, 0),
    ("SI", "Sub-Inspector of Schools (Read-Only Oversight)", 0, 0, 1),
    ("DI", "District Inspector of Schools (Read-Only Oversight)", 0, 0, 1),
]

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS school_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    school_name TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    dise_code TEXT NOT NULL DEFAULT '',
    academic_session TEXT NOT NULL DEFAULT '',
    setup_completed INTEGER NOT NULL DEFAULT 0,
    global_session_epoch INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    is_head_role INTEGER NOT NULL DEFAULT 0,
    is_super_admin INTEGER NOT NULL DEFAULT 0,
    is_inspector INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS teachers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    short_code TEXT NOT NULL UNIQUE,
    designation TEXT NOT NULL,
    subjects TEXT NOT NULL DEFAULT '[]',
    max_periods_per_week INTEGER NOT NULL DEFAULT 28,
    photo_path TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    post_id INTEGER NOT NULL REFERENCES posts(id),
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_super_admin INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    session_version INTEGER NOT NULL DEFAULT 1,
    teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
    last_login_at TEXT DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    actor_user_id INTEGER,
    actor_name TEXT NOT NULL,
    actor_post TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT DEFAULT '',
    before_json TEXT DEFAULT '{}',
    after_json TEXT DEFAULT '{}',
    details_json TEXT DEFAULT '{}',
    ip_hint TEXT DEFAULT '',
    device_hint TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti TEXT PRIMARY KEY,
    revoked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_pending_actions (
    proposal_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    args_json TEXT NOT NULL,
    preview_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_name TEXT NOT NULL,
    section TEXT NOT NULL DEFAULT 'A',
    class_teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
    room_no TEXT DEFAULT '',
    next_class_label TEXT DEFAULT 'Passed Out',
    is_active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(class_name, section)
);

CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    roll_no INTEGER NOT NULL,
    name TEXT NOT NULL,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    banglar_shiksha_id TEXT DEFAULT '',
    guardian_phone TEXT DEFAULT '',
    student_uid TEXT UNIQUE,
    student_pw_hash TEXT DEFAULT '',
    student_pw_enc TEXT DEFAULT '',
    student_pw_nonce TEXT DEFAULT '',
    student_sv INTEGER NOT NULL DEFAULT 1,
    student_last_login_at TEXT DEFAULT '',
    promotion_decision TEXT NOT NULL DEFAULT 'Pending' CHECK (promotion_decision IN ('Pending', 'Promote', 'Retain', 'Passed Out')),
    is_active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(class_id, roll_no)
);

CREATE TABLE IF NOT EXISTS diary_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    entry_type TEXT NOT NULL DEFAULT 'Classwork',
    entry_date TEXT NOT NULL,
    book_name TEXT DEFAULT '',
    page_no TEXT DEFAULT '',
    topic TEXT DEFAULT '',
    subtopic TEXT DEFAULT '',
    body_text TEXT NOT NULL,
    attachment_name TEXT DEFAULT '',
    author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    author_post TEXT NOT NULL,
    created_at_ist TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS student_teacher_chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('student', 'teacher')),
    sender_name TEXT NOT NULL,
    message_text TEXT NOT NULL,
    created_at_ist TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mdm_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    filename TEXT NOT NULL UNIQUE,
    size_kb REAL NOT NULL DEFAULT 0.0,
    caption TEXT DEFAULT '',
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_by_name TEXT NOT NULL,
    created_at_ist TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS student_remarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    author_post TEXT NOT NULL,
    remark_text TEXT NOT NULL,
    is_override INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('P', 'A', 'L')),
    UNIQUE(date, student_id)
);

CREATE TABLE IF NOT EXISTS teacher_attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('P', 'CL', 'ML', 'Duty')),
    UNIQUE(date, teacher_id)
);

CREATE TABLE IF NOT EXISTS routines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    day_of_week TEXT NOT NULL CHECK (day_of_week IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat')),
    period_no INTEGER NOT NULL CHECK (period_no BETWEEN 1 AND 8),
    subject TEXT NOT NULL,
    teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    UNIQUE(class_id, day_of_week, period_no)
);

CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_name TEXT NOT NULL,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    exam_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    room_no TEXT NOT NULL DEFAULT '',
    UNIQUE(exam_name, class_id, subject)
);

CREATE TABLE IF NOT EXISTS invigilation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    room_no TEXT NOT NULL,
    teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
    UNIQUE(exam_id, room_no, teacher_id)
);

CREATE TABLE IF NOT EXISTS marks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    marks_obtained REAL NOT NULL,
    full_marks REAL NOT NULL DEFAULT 100,
    UNIQUE(exam_id, student_id)
);

CREATE TABLE IF NOT EXISTS mdm_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL UNIQUE,
    students_fed_primary INTEGER NOT NULL DEFAULT 0,
    students_fed_upper_primary INTEGER NOT NULL DEFAULT 0,
    rice_kg_used REAL NOT NULL DEFAULT 0.0,
    menu TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS syllabus_tracker (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject TEXT NOT NULL,
    chapter_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('Pending', 'In-Progress', 'Completed')),
    updated_date TEXT NOT NULL,
    UNIQUE(class_id, subject, chapter_name)
);

CREATE TABLE IF NOT EXISTS pdf_records (
    filename TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    class_id INTEGER,
    student_id INTEGER,
    created_by INTEGER,
    created_at TEXT NOT NULL,
    title TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS lectures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
    scope TEXT NOT NULL DEFAULT 'class' CHECK (scope IN ('class', 'all')),
    subject TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    youtube_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'live', 'upcoming')),
    author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    author_post TEXT NOT NULL,
    created_at_ist TEXT NOT NULL,
    updated_at_ist TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    CHECK ((scope = 'all' AND class_id IS NULL) OR (scope = 'class' AND class_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs(actor_user_id);
CREATE INDEX IF NOT EXISTS idx_routines_teacher_day ON routines(teacher_id, day_of_week, period_no);
CREATE INDEX IF NOT EXISTS idx_attendance_date_student ON attendance(date, student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_student_date ON attendance(student_id, date);
CREATE INDEX IF NOT EXISTS idx_teacher_attendance_teacher_date ON teacher_attendance(teacher_id, date);
CREATE INDEX IF NOT EXISTS idx_marks_student ON marks(student_id);
CREATE INDEX IF NOT EXISTS idx_classes_teacher ON classes(class_teacher_id);
CREATE INDEX IF NOT EXISTS idx_users_teacher ON users(teacher_id);
CREATE INDEX IF NOT EXISTS idx_users_post ON users(post_id);
CREATE INDEX IF NOT EXISTS idx_students_class_active ON students(class_id, is_active);
CREATE INDEX IF NOT EXISTS idx_students_promo ON students(promotion_decision);
CREATE INDEX IF NOT EXISTS idx_exams_class ON exams(class_id);
CREATE INDEX IF NOT EXISTS idx_invigilation_teacher ON invigilation(teacher_id);
CREATE INDEX IF NOT EXISTS idx_remarks_student ON student_remarks(student_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_diary_class_date ON diary_entries(class_id, entry_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_lectures_class_id ON lectures(class_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_lectures_scope_active ON lectures(scope, is_active, id DESC);
CREATE INDEX IF NOT EXISTS idx_chats_pair ON student_teacher_chats(student_id, teacher_id, id);
CREATE INDEX IF NOT EXISTS idx_chats_teacher_id ON student_teacher_chats(teacher_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_mdm_photos_date ON mdm_photos(date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pdf_records_class ON pdf_records(class_id);
CREATE INDEX IF NOT EXISTS idx_pdf_records_student ON pdf_records(student_id);
CREATE INDEX IF NOT EXISTS idx_ai_pending_user_status ON ai_pending_actions(user_id, status);
"""


def get_current_session() -> str:
    return get_active_store().get_current_session()


def ensure_db_ready(session_label: Optional[str] = None) -> Path:
    store = get_active_store()
    lbl = safe_session_label(session_label or store.get_current_session())
    with store.db_op_lock():
        db_path = store.ensure_local_db(lbl)
        is_new = (not db_path.exists()) or db_path.stat().st_size == 0
        if is_new:
            init_db(target_db_path=db_path, session_label=lbl, sync_to_drive=True)
        else:
            conn = sqlite3.connect(str(db_path), timeout=30.0)
            try:
                uv_row = conn.execute("PRAGMA user_version").fetchone()
                user_version = int(uv_row[0]) if uv_row else 0
            finally:
                conn.close()
            if user_version < SCHEMA_VERSION:
                init_db(target_db_path=db_path, session_label=lbl, sync_to_drive=True)
        return db_path


@contextlib.contextmanager
def get_conn(db_path: Optional[Path] = None, auto_sync: bool = True):
    """
    Thread-safe SQLite connection against the active school's ephemeral /tmp DB.
    Holds store.db_op_lock() for the entire lifecycle (open -> commit -> WAL flush -> Drive sync).
    """
    store = get_active_store()
    is_active_db = db_path is None
    with store.db_op_lock():
        target = Path(db_path) if db_path is not None else ensure_db_ready()
        conn = sqlite3.connect(str(target), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        if is_active_db and not auto_sync:
            conn.execute("PRAGMA query_only = ON;")
        changes_before = conn.total_changes
        had_write = False
        try:
            yield conn
            had_write = conn.total_changes > changes_before
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        if had_write and is_active_db and auto_sync:
            store.checkpoint_and_sync_db(target)


@contextlib.contextmanager
def get_readonly_conn(db_path: Path):
    uri = f"{Path(db_path).resolve().as_uri()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def init_db(target_db_path: Optional[Path] = None, session_label: Optional[str] = None, sync_to_drive: bool = False) -> None:
    store = get_active_store()
    lbl = safe_session_label(session_label or store.get_current_session())
    with store.db_op_lock():
        target = Path(target_db_path) if target_db_path is not None else store.ensure_local_db(lbl)
        target.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(target), timeout=30.0)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.executescript(SCHEMA_SQL)
            # Safe idempotent column migrations for existing school DBs (v2 -> v3/v4!)
            p_cols = {r[1] for r in conn.execute("PRAGMA table_info(posts)").fetchall()}
            if "is_inspector" not in p_cols:
                conn.execute("ALTER TABLE posts ADD COLUMN is_inspector INTEGER NOT NULL DEFAULT 0")
            s_cols = {r[1] for r in conn.execute("PRAGMA table_info(students)").fetchall()}
            for col_sql in (
                "ALTER TABLE students ADD COLUMN student_uid TEXT",
                "ALTER TABLE students ADD COLUMN student_pw_hash TEXT DEFAULT ''",
                "ALTER TABLE students ADD COLUMN student_pw_enc TEXT DEFAULT ''",
                "ALTER TABLE students ADD COLUMN student_pw_nonce TEXT DEFAULT ''",
                "ALTER TABLE students ADD COLUMN student_sv INTEGER NOT NULL DEFAULT 1",
                "ALTER TABLE students ADD COLUMN student_last_login_at TEXT DEFAULT ''",
            ):
                cname = col_sql.split("ADD COLUMN ")[1].split()[0]
                if cname not in s_cols:
                    conn.execute(col_sql)
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_students_uid ON students(student_uid) WHERE student_uid IS NOT NULL")
            dup_user = conn.execute(
                "SELECT 1 FROM users GROUP BY LOWER(username) HAVING COUNT(*) > 1 LIMIT 1"
            ).fetchone()
            if not dup_user:
                conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))")
            else:
                _log.warning("Skipping UNIQUE index on LOWER(username): case-colliding usernames exist.")
            for pname, pdesc, is_head, is_super, is_insp in DEFAULT_POSTS:
                conn.execute(
                    """INSERT OR IGNORE INTO posts (name, description, is_head_role, is_super_admin, is_inspector, is_default, is_active)
                       VALUES (?, ?, ?, ?, ?, 1, 1)""",
                    (pname, pdesc, is_head, is_super, is_insp),
                )
                if is_insp:
                    conn.execute("UPDATE posts SET is_inspector=1 WHERE name=?", (pname,))
            conn.execute(
                """INSERT OR IGNORE INTO school_settings
                   (id, academic_session, setup_completed, global_session_epoch, created_at)
                   VALUES (1, ?, 0, 1, ?)""",
                (lbl, now_ist_str()),
            )
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            conn.commit()
        finally:
            conn.close()
        if sync_to_drive and target_db_path is None:
            store.checkpoint_and_sync_db(target, label=lbl)
        elif sync_to_drive and target_db_path is not None:
            try:
                same_tmp = target.resolve() == store._tmp_db_path.resolve()
            except Exception:
                same_tmp = target == store._tmp_db_path
            if same_tmp:
                store.checkpoint_and_sync_db(target, label=lbl)


def _redact_audit_value(val: Any, depth: int = 0) -> Any:
    if depth > 6:
        return "[depth_limit]"
    if isinstance(val, dict):
        return {
            k: "[REDACTED]" if _SENSITIVE_AUDIT_KEY_RE.search(str(k)) else _redact_audit_value(v, depth + 1)
            for k, v in val.items()
        }
    if isinstance(val, (list, tuple)):
        return [_redact_audit_value(x, depth + 1) for x in val]
    return val


def _safe_audit_json(obj: Optional[Dict[str, Any]], max_len: int = 1800) -> str:
    s = json.dumps(_redact_audit_value(obj or {}), ensure_ascii=False, default=str)
    if len(s) <= max_len:
        return s
    return json.dumps({"truncated": True, "preview": s[:1500]}, ensure_ascii=False)


def _insert_audit_row(
    conn: sqlite3.Connection,
    actor: Optional[Dict[str, Any]],
    action: str,
    target: str = "",
    details: Optional[Dict[str, Any]] = None,
    before: Optional[Dict[str, Any]] = None,
    after: Optional[Dict[str, Any]] = None,
    ip_hint: str = "",
    device_hint: str = "",
) -> None:
    conn.execute(
        """INSERT INTO audit_logs
           (timestamp, actor_user_id, actor_name, actor_post, action, target, before_json, after_json, details_json, ip_hint, device_hint)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            now_ist_str(),
            actor.get("id") if actor else None,
            actor.get("full_name", "UNKNOWN") if actor else "UNKNOWN",
            actor.get("post_name", "SYSTEM") if actor else "SYSTEM",
            action,
            str(target)[:160],
            _safe_audit_json(before),
            _safe_audit_json(after),
            _safe_audit_json(details),
            str(ip_hint)[:64],
            str(device_hint)[:160],
        ),
    )


def log_audit(
    actor: Optional[Dict[str, Any]],
    action: str,
    target: str = "",
    details: Optional[Dict[str, Any]] = None,
    before: Optional[Dict[str, Any]] = None,
    after: Optional[Dict[str, Any]] = None,
    ip_hint: str = "",
    device_hint: str = "",
    db_path: Optional[Path] = None,
    auto_sync: bool = True,
    conn: Optional[sqlite3.Connection] = None,
) -> None:
    """
    Log an audit entry. Pass `conn=` to share an existing transaction so mutations + audit
    trigger only ONE Google Drive upload!
    """
    if conn is not None:
        _insert_audit_row(conn, actor, action, target, details, before, after, ip_hint, device_hint)
        return
    with get_conn(db_path=db_path, auto_sync=auto_sync) as c:
        _insert_audit_row(c, actor, action, target, details, before, after, ip_hint, device_hint)


def get_school_display_name() -> str:
    try:
        with get_conn() as conn:
            r = conn.execute("SELECT school_name FROM school_settings WHERE id=1").fetchone()
            return r[0] if r and r[0] else DEFAULT_SCHOOL_NAME
    except Exception:
        return DEFAULT_SCHOOL_NAME
