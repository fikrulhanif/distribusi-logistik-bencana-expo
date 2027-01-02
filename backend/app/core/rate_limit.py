from collections import deque
import math
import threading
import time

from fastapi import HTTPException, Request, status


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter keyed by client IP."""

    def __init__(
        self,
        max_requests: int = 5,
        window_seconds: int = 600,
        *,
        enabled: bool = True,
    ) -> None:
        if max_requests <= 0:
            raise ValueError("max_requests harus > 0")
        if window_seconds <= 0:
            raise ValueError("window_seconds harus > 0")
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.enabled = enabled
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}
        self._ops = 0

    def _prune_key(self, key: str, now: float) -> deque[float]:
        cutoff = now - self.window_seconds
        bucket = self._buckets.get(key)
        if bucket is None:
            bucket = deque()
            self._buckets[key] = bucket
            return bucket
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        return bucket

    def _prune_stale_keys(self, now: float) -> None:
        cutoff = now - self.window_seconds
        stale_keys = [
            key
            for key, bucket in self._buckets.items()
            if not bucket or bucket[-1] <= cutoff
        ]
        for key in stale_keys:
            self._buckets.pop(key, None)

    def allow(self, key: str) -> tuple[bool, int]:
        """Return (allowed, retry_after_seconds) and record the hit if allowed."""
        if not self.enabled:
            return True, 0
        now = time.monotonic()
        with self._lock:
            self._ops += 1
            if self._ops % 256 == 0:
                self._prune_stale_keys(now)
            bucket = self._prune_key(key, now)
            if len(bucket) >= self.max_requests:
                retry_after = max(
                    1, math.ceil(self.window_seconds - (now - bucket[0]))
                )
                return False, retry_after
            bucket.append(now)
            return True, 0

    def check(self, key: str) -> None:
        """Enforce rate limit, raising HTTP 429 when exceeded."""
        allowed, retry_after = self.allow(key)
        if not allowed:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Terlalu banyak permintaan. Silakan coba beberapa saat lagi.",
                headers={"Retry-After": str(retry_after)},
            )

    def reset(self, key: str | None = None) -> None:
        with self._lock:
            if key is None:
                self._buckets.clear()
            else:
                self._buckets.pop(key, None)


def get_client_ip(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


# Batas default pelaporan bencana publik: maks 5 request / 10 menit per IP.
public_report_rate_limiter = SlidingWindowRateLimiter(
    max_requests=5,
    window_seconds=600,
)
