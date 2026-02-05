import json
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from app.db.base import get_db
from app.db.repo import get_or_create_profile, update_profile

router = APIRouter()


class ProfileIn(BaseModel):
    skills: list[str] = []
    level: str = "junior"
    work_format: str = "any"
    keywords_default: list[str] = []
    focus_roles: list[str] = []


@router.get("/profile")
async def get_profile(db: AsyncSession = Depends(get_db)):
    p = await get_or_create_profile(db)
    return {
        "skills": json.loads(p.skills or "[]"),
        "level": p.level or "junior",
        "work_format": p.work_format or "any",
        "keywords_default": json.loads(p.keywords_default or "[]"),
        "focus_roles": json.loads(getattr(p, "focus_roles", "[]") or "[]"),
    }


@router.put("/profile")
async def put_profile(body: ProfileIn, db: AsyncSession = Depends(get_db)):
    p = await update_profile(
        db,
        body.skills,
        body.level,
        body.work_format,
        body.keywords_default,
        body.focus_roles,
    )
    return {"ok": True}
