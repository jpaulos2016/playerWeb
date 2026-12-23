"""Persistência SQLite (WAL) para sessões, playlists, favoritos, equalizador e fontes."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator, List, Optional

from backend.config import settings

_db_lock = threading.RLock()


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(settings.db_path), timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    with _db_lock:
        conn = _connect()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def init_db() -> None:
    """Inicializa schema SQLite e aplica permissão 0600 no arquivo do banco."""
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                ip_address TEXT NOT NULL,
                user_agent TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS login_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_address TEXT NOT NULL,
                username TEXT NOT NULL,
                succeeded INTEGER NOT NULL,
                attempted_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time
                ON login_attempts (ip_address, attempted_at);
            CREATE INDEX IF NOT EXISTS idx_login_attempts_user_time
                ON login_attempts (username, attempted_at);

            CREATE TABLE IF NOT EXISTS favorite_folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                path TEXT NOT NULL,
                label TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(username, path)
            );

            CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                name TEXT NOT NULL,
                tracks_json TEXT NOT NULL DEFAULT '[]',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists (username);

            CREATE TABLE IF NOT EXISTS eq_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                name TEXT NOT NULL,
                gains_json TEXT NOT NULL,
                is_active INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                UNIQUE(username, name)
            );

            CREATE TABLE IF NOT EXISTS cover_cache (
                cache_key TEXT PRIMARY KEY,
                file_name TEXT,
                mime_type TEXT,
                source TEXT NOT NULL,
                fetched_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS network_sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                name TEXT NOT NULL,
                source_type TEXT NOT NULL,
                url TEXT NOT NULL,
                auth_user TEXT NOT NULL DEFAULT '',
                auth_secret TEXT NOT NULL DEFAULT '',
                extra_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_network_sources_user ON network_sources (username);
            """
        )
    try:
        os.chmod(settings.db_path, 0o600)
    except OSError:
        pass


def cleanup_expired() -> None:
    now = int(time.time())
    with get_conn() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        cutoff = now - max(settings.login_window_seconds, settings.login_lockout_seconds) * 2
        conn.execute("DELETE FROM login_attempts WHERE attempted_at < ?", (cutoff,))


# --- Sessões ---

def create_session(token_hash: str, username: str, expires_at: int, ip_address: str, user_agent: str) -> None:
    now = int(time.time())
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO sessions (token_hash, username, created_at, expires_at, ip_address, user_agent)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (token_hash, username, now, expires_at, ip_address[:64], user_agent[:255]),
        )


def get_session(token_hash: str) -> Optional[dict[str, Any]]:
    now = int(time.time())
    with get_conn() as conn:
        row = conn.execute(
            "SELECT token_hash, username, created_at, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
            (token_hash, now),
        ).fetchone()
        return dict(row) if row else None


def delete_session(token_hash: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))


# --- Tentativas de login / rate limit ---

def record_login_attempt(ip_address: str, username: str, succeeded: bool) -> None:
    now = int(time.time())
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO login_attempts (ip_address, username, succeeded, attempted_at) VALUES (?, ?, ?, ?)",
            (ip_address[:64], username[:64], 1 if succeeded else 0, now),
        )
        if succeeded:
            # Limpa falhas anteriores para este usuário + IP
            conn.execute(
                "DELETE FROM login_attempts WHERE ip_address = ? AND username = ? AND succeeded = 0",
                (ip_address[:64], username[:64]),
            )


def get_failed_attempts_info(ip_address: str, username: str) -> tuple[int, int]:
    now = int(time.time())
    window_start = now - settings.login_window_seconds
    with get_conn() as conn:
        row_ip = conn.execute(
            """
            SELECT COUNT(*) AS cnt, COALESCE(MAX(attempted_at), 0) AS last_ts
            FROM login_attempts
            WHERE ip_address = ? AND succeeded = 0 AND attempted_at >= ?
            """,
            (ip_address[:64], window_start),
        ).fetchone()
        row_user = conn.execute(
            """
            SELECT COUNT(*) AS cnt, COALESCE(MAX(attempted_at), 0) AS last_ts
            FROM login_attempts
            WHERE username = ? AND succeeded = 0 AND attempted_at >= ?
            """,
            (username[:64], window_start),
        ).fetchone()
    cnt = max(int(row_ip["cnt"]), int(row_user["cnt"]))
    last_ts = max(int(row_ip["last_ts"]), int(row_user["last_ts"]))
    return cnt, last_ts


# --- Pastas favoritas ---

def list_favorite_folders(username: str) -> List[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, path, label, created_at FROM favorite_folders WHERE username = ? ORDER BY label COLLATE NOCASE",
            (username,),
        ).fetchall()
        return [dict(r) for r in rows]


def add_favorite_folder(username: str, path: str, label: str) -> dict[str, Any]:
    now = int(time.time())
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO favorite_folders (username, path, label, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(username, path) DO UPDATE SET label = excluded.label
            """,
            (username, path, label[:120], now),
        )
        row = conn.execute(
            "SELECT id, path, label, created_at FROM favorite_folders WHERE username = ? AND path = ?",
            (username, path),
        ).fetchone()
        return dict(row)


def remove_favorite_folder(username: str, fav_id: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM favorite_folders WHERE id = ? AND username = ?",
            (fav_id, username),
        )
        return cur.rowcount > 0


# --- Playlists ---

def list_playlists(username: str) -> List[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, name, tracks_json, created_at, updated_at FROM playlists WHERE username = ? ORDER BY updated_at DESC",
            (username,),
        ).fetchall()
        result: List[dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            item["tracks"] = json.loads(item.pop("tracks_json") or "[]")
            result.append(item)
        return result


def create_playlist(username: str, name: str, tracks: list[dict[str, Any]]) -> dict[str, Any]:
    now = int(time.time())
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO playlists (username, name, tracks_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (username, name[:120], json.dumps(tracks, ensure_ascii=False), now, now),
        )
        pid = int(cur.lastrowid)
        return {"id": pid, "name": name[:120], "tracks": tracks, "created_at": now, "updated_at": now}


def update_playlist(username: str, playlist_id: int, name: Optional[str], tracks: Optional[list[dict[str, Any]]]) -> Optional[dict[str, Any]]:
    now = int(time.time())
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, name, tracks_json, created_at, updated_at FROM playlists WHERE id = ? AND username = ?",
            (playlist_id, username),
        ).fetchone()
        if not row:
            return None
        new_name = name[:120] if name is not None else row["name"]
        new_tracks = tracks if tracks is not None else json.loads(row["tracks_json"] or "[]")
        conn.execute(
            "UPDATE playlists SET name = ?, tracks_json = ?, updated_at = ? WHERE id = ? AND username = ?",
            (new_name, json.dumps(new_tracks, ensure_ascii=False), now, playlist_id, username),
        )
        return {
            "id": playlist_id,
            "name": new_name,
            "tracks": new_tracks,
            "created_at": row["created_at"],
            "updated_at": now,
        }


def delete_playlist(username: str, playlist_id: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM playlists WHERE id = ? AND username = ?", (playlist_id, username))
        return cur.rowcount > 0


# --- Perfis de Equalizador ---

def list_eq_profiles(username: str) -> List[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, name, gains_json, is_active, updated_at FROM eq_profiles WHERE username = ? ORDER BY name COLLATE NOCASE",
            (username,),
        ).fetchall()
        result: List[dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            item["gains"] = json.loads(item.pop("gains_json"))
            item["is_active"] = bool(item["is_active"])
            result.append(item)
        return result


def save_eq_profile(username: str, name: str, gains: list[float], set_active: bool = True) -> dict[str, Any]:
    now = int(time.time())
    clean_gains = [max(-12.0, min(12.0, float(g))) for g in gains[:10]]
    while len(clean_gains) < 10:
        clean_gains.append(0.0)
    with get_conn() as conn:
        if set_active:
            conn.execute("UPDATE eq_profiles SET is_active = 0 WHERE username = ?", (username,))
        conn.execute(
            """
            INSERT INTO eq_profiles (username, name, gains_json, is_active, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(username, name) DO UPDATE SET
                gains_json = excluded.gains_json,
                is_active = excluded.is_active,
                updated_at = excluded.updated_at
            """,
            (username, name[:60], json.dumps(clean_gains), 1 if set_active else 0, now),
        )
        row = conn.execute(
            "SELECT id, name, gains_json, is_active, updated_at FROM eq_profiles WHERE username = ? AND name = ?",
            (username, name[:60]),
        ).fetchone()
        return {
            "id": row["id"],
            "name": row["name"],
            "gains": json.loads(row["gains_json"]),
            "is_active": bool(row["is_active"]),
            "updated_at": row["updated_at"],
        }


def delete_eq_profile(username: str, profile_id: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM eq_profiles WHERE id = ? AND username = ?", (profile_id, username))
        return cur.rowcount > 0


# --- Cache de capas ---

def get_cover_cache(cache_key: str) -> Optional[dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT cache_key, file_name, mime_type, source, fetched_at FROM cover_cache WHERE cache_key = ?",
            (cache_key,),
        ).fetchone()
        return dict(row) if row else None


def set_cover_cache(cache_key: str, file_name: Optional[str], mime_type: Optional[str], source: str) -> None:
    now = int(time.time())
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO cover_cache (cache_key, file_name, mime_type, source, fetched_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                file_name = excluded.file_name,
                mime_type = excluded.mime_type,
                source = excluded.source,
                fetched_at = excluded.fetched_at
            """,
            (cache_key, file_name, mime_type, source, now),
        )


# --- Fontes de rede ---

def list_network_sources(username: str) -> List[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, name, source_type, url, auth_user, auth_secret, extra_json, created_at
            FROM network_sources WHERE username = ? ORDER BY created_at DESC
            """,
            (username,),
        ).fetchall()
        result: List[dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            item["has_secret"] = bool(item.pop("auth_secret"))
            item["extra"] = json.loads(item.pop("extra_json") or "{}")
            result.append(item)
        return result


def get_network_source_raw(username: str, source_id: int) -> Optional[dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT id, username, name, source_type, url, auth_user, auth_secret, extra_json, created_at
            FROM network_sources WHERE id = ? AND username = ?
            """,
            (source_id, username),
        ).fetchone()
        if not row:
            return None
        item = dict(row)
        item["extra"] = json.loads(item.pop("extra_json") or "{}")
        return item


def create_network_source(
    username: str,
    name: str,
    source_type: str,
    url: str,
    auth_user: str,
    auth_secret: str,
    extra: dict[str, Any],
) -> dict[str, Any]:
    now = int(time.time())
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO network_sources (username, name, source_type, url, auth_user, auth_secret, extra_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (username, name[:120], source_type, url, auth_user[:120], auth_secret, json.dumps(extra), now),
        )
        sid = int(cur.lastrowid)
        return {
            "id": sid,
            "name": name[:120],
            "source_type": source_type,
            "url": url,
            "auth_user": auth_user[:120],
            "has_secret": bool(auth_secret),
            "extra": extra,
            "created_at": now,
        }


def delete_network_source(username: str, source_id: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM network_sources WHERE id = ? AND username = ?", (source_id, username))
        return cur.rowcount > 0
