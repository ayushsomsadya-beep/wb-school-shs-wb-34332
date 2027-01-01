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
    if not tenant_registry.is_configured or (not tenant_registry.local_dev_mode and not oauth_app_configured()):
        print(
            "ERROR: Set TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, TENANT_MASTER_KEY, GOOGLE_CLIENT_ID, and GOOGLE_CLIENT_SECRET "
            "(or LOCAL_DEV_STORAGE_DIR for local dev)."
        )
        sys.exit(1)

    sc = normalize_school_code(input("Enter School Code (e.g., BHS-01): "))
    pub = tenant_registry.get_school_public(sc)
    if not pub:
        print(f"ERROR: School '{sc}' not found in registry.")
        sys.exit(1)
    if not pub["is_active"]:
        print(f"ERROR: School '{sc}' is disabled in registry.")
        sys.exit(1)

    with bind_school_code(sc):
        ensure_db_ready()
        with get_conn() as conn:
            admins = conn.execute(
                """SELECT u.id, u.username, u.full_name
                   FROM users u
                   JOIN posts p ON u.post_id = p.id
                   WHERE (u.is_super_admin = 1 OR p.is_super_admin = 1)
                     AND u.is_active = 1
                   ORDER BY u.id"""
            ).fetchall()
        if not admins:
            print(f"No active Admin account found for school '{sc}'.")
            sys.exit(1)

        print(f"Active Admin accounts for {sc} ({pub['school_name'] or 'school'}):")
        for a in admins:
            print(f"  ID {a['id']}: {a['full_name']} (username: {a['username']})")

        target_user = input("Enter Admin username to reset (default first): ").strip() or admins[0]["username"]
        new_pw = getpass.getpass("Enter NEW password (8-72 UTF-8 bytes): ")
        if len(new_pw) < 8:
            print("ERROR: Password must be at least 8 characters.")
            sys.exit(1)
        if len(new_pw.encode("utf-8")) > 72:
            print("ERROR: Password must be at most 72 UTF-8 bytes.")
            sys.exit(1)

        pw_hash = bcrypt.hashpw(new_pw.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")
        with get_conn() as conn:
            row = conn.execute(
                """SELECT u.id, u.username, u.full_name
                   FROM users u
                   JOIN posts p ON u.post_id = p.id
                   WHERE LOWER(u.username) = LOWER(?)
                     AND (u.is_super_admin = 1 OR p.is_super_admin = 1)
                     AND u.is_active = 1""",
                (target_user,),
            ).fetchone()
            if not row:
                print(f"ERROR: Active Admin '{target_user}' not found.")
                sys.exit(1)
            conn.execute(
                "UPDATE users SET password_hash=?, session_version=session_version+1 WHERE id=? AND is_active=1",
                (pw_hash, row["id"]),
            )
            log_audit(
                {"id": row["id"], "full_name": row["full_name"], "post_name": "Admin"},
                "EMERGENCY_ADMIN_RECOVERY",
                row["username"],
                after={"source": "recovery.py"},
                conn=conn,
            )
        dest = "local dev storage" if tenant_registry.local_dev_mode else "Google Drive"
        print(f"Done! Admin '{row['username']}' for school '{sc}' updated and synced to {dest}.")


if __name__ == "__main__":
    main()
