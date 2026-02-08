"""
One-off: add analysis_snapshot and impact columns to tracked_vacancy_versions (SQLite, no Alembic).
Run from project root: python migrate_add_impact_cols.py
"""
import sqlite3
import os

db_path = os.getenv("DATABASE_PATH", "app.db")
url = os.getenv("DATABASE_URL", "")
if url and "sqlite" in url:
    path = url.replace("sqlite+aiosqlite:///", "").strip()
    if path and not path.startswith("//"):
        db_path = path


def main():
    con = sqlite3.connect(db_path)
    cur = con.cursor()

    cur.execute("PRAGMA table_info(tracked_vacancy_versions)")
    columns = [row[1] for row in cur.fetchall()]

    if "analysis_snapshot" not in columns:
        cur.execute("ALTER TABLE tracked_vacancy_versions ADD COLUMN analysis_snapshot TEXT")
        con.commit()
        print("Added column analysis_snapshot (TEXT).")
    else:
        print("Column analysis_snapshot already exists.")

    if "impact" not in columns:
        cur.execute("ALTER TABLE tracked_vacancy_versions ADD COLUMN impact TEXT")
        con.commit()
        print("Added column impact (TEXT).")
    else:
        print("Column impact already exists.")

    cur.execute("PRAGMA table_info(tracked_vacancy_versions)")
    for row in cur.fetchall():
        print(row)
    con.close()


if __name__ == "__main__":
    main()
