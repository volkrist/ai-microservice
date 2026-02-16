from __future__ import annotations


def _cap(v: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, v))


def _rf_codes(red_flags) -> set[str]:
    codes: set[str] = set()
    for x in (red_flags or []):
        if isinstance(x, dict) and x.get("code"):
            codes.add(str(x["code"]))
        elif isinstance(x, str):
            codes.add(x)
    return codes


def _add_rf(red_flags: list, code: str, label: str | None = None, evidence: str | None = None) -> None:
    codes = _rf_codes(red_flags)
    if code in codes:
        return
    red_flags.append({"label": label or code, "code": code, "evidence": evidence})


def apply_personalization(result: dict, profile: dict, features) -> dict:
    """
    Дополнительная персонализация результата анализа по профилю и признакам вакансии.

    Контракт не меняем: на вход и выход dict с ключами
    { "score", "reason", "red_flags" }.
    """
    score = int(result.get("score") or 0)
    reason = result.get("reason") or ""
    red_flags = list(result.get("red_flags") or [])

    # 1) role weights
    weights = {
        "python_backend": 15,
        "qa": 8,
        "basic_frontend": 4,
    }
    focus = set(profile.get("focus_roles") or [])
    role_bonus = 0
    for r in (getattr(features, "roles", None) or []):
        if r in focus:
            role_bonus += weights.get(r, 0)
    role_bonus = _cap(role_bonus, 0, 20)

    # 2) skill match
    kw = set(profile.get("keywords_default") or [])
    skill_hits = len(set(getattr(features, "skills", None) or []) & kw)
    skill_bonus = _cap(skill_hits * 2, 0, 10)

    # 3) seniority mismatch
    senior_penalty = 0
    years_min = getattr(features, "years_min", None)
    if years_min is not None and years_min >= 3:
        senior_penalty -= 20
        _add_rf(red_flags, "seniority_mismatch", "Seniority mismatch")

    if getattr(features, "seniority", None) in {"middle", "senior", "lead"}:
        senior_penalty -= 25
        _add_rf(red_flags, "seniority_mismatch", "Seniority mismatch")

    # 4) test task (если хотим штрафовать)
    red_signals = getattr(features, "red_signals", None) or set()
    if "huge_test_task" in red_signals:
        _add_rf(red_flags, "huge_test_task", "Huge test task")
        score -= 8

    # apply
    delta = role_bonus + skill_bonus + senior_penalty
    final_before_clamp = score + delta
    score = _cap(final_before_clamp, 0, 100)
    clamped = final_before_clamp != score

    if delta != 0:
        reason = (
            f"{reason} | personalization: "
            f"role+{role_bonus}, skills+{skill_bonus}, senior{senior_penalty}"
        )

    # Обновляем существующий result вместо создания нового dict
    result["score"] = score
    result["reason"] = reason
    result["red_flags"] = red_flags
    result["_debug_role"] = role_bonus
    result["_debug_skills"] = skill_bonus
    result["_debug_senior"] = senior_penalty
    result["_debug_sum"] = delta
    result["_debug_final_before_clamp"] = final_before_clamp
    result["_debug_final_after_clamp"] = score
    result["_debug_clamped"] = clamped
    return result

