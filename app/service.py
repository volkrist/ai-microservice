"""Обработка текста вакансии (rule-based; LLM добавим позже)."""


def job_parse(text: str) -> dict:
    """Разбор текста вакансии: title, company, red_flags и т.д."""
    if not text or not text.strip():
        return {
            "title": "",
            "company": "",
            "red_flags": [],
            "skills": [],
            "level": None,
        }
    # Минимальный rule-based разбор
    lines = [l.strip() for l in text.split("\n") if l.strip()]
    title = lines[0][:300] if lines else ""
    company = "Unknown"
    for line in lines[1:10]:
        lower = line.lower()
        if "компания" in lower or "company" in lower or "работодатель" in lower:
            parts = line.split(":", 1) or line.split("-", 1)
            if len(parts) > 1:
                company = parts[1].strip()[:300]
            break
    # Простые red_flags по ключевым словам
    red_flags = []
    t = text.lower()
    if "заработок без вложений" in t or "млн руб" in t:
        red_flags.append(
            {
                "code": "suspicious",
                "title": "Подозрительные обещания",
                "severity": "medium",
            }
        )
    return {
        "title": title,
        "company": company,
        "red_flags": red_flags,
        "skills": [],
        "level": None,
    }


def predict(request) -> object:
    """Обработка запроса (legacy)."""
    from app.schemas import PredictRequest, PredictResponse

    result = f"Processed: {request.text}"
    return PredictResponse(result=result)
