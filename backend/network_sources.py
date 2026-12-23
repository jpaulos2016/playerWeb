"""Módulo de fontes de rede: WebDAV/HTTP(S), Subsonic/Navidrome, Emby/Jellyfin e DLNA/UPnP."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import secrets
import socket
import xml.etree.ElementTree as ET
from typing import Any, List, Optional
from urllib.parse import quote, urljoin, urlparse

import httpx
from fastapi import HTTPException, Request, status
from fastapi.responses import StreamingResponse

from backend.config import settings

try:
    from cryptography.fernet import Fernet
except ImportError:  # pragma: no cover
    Fernet = None


def _get_fernet() -> Optional[Any]:
    if not settings.credential_key or Fernet is None:
        return None
    try:
        return Fernet(settings.credential_key.encode("utf-8"))
    except Exception:
        return None


def protect_secret(plain: str) -> str:
    if not plain:
        return ""
    f = _get_fernet()
    if f is None:
        return plain
    return "enc:" + f.encrypt(plain.encode("utf-8")).decode("ascii")


def reveal_secret(stored: str) -> str:
    if not stored:
        return ""
    if stored.startswith("enc:"):
        f = _get_fernet()
        if f is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="CREDENTIAL_KEY ausente para descriptografar credencial salva.",
            )
        return f.decrypt(stored[4:].encode("ascii")).decode("utf-8")
    return stored


def validate_source_url(raw_url: str) -> str:
    """Validação de URL com bloqueio de esquemas não-HTTP e metadados cloud (169.254.169.254)."""
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URL inválida. Use http:// ou https:// com host válido.",
        )

    host = parsed.hostname
    if host.lower() in {"metadata.google.internal", "metadata"}:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Host não permitido.")

    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
    except socket.gaierror as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Não foi possível resolver o host '{host}'.",
        ) from exc

    for info in infos:
        ip_str = info[4][0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if ip.is_link_local or ip_str == "169.254.169.254":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Endereço link-local bloqueado.")
        if ip.is_loopback and not settings.allow_loopback_network_sources:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Endereços loopback bloqueados (defina ALLOW_LOOPBACK_NETWORK_SOURCES=true se necessário).",
            )
        if ip.is_private and not settings.allow_private_network_sources:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Endereços de rede privada estão desabilitados na configuração.",
            )

    return raw_url.strip().rstrip("/")


async def test_and_list_webdav(source: dict[str, Any], subpath: str = "") -> dict[str, Any]:
    """Executa PROPFIND WebDAV em Depth: 1 e lista pastas e áudios."""
    base_url = validate_source_url(source["url"])
    target_url = base_url + ("/" + subpath.lstrip("/") if subpath else "/")
    auth = None
    if source.get("auth_user"):
        auth = (source["auth_user"], reveal_secret(source.get("auth_secret", "")))

    headers = {"Depth": "1", "Content-Type": "application/xml"}
    body = '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><displayname/><resourcetype/><getcontentlength/></prop></propfind>'
    timeout = httpx.Timeout(settings.network_http_timeout, connect=4.0)

    try:
        async with httpx.AsyncClient(timeout=timeout, auth=auth, verify=True) as client:
            resp = await client.request("PROPFIND", target_url, headers=headers, content=body)
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Falha ao conectar no servidor WebDAV: {exc}",
        ) from exc

    if resp.status_code in {401, 403}:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciais WebDAV recusadas.")
    if resp.status_code not in {200, 207}:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Servidor WebDAV retornou HTTP {resp.status_code}.",
        )

    folders: List[dict[str, Any]] = []
    tracks: List[dict[str, Any]] = []

    try:
        root = ET.fromstring(resp.text)
        ns = {"d": "DAV:"}
        base_path = urlparse(target_url).path.rstrip("/")
        for node in root.findall("d:response", ns):
            href = (node.findtext("d:href", default="", namespaces=ns) or "").strip()
            if not href:
                continue
            item_path = urlparse(href).path.rstrip("/")
            if item_path == base_path:
                continue
            name = (node.findtext(".//d:displayname", default="", namespaces=ns) or item_path.split("/")[-1]).strip()
            is_col = node.find(".//d:resourcetype/d:collection", ns) is not None
            full_url = urljoin(base_url + "/", href)
            if is_col:
                folders.append({"name": name, "url": full_url})
            else:
                ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
                if ext in settings.audio_extensions:
                    size_txt = node.findtext(".//d:getcontentlength", default="0", namespaces=ns) or "0"
                    tracks.append(
                        {
                            "id": hashlib.sha256(full_url.encode("utf-8")).hexdigest()[:16],
                            "title": name.rsplit(".", 1)[0],
                            "artist": source["name"],
                            "album": "WebDAV",
                            "format": ext.lstrip(".").upper(),
                            "size": int(size_txt) if size_txt.isdigit() else 0,
                            "duration": 0,
                            "source": "webdav",
                            "source_id": source["id"],
                            "remote_ref": full_url,
                        }
                    )
    except ET.ParseError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Resposta XML inválida do servidor WebDAV.",
        ) from exc

    return {"source": source["name"], "type": "webdav", "folders": folders, "tracks": tracks}


async def list_subsonic(source: dict[str, Any], query: str = "") -> dict[str, Any]:
    """Cliente API Subsonic / Navidrome (autenticação com salt + md5 token)."""
    base_url = validate_source_url(source["url"])
    user = source.get("auth_user", "")
    secret = reveal_secret(source.get("auth_secret", ""))
    salt = secrets.token_hex(6)
    token = hashlib.md5((secret + salt).encode("utf-8")).hexdigest()
    params = {
        "u": user,
        "t": token,
        "s": salt,
        "v": "1.16.1",
        "c": "JP-MusicPlayer",
        "f": "json",
    }
    endpoint = "/rest/search3.view" if query else "/rest/getRandomSongs.view"
    if query:
        params["query"] = query
        params["songCount"] = "50"
    else:
        params["size"] = "50"

    timeout = httpx.Timeout(settings.network_http_timeout, connect=4.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(base_url + endpoint, params=params)
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Falha ao conectar no servidor Subsonic/Navidrome: {exc}",
        ) from exc

    if resp.status_code != 200:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"HTTP {resp.status_code} no Subsonic.")

    payload = resp.json().get("subsonic-response", {})
    if payload.get("status") != "ok":
        err = payload.get("error", {}).get("message", "Erro de autenticação.")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=err)

    songs = (
        payload.get("searchResult3", {}).get("song", [])
        if query
        else payload.get("randomSongs", {}).get("song", [])
    )
    tracks = [
        {
            "id": str(s.get("id")),
            "title": s.get("title", "Sem título"),
            "artist": s.get("artist", "Artista Desconhecido"),
            "album": s.get("album", "Subsonic"),
            "duration": float(s.get("duration", 0) or 0),
            "format": (s.get("suffix") or "mp3").upper(),
            "bitrate": int(s.get("bitRate", 0) or 0),
            "size": int(s.get("size", 0) or 0),
            "source": "subsonic",
            "source_id": source["id"],
            "remote_ref": str(s.get("id")),
        }
        for s in songs
    ]
    return {"source": source["name"], "type": "subsonic", "folders": [], "tracks": tracks}


async def list_jellyfin(source: dict[str, Any], query: str = "") -> dict[str, Any]:
    """Cliente API Emby / Jellyfin usando token de API."""
    base_url = validate_source_url(source["url"])
    api_key = reveal_secret(source.get("auth_secret", ""))
    headers = {"X-Emby-Token": api_key, "Accept": "application/json"}
    params: dict[str, str] = {
        "IncludeItemTypes": "Audio",
        "Recursive": "true",
        "Limit": "60",
        "Fields": "MediaSources,RunTimeTicks",
    }
    if query:
        params["SearchTerm"] = query

    timeout = httpx.Timeout(settings.network_http_timeout, connect=4.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, headers=headers) as client:
            resp = await client.get(base_url + "/Items", params=params)
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Falha ao conectar no servidor Jellyfin/Emby: {exc}",
        ) from exc

    if resp.status_code in {401, 403}:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="API Key Jellyfin/Emby inválida.")
    if resp.status_code != 200:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"HTTP {resp.status_code} no Jellyfin/Emby.")

    items = resp.json().get("Items") or []
    tracks = [
        {
            "id": str(it.get("Id")),
            "title": it.get("Name", "Sem título"),
            "artist": ", ".join(it.get("Artists") or []) or it.get("AlbumArtist") or "Desconhecido",
            "album": it.get("Album") or "Jellyfin",
            "duration": round(float(it.get("RunTimeTicks", 0) or 0) / 10_000_000, 2),
            "format": ((it.get("Container") or "mp3").split(",")[0]).upper(),
            "source": "jellyfin",
            "source_id": source["id"],
            "remote_ref": str(it.get("Id")),
        }
        for it in items
    ]
    return {"source": source["name"], "type": "jellyfin", "folders": [], "tracks": tracks}


async def proxy_remote_stream(source: dict[str, Any], remote_ref: str, request: Request) -> StreamingResponse:
    """Faz proxy de streaming de áudio remoto mantendo suporte a HTTP Range e sem expor credenciais."""
    base_url = validate_source_url(source["url"])
    stype = source["source_type"]
    headers: dict[str, str] = {}
    auth = None
    params: dict[str, str] = {}

    if "range" in request.headers:
        headers["Range"] = request.headers["range"]

    if stype == "webdav":
        target_url = validate_source_url(remote_ref)
        if urlparse(target_url).netloc != urlparse(base_url).netloc:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Host de streaming divergente da fonte.")
        if source.get("auth_user"):
            auth = (source["auth_user"], reveal_secret(source.get("auth_secret", "")))
    elif stype == "subsonic":
        salt = secrets.token_hex(6)
        secret = reveal_secret(source.get("auth_secret", ""))
        token = hashlib.md5((secret + salt).encode("utf-8")).hexdigest()
        target_url = f"{base_url}/rest/stream.view"
        params = {
            "u": source.get("auth_user", ""),
            "t": token,
            "s": salt,
            "v": "1.16.1",
            "c": "JP-MusicPlayer",
            "id": remote_ref,
        }
    elif stype == "jellyfin":
        target_url = f"{base_url}/Audio/{quote(remote_ref, safe='')}/universal"
        headers["X-Emby-Token"] = reveal_secret(source.get("auth_secret", ""))
        params = {"static": "true"}
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Tipo de fonte não suporta streaming direto.")

    client = httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=5.0), auth=auth, follow_redirects=True)
    try:
        req = client.build_request("GET", target_url, headers=headers, params=params)
        upstream = await client.send(req, stream=True)
    except httpx.RequestError as exc:
        await client.aclose()
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Erro ao transmitir faixa remota: {exc}") from exc

    if upstream.status_code >= 400:
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(status_code=upstream.status_code, detail="Servidor remoto recusou o streaming.")

    passthrough = {}
    for h in ("content-length", "content-range", "accept-ranges"):
        if h in upstream.headers:
            passthrough[h] = upstream.headers[h]
    content_type = upstream.headers.get("content-type", "audio/mpeg")

    async def _body():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        _body(),
        status_code=upstream.status_code,
        media_type=content_type,
        headers=passthrough,
    )


async def discover_dlna_servers(timeout_sec: float = 2.0) -> List[dict[str, str]]:
    """Descoberta SSDP leve para servidores de mídia DLNA/UPnP na LAN."""
    msg = (
        "M-SEARCH * HTTP/1.1\r\n"
        "HOST: 239.255.255.250:1900\r\n"
        'MAN: "ssdp:discover"\r\n'
        "MX: 1\r\n"
        "ST: urn:schemas-upnp-org:device:MediaServer:1\r\n\r\n"
    ).encode("utf-8")

    def _scan() -> List[dict[str, str]]:
        found: dict[str, dict[str, str]] = {}
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        sock.settimeout(timeout_sec)
        try:
            sock.sendto(msg, ("239.255.255.250", 1900))
            while True:
                try:
                    data, addr = sock.recvfrom(4096)
                except socket.timeout:
                    break
                text = data.decode("utf-8", errors="ignore")
                location = ""
                server_name = ""
                for line in text.splitlines():
                    low = line.lower()
                    if low.startswith("location:"):
                        location = line.split(":", 1)[1].strip()
                    elif low.startswith("server:"):
                        server_name = line.split(":", 1)[1].strip()
                if location and location not in found:
                    found[location] = {
                        "ip": addr[0],
                        "location": location,
                        "server": server_name or "Servidor DLNA",
                    }
        except OSError:
            pass
        finally:
            sock.close()
        return list(found.values())

    return await asyncio.to_thread(_scan)
