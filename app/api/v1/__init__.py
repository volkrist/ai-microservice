from fastapi import APIRouter

from app.api.v1.routes_search import router as search_router
from app.api.routes_track import router as track_router
from app.api.routes_alerts import router as alerts_router
from app.api.routes_analyze import router as analyze_router
from app.api.routes_analytics import router as analytics_router
from app.api.routes_profile import router as profile_router
from app.api.routes_vacancies import router as vacancies_router

router = APIRouter(prefix="/v1")

router.include_router(search_router)  # prefix /search в routes_search → /v1/search/...
router.include_router(track_router, tags=["track"])  # пути /track/* → /v1/track/bulk, /v1/track/updates, ...
router.include_router(alerts_router, tags=["alerts"])  # → /v1/alerts
router.include_router(analyze_router, tags=["analyze"])
router.include_router(analytics_router)  # prefix /analytics в файле → /v1/analytics/summary
router.include_router(profile_router, tags=["profile"])
router.include_router(vacancies_router, tags=["vacancies"])
