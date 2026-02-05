from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Vacancy
from app.db.repo import get_vacancy_by_id


class VacanciesRepo:
    async def get(self, session: AsyncSession, vacancy_id: int) -> Vacancy | None:
        return await get_vacancy_by_id(session, vacancy_id)


vacancies_repo = VacanciesRepo()
