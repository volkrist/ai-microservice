import os
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./app.db")
FETCH_INTERVAL_HOURS = int(os.getenv("FETCH_INTERVAL_HOURS", "12"))
