"""Запуск API на http://127.0.0.1:8001 (Swagger: .../docs)."""

import uvicorn

if __name__ == "__main__":
    uvicorn.run(
        "app.main:app",
        host="127.0.0.1",
        port=8001,
        reload=True,
    )
