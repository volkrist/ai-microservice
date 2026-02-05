# Настройка окружения

## 1. Удалить старый venv (когда не занят)

Закройте Cursor и все терминалы, где был активирован `.venv`. Затем в PowerShell в папке проекта:

```powershell
Remove-Item .\.venv -Recurse -Force
```

## 2. Создать venv на Python 3.12

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate
```

**Если старый `.venv` не удаляется** — уже создано окружение `.venv312`. Активируйте его:

```powershell
.\.venv312\Scripts\Activate
```

## 3. Проверка версии Python

```powershell
python --version
# Должно быть: Python 3.12.x
```

## 4. Установка зависимостей

```powershell
python -m pip install --upgrade pip
pip install -r requirements.txt
```

## 5. Проверка установки

```powershell
python -c "import sqlalchemy, pydantic; print(sqlalchemy.__version__, pydantic.__version__)"
```

## 6. Интерпретатор в Cursor

`Ctrl+Shift+P` → **Python: Select Interpreter** → выберите:
- `.venv (Python 3.12.x)` или
- `.venv312 (Python 3.12.x)` — если используете .venv312

## 7. Запуск (два порта)

- **UI:** http://127.0.0.1:8000  
- **Swagger/API:** http://127.0.0.1:8001/docs  

Запускайте **два процесса** (два терминала) из папки проекта с активированным `.venv`:

**Терминал 1 — API (порт 8001):**
```powershell
python run_api.py
```
или:
```powershell
uvicorn app.main:app --reload --port 8001
```

**Терминал 2 — UI (порт 8000):**
```powershell
python run_ui.py
```

Дождитесь `Application startup complete` в терминале API. В браузере откройте **http://127.0.0.1:8000** для интерфейса и **http://127.0.0.1:8001/docs** для Swagger.

---

### Если не открывается

- **API:** в терминале должна быть строка `Uvicorn running on http://127.0.0.1:8001`. Откройте http://127.0.0.1:8001/docs
- **UI:** после запуска `run_ui.py` откройте http://127.0.0.1:8000 (UI дергает API на 8001)
- Терминалы не закрывайте — оба процесса должны работать
