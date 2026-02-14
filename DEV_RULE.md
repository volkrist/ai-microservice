# Гайд по проекту — запомни раз и навсегда, выполняй как написано

## Главное правило

**Код пишем только в hrb** — и UI, и API/backend. Даже если API запускается из Desktop.  
Потом мерджим **hrb-main → Desktop main** и перезапускаем API.  
**Desktop не редактируем** — только запуск (run_api.py), merge и push.

---

## 1) Где мы пишем код

**Только здесь (worktree hrb):**
`C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\`

**Единственно правильное место для правок UI — работаем только тут:**
`C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\app\web\`

Файлы:
- **app.js** — логика/рендер
- **styles.css** — стили
- **index.html** — разметка

**Backend-файлы (тоже только в hrb):**
- `C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\app\api\...`
- `C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb\app\db\...`

**Desktop НЕ правим.**  
`C:\Users\Volkr\Desktop\ai-microservice` — только merge/push.

---

## 2) Где мы запускаем

**API:** из Desktop  
`C:\Users\Volkr\Desktop\ai-microservice` → `python run_api.py`

**UI:** из hrb (venv берём из Desktop)  
`C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb` → activate venv → `python run_ui.py`

---

## 3) Как делаем изменения "без поломок" (железная схема)

### Перед любым шагом

Где: `...\hrb`

```bash
Set-Location "C:\Users\Volkr\.cursor\worktrees\ai-microservice\hrb"
git status
```

**Должно быть чисто.**

### Делаем 1 маленькое изменение (1 цель)

- правим только 1 файл (максимум 2, если стиль + логика);
- не трогаем чужие блоки/структуры.

### Сразу проверка

- **UI:** Ctrl+Shift+R (hard reload);
- проверить вкладку, которую меняли.

### Сразу коммит

```bash
git add app/web/app.js   # или конкретный файл
git commit -m "ui: <что сделал>"
```

### Если что-то пошло не так — откат именно этого шага

```bash
git reset --hard HEAD~1
```

*(Раньше было: `git restore --staged .` и `git restore .` — для отката без коммита. Для отката последнего коммита — `git reset --hard HEAD~1`.)*
