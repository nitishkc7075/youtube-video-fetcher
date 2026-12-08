import asyncio
import ipaddress
import os
import re
import socket
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import AsyncIterator
from urllib.parse import parse_qs, unquote, urlparse
from uuid import uuid4

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from lib.db import db
from models.videofetch import (
    DownloadRequest,
    FetchRequest,
    HealthResponse,
    HistoryClearResponse,
    HistoryRecord,
    VideoMetadata,
)

router = APIRouter()

MAX_MEDIA_BYTES = 50 * 1024 * 1024
REQUEST_TIMEOUT = httpx.Timeout(connect=5.0, read=20.0, write=10.0, pool=5.0)
DEFAULT_MEDIA_HOSTS = {
    "commondatastorage.googleapis.com",
    "filesamples.com",
    "storage.googleapis.com",
}
PRIVATE_NETWORKS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
)
RATE_LIMITS = {"fetch": (30, 60), "download": (10, 60)}
_request_buckets: dict[str, deque[float]] = defaultdict(deque)


def _configured_media_hosts() -> set[str]:
    configured = os.getenv("AUTHORIZED_MEDIA_HOSTS", "")
    hosts = {host.strip().lower().rstrip(".") for host in configured.split(",") if host.strip()}
    return hosts or DEFAULT_MEDIA_HOSTS


def _client_key(request: Request, operation: str) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    address = forwarded.split(",")[0].strip() or (request.client.host if request.client else "unknown")
    return f"{operation}:{address}"


def _enforce_rate_limit(request: Request, operation: str) -> None:
    limit, window = RATE_LIMITS[operation]
    now = time.monotonic()
    bucket = _request_buckets[_client_key(request, operation)]
    while bucket and now - bucket[0] > window:
        bucket.popleft()
    if len(bucket) >= limit:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Please try again shortly.")
    bucket.append(now)


def _parse_url(raw_url: str) -> tuple[str, str]:
    try:
        parsed = urlparse(raw_url.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Enter a valid URL.") from exc
    if parsed.scheme.lower() != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="Only secure HTTPS URLs without embedded credentials are accepted.")
    if parsed.fragment:
        parsed = parsed._replace(fragment="")
    return parsed.geturl(), parsed.hostname.lower().rstrip(".")


def _is_private_ip(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
        return any(address in network for network in PRIVATE_NETWORKS) or address.is_loopback or address.is_private
    except ValueError:
        return False


async def _assert_public_host(host: str) -> None:
    if host in {"localhost", "localhost.localdomain"} or _is_private_ip(host):
        raise HTTPException(status_code=400, detail="Private and local network addresses are not allowed.")
    try:
        records = await asyncio.to_thread(socket.getaddrinfo, host, None, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail="The source host could not be resolved.") from exc
    if not records or any(_is_private_ip(record[4][0]) for record in records):
        raise HTTPException(status_code=400, detail="The source host resolves to a private network.")


def _youtube_video_id(url: str) -> str | None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if host == "youtu.be":
        candidate = parsed.path.strip("/").split("/")[0]
        return candidate if re.fullmatch(r"[A-Za-z0-9_-]{6,20}", candidate or "") else None
    if host not in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"}:
        return None
    if parsed.path == "/watch":
        candidate = parse_qs(parsed.query).get("v", [""])[0]
        return candidate if re.fullmatch(r"[A-Za-z0-9_-]{6,20}", candidate or "") else None
    if parsed.path.startswith("/shorts/") or parsed.path.startswith("/embed/"):
        candidate = parsed.path.split("/")[2] if len(parsed.path.split("/")) > 2 else ""
        return candidate if re.fullmatch(r"[A-Za-z0-9_-]{6,20}", candidate or "") else None
    return None


def _safe_filename(value: str | None, fallback: str) -> str:
    name = unquote(value or fallback).strip()
    name = re.sub(r"[^A-Za-z0-9._ -]+", "", name).strip(" .")
    return (name[:120] or fallback) if name else fallback


async def _youtube_metadata(source_url: str, video_id: str) -> VideoMetadata:
    endpoint = "https://www.youtube.com/oembed"
    params = {"url": source_url, "format": "json"}
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=False) as client:
            response = await client.get(endpoint, params=params)
            response.raise_for_status()
            payload = response.json()
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in {400, 404}:
            raise HTTPException(
                status_code=404,
                detail="This YouTube video is unavailable, private, deleted, or restricted.",
            ) from exc
        raise HTTPException(status_code=502, detail="YouTube public metadata is temporarily unavailable.") from exc
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="YouTube public metadata is temporarily unavailable.") from exc
    title = str(payload.get("title") or "Untitled YouTube video")
    return VideoMetadata(
        source_url=source_url,
        source_kind="youtube",
        title=title,
        thumbnail=payload.get("thumbnail_url") or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        channel=payload.get("author_name") or "YouTube creator",
        duration=None,
        video_id=video_id,
        embed_url=f"https://www.youtube-nocookie.com/embed/{video_id}",
        metadata_source="youtube_oembed",
        notice="Public no-key metadata is loaded here. Duration is retrieved client-side from the official YouTube IFrame Player API when the player exposes it.",
    )


async def _inspect_media(source_url: str, host: str) -> tuple[str, str, int | None]:
    if host not in _configured_media_hosts():
        raise HTTPException(
            status_code=403,
            detail="This host is not on the authorized media allowlist. Use a permitted direct media URL.",
        )
    await _assert_public_host(host)
    headers = {"User-Agent": "VideoFetch/1.0 authorized-media-client"}
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=False, headers=headers) as client:
            response = await client.head(source_url)
            if response.status_code == 405:
                response = await client.get(source_url, headers={**headers, "Range": "bytes=0-0"})
                await response.aclose()
            if response.is_redirect or response.is_error:
                raise HTTPException(status_code=400, detail="The media source did not authorize access.")
            content_type = response.headers.get("content-type", "application/octet-stream").split(";")[0].lower()
            content_length_raw = response.headers.get("content-length")
            content_length = int(content_length_raw) if content_length_raw and content_length_raw.isdigit() else None
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="The media source could not be reached safely.") from exc
    if not (content_type.startswith("video/") or content_type.startswith("audio/") or content_type == "application/octet-stream"):
        raise HTTPException(status_code=415, detail="Only permitted audio or video media types are supported.")
    if content_length is not None and content_length > MAX_MEDIA_BYTES:
        raise HTTPException(status_code=413, detail="The media file exceeds the 50 MB safety limit.")
    path_name = PurePosixPath(urlparse(source_url).path).name or "authorized-media"
    return content_type, _safe_filename(path_name, "authorized-media"), content_length


@router.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        metadata_mode="public YouTube oEmbed; no API key",
        authorized_media_hosts=sorted(_configured_media_hosts()),
    )


@router.post("/fetch", response_model=VideoMetadata)
async def fetch_metadata(payload: FetchRequest, request: Request) -> VideoMetadata:
    _enforce_rate_limit(request, "fetch")
    source_url, host = _parse_url(payload.url)
    video_id = _youtube_video_id(source_url)
    if host in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be"} and not video_id:
        raise HTTPException(status_code=400, detail="Enter a valid YouTube watch, shortened, or Shorts URL.")
    if video_id:
        return await _youtube_metadata(source_url, video_id)
    content_type, filename, _ = await _inspect_media(source_url, host)
    media_kind = "audio" if content_type.startswith("audio/") else "video"
    return VideoMetadata(
        source_url=source_url,
        source_kind="authorized_direct",
        title=filename.rsplit(".", 1)[0].replace("_", " ").replace("-", " ").title(),
        channel="Authorized source",
        content_type=content_type,
        filename=filename,
        metadata_source="direct_media_headers",
        notice=f"This {media_kind} source passed the configured host allowlist and public-network checks.",
    )


@router.post("/download")
async def download_media(payload: DownloadRequest, request: Request) -> StreamingResponse:
    _enforce_rate_limit(request, "download")
    source_url, host = _parse_url(payload.url)
    if _youtube_video_id(source_url):
        raise HTTPException(status_code=403, detail="YouTube downloads are disabled. Use the official embed preview.")
    content_type, source_filename, content_length = await _inspect_media(source_url, host)
    filename = _safe_filename(payload.filename, source_filename)
    if "." not in filename:
        extension = ".mp3" if content_type.startswith("audio/") else ".mp4"
        filename = f"{filename}{extension}"
    record_id = str(uuid4())
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    }
    if content_length is not None:
        headers["Content-Length"] = str(content_length)

    async def media_stream() -> AsyncIterator[bytes]:
        total = 0
        client_headers = {"User-Agent": "VideoFetch/1.0 authorized-media-client"}
        try:
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=False, headers=client_headers) as client:
                async with client.stream("GET", source_url) as response:
                    if response.is_redirect or response.is_error:
                        return
                    async for chunk in response.aiter_bytes(64 * 1024):
                        total += len(chunk)
                        if total > MAX_MEDIA_BYTES:
                            return
                        yield chunk
        finally:
            if total <= MAX_MEDIA_BYTES and total > 0:
                await db.download_history.insert_one(
                    HistoryRecord(
                        id=record_id,
                        source_url=source_url,
                        filename=filename,
                        content_type=content_type,
                        bytes_downloaded=total,
                        created_at=datetime.now(timezone.utc),
                    ).model_dump()
                )

    return StreamingResponse(media_stream(), media_type=content_type, headers=headers)


@router.get("/history", response_model=list[HistoryRecord])
async def get_history() -> list[HistoryRecord]:
    documents = await db.download_history.find().sort("created_at", -1).limit(50).to_list(50)
    return [HistoryRecord(**document) for document in documents]


@router.delete("/history", response_model=HistoryClearResponse)
async def clear_history() -> HistoryClearResponse:
    result = await db.download_history.delete_many({})
    return HistoryClearResponse(cleared=result.deleted_count)
