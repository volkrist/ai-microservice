# AI Microservice

Личный AI-микросервис на FastAPI для поиска и анализа вакансий, трекинга обновлений и аналитики.

## Структура

```
ai-microservice/
├─ app/
│  ├─ api/        # API v1: search, analyze, track, alerts, analytics, profile
│  ├─ core/       # правила, гейты, постпроцессинг
│  ├─ db/         # models, repo, доступ к БД
│  ├─ services/  # анализ, поиск, трекинг
│  └─ web/        # (НЕ источник UI)
├─ run_api.py
├─ requirements.txt
└─ README.md
```

## Установка

```bash
pip install -r requirements.txt
```

## Запуск

### API (порт 8001, источник истины)

```bash
cd C:\Users\Volkr\Desktop\ai-microservice
python run_api.py
```

- API: http://127.0.0.1:8001  
- Swagger: http://127.0.0.1:8001/docs  

### UI (порт 8000, worktree hrb)

```bash
cd C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb
C:\Users\Volkr\Desktop\ai-microservice\.venv\Scripts\Activate.ps1
python run_ui.py
```

- UI: http://127.0.0.1:8000  
- Вкладки: Search, Details, Analyze, Updates, Alerts, Analytics, Profile  

**Важно:** источник правок UI — только `hrb\app\web\` (index.html, app.js, styles.css). Не путать с `Desktop\app\web\`: отдаётся именно hrb.

## Ключевые эндпоинты (API v1)

| Метод | Эндпоинт | Описание |
|-------|----------|----------|
| POST | `/v1/search/query` | Поиск: `{ "keywords": ["fastapi","junior"], "freshness_days": 3 }` → вакансии |
| PUT | `/v1/search/{vacancy_id}/track` | Вкл/выкл трекинг: `{ "tracked": true }` или `false` |
| POST | `/v1/track/bulk` | Track all / Untrack all: `{ "ids": [1,2,3], "tracked": true }` или `false` |
| GET | `/v1/track/updates?since=...` | Обновления по отслеживаемым (changed, impact) |
| POST | `/v1/analyze/text` | Анализ текста: `{ "text": "..." }` → score, red_flags, quality_flags |
| GET | `/v1/alerts` | Список алертов (только по tracked), `?window=7d&unread_only=1` |
| GET | `/v1/analytics/summary?window=7d` | Сводка: alerts_total, avg_score, hard_reject_rate, top_red_flags, top_quality_flags |

## Скриншоты

> TODO: добавить файлы в `docs/screens/`

- **Search** — таблица вакансий, Track all / Untrack all, фильтры  
- **Analytics / Alerts** — карточки метрик и список алертов  

## Analyze postprocess (инварианты)

- **suspicious_short_text**: этот флаг автоматически удаляется на backend, если длина исходного текста вакансии `len(text.strip()) >= 150`.
- **Score после постпроцессинга**: итоговый `score` всегда считается **после** применения бизнес-постпроцессинга (фильтрация флагов по длине, caps, штрафы).
- **Кэш**: cache-hit и fresh-результаты проходят через одну и ту же функцию `postprocess_analysis`, поэтому кэш **не меняет** бизнес-логику, а только источник данных.

## База данных (SQLite)

Таблицы: `vacancy`, `vacancy_event`, `profile`, `user_state`. Файл по умолчанию: `./data.db`. Конфигурация в `.env` (опционально): `DATABASE_URL`, `TRACK_INTERVAL_HOURS` и др.

## Планировщик (опционально)

Фоновая job проверки обновлений по tracked-вакансиям.

- По умолчанию: каждые 12 часов  
- Настройка: `TRACK_INTERVAL_HOURS` в `.env`  

## Scope проекта

Это **личный инструмент**, не продукт.

Не реализуется:

- авторизация  
- реальные отклики  
- парсинг сайтов  
- фоновые очереди / прод-scheduler  
- бесконечная UI-полировка  
