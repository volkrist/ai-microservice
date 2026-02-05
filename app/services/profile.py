from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List

from sqlalchemy.ext.asyncio import AsyncSession


DEFAULT_PROFILE_PATH = Path("profile.json")


@dataclass(frozen=True)
class Profile:
    version: str
    level: str
    focus: List[str]
    preferences: Dict[str, Any]
    weights: Dict[str, int]


def load_profile() -> Profile:
    """
    Загружает файл profile.json с весами/предпочтениями для персонального скоринга.
    Это отдельный источник от /v1/profile в БД.
    """
    path_str = os.getenv("PROFILE_PATH")
    path = Path(path_str) if path_str else DEFAULT_PROFILE_PATH
    data = json.loads(path.read_text(encoding="utf-8"))

    # one-shot debug log to убедиться, что профиль действительно читается
    print("PROFILE LOADED:", path, flush=True)

    return Profile(
        version=str(data.get("version", "v1")),
        level=str(data.get("level", "junior")),
        focus=list(data.get("focus", [])),
        preferences=dict(data.get("preferences", {})),
        weights={k: int(v) for k, v in dict(data.get("weights", {})).items()},
    )


async def get_profile(session: AsyncSession | None = None) -> Profile:
    """
    Унифицированный доступ к профилю для AI/анализов.

    Сейчас профиль хранится в profile.json, поэтому session не используется,
    но сигнатура позволяет в будущем перейти на хранение в БД.
    """
    _ = session
    return load_profile()
