import time

from fastapi import Body, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse

from app.api.v1 import router as v1_router
from app.db.base import init_db

app = FastAPI(title="ai-microservice", version="0.1.0")


@app.middleware("http")
async def log_requests(request: Request, call_next):
    t0 = time.time()
    print(f"REQ {request.method} {request.url.path}", flush=True)
    try:
        resp = await call_next(request)
        return resp
    finally:
        dt = time.time() - t0
        print(f"DONE {request.method} {request.url.path} {dt:.2f}s", flush=True)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:8000", "http://localhost:8000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# API
app.include_router(v1_router)


# На 8001 корень ведёт в Swagger; UI — на http://127.0.0.1:8000 (run_ui.py)
@app.get("/")
def root():
    return RedirectResponse(url="/docs")


# Debug helpers
@app.get("/ping")
def ping():
    return {"ok": True}


@app.post("/echo")
async def echo(payload: dict = Body(...)):
    return payload


# Health
@app.get("/health")
def health():
    return {"status": "ok"}


@app.on_event("startup")
async def on_startup():
    await init_db()
