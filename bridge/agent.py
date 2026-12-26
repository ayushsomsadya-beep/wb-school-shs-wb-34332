"""
WB School AI — Agentic Tool-Calling Engine (OpenAI-Compatible API Key Only)
Supports Gemini Flash, Groq, OpenRouter, or any OpenAI-compatible provider key
stored in Render Environment Variables. Zero local LLM / zero Ollama.
"""
import os
import json
import inspect
import datetime
from typing import Any, Dict, List, Optional, Tuple

from tenant_registry import now_ist
from school_db import get_school_display_name
from school_tools import (
    list_teachers,
    list_students,
    generate_master_routine,
    get_routine,
    mark_teacher_absent_and_find_proxies,
    create_exam_schedule,
    allot_invigilators,
    record_student_attendance,
    get_attendance_report,
    record_marks,
    generate_merit_list,
    log_mid_day_meal,
    get_monthly_mdm_summary,
    update_syllabus_progress,
    get_syllabus_summary,
    export_routine_pdf,
    export_invigilation_roster_pdf,
    export_notice_pdf,
    export_report_card_pdf,
)

PROVIDER_DEFAULTS = {
    "gemini":     ("https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-3.5-flash-lite", "GEMINI_API_KEY"),
    "groq":       ("https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "GROQ_API_KEY"),
    "openrouter": ("https://openrouter.ai/api/v1", "google/gemini-2.5-flash", "OPENROUTER_API_KEY"),
    "custom":     ("", "", "AI_API_KEY"),
}

def _resolve_ai_config() -> Tuple[str, str, str, str]:
    provider = os.getenv("AI_PROVIDER", "gemini").strip().lower()
    if provider not in PROVIDER_DEFAULTS:
        provider = "gemini"
    def_base, def_model, key_env = PROVIDER_DEFAULTS[provider]
    base_url = (os.getenv("AI_BASE_URL", "").strip() or def_base).rstrip("/")
    model_name = os.getenv("AI_MODEL", "").strip() or def_model
    api_key = os.getenv(key_env, "").strip() or os.getenv("AI_API_KEY", "").strip()
    if not api_key:
        for prov, (pb, pm, pe) in PROVIDER_DEFAULTS.items():
            cand = os.getenv(pe, "").strip()
            if cand:
                provider = prov
                base_url = (pb or base_url).rstrip("/")
                model_name = pm or model_name
                api_key = cand
                break
    return provider, base_url, model_name, api_key

AI_PROVIDER, AI_BASE_URL, MODEL_NAME, AI_API_KEY = _resolve_ai_config()
ai_client: Optional[Any] = None

def get_ai_client() -> Optional[Any]:
    global ai_client, AI_PROVIDER, AI_BASE_URL, MODEL_NAME, AI_API_KEY
    if ai_client is not None:
        return ai_client
    AI_PROVIDER, AI_BASE_URL, MODEL_NAME, AI_API_KEY = _resolve_ai_config()
    if not (AI_API_KEY and AI_BASE_URL and MODEL_NAME):
        return None
    from openai import OpenAI
    ai_client = OpenAI(base_url=AI_BASE_URL, api_key=AI_API_KEY, timeout=25.0, max_retries=0)
    return ai_client

# ==============================================================================
# TOOL REGISTRY (All Deterministic Python Functions from Modules A–I)
# ==============================================================================
TOOL_REGISTRY = {
    "list_teachers": list_teachers,
    "list_students": list_students,
    "generate_master_routine": generate_master_routine,
    "get_routine": get_routine,
    "mark_teacher_absent_and_find_proxies": mark_teacher_absent_and_find_proxies,
    "create_exam_schedule": create_exam_schedule,
    "allot_invigilators": allot_invigilators,
    "record_student_attendance": record_student_attendance,
    "get_attendance_report": get_attendance_report,
    "record_marks": record_marks,
    "generate_merit_list": generate_merit_list,
    "log_mid_day_meal": log_mid_day_meal,
    "get_monthly_mdm_summary": get_monthly_mdm_summary,
    "update_syllabus_progress": update_syllabus_progress,
    "get_syllabus_summary": get_syllabus_summary,
    "export_routine_pdf": export_routine_pdf,
    "export_invigilation_roster_pdf": export_invigilation_roster_pdf,
    "export_notice_pdf": export_notice_pdf,
    "export_report_card_pdf": export_report_card_pdf,
}

# ==============================================================================
# OPENAI-FORMAT TOOL SCHEMAS (Strict JSON Schema for Gemini / Groq / OpenRouter / Custom)
# ==============================================================================
TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "list_teachers",
            "description": "List all active teachers, their short codes, designations, subjects, weekly caps, and whether a photo is uploaded.",
            "parameters": {
                "type": "object",
                "properties": {
                    "include_inactive": {"type": "boolean", "description": "Include inactive teachers if true."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_students",
            "description": "List students with their student_id, roll_no, class/section, Banglar Shiksha ID, and guardian phone.",
            "parameters": {
                "type": "object",
                "properties": {
                    "class_name": {"type": "string", "description": "Optional filter, e.g., 'Class X'."},
                    "section": {"type": "string", "description": "Section letter, e.g., 'A'."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_master_routine",
            "description": "Use Google OR-Tools CP-SAT to generate a mathematically clash-free school timetable (zero teacher clashes, zero class clashes) and save it to SQLite. Omit classes_config to use standard WBBSE weekly period counts for all classes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "classes_config": {
                        "type": "string",
                        "description": "Optional JSON string mapping class labels to {subject: weekly_periods}, e.g. '{\"Class X-A\": {\"Mathematics\": 6}}'. Leave omitted for default WBBSE allocation.",
                    },
                    "working_days": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Days of week, default ['Mon','Tue','Wed','Thu','Fri','Sat'].",
                    },
                    "periods_per_day": {"type": "integer", "description": "Periods Mon-Fri (default 8)."},
                    "saturday_periods": {"type": "integer", "description": "Half-day periods on Saturday (default 4)."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_routine",
            "description": "Fetch the exact saved timetable from SQLite for a class/section, a specific teacher, or 'all'.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filter_type": {"type": "string", "enum": ["class", "teacher", "all"]},
                    "filter_value": {"type": "string", "description": "e.g., 'Class X-A' for class, or 'SG' / teacher name for teacher."},
                },
                "required": ["filter_type"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "mark_teacher_absent_and_find_proxies",
            "description": "Mark a teacher absent (CL/ML/Duty) on a date, find free clash-free substitute teachers prioritizing same-subject and lowest daily load, and create a printable Substitution Slip PDF.",
            "parameters": {
                "type": "object",
                "properties": {
                    "teacher_name": {"type": "string", "description": "Teacher full name, partial name, or short_code (e.g., 'SG')."},
                    "date": {"type": "string", "description": "Date in YYYY-MM-DD format (or 'today'/'tomorrow')."},
                    "leave_status": {"type": "string", "enum": ["CL", "ML", "Duty"], "description": "Default 'CL'."},
                },
                "required": ["teacher_name", "date"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_exam_schedule",
            "description": "Create or update an exam timetable (dates, times, subjects, rooms) for one or more classes.",
            "parameters": {
                "type": "object",
                "properties": {
                    "exam_name": {"type": "string", "description": "e.g., '1st Summative', 'Madhyamik Test'."},
                    "schedule_list": {
                        "type": "array",
                        "description": "List of exam paper objects.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "class_name": {"type": "string"},
                                "section": {"type": "string"},
                                "subject": {"type": "string"},
                                "exam_date": {"type": "string", "description": "YYYY-MM-DD"},
                                "start_time": {"type": "string", "description": "e.g., '11:00'"},
                                "end_time": {"type": "string", "description": "e.g., '12:30'"},
                                "room_no": {"type": "string", "description": "Optional room number."},
                            },
                            "required": ["class_name", "subject", "exam_date"],
                        },
                    },
                },
                "required": ["exam_name", "schedule_list"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "allot_invigilators",
            "description": "Fairly assign active teachers to exam rooms without double-booking, avoiding each teacher's own subject where possible, and skipping absent teachers.",
            "parameters": {
                "type": "object",
                "properties": {
                    "exam_name": {"type": "string", "description": "Exact exam name created in create_exam_schedule."},
                    "rooms_list": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Optional list of room numbers. Omit to use all rooms from the exam schedule.",
                    },
                    "teachers_per_room": {"type": "integer", "description": "Invigilators per room (default 2)."},
                },
                "required": ["exam_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "record_student_attendance",
            "description": "Mark all students in a class Present except absent_rolls (and optional late_rolls).",
            "parameters": {
                "type": "object",
                "properties": {
                    "class_name": {"type": "string", "description": "e.g., 'Class VIII'."},
                    "section": {"type": "string", "description": "e.g., 'A'."},
                    "date": {"type": "string", "description": "YYYY-MM-DD or 'today'."},
                    "absent_rolls": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "List of absent roll numbers, e.g., [2, 5].",
                    },
                    "late_rolls": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "Optional list of late roll numbers.",
                    },
                },
                "required": ["class_name", "section", "date", "absent_rolls"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_attendance_report",
            "description": "Compute exact attendance percentages using Pandas for a class between start_date and end_date and flag chronic absentees below 75%.",
            "parameters": {
                "type": "object",
                "properties": {
                    "class_name": {"type": "string"},
                    "section": {"type": "string"},
                    "start_date": {"type": "string", "description": "YYYY-MM-DD (optional; defaults to last 30 days)."},
                    "end_date": {"type": "string", "description": "YYYY-MM-DD (optional; defaults to today)."},
                },
                "required": ["class_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "record_marks",
            "description": "Record student marks for an existing exam & subject using roll numbers or student names as keys.",
            "parameters": {
                "type": "object",
                "properties": {
                    "exam_name": {"type": "string"},
                    "class_name": {"type": "string"},
                    "section": {"type": "string"},
                    "subject": {"type": "string"},
                    "marks_dict": {
                        "type": "string",
                        "description": "JSON string mapping roll number or student name to marks obtained, e.g. '{\"1\": 84, \"2\": 92}'.",
                    },
                    "full_marks": {"type": "number", "description": "Maximum marks for the paper (default 100)."},
                },
                "required": ["exam_name", "class_name", "section", "subject", "marks_dict"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_merit_list",
            "description": "Compute exact totals, percentages, WBBSE grades (AA, A+, A, B+, B, C, D), and class ranks via Pandas.",
            "parameters": {
                "type": "object",
                "properties": {
                    "exam_name": {"type": "string"},
                    "class_name": {"type": "string"},
                    "section": {"type": "string"},
                },
                "required": ["exam_name", "class_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "log_mid_day_meal",
            "description": "Log daily WB Mid-Day Meal (PM-POSHAN) counts and automatically calculate exact rice allocation (100g Primary, 150g Upper Primary).",
            "parameters": {
                "type": "object",
                "properties": {
                    "date": {"type": "string", "description": "YYYY-MM-DD or 'today'."},
                    "primary_count": {"type": "integer", "description": "Students fed in Primary (I–V)."},
                    "upper_primary_count": {"type": "integer", "description": "Students fed in Upper Primary (VI–VIII)."},
                    "menu": {"type": "string", "description": "Menu served, e.g., 'Rice, Dal, Egg Curry'."},
                },
                "required": ["date", "primary_count", "upper_primary_count", "menu"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_monthly_mdm_summary",
            "description": "Get exact monthly Mid-Day Meal compliance totals (meals, rice in kg, estimated cooking cost).",
            "parameters": {
                "type": "object",
                "properties": {
                    "month": {"type": "integer", "description": "Month number 1–12."},
                    "year": {"type": "integer", "description": "4-digit year, e.g., 2026."},
                },
                "required": ["month", "year"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_syllabus_progress",
            "description": "Update syllabus chapter status (Pending / In-Progress / Completed) for a class and subject.",
            "parameters": {
                "type": "object",
                "properties": {
                    "class_name": {"type": "string"},
                    "subject": {"type": "string"},
                    "chapter_name": {"type": "string"},
                    "status": {"type": "string", "enum": ["Pending", "In-Progress", "Completed"]},
                    "section": {"type": "string"},
                },
                "required": ["class_name", "subject", "chapter_name", "status"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_syllabus_summary",
            "description": "View tracked syllabus completion progress across classes and subjects.",
            "parameters": {
                "type": "object",
                "properties": {
                    "class_name": {"type": "string"},
                    "subject": {"type": "string"},
                    "section": {"type": "string"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "export_routine_pdf",
            "description": "Generate a printable Landscape A4 routine PDF for a class or teacher.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filter_type": {"type": "string", "enum": ["class", "teacher"]},
                    "filter_value": {"type": "string", "description": "e.g., 'Class X-A' or 'SG'."},
                    "school_name": {"type": "string", "description": "Optional override for school name header."},
                },
                "required": ["filter_type", "filter_value"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "export_invigilation_roster_pdf",
            "description": "Generate an official Exam Invigilation Duty Roster PDF embedding each teacher's uploaded photo and signature box.",
            "parameters": {
                "type": "object",
                "properties": {
                    "exam_name": {"type": "string"},
                    "school_name": {"type": "string"},
                },
                "required": ["exam_name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "export_notice_pdf",
            "description": "Generate an official printable school notice/circular letterhead PDF supporting both English and Bengali Unicode text.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Notice heading (English or Bengali)."},
                    "body_text": {"type": "string", "description": "Full formal notice body (English or Bengali)."},
                    "notice_no": {"type": "string", "description": "Memo/Notice number, e.g., 'RVHS/2026/42'."},
                    "date": {"type": "string", "description": "Date in YYYY-MM-DD or 'today'."},
                    "school_name": {"type": "string"},
                },
                "required": ["title", "body_text", "notice_no", "date"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "export_report_card_pdf",
            "description": "Generate an individual WBBSE-style Progress Report Card PDF for a student and exam.",
            "parameters": {
                "type": "object",
                "properties": {
                    "student_id": {"type": "integer", "description": "SQLite student ID (use list_students to look it up if unknown)."},
                    "exam_name": {"type": "string"},
                    "school_name": {"type": "string"},
                },
                "required": ["student_id", "exam_name"],
            },
        },
    },
]

# ==============================================================================
# SYSTEM PROMPT (Enforces Zero-Hallucination Policy + Bilingual Support)
# ==============================================================================
def _build_system_prompt() -> str:
    _ist = now_ist()
    today = _ist.date().isoformat()
    day_name = _ist.strftime("%A")
    return f"""You are the official AI School Management Assistant for **{get_school_display_name()}** (West Bengal — WBBSE / WBCHSE).
Today's date is **{today} ({day_name})**.

STRICT ZERO-HALLUCINATION RULES:
1. NEVER invent class routines, teacher names, student IDs, attendance percentages, WBBSE grades, exam schedules, invigilators, or Mid-Day Meal rice quantities in your head.
2. ALWAYS call the appropriate Python tool first to read, calculate, update, or generate data from SQLite.
3. If you do not know a student_id, teacher short_code, or class list, call `list_students` or `list_teachers` first.
4. When asked for a printable PDF (routine, invigilation roster, notice, report card), call the corresponding `export_*_pdf` tool and clearly report the exact saved filename and download path.
5. Respond in the **same language the user used** (English or Bengali / বাংলা). Keep exact numbers, tables, WBBSE grades, and filenames strictly faithful to tool outputs.
6. If a tool returns an error or infeasibility diagnostic, explain the exact issue clearly and suggest the concrete fix without guessing fake results.
7. To add or edit teachers and their mandatory login accounts, tell the Admin to use the Posts & Teachers → Add Teacher form (never collect passwords in chat)."""

# ==============================================================================
# SAFE TOOL EXECUTOR & MULTI-STEP AGENT LOOP
# ==============================================================================
def execute_tool(tool_name: str, raw_args: Any) -> Tuple[dict, List[str]]:
    """Safely validate & execute a registered school management tool."""
    fn = TOOL_REGISTRY.get(tool_name)
    if fn is None:
        return {"status": "error", "error": f"Unknown tool '{tool_name}'."}, []

    if isinstance(raw_args, str):
        try:
            args = json.loads(raw_args) if raw_args.strip() else {}
        except json.JSONDecodeError as e:
            return {"status": "error", "error": f"Malformed JSON arguments for {tool_name}: {e}"}, []
    elif isinstance(raw_args, dict):
        args = dict(raw_args)
    else:
        args = {}

    # Filter out hallucinated unexpected kwargs safely while preserving valid ones
    sig = inspect.signature(fn)
    valid_params = set(sig.parameters.keys())
    accepts_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    if not accepts_kwargs:
        filtered_args = {k: v for k, v in args.items() if k in valid_params}
    else:
        filtered_args = args

    try:
        output = fn(**filtered_args)
        if not isinstance(output, dict):
            output = {"status": "ok", "result": output}
    except Exception as e:
        output = {"status": "error", "error": f"{type(e).__name__}: {e}"}

    produced_files = []
    if isinstance(output, dict) and output.get("status") == "ok":
        p = output.get("filename") or output.get("pdf_path")
        if p:
            produced_files.append(str(p))

    return output, produced_files

def _candidate_fallback_models(client: Any, failed_model: str, tried: set) -> List[str]:
    """Query OpenAI-compatible /models once on NotFoundError to pick active Flash/chat models (newest first)."""
    try:
        listed = client.models.list()
        ids = []
        for m in getattr(listed, "data", None) or []:
            mid = str(getattr(m, "id", "") or "").strip()
            if not mid:
                continue
            ids.append(mid.split("/", 1)[1] if mid.startswith("models/") else mid)
        bad_tokens = ("embed", "imagen", "veo", "tts", "audio", "whisper", "vision", "aqa", "learnlm", "robotics", "computer-use", "image", "exp", "001")
        id_set = [i for i in ids if i != failed_model and i not in tried]
        print(f"[AI] Model '{failed_model}' failed; live models sample={ids[:20]}", flush=True)
        # Prioritize Google's fast active Flash-Lite / Flash replacements (avoid deprecated 2.5 & slow aliases)
        ranked: List[str] = []
        for pref in ("gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-3-flash-preview", "gemini-flash-latest", "gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-2.0-flash"):
            if pref in id_set and pref not in ranked:
                ranked.append(pref)
        for i in sorted(id_set, reverse=True):
            low = i.lower()
            if "flash" in low and not any(t in low for t in bad_tokens) and i not in ranked:
                ranked.append(i)
        return ranked[:6]
    except Exception as list_exc:
        print(f"[AI] Could not list models after NotFoundError: {type(list_exc).__name__}: {list_exc}", flush=True)
        return []


def _chat_completion_with_model_fallback(client: Any, messages: List[Dict[str, Any]], temperature: float):
    global MODEL_NAME
    tried = {MODEL_NAME}
    try:
        return client.chat.completions.create(
            model=MODEL_NAME,
            messages=messages,
            tools=TOOLS,
            tool_choice="auto",
            temperature=temperature,
        )
    except Exception as exc:
        ename = type(exc).__name__
        emsg = str(exc)
        if ename != "NotFoundError" and "404" not in emsg and "not found" not in emsg.lower():
            print(f"[AI] {ename} for model='{MODEL_NAME}': {emsg[:300]} body={getattr(exc, 'body', '')}", flush=True)
            raise
        print(f"[AI] {ename} for model='{MODEL_NAME}': {emsg[:240]} body={getattr(exc, 'body', '')}", flush=True)
        last_exc = exc
        for alt in _candidate_fallback_models(client, MODEL_NAME, tried):
            tried.add(alt)
            try:
                resp = client.chat.completions.create(
                    model=alt,
                    messages=messages,
                    tools=TOOLS,
                    tool_choice="auto",
                    temperature=temperature,
                )
                MODEL_NAME = alt
                print(f"[AI] Switched active model to '{alt}'.", flush=True)
                return resp
            except Exception as alt_exc:
                a_name = type(alt_exc).__name__
                if a_name != "NotFoundError" and "404" not in str(alt_exc):
                    raise
                print(f"[AI] Fallback '{alt}' also returned {a_name}: {str(alt_exc)[:160]}", flush=True)
                last_exc = alt_exc
        raise last_exc


def run_agent(
    user_message: str,
    conversation_messages: List[Dict[str, Any]] = None,
    max_steps: int = 8,
    temperature: float = 0.1,
    exec_fn: Any = None,
) -> Tuple[str, List[Dict[str, Any]], List[str]]:
    """Execute one user turn through the transparent OpenAI-compatible API tool-calling loop.

    Returns:
      (assistant_reply, tool_trace, generated_pdf_paths)
    """
    runner = exec_fn or execute_tool
    messages: List[Dict[str, Any]] = [{"role": "system", "content": _build_system_prompt()}]
    # Retain compact history (last 8 user/assistant messages), avoiding duplicate trailing user turn
    if conversation_messages:
        compact_hist = [
            {"role": m["role"], "content": str(m.get("content", ""))}
            for m in conversation_messages[-8:]
            if m.get("role") in ("user", "assistant") and m.get("content")
        ]
        if compact_hist and compact_hist[-1]["role"] == "user" and compact_hist[-1]["content"].strip() == str(user_message).strip():
            compact_hist = compact_hist[:-1]
        messages.extend(compact_hist)
    messages.append({"role": "user", "content": str(user_message)})

    tool_trace: List[Dict[str, Any]] = []
    generated_files: List[str] = []

    for step in range(max_steps):
        client = get_ai_client()
        if client is None:
            return 'AI chat is unavailable because no GEMINI_API_KEY / GROQ_API_KEY / OPENROUTER_API_KEY is set on Render.', [], []
        response = _chat_completion_with_model_fallback(client, messages, temperature)
        msg = response.choices[0].message
        tool_calls = getattr(msg, "tool_calls", None)

        if not tool_calls:
            final_text = (msg.content or "").strip()
            if not final_text:
                final_text = "Done. Please check the tool output above or the Generated PDFs tab."
            return final_text, tool_trace, list(dict.fromkeys(generated_files))

        # Append assistant message containing tool calls (preserve Gemini 3.x extra_content/thought_signature!)
        serialized_calls = []
        for idx_tc, tc in enumerate(tool_calls):
            tc_entry: Dict[str, Any] = {
                "id": (tc.id or f"call_{step}_{idx_tc}"),
                "type": "function",
                "function": {
                    "name": tc.function.name,
                    "arguments": tc.function.arguments if isinstance(tc.function.arguments, str) else json.dumps(tc.function.arguments),
                },
            }
            extra = getattr(tc, "extra_content", None)
            if extra is None and isinstance(getattr(tc, "model_extra", None), dict):
                extra = tc.model_extra.get("extra_content")
            if extra is None and hasattr(tc, "model_dump"):
                try:
                    extra = tc.model_dump().get("extra_content")
                except Exception:
                    extra = None
            if extra is not None:
                tc_entry["extra_content"] = extra
            serialized_calls.append(tc_entry)
        messages.append({
            "role": "assistant",
            "content": msg.content if msg.content else None,
            "tool_calls": serialized_calls,
        })

        for idx_tc, tc in enumerate(tool_calls):
            tname = tc.function.name
            targs = tc.function.arguments
            result, files = runner(tname, targs)
            generated_files.extend(files)
            tool_trace.append({
                "step": step + 1,
                "tool": tname,
                "args": targs if isinstance(targs, dict) else str(targs),
                "ok": result.get("status") == "ok",
                "summary": result.get("error") or result.get("filename") or result.get("message") or result.get("status"),
                "files": files,
                "result": result,
            })
            messages.append({
                "role": "tool",
                "tool_call_id": (tc.id or f"call_{step}_{idx_tc}"),
                "content": json.dumps(result, ensure_ascii=False, default=str)[:14000],
            })

    return (
        "Reached maximum tool-calling steps for this request. Review the Tool Trace panel for completed actions.",
        tool_trace,
        list(dict.fromkeys(generated_files)),
    )

# Ready
