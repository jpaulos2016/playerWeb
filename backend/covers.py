"""Pipeline de capas: tag embutida -> cache local -> MusicBrainz/CAA -> iTunes -> fallback SVG."""

from __future__ import annotations

import asyncio
import hashlib
import os
import time
from pathlib import Path
from typing import Optional, Tuple

import httpx

from backend import db
from backend.audio_meta import extract_embedded_cover
from backend.config import settings

_mb_lock = asyncio.Lock()
_mb_last_call = 0.0

FALLBACK_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="g" cx="50%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#271214"/>
      <stop offset="55%" stop-color="#141418"/>
      <stop offset="100%" stop-color="#0b0b0d"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" fill="url(#g)"/>
  <circle cx="256" cy="256" r="168" fill="none" stroke="#2c2c34" stroke-width="2"/>
  <circle cx="256" cy="256" r="126" fill="none" stroke="#26262e" stroke-width="1.5"/>
  <circle cx="256" cy="256" r="88" fill="none" stroke="#b91c1c" stroke-opacity="0.55" stroke-width="2"/>
  <circle cx="256" cy="256" r="34" fill="#18181b" stroke="#dc2626" stroke-width="3"/>
  <circle cx="256" cy="256" r="8" fill="#dc2626"/>
</svg>
""".encode("utf-8")


def _detect_image_mime(data: bytes) -> Optional[str]:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _save_cover_atomic(cache_key: str, data: bytes, source: str) -> Optional[Tuple[Path, str]]:
    mime = _detect_image_mime(data)
    if not mime or len(data) < 256 or len(data) > 10 * 1024 * 1024:
        return None
    ext = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[mime]
    file_name = f"{cache_key}{ext}"
    dest = settings.covers_dir / file_name
    tmp = settings.covers_dir / f".{file_name}.{os.getpid()}.tmp"
    try:
        tmp.write_bytes(data)
        os.replace(tmp, dest)
        db.set_cover_cache(cache_key, file_name, mime, source)
        return dest, mime
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return None


def _make_cache_key(artist: str, album: str, title: str, file_path: str) -> str:
    clean_artist = artist.strip().lower()
    clean_album = album.strip().lower()
    if clean_artist and clean_artist != "artista desconhecido" and clean_album and clean_album != "sem álbum":
        seed = f"album:{clean_artist}|{clean_album}"
    elif clean_artist and clean_artist != "artista desconhecido" and title.strip():
        seed = f"track:{clean_artist}|{title.strip().lower()}"
    else:
        seed = f"file:{file_path}"
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()[:32]


async def _respect_mb_rate_limit() -> None:
    global _mb_last_call
    async with _mb_lock:
        elapsed = time.monotonic() - _mb_last_call
        if elapsed < 1.1:
            await asyncio.sleep(1.1 - elapsed)
        _mb_last_call = time.monotonic()


async def _fetch_musicbrainz_cover(artist: str, album: str, client: httpx.AsyncClient) -> Optional[bytes]:
    if not artist or not album or artist.lower() == "artista desconhecido":
        return None
    await _respect_mb_rate_limit()
    query = f'artist:"{artist}" AND release:"{album}"'
    resp = await client.get(
        "https://musicbrainz.org/ws/2/release/",
        params={"query": query, "fmt": "json", "limit": "3"},
    )
    if resp.status_code != 200:
        return None
    releases = resp.json().get("releases") or []
    for rel in releases:
        mbid = rel.get("id")
        if not mbid:
            continue
        caa = await client.get(f"https://coverartarchive.org/release/{mbid}/front-500")
        if caa.status_code == 200 and _detect_image_mime(caa.content):
            return caa.content
    return None


async def _fetch_itunes_cover(artist: str, album: str, title: str, client: httpx.AsyncClient) -> Optional[bytes]:
    term = f"{artist} {album if album and album.lower() != 'sem álbum' else title}".strip()
    if not term or term.lower() == "artista desconhecido":
        return None
    resp = await client.get(
        "https://itunes.apple.com/search",
        params={"term": term, "media": "music", "entity": "album", "limit": "1"},
    )
    if resp.status_code != 200:
        return None
    results = resp.json().get("results") or []
    if not results:
        return None
    art_url = results[0].get("artworkUrl100")
    if not art_url:
        return None
    high_res = art_url.replace("100x100bb", "600x600bb")
    img = await client.get(high_res)
    if img.status_code == 200 and _detect_image_mime(img.content):
        return img.content
    return None


async def resolve_cover(
    file_path: Optional[Path],
    artist: str,
    album: str,
    title: str,
) -> Tuple[bytes, str, str]:
    """Retorna (bytes, mime_type, source) sem nunca travar a reprodução."""
    # 1. Capa embutida nas tags do arquivo local
    if file_path and file_path.is_file():
        embedded = extract_embedded_cover(file_path)
        if embedded:
            raw_bytes, mime = embedded
            return raw_bytes, (_detect_image_mime(raw_bytes) or mime), "embedded"

    # 2. Cache local em disco (SQLite + data/covers/)
    cache_key = _make_cache_key(artist, album, title, str(file_path or ""))
    cached = db.get_cover_cache(cache_key)
    if cached:
        file_name = cached.get("file_name")
        if file_name:
            cached_path = (settings.covers_dir / file_name).resolve()
            if str(cached_path).startswith(str(settings.covers_dir) + os.sep) and cached_path.is_file():
                try:
                    return cached_path.read_bytes(), (cached.get("mime_type") or "image/jpeg"), cached["source"]
                except OSError:
                    pass
        # Cache negativo válido por 24 horas para evitar requisições repetidas
        if cached["source"] == "none" and (time.time() - cached["fetched_at"]) < 86400:
            return FALLBACK_SVG, "image/svg+xml", "fallback"

    # 3. APIs públicas (MusicBrainz/CAA -> iTunes) com timeout curto e rate limit
    if settings.cover_fetch_enabled:
        headers = {"User-Agent": settings.cover_user_agent}
        timeout = httpx.Timeout(settings.cover_http_timeout, connect=2.5)
        try:
            async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
                data = await _fetch_musicbrainz_cover(artist, album, client)
                if data:
                    saved = _save_cover_atomic(cache_key, data, "musicbrainz")
                    if saved:
                        return data, saved[1], "musicbrainz"

                data = await _fetch_itunes_cover(artist, album, title, client)
                if data:
                    saved = _save_cover_atomic(cache_key, data, "itunes")
                    if saved:
                        return data, saved[1], "itunes"
        except Exception:
            pass

    # 4. Salva cache negativo e retorna SVG discreto no tema do app
    db.set_cover_cache(cache_key, None, None, "none")
    return FALLBACK_SVG, "image/svg+xml", "fallback"
