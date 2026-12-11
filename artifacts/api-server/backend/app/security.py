import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from threading import Lock
from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import Request
from user_agents import parse as parse_user_agent

from app.config import settings

# OWASP ASVS recommended Argon2id parameters
_password_hasher = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=4,
    hash_len=32,
    salt_len=16,
    type=Type.ID,
)


def hash_password(password: str) -> str:
    return _password_hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _password_hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def password_needs_rehash(password_hash: str) -> bool:
    try:
        return _password_hasher.check_needs_rehash(password_hash)
    except InvalidHashError:
        return True


def validate_password_strength(password: str) -> list[str]:
    errors: list[str] = []
    if len(password) < 8:
        errors.append("Password must be at least 8 characters long.")
    if not any(c.isupper() for c in password):
        errors.append("Password must include at least one uppercase letter.")
    if not any(c.islower() for c in password):
        errors.append("Password must include at least one lowercase letter.")
    if not any(c.isdigit() for c in password):
        errors.append("Password must include at least one number.")
    if not any(not c.isalnum() for c in password):
        errors.append("Password must include at least one special character.")
    return errors


def generate_session_token() -> str:
    """Generate a cryptographically random 384-bit session token."""
    return secrets.token_urlsafe(48)


def generate_csrf_token() -> str:
    """Generate a cryptographically random 256-bit CSRF token."""
    return secrets.token_urlsafe(32)


def hash_session_token(raw_token: str) -> str:
    """HMAC-SHA256 hash of a raw session token so raw tokens are never persisted."""
    return hmac.new(
        settings.session_secret.encode("utf-8"),
        raw_token.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def constant_time_equals(a: str | None, b: str | None) -> bool:
    if not a or not b:
        return False
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


@dataclass(frozen=True)
class ClientMetadata:
    ip_address: str
    user_agent: str
    device_name: str
    browser: str
    operating_system: str


def extract_client_metadata(request: Request) -> ClientMetadata:
    forwarded_for = request.headers.get("x-forwarded-for")
    if forwarded_for:
        ip_address = forwarded_for.split(",")[0].strip()
    elif request.headers.get("x-real-ip"):
        ip_address = request.headers["x-real-ip"].strip()
    elif request.client and request.client.host:
        ip_address = request.client.host
    else:
        ip_address = "unknown"

    ua_raw = request.headers.get("user-agent", "")[:512]
    ua = parse_user_agent(ua_raw)

    browser_family = ua.browser.family or "Unknown Browser"
    browser_ver = ua.browser.version_string
    browser = f"{browser_family} {browser_ver}".strip() if browser_ver else browser_family

    os_family = ua.os.family or "Unknown OS"
    os_ver = ua.os.version_string
    operating_system = f"{os_family} {os_ver}".strip() if os_ver else os_family

    if ua.device.family and ua.device.family not in ("Other", "Generic Smartphone"):
        device_name = ua.device.family
    elif ua.is_mobile:
        device_name = f"Mobile ({os_family})"
    elif ua.is_tablet:
        device_name = f"Tablet ({os_family})"
    elif ua.is_pc:
        device_name = f"Desktop ({os_family})"
    else:
        device_name = f"Client ({os_family})"

    return ClientMetadata(
        ip_address=ip_address,
        user_agent=ua_raw or "Unknown",
        device_name=device_name,
        browser=browser,
        operating_system=operating_system,
    )


def is_secure_request(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if proto == "https":
        return True
    if request.url.scheme == "https":
        return True
    return settings.cookie_secure


class SlidingWindowRateLimiter:
    """In-memory sliding-window rate limiter for login protection."""

    def __init__(self, max_requests: int, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def check_and_record(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            bucket = self._buckets[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= self.max_requests:
                retry_after = max(1, int(self.window_seconds - (now - bucket[0])) + 1)
                return False, retry_after
            bucket.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


login_rate_limiter = SlidingWindowRateLimiter(
    max_requests=settings.rate_limit_per_minute,
    window_seconds=60,
)

clinic_login_rate_limiter = SlidingWindowRateLimiter(
    max_requests=settings.rate_limit_per_minute,
    window_seconds=60,
)

clinic_otp_send_rate_limiter = SlidingWindowRateLimiter(
    max_requests=10,
    window_seconds=60,
)

clinic_otp_verify_rate_limiter = SlidingWindowRateLimiter(
    max_requests=20,
    window_seconds=60,
)

clinic_password_reset_rate_limiter = SlidingWindowRateLimiter(
    max_requests=10,
    window_seconds=60,
)

clinic_password_change_rate_limiter = SlidingWindowRateLimiter(
    max_requests=settings.rate_limit_per_minute,
    window_seconds=60,
)

front_desk_login_rate_limiter = SlidingWindowRateLimiter(
    max_requests=settings.rate_limit_per_minute,
    window_seconds=60,
)

patient_otp_send_rate_limiter = SlidingWindowRateLimiter(
    max_requests=10,
    window_seconds=60,
)

patient_otp_verify_rate_limiter = SlidingWindowRateLimiter(
    max_requests=20,
    window_seconds=60,
)

doctor_login_rate_limiter = SlidingWindowRateLimiter(
    max_requests=settings.rate_limit_per_minute,
    window_seconds=60,
)

doctor_otp_send_rate_limiter = SlidingWindowRateLimiter(
    max_requests=10,
    window_seconds=60,
)

doctor_otp_verify_rate_limiter = SlidingWindowRateLimiter(
    max_requests=20,
    window_seconds=60,
)

doctor_password_reset_rate_limiter = SlidingWindowRateLimiter(
    max_requests=10,
    window_seconds=60,
)

doctor_password_change_rate_limiter = SlidingWindowRateLimiter(
    max_requests=settings.rate_limit_per_minute,
    window_seconds=60,
)
