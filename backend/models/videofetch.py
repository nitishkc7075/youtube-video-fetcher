from datetime import datetime
from typing import Optional
from uuid import uuid4

from pydantic import BaseModel, Field


class FetchRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)


class VideoMetadata(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    source_url: str
    source_kind: str
    title: str
    thumbnail: Optional[str] = None
    channel: Optional[str] = None
    duration: Optional[str] = None
    video_id: Optional[str] = None
    embed_url: Optional[str] = None
    content_type: Optional[str] = None
    filename: Optional[str] = None
    metadata_source: str
    notice: Optional[str] = None


class DownloadRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    filename: Optional[str] = Field(default=None, max_length=160)


class HistoryRecord(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    source_url: str
    filename: str
    content_type: str
    bytes_downloaded: int = 0
    created_at: datetime


class HistoryClearResponse(BaseModel):
    cleared: int


class HealthResponse(BaseModel):
    status: str
    metadata_mode: str
    authorized_media_hosts: list[str]
