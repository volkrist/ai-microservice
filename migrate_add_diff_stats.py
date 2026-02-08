"""
One-off: add diff_stats column to tracked_vacancy_versions (SQLite, no Alembic).
Run from project root: python migrate_add_diff_stats.py
"""
import sqlite3
import os

db_path = os.getenv("DATABASE_PATH", "app.db")
# strip sqlite+aiosqlite:/// prefix if DATABASE_URL is set
url = os.getenv("DATABASE_URL", "")
if url and "sqlite" in url:
    path = url.replace("sqlite+aiosqlite:///", "").strip()
    if path and not path.startswith("//"):
        db_path = path

def main():
    con = sqlite3.connect(db_path)
    cur = con.cursor()

    # Check current columns
    cur.execute("PRAGMA table_info(tracked_vacancy_versions)")
    columns = [row[1] for row in cur.fetchall()]

    if "diff_stats" in columns:
        print("Column diff_stats already exists.")
    else:
        cur.execute("ALTER TABLE tracked_vacancy_versions ADD COLUMN diff_stats TEXT")
        con.commit()
        print("Added column diff_stats (TEXT).")

    cur.execute("PRAGMA table_info(tracked_vacancy_versions)")
    for row in cur.fetchall():
        print(row)
    con.close()

if __name__ == "__main__":
    main()
