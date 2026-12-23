"""Autenticação real de usuários do sistema Linux via PAM + sessões HttpOnly."""

from __future__ import annotations

import grp
import hashlib
import os
import pwd
import re
import secrets
import shutil
import subprocess
import time
from typing import Optional

from fastapi import HTTPException, Request, Response, status

from backend import db
from backend.config import settings

try:
    import pam as _pam_lib
except ImportError:  # pragma: no cover
    _pam_lib = None

_USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def is_valid_username(username: str) -> bool:
    return bool(_USERNAME_RE.match(username))


def get_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def get_user_groups(username: str) -> set[str]:
    groups: set[str] = set()
    try:
        pw = pwd.getpwnam(username)
        primary_grp = grp.getgrgid(pw.pw_gid)
        groups.add(primary_grp.gr_name)
        for gid in os.getgrouplist(username, pw.pw_gid):
            try:
                groups.add(grp.getgrgid(gid).gr_name)
            except KeyError:
                continue
    except (KeyError, OSError):
        pass
    return groups


def is_user_allowed(username: str) -> tuple[bool, str]:
    """Valida se o usuário existe no Linux e respeita ALLOWED_USERS / ALLOWED_GROUP."""
    if not is_valid_username(username):
        return False, "Nome de usuário inválido."
    try:
        pwd.getpwnam(username)
    except KeyError:
        return False, "Credenciais inválidas."

    if settings.allowed_users and username not in settings.allowed_users:
        return False, "Usuário não autorizado a acessar este player."

    if settings.allowed_group:
        user_groups = get_user_groups(username)
        if settings.allowed_group not in user_groups:
            return False, f"Usuário precisa pertencer ao grupo '{settings.allowed_group}'."

    return True, ""


def _authenticate_with_unix_chkpwd(username: str, password: str) -> bool:
    """Fallback mínimo sem shell usando /usr/sbin/unix_chkpwd quando configurado."""
    chkpwd = shutil.which("unix_chkpwd") or "/usr/sbin/unix_chkpwd"
    if not os.path.isfile(chkpwd) or not os.access(chkpwd, os.X_OK):
        return False
    try:
        proc = subprocess.run(
            [chkpwd, username, "nullok"],
            input=(password + "\0").encode("utf-8"),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
            check=False,
        )
        return proc.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def verify_linux_pam(username: str, password: str) -> bool:
    """Autentica credenciais reais do Linux via python-pam (libpam) ou unix_chkpwd."""
    if not username or not password or not is_valid_username(username):
        return False

    if _pam_lib is not None:
        try:
            authenticator = _pam_lib.pam()
            ok = authenticator.authenticate(
                username,
                password,
                service=settings.pam_service,
                resetcreds=False,
            )
            if ok:
                return True
        except Exception:
            pass

    return _authenticate_with_unix_chkpwd(username, password)


def check_rate_limit(ip_address: str, username: str) -> None:
    cnt, last_ts = db.get_failed_attempts_info(ip_address, username)
    if cnt >= settings.login_max_attempts:
        now = int(time.time())
        unlock_at = last_ts + settings.login_lockout_seconds
        if now < unlock_at:
            remaining = max(1, unlock_at - now)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Muitas tentativas de login. Tente novamente em {remaining}s.",
                headers={"Retry-After": str(remaining)},
            )


def issue_session_cookie(request: Request, response: Response, username: str) -> int:
    raw_token = secrets.token_urlsafe(32)
    token_hash = hash_token(raw_token)
    expires_at = int(time.time()) + settings.session_ttl_hours * 3600
    ip_address = get_client_ip(request)
    user_agent = request.headers.get("user-agent", "")
    db.create_session(token_hash, username, expires_at, ip_address, user_agent)

    response.set_cookie(
        key=settings.session_cookie_name,
        value=raw_token,
        max_age=settings.session_ttl_hours * 3600,
        expires=expires_at,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
    )
    return expires_at


def clear_session_cookie(request: Request, response: Response) -> None:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if raw_token:
        db.delete_session(hash_token(raw_token))
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
    )


def verify_csrf(request: Request) -> None:
    """Proteção CSRF para mutações autenticadas por cookie."""
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    if request.headers.get("x-requested-with") == "JP-MusicPlayer":
        return
    origin = request.headers.get("origin")
    if origin:
        host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
        from urllib.parse import urlparse

        parsed = urlparse(origin)
        if parsed.netloc and parsed.netloc == host:
            return
        if origin in settings.allowed_origins:
            return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Requisição bloqueada pela verificação de origem (CSRF).",
    )


def require_auth(request: Request) -> str:
    """Dependency FastAPI obrigatória em todas as rotas protegidas."""
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Autenticação necessária.",
        )
    sess = db.get_session(hash_token(raw_token))
    if not sess:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessão expirada ou inválida.",
        )
    verify_csrf(request)
    return str(sess["username"])


def get_optional_user(request: Request) -> Optional[str]:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        return None
    sess = db.get_session(hash_token(raw_token))
    return str(sess["username"]) if sess else None
