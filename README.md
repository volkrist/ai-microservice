# AI Microservice

Микросервис на FastAPI: поиск и анализ вакансий, трекинг обновлений, профиль.

## Структура

```
ai-microservice/
  app/
    main.py
    api/           # v1: search, analyze, track, profile
    core/          # config, scheduler, scoring, redflags
    db/            # base, models, repo
    sources/       # base, linkedin, indeed (заглушки)
    services/      # job_parser, search_service, track_service
  requirements.txt
  README.md
```

## Установка

```bash
pip install -r requirements.txt
```

## Запуск

```bash
uvicorn app.main:app --reload
```

- **UI:** http://127.0.0.1:8000 — вкладки Search / Analyze / Track  
- **API:** http://127.0.0.1:8000  
- **Документация:** http://127.0.0.1:8000/docs  

## API v1

| Режим   | Метод | Эндпоинт | Описание |
|--------|-------|----------|----------|
| Search | POST  | `/v1/search/query` | body: `{ "keywords": ["fastapi","junior"], "freshness_days": 3 }` → вакансии + score + reasons |
| Analyze| POST  | `/v1/analyze/text` | body: `{ "text": "... vacancy ..." }` → structured parse + red flags (postprocess: see ниже) |
| Track  | GET   | `/v1/track/updates?since=...` | события new/changed по отслеживаемым вакансиям |
| Profile| GET   | `/v1/profile` | профиль (skills, level, work_format, keywords_default) |
| Profile| PUT   | `/v1/profile` | обновить профиль |

## Analyze postprocess (инварианты)

- **suspicious_short_text**: этот флаг автоматически удаляется на backend, если длина исходного текста вакансии `len(text.strip()) >= 150`.
- **Score после постпроцессинга**: итоговый `score` всегда считается **после** применения бизнес-постпроцессинга (фильтрация флагов по длине, caps, штрафы).
- **Кэш**: cache-hit и fresh-результаты проходят через одну и ту же функцию `postprocess_analysis`, поэтому кэш **не меняет** бизнес-логику, а только источник данных.

## База данных (SQLite)

Таблицы: `vacancy`, `vacancy_event`, `profile`, `user_state`. Файл по умолчанию: `./data.db`. Конфигурация в `.env` (опционально): `DATABASE_URL`, `TRACK_INTERVAL_HOURS` и др.

## Планировщик

Job каждые 12 часов: проверка обновлений по отслеживаемым вакансиям (track). Интервал задаётся в `TRACK_INTERVAL_HOURS` в `.env`.
