"""
Emergency Admin Password Recovery Script (Multi-School SaaS, Q13)
Run this on your own computer (or Render Shell) using TURSO_DATABASE_URL,
TURSO_AUTH_TOKEN, TENANT_MASTER_KEY, GOOGLE_CLIENT_ID, and GOOGLE_CLIENT_SECRET.
Never exposed over HTTP and never prints secrets/tokens!
"""
import getpass
import os
import sys

import bcrypt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from drive_store import bind_school_code, oauth_app_configured
from school_db import ensure_db_ready, get_conn, log_audit
from tenant_registry import normalize_school_code, tenant_registry


def main() -> None:
    if not tenant_registry.is_configured or not oauth_app_configured():
        print("ERROR: Set TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, TENANT_MASTER_KEY, GOOGLE_CLIENT_ID, and GOOGLE_CLIENT_SECRET.")
        sys.exit(1)

    sc = normalize_school_code(input("Enter School Code (e.g., BHS-01): "))
    pub = tenant_registry.get_school_public(sc)
    if not pub:
        print(f"ERROR: School '{sc}' not found in Turso registry.")
        sys.exit(1)

    with bind_school_code(sc):
        ensure_db_ready()
        with get_conn() as conn:
            admins = conn.execute(
                "SELECT id, username, full_name FROM users WHERE is_super_admin = 1 AND is_active = 1 ORDER BY id"
            ).fetchall()
        if not admins:
            print(f"No active Admin account found for school '{sc}'.")
            sys.exit(1)

        print(f"Active Admin accounts for {sc} ({pub['school_name'] or 'school'}):")
        for a in admins:
            print(f"  ID {a['id']}: {a['full_name']} (username: {a['username']})")

        target_user = input("Enter Admin username to reset (default first): ").strip() or admins[0]["username"]
        new_pw = getpass.getpass("Enter NEW password (min 8 chars): ")
        if len(new_pw) < 8:
            print("ERROR: Password must be at least 8 characters.")
            sys.exit(1)

        pw_hash = bcrypt.hashpw(new_pw.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")
        with get_conn() as conn:
            row = conn.execute(
                "SELECT id, username, full_name FROM users WHERE LOWER(username)=LOWER(?) AND is_super_admin=1",
                (target_user,),
            ).fetchone()
            if not row:
                print(f"ERROR: Admin '{target_user}' not found.")
                sys.exit(1)
            conn.execute(
                "UPDATE users SET password_hash=?, session_version=session_version+1, is_active=1 WHERE id=?",
                (pw_hash, row["id"]),
            )
            log_audit(
                {"id": row["id"], "full_name": row["full_name"], "post_name": "Admin"},
                "EMERGENCY_ADMIN_RECOVERY",
                row["username"],
                after={"source": "recovery.py"},
                conn=conn,
            )
        print(f"Done! Admin '{row['username']}' for school '{sc}' updated and synced straight to Google Drive.")


if __name__ == "__main__":
    main()
