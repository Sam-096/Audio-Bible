from pydantic import BaseModel


class VoiceOut(BaseModel):
    voice_id: str
    name: str
    language: str
    description: str
    is_default: bool


class VerseAudioOut(BaseModel):
    verse: int
    status: str  # pending | processing | ready | failed
    url: str | None = None  # presigned, short-lived; only when ready
    duration_ms: int | None = None
    # Stable cache key for clients: changes whenever the audio content changes.
    cache_key: str


class VerseTimingOut(BaseModel):
    verse: int
    start_ms: int
    duration_ms: int


class ChapterFileOut(BaseModel):
    """The whole chapter as one continuous recording."""

    url: str
    # Stable cache key for clients: changes whenever any verse's audio changes.
    cache_key: str
    size: int
    duration_ms: int
    verses: list[VerseTimingOut]


class ChapterAudioOut(BaseModel):
    book_code: str
    chapter: int
    voice_id: str
    complete: bool  # all verses ready
    url_expires_in: int
    verses: list[VerseAudioOut]
    # Present once every verse is ready (chapter endpoint and voice navigation only).
    chapter_file: ChapterFileOut | None = None
