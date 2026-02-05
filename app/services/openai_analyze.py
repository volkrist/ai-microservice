import json
import os
from openai import OpenAI

from app.domain.red_flags import normalize_red_flags

client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])


def analyze_with_ai(text: str) -> dict:
    """Чистый вызов LLM: возвращает базовый JSON без персонализации."""
    resp = client.chat.completions.create(
        model=os.getenv("OPENAI_MODEL", "gpt-4.1-mini"),
        temperature=0,
        messages=[
            {
                "role": "system",
                "content": (
                    "Return strictly JSON with:\n"
                    "- score: number from 0 to 100\n"
                    "- reason: 3–6 full sentences in plain language, no scores, no weights, no calculations\n"
                    "- red_flags: list of risks only (each with label and optional evidence).\n\n"
                    "Do NOT include calculations, weights, or internal reasoning in reason."
                ),
            },
            {"role": "user", "content": text},
        ],
        response_format={"type": "json_object"},
    )

    content = (resp.choices[0].message.content or "").strip()
    print("OPENAI_RAW:", repr(content[:500]), flush=True)

    try:
        result = json.loads(content)
    except Exception as e:
        raise RuntimeError(f"OpenAI returned non-JSON: {content[:200]}") from e

    raw_flags = result.get("red_flags") or []
    result["red_flags"] = normalize_red_flags(raw_flags)
    return result
