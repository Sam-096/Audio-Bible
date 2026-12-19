// Mirrors backend/app/schemas/*.py. Keep in sync with the FastAPI response models.

export type Testament = 'OT' | 'NT';

export interface Book {
  code: string;
  position: number;
  testament: Testament;
  name_te: string;
  name_en: string;
  chapter_count: number;
  /** Chapters that have Telugu text loaded on the server. */
  available_chapters: number[];
}

export interface Verse {
  number: number;
  text: string;
}

export interface Chapter {
  book_code: string;
  book_name_te: string;
  number: number;
  verse_count: number;
  previous: number | null;
  next: number | null;
  verses: Verse[];
}

export type AudioStatus = 'pending' | 'processing' | 'ready' | 'failed' | 'stale';

export interface VerseAudio {
  verse: number;
  status: AudioStatus;
  /** Presigned, short-lived. Present only when status === 'ready'. */
  url: string | null;
  duration_ms: number | null;
  /** Stable id for the audio content; changes when the audio is regenerated. */
  cache_key: string;
}

export interface VerseTiming {
  verse: number;
  start_ms: number;
  duration_ms: number;
}

/** The whole chapter as one continuous recording, with where each verse starts in it. */
export interface ChapterFile {
  url: string;
  /** Stable id for the audio content; changes when any verse's audio changes. */
  cache_key: string;
  size: number;
  duration_ms: number;
  verses: VerseTiming[];
}

export interface ChapterAudio {
  book_code: string;
  chapter: number;
  voice_id: string;
  complete: boolean;
  url_expires_in: number;
  verses: VerseAudio[];
  /** Present once every verse is ready (older servers never send it). */
  chapter_file?: ChapterFile | null;
}

export interface Voice {
  voice_id: string;
  name: string;
  language: string;
  description: string;
  is_default: boolean;
}

/** POST /api/v1/voice/navigate response (backend/app/api/voice.py). */
export interface VoiceNavigateResult {
  transcript: string;
  language_code: string | null;
  reference: {
    book_code: string;
    book_name_te: string;
    book_name_en: string;
    chapter: number;
    verse: number | null;
    matched: string;
  };
  /** False when the chapter's Telugu text isn't loaded on the server yet. */
  available: boolean;
  start_verse: number | null;
  audio: ChapterAudio | null;
}

/** Address of a chapter, e.g. { book: 'PSA', chapter: 23 }. */
export interface ChapterRef {
  book: string;
  chapter: number;
}

export function sameChapter(a: ChapterRef | null | undefined, b: ChapterRef | null | undefined) {
  return !!a && !!b && a.book === b.book && a.chapter === b.chapter;
}
