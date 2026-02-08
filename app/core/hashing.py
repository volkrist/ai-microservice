import hashlib


def sha256_text(s: str) -> str:
    """SHA-256 hex of UTF-8 encoded string. Used for text hashing (cache keys, text_only_hash)."""
    return hashlib.sha256((s or "").encode("utf-8")).hexdigest()
