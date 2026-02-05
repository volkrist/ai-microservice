import sqlite3

con = sqlite3.connect("app.db")
cur = con.cursor()

rows = cur.execute(
    """
SELECT id, source, title, is_active, fetched_at, substr(text,1,60)
FROM vacancy
ORDER BY id DESC
LIMIT 5
"""
).fetchall()

print(rows)
