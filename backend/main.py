"""Aplicação principal FastAPI do JP-MusicPlayer (Web) para Debian 13 (Trixie)."""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, List, Optional

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import auth, covers, db, fs_browser, network_sources
from backend.audio_meta import read_audio_metadata
from backend.config import settings
from backend.streaming import stream_audio_file


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    db.cleanup_expired()
    yield


app = FastAPI(
    title=settings.app_name,
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

if settings.allowed_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-Requested-With", "Range"],
    )


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("X-Frame-Options", "DENY")
    return response


# --- Schemas Pydantic ---

class LoginPayload(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=256)


class FavoriteFolderPayload(BaseModel):
    path: str = Field(..., min_length=1, max_length=1024)
    label: Optional[str] = Field(None, max_length=120)


class PlaylistCreatePayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    tracks: List[dict[str, Any]] = Field(default_factory=list)


class PlaylistUpdatePayload(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    tracks: Optional[List[dict[str, Any]]] = None


class EqProfilePayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    gains: List[float] = Field(..., min_length=10, max_length=10)
    set_active: bool = True


class NetworkSourcePayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    source_type: str = Field(..., pattern="^(webdav|subsonic|jellyfin|dlna)$")
    url: str = Field(..., min_length=4, max_length=512)
    auth_user: str = Field("", max_length=120)
    auth_secret: str = Field("", max_length=512)
    extra: dict[str, Any] = Field(default_factory=dict)


# --- Health & Autenticação ---

@app.get("/api/health")
async def health():
    return {"status": "ok", "app": settings.app_name}


@app.get("/api/session")
async def get_session(request: Request):
    username = auth.get_optional_user(request)
    if not username:
        return {"authenticated": False, "username": None}
    return {
        "authenticated": True,
        "username": username,
        "roots": [str(r) for r in settings.root_music_dirs],
    }


@app.post("/api/login")
async def login(payload: LoginPayload, request: Request, response: Response):
    username = payload.username.strip()
    ip_address = auth.get_client_ip(request)

    auth.check_rate_limit(ip_address, username)

    allowed, reason = auth.is_user_allowed(username)
    if not allowed:
        db.record_login_attempt(ip_address, username, succeeded=False)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=reason)

    if not auth.verify_linux_pam(username, payload.password):
        db.record_login_attempt(ip_address, username, succeeded=False)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Usuário ou senha do sistema inválidos.")

    db.record_login_attempt(ip_address, username, succeeded=True)
    expires_at = auth.issue_session_cookie(request, response, username)
    return {"authenticated": True, "username": username, "expires_at": expires_at}


@app.post("/api/logout")
async def logout(request: Request, response: Response):
    auth.clear_session_cookie(request, response)
    return {"authenticated": False}


# --- Explorador manual de pastas (PROTEGIDO) ---

@app.get("/api/fs/roots")
async def fs_roots(username: str = Depends(auth.require_auth)):
    return {"roots": fs_browser.get_roots(username)}


@app.get("/api/fs/browse")
async def fs_browse(path: str = Query(..., min_length=1), username: str = Depends(auth.require_auth)):
    return fs_browser.list_directory(path, username)


@app.get("/api/fs/load")
async def fs_load(
    path: str = Query(..., min_length=1),
    recursive: bool = Query(False),
    username: str = Depends(auth.require_auth),
):
    return fs_browser.load_folder_tracks(path, username, recursive=recursive)


@app.get("/api/fs/favorites")
async def fs_favorites_list(username: str = Depends(auth.require_auth)):
    return {"favorites": db.list_favorite_folders(username)}


@app.post("/api/fs/favorites")
async def fs_favorites_add(payload: FavoriteFolderPayload, username: str = Depends(auth.require_auth)):
    resolved = fs_browser.resolve_safe_path(payload.path, username, must_be_dir=True)
    label = payload.label.strip() if payload.label else (resolved.name or str(resolved))
    fav = db.add_favorite_folder(username, str(resolved), label)
    return {"favorite": fav}


@app.delete("/api/fs/favorites/{fav_id}")
async def fs_favorites_remove(fav_id: int, username: str = Depends(auth.require_auth)):
    removed = db.remove_favorite_folder(username, fav_id)
    if not removed:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Favorito não encontrado.")
    return {"ok": True}


# --- Streaming e Metadados (PROTEGIDO) ---

@app.get("/api/stream/local")
async def stream_local(path: str = Query(..., min_length=1), request: Request = None, username: str = Depends(auth.require_auth)):
    resolved = fs_browser.resolve_safe_path(path, username, must_be_file=True)
    return stream_audio_file(resolved, request)


@app.get("/api/stream/network/{source_id}")
async def stream_network(
    source_id: int,
    ref: str = Query(..., min_length=1),
    request: Request = None,
    username: str = Depends(auth.require_auth),
):
    source = db.get_network_source_raw(username, source_id)
    if not source:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fonte de rede não encontrada.")
    return await network_sources.proxy_remote_stream(source, ref, request)


@app.get("/api/meta")
async def get_metadata(path: str = Query(..., min_length=1), username: str = Depends(auth.require_auth)):
    resolved = fs_browser.resolve_safe_path(path, username, must_be_file=True)
    return read_audio_metadata(resolved)


# --- Capas com cache local (PROTEGIDO) ---

@app.get("/api/covers/track")
async def get_cover(
    path: Optional[str] = Query(None),
    artist: str = Query(""),
    album: str = Query(""),
    title: str = Query(""),
    username: str = Depends(auth.require_auth),
):
    resolved: Optional[Path] = None
    if path:
        resolved = fs_browser.resolve_safe_path(path, username, must_be_file=True)
    data, mime_type, source_tag = await covers.resolve_cover(resolved, artist, album, title)
    return Response(
        content=data,
        media_type=mime_type,
        headers={
            "Cache-Control": "private, max-age=86400",
            "X-Cover-Source": source_tag,
            "X-Content-Type-Options": "nosniff",
        },
    )


# --- Playlists (PROTEGIDO) ---

@app.get("/api/playlists")
async def playlists_list(username: str = Depends(auth.require_auth)):
    return {"playlists": db.list_playlists(username)}


@app.post("/api/playlists")
async def playlists_create(payload: PlaylistCreatePayload, username: str = Depends(auth.require_auth)):
    pl = db.create_playlist(username, payload.name.strip(), payload.tracks)
    return {"playlist": pl}


@app.put("/api/playlists/{playlist_id}")
async def playlists_update(playlist_id: int, payload: PlaylistUpdatePayload, username: str = Depends(auth.require_auth)):
    pl = db.update_playlist(username, playlist_id, payload.name, payload.tracks)
    if not pl:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Playlist não encontrada.")
    return {"playlist": pl}


@app.delete("/api/playlists/{playlist_id}")
async def playlists_delete(playlist_id: int, username: str = Depends(auth.require_auth)):
    if not db.delete_playlist(username, playlist_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Playlist não encontrada.")
    return {"ok": True}


# --- Perfis de Equalizador (PROTEGIDO) ---

@app.get("/api/eq")
async def eq_list(username: str = Depends(auth.require_auth)):
    return {"profiles": db.list_eq_profiles(username)}


@app.post("/api/eq")
async def eq_save(payload: EqProfilePayload, username: str = Depends(auth.require_auth)):
    profile = db.save_eq_profile(username, payload.name.strip(), payload.gains, payload.set_active)
    return {"profile": profile}


@app.delete("/api/eq/{profile_id}")
async def eq_delete(profile_id: int, username: str = Depends(auth.require_auth)):
    if not db.delete_eq_profile(username, profile_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Perfil não encontrado.")
    return {"ok": True}


# --- Fontes de rede (PROTEGIDO) ---

@app.get("/api/sources")
async def sources_list(username: str = Depends(auth.require_auth)):
    return {"sources": db.list_network_sources(username)}


@app.post("/api/sources")
async def sources_create(payload: NetworkSourcePayload, username: str = Depends(auth.require_auth)):
    clean_url = network_sources.validate_source_url(payload.url)
    secret = network_sources.protect_secret(payload.auth_secret)
    src = db.create_network_source(
        username=username,
        name=payload.name.strip(),
        source_type=payload.source_type,
        url=clean_url,
        auth_user=payload.auth_user.strip(),
        auth_secret=secret,
        extra=payload.extra,
    )
    return {"source": src}


@app.delete("/api/sources/{source_id}")
async def sources_delete(source_id: int, username: str = Depends(auth.require_auth)):
    if not db.delete_network_source(username, source_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fonte não encontrada.")
    return {"ok": True}


@app.get("/api/sources/{source_id}/browse")
async def sources_browse(
    source_id: int,
    subpath: str = Query(""),
    query: str = Query(""),
    username: str = Depends(auth.require_auth),
):
    source = db.get_network_source_raw(username, source_id)
    if not source:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fonte não encontrada.")
    stype = source["source_type"]
    if stype == "webdav":
        return await network_sources.test_and_list_webdav(source, subpath=subpath)
    if stype == "subsonic":
        return await network_sources.list_subsonic(source, query=query)
    if stype == "jellyfin":
        return await network_sources.list_jellyfin(source, query=query)
    if stype == "dlna":
        servers = await network_sources.discover_dlna_servers()
        return {"source": source["name"], "type": "dlna", "folders": servers, "tracks": []}
    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tipo de fonte desconhecido.")


@app.get("/api/sources/dlna/discover")
async def sources_dlna_discover(_username: str = Depends(auth.require_auth)):
    servers = await network_sources.discover_dlna_servers()
    return {"servers": servers}


# --- Frontend SPA estático ---

if settings.frontend_dir.is_dir():
    app.mount("/assets", StaticFiles(directory=str(settings.frontend_dir)), name="static-frontend")


@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        return JSONResponse({"detail": "Endpoint não encontrado."}, status_code=404)
    candidate = (settings.frontend_dir / full_path).resolve()
    root_str = str(settings.frontend_dir)
    if full_path and str(candidate).startswith(root_str + os.sep) and candidate.is_file():
        return FileResponse(str(candidate))
    index_file = settings.frontend_dir / "index.html"
    if index_file.is_file():
        return FileResponse(str(index_file))
    return JSONResponse({"detail": "Frontend não encontrado."}, status_code=404)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.main:app", host=settings.host, port=settings.port, proxy_headers=True)
