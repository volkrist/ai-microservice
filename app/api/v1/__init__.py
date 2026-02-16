from fastapi import APIRouter

from app.api.v1.routes_search import router as search_router
from app.api.routes_alerts import router as alerts_router
from app.api.routes_analyze import router as analyze_router
from app.api.routes_track import router as track_router
from app.api.routes_profile import router as profile_router
from app.api.routes_vacancies import router as vacancies_router
from app.api.routes_analytics import router as analytics_router

router = APIRouter(prefix="/v1")
router.include_router(search_router)
router.include_router(alerts_router, tags=["alerts"])
router.include_router(analyze_router, tags=["analyze"])
router.include_router(track_router, tags=["track"])
router.include_router(profile_router, tags=["profile"])
router.include_router(vacancies_router, tags=["vacancies"])
router.include_router(analytics_router)
