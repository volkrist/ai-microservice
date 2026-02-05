import json
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.repo import get_analysis_by_job_id, save_analysis as repo_save_analysis


def _row_to_dict(row) -> dict:
    red_flags = []
    if getattr(row, "red_flags", None):
        try:
            red_flags = (
                json.loads(row.red_flags)
                if isinstance(row.red_flags, str)
                else list(row.red_flags)
            )
        except (TypeError, ValueError):
            pass
    return {
        "score": row.score,
        "reason": row.reason,
        "red_flags": red_flags,
    }


class JobAnalysisRepo:
    async def get_by_vacancy_id(
        self, session: AsyncSession, vacancy_id: int
    ) -> dict | None:
        row = await get_analysis_by_job_id(session, vacancy_id)
        if not row:
            return None
        return _row_to_dict(row)

    async def save(self, session: AsyncSession, vacancy_id: int, result: dict) -> dict:
        red_flags_json = json.dumps(result.get("red_flags", []), ensure_ascii=False)
        await repo_save_analysis(
            session,
            job_id=vacancy_id,
            score=result["score"],
            reason=result["reason"],
            red_flags=red_flags_json,
        )
        return {
            "score": result["score"],
            "reason": result["reason"],
            "red_flags": result.get("red_flags", []),
        }


job_analysis_repo = JobAnalysisRepo()
