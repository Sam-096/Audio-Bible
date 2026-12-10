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


class ChapterAudioOut(BaseModel):
    book_code: str
    chapter: int
    voice_id: str
    complete: bool  # all verses ready
    url_expires_in: int
    verses: list[VerseAudioOut]
