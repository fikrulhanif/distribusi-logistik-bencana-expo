import hashlib
import json
from typing import Any


def canonical_json_hash(payload: dict[str, Any]) -> str:
    """SHA-256 hex digest of canonical JSON (sorted keys, compact, UTF-8)."""
    encoded = json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=str,
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()
