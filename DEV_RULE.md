# Гайд по проекту — запомни раз и навсегда, выполняй как написано

## 1) Где мы пишем код

**Только здесь (worktree hrb):**
`C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\`

**UI-файлы:**
`C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\app\web\`
- app.js
- index.html
- styles.css

**Backend-файлы:**
- `C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\app\api\...`
- `C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\app\db\...`

**Desktop-репо НЕ редактируем.**
`C:\Users\Volkr\Desktop\ai-microservice` — только merge/push.

---

## 2) Где мы запускаем

**API:** из Desktop  
`C:\Users\Volkr\Desktop\ai-microservice` → `python run_api.py`

**UI:** из hrb (venv берём из Desktop)  
`C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb` → activate venv → `python run_ui.py`

---

## 3) Как делаем изменения, чтобы ничего не ломать

Каждый шаг = маленький, проверяемый.

**Перед правкой:**
```bash
cd C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb
git status
```
Должно быть чисто или ты понимаешь, что изменено.

**После шага:**
- Проверка в браузере
- Коммит:
```bash
git add <конкретные файлы>
git commit -m "ui: <что сделал>"
```

**Если сломал:**
```bash
git restore --staged .
git restore .
```
(или откат конкретного файла)
