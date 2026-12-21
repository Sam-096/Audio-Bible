import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { NativeAudio } from '@capgo/native-audio';

import { ApiError } from '../../../core/api/api-client.service';
import {
  ChapterAudio,
  ChapterFile,
  ChapterRef,
  VerseAudio,
  VerseTiming,
  sameChapter,
} from '../../../core/models/api.models';
import { SettingsService } from '../../../core/settings/settings.service';
import { JsonStore } from '../../../core/storage/json-store.service';
import { environment } from '../../../../environments/environment';
import { BibleRepository } from '../../bible-reader/data/bible.repository';
import { AudioRepository } from '../data/audio.repository';
import { AudioCacheService } from './audio-cache.service';
import { PlaybackService } from './playback-service.plugin';

export type PlayerStatus =
  | 'idle'
  | 'loading'
  | 'waiting'
  | 'playing'
  | 'paused'
  | 'error'
  /** The server has no recording for this chapter yet: a calm read-along state, not a failure. */
  | 'unavailable';

/** Why playback stopped, so the UI can say it in the listener's language. */
export type PlayerErrorKind = 'offline' | 'failed' | 'slow';

export interface PlayerSession {
  ref: ChapterRef;
  bookName: string;
  /** Verse numbers of the chapter, in order (from the chapter text). */
  verses: number[];
}

/** Thrown inside a superseded playback operation; never surfaces to the UI. */
class Superseded extends Error {}

/** The chapter (or this verse) has no audio on the server and none can be generated. */
class NoAudio extends Error {}

class PlaybackFailure extends Error {
  constructor(readonly kind: PlayerErrorKind) {
    super(kind);
  }
}

const POLL_INTERVAL_MS = 2_000;
const MAX_WAIT_MS = 120_000;
/** Refresh presigned URLs this long before they actually expire. */
const URL_SAFETY_MARGIN_MS = 60_000;
const PREFETCH_AHEAD = 2;
/** After a seek, ignore position events that still report the old place for this long. */
const SEEK_SETTLE_MS = 600;
/** A 'no audio yet' verdict is re-checked after this long: recordings are added over time. */
const SILENT_TTL_MS = 10 * 60_000;

/**
 * Chapter player on top of @capgo/native-audio (native MediaPlayer / AVAudioPlayer, which keep
 * playing when the WebView is backgrounded; HTMLAudio in the browser preview).
 *
 * - When the server offers the whole chapter as one recording (`chapter_file`), it is downloaded
 *   once and played straight through: no fetch or gap between verses. The current verse follows
 *   the playback position; previous / next / tapping a verse seek within the same file.
 * - Otherwise (older server, chapter not fully recorded yet) it plays one verse MP3 at a time and
 *   auto-advances on the plugin's `complete` event.
 * - At the end of a chapter it continues (if enabled) into the next chapter that has text.
 * - Audio is resolved through AudioCacheService: from disk if cached, else downloaded and saved.
 * - Verses still being synthesised on the server are polled until ready ('waiting' status).
 * - The chapter's playlist is persisted, so cached verses still play offline.
 */
@Injectable({ providedIn: 'root' })
export class AudioPlayerService {
  private readonly settings = inject(SettingsService);
  private readonly audioRepo = inject(AudioRepository);
  private readonly bible = inject(BibleRepository);
  private readonly cache = inject(AudioCacheService);
  private readonly store = inject(JsonStore);

  // ---- public state ---------------------------------------------------------------------------
  readonly session = signal<PlayerSession | null>(null);
  readonly currentVerse = signal<number | null>(null);
  readonly status = signal<PlayerStatus>('idle');
  readonly error = signal<PlayerErrorKind | null>(null);
  /** Chapters the server had no audio for, keyed book/chapter, with when that was seen. */
  readonly silentChapters = signal<ReadonlyMap<string, number>>(new Map());
  /** Seconds into the current verse / its length. */
  readonly position = signal(0);
  readonly duration = signal(0);
  /** Set when auto-continue moved playback to another chapter, so the reader can follow. */
  readonly followRequest = signal<ChapterRef | null>(null);

  readonly isPlaying = computed(() => this.status() === 'playing');
  readonly isBusy = computed(() => this.status() === 'loading' || this.status() === 'waiting');
  readonly hasPrevious = computed(() => this.indexOfCurrent() > 0);
  readonly hasNext = computed(() => {
    const s = this.session();
    return !!s && this.indexOfCurrent() < s.verses.length - 1;
  });
  readonly progress = computed(() => {
    const d = this.duration();
    return d > 0 ? Math.min(1, this.position() / d) : 0;
  });

  // ---- internals ------------------------------------------------------------------------------
  private playlist: ChapterAudio | null = null;
  private playlistFetchedAt = 0;
  private assetId: string | null = null;
  /** Incremented by every user/auto action; async work for an older token is abandoned. */
  private opToken = 0;
  private configured: Promise<void> | null = null;
  /** Set while the loaded asset is a whole-chapter recording. */
  private chapterAsset: { ref: ChapterRef; timings: VerseTiming[] } | null = null;
  private seekSettle: { verse: number; until: number } | null = null;
  private serviceRunning = false;

  constructor() {
    if (typeof window !== 'undefined') window.addEventListener('online', () => this.onOnline());
    // Apply speed changes to the verse that is currently loaded.
    effect(() => {
      const rate = this.settings.speed();
      const id = untracked(() => this.assetId);
      if (id) void NativeAudio.setRate({ assetId: id, rate }).catch(() => undefined);
    });
  }

  // ---- commands -------------------------------------------------------------------------------

  /** Start (or restart) a chapter at the given verse. */
  async playChapter(session: PlayerSession, startVerse?: number): Promise<void> {
    if (!session.verses.length) return;
    const switching = !sameChapter(this.session()?.ref, session.ref);
    this.session.set(session);
    if (switching) {
      this.playlist = null;
      this.playlistFetchedAt = 0;
    }
    const verse =
      startVerse && session.verses.includes(startVerse) ? startVerse : session.verses[0];
    await this.playVerse(verse);
  }

  async toggle(): Promise<void> {
    const id = this.assetId;
    switch (this.status()) {
      case 'playing':
        if (id) await NativeAudio.pause({ assetId: id }).catch(() => undefined);
        this.status.set('paused');
        return;
      case 'paused':
        if (id) {
          try {
            await NativeAudio.resume({ assetId: id });
            await NativeAudio.setRate({ assetId: id, rate: this.settings.speed() }).catch(
              () => undefined,
            );
            this.status.set('playing');
            return;
          } catch {
            /* asset was released (e.g. by the OS): replay the verse below */
          }
        }
        break;
      case 'loading':
      case 'waiting':
        return;
    }
    const verse = this.currentVerse();
    if (this.session() && verse) await this.playVerse(verse);
  }

  async next(): Promise<void> {
    const s = this.session();
    const i = this.indexOfCurrent();
    if (s && i >= 0 && i < s.verses.length - 1) await this.playVerse(s.verses[i + 1]);
  }

  /** Previous verse; restarts the current one if more than 3 s in. */
  async previous(): Promise<void> {
    const s = this.session();
    const i = this.indexOfCurrent();
    if (!s || i < 0) return;
    if (this.position() > 3 || i === 0) await this.playVerse(s.verses[i]);
    else await this.playVerse(s.verses[i - 1]);
  }

  async jumpTo(verse: number): Promise<void> {
    if (this.session()?.verses.includes(verse)) await this.playVerse(verse);
  }

  /** Called when the device comes back online: resume a listener who was cut off. */
  private onOnline(): void {
    if (this.status() === 'error' && this.error() === 'offline' && this.session())
      void this.retry();
  }

  async retry(): Promise<void> {
    const v = this.currentVerse();
    if (v) await this.playVerse(v, true);
  }

  async stop(): Promise<void> {
    this.opToken++;
    await this.releaseAsset();
    await this.stopService();
    this.session.set(null);
    this.currentVerse.set(null);
    this.status.set('idle');
    this.error.set(null);
    this.position.set(0);
    this.duration.set(0);
    this.playlist = null;
  }

  /** True when the server is known to have no audio for this chapter. */
  isSilent(ref: ChapterRef | null | undefined): boolean {
    if (!ref) return false;
    const seen = this.silentChapters().get(`${ref.book}/${ref.chapter}`);
    return seen !== undefined && Date.now() - seen < SILENT_TTL_MS;
  }

  private markSilent(ref: ChapterRef): void {
    const next = new Map(this.silentChapters());
    next.set(`${ref.book}/${ref.chapter}`, Date.now());
    this.silentChapters.set(next);
  }

  private clearSilent(ref: ChapterRef): void {
    const key = `${ref.book}/${ref.chapter}`;
    if (!this.silentChapters().has(key)) return;
    const next = new Map(this.silentChapters());
    next.delete(key);
    this.silentChapters.set(next);
  }

  // ---- playback pipeline ----------------------------------------------------------------------

  private async playVerse(verse: number, retryFailed = false): Promise<void> {
    const token = ++this.opToken;
    const session = this.session();
    if (!session) return;

    // The chapter recording is already loaded: moving to another verse is just a seek.
    const loaded = this.chapterAsset;
    const timing = loaded?.timings.find((t) => t.verse === verse);
    if (loaded && timing && this.assetId && !retryFailed && sameChapter(loaded.ref, session.ref)) {
      try {
        await this.seekWithinChapter(this.assetId, timing);
        return;
      } catch (err) {
        if (token !== this.opToken) return;
        console.warn('[player] seek failed; reloading the chapter', err);
      }
    }

    let chapterError: unknown = null;
    this.currentVerse.set(verse);
    this.error.set(null);
    this.status.set('loading');
    this.position.set(0);
    this.duration.set(0);

    try {
      await this.ensureConfigured();
      await this.releaseAsset();

      // The whole-chapter recording first; if it can't be fetched or started, fall back to
      // playing verse by verse rather than failing the listener.
      let chapter: { file: ChapterFile; uri: string } | null = null;
      try {
        chapter = await this.resolveChapterFile(session, token, retryFailed);
        this.check(token);
        if (chapter) {
          await this.startChapterFile(session, chapter.file, chapter.uri, verse, token);
          return;
        }
      } catch (err) {
        if (err instanceof Superseded || token !== this.opToken) throw err;
        if (!chapter) throw err; // no playlist at all (offline with nothing saved)
        console.warn('[player] chapter recording failed; playing verse by verse', err);
        chapterError = err;
        await this.releaseAsset();
        this.check(token);
      }

      const { uri, entry } = await this.resolveVerse(session, verse, token, retryFailed);
      this.check(token);

      const assetId = `${session.ref.book}-${session.ref.chapter}-${verse}-${token}`;
      await NativeAudio.preload({
        assetId,
        assetPath: uri,
        isUrl: true,
        notificationMetadata: {
          title: `${session.bookName} ${session.ref.chapter}:${verse}`,
          artist: 'Speak Lord',
          album: session.bookName,
        },
      });
      if (token !== this.opToken) {
        await NativeAudio.unload({ assetId }).catch(() => undefined);
        return;
      }
      this.assetId = assetId;
      await this.startService(session, verse);
      await NativeAudio.play({ assetId });
      await NativeAudio.setRate({ assetId, rate: this.settings.speed() }).catch(() => undefined);
      this.check(token);

      this.duration.set(entry.duration_ms ? entry.duration_ms / 1000 : 0);
      this.status.set('playing');
      this.prefetchAfter(session, verse);
    } catch (err) {
      if (err instanceof Superseded || token !== this.opToken) return;
      // No verse audio either, but the chapter has a recording that failed to load: that is a
      // network problem to retry, not a chapter without audio.
      if (err instanceof NoAudio && chapterError) err = chapterError;
      if (err instanceof NoAudio) {
        this.markSilent(session.ref);
        this.status.set('unavailable');
        return;
      }
      console.error('[player] verse failed', verse, err);
      this.status.set('error');
      this.error.set(
        err instanceof PlaybackFailure
          ? err.kind
          : (err instanceof ApiError && (err.kind === 'offline' || err.kind === 'timeout')) ||
              (typeof navigator !== 'undefined' && navigator.onLine === false)
            ? 'offline'
            : 'failed',
      );
    }
  }

  /**
   * The whole-chapter recording, if the server offers one: from disk when cached (works offline),
   * else downloaded now. Null means play verse by verse.
   */
  private async resolveChapterFile(
    session: PlayerSession,
    token: number,
    retryFailed: boolean,
  ): Promise<{ file: ChapterFile; uri: string } | null> {
    await this.loadPersistedPlaylist(session.ref);
    this.check(token);
    if (retryFailed || !this.playlistFetchedAt || this.urlsExpired()) {
      try {
        await this.refreshPlaylist(session.ref, retryFailed);
      } catch (err) {
        if (!this.playlist) throw err; // offline with nothing saved
      }
      this.check(token);
    }
    const file = this.playlist?.chapter_file;
    if (!file?.verses.length) return null;
    const cached = await this.cache.cachedUri(file.cache_key);
    if (cached) return { file, uri: cached };
    return { file, uri: await this.cache.resolveChapter(file) };
  }

  private async startChapterFile(
    session: PlayerSession,
    file: ChapterFile,
    uri: string,
    verse: number,
    token: number,
  ): Promise<void> {
    const timing = file.verses.find((t) => t.verse === verse) ?? file.verses[0];
    const assetId = `${session.ref.book}-${session.ref.chapter}-chapter-${token}`;
    await NativeAudio.preload({
      assetId,
      assetPath: uri,
      isUrl: true,
      notificationMetadata: {
        title: `${session.bookName} ${session.ref.chapter}`,
        artist: 'Speak Lord',
        album: session.bookName,
      },
    });
    if (token !== this.opToken) {
      await NativeAudio.unload({ assetId }).catch(() => undefined);
      return;
    }
    this.assetId = assetId;
    this.chapterAsset = { ref: session.ref, timings: file.verses };
    await this.startService(session, timing.verse);
    // From the first verse, start at the very beginning: the reader announces the chapter first.
    const at = timing === file.verses[0] ? 0 : timing.start_ms / 1000;
    this.seekSettle = { verse: timing.verse, until: Date.now() + SEEK_SETTLE_MS };
    await NativeAudio.play({ assetId, time: at });
    await NativeAudio.setRate({ assetId, rate: this.settings.speed() }).catch(() => undefined);
    this.check(token);
    this.applyChapterTime(at);
    this.status.set('playing');
  }

  private async seekWithinChapter(assetId: string, timing: VerseTiming): Promise<void> {
    const at = timing.start_ms / 1000;
    this.error.set(null);
    this.seekSettle = { verse: timing.verse, until: Date.now() + SEEK_SETTLE_MS };
    await NativeAudio.setCurrentTime({ assetId, time: at });
    if (this.status() !== 'playing') {
      await NativeAudio.resume({ assetId });
      await NativeAudio.setRate({ assetId, rate: this.settings.speed() }).catch(() => undefined);
    }
    this.applyChapterTime(at);
    this.status.set('playing');
  }

  /** Maps a position in the chapter recording to the current verse and its own progress. */
  private applyChapterTime(seconds: number): void {
    const timings = this.chapterAsset?.timings;
    if (!timings?.length) return;
    const ms = seconds * 1000 + 30; // round a seek target landing a hair early into its verse
    let current = timings[0];
    for (const t of timings) {
      if (t.start_ms <= ms) current = t;
      else break;
    }
    // For a moment after a seek, the plugin may still report the old position: ignore those.
    const settle = this.seekSettle;
    if (settle && Date.now() >= settle.until) this.seekSettle = null;
    else if (settle && current.verse !== settle.verse) return;
    if (this.currentVerse() !== current.verse) this.currentVerse.set(current.verse);
    this.position.set(Math.max(0, seconds - current.start_ms / 1000));
    this.duration.set(current.duration_ms / 1000);
  }

  /** Returns a playable URI for a verse, waiting for server-side synthesis if necessary. */
  private async resolveVerse(
    session: PlayerSession,
    verse: number,
    token: number,
    retryFailed: boolean,
  ): Promise<{ uri: string; entry: VerseAudio }> {
    await this.loadPersistedPlaylist(session.ref);
    this.check(token);

    // A playlist restored from disk may be outdated (text edited, server voice switched, e.g. to
    // Sarvam). Refresh it once per chapter when online; offline, keep using the saved one.
    if (this.playlist && !this.playlistFetchedAt) {
      await this.refreshPlaylist(session.ref, false).catch(() => undefined);
      this.check(token);
    }

    // 1) Already on disk? Play it, no network needed.
    const known = this.findEntry(verse);
    if (known && !retryFailed) {
      const cached = await this.cache.cachedUri(known.cache_key);
      if (cached) return { uri: cached, entry: known };
    }

    // 2) Fresh playlist (generate=true queues synthesis), then poll until this verse is ready.
    const started = Date.now();
    let forceRefresh = retryFailed || !known || known.status !== 'ready' || this.urlsExpired();
    for (;;) {
      if (forceRefresh) {
        await this.refreshPlaylist(session.ref, retryFailed);
        retryFailed = false;
        this.check(token);
      }
      const entry = this.findEntry(verse);
      if (!entry) throw new NoAudio();
      if (entry.status === 'ready' && entry.url) {
        try {
          return { uri: await this.cache.resolve(entry), entry };
        } catch (err) {
          // Presigned URL may have expired mid-session: refresh once and retry.
          if (forceRefresh) throw err;
          forceRefresh = true;
          continue;
        }
      }
      if (entry.status === 'failed') {
        throw new PlaybackFailure('failed');
      }
      // pending / processing / stale (text changed; regenerated by the worker or the batch job)
      if (Date.now() - started > MAX_WAIT_MS) {
        throw new PlaybackFailure('slow');
      }
      this.status.set('waiting');
      await delay(POLL_INTERVAL_MS);
      this.check(token);
      forceRefresh = true;
    }
  }

  private async refreshPlaylist(ref: ChapterRef, retryFailed: boolean): Promise<void> {
    const voice = environment.defaultVoice;
    const playlist = await this.audioRepo.chapterAudio(ref.book, ref.chapter, voice, retryFailed);
    this.playlist = playlist;
    this.playlistFetchedAt = Date.now();
    if (playlist.verses.length) this.clearSilent(ref);
    void this.store.set(this.playlistKey(ref), playlist);
  }

  private async loadPersistedPlaylist(ref: ChapterRef): Promise<void> {
    if (this.playlist) return;
    const saved = await this.store.get<ChapterAudio>(this.playlistKey(ref));
    if (saved && sameChapter({ book: saved.book_code, chapter: saved.chapter }, ref)) {
      this.playlist = saved;
      this.playlistFetchedAt = 0; // its URLs are presumed expired
    }
  }

  private playlistKey(ref: ChapterRef): string {
    return `audio.${ref.book}.${ref.chapter}.${environment.defaultVoice || 'server-default'}`;
  }

  private urlsExpired(): boolean {
    if (!this.playlist || !this.playlistFetchedAt) return true;
    const ttl = this.playlist.url_expires_in * 1000;
    return Date.now() > this.playlistFetchedAt + ttl - URL_SAFETY_MARGIN_MS;
  }

  private findEntry(verse: number): VerseAudio | undefined {
    return this.playlist?.verses.find((v) => v.verse === verse);
  }

  private prefetchAfter(session: PlayerSession, verse: number): void {
    if (this.urlsExpired()) return;
    const i = session.verses.indexOf(verse);
    for (const v of session.verses.slice(i + 1, i + 1 + PREFETCH_AHEAD)) {
      const entry = this.findEntry(v);
      if (entry) this.cache.prefetch(entry);
    }
  }

  // ---- end of verse / chapter -----------------------------------------------------------------

  private async onVerseComplete(assetId: string): Promise<void> {
    if (assetId !== this.assetId) return;
    const s = this.session();
    const i = this.indexOfCurrent();
    if (!s) return;
    // Verse-by-verse mode: on to the next verse. A chapter recording ending is the chapter's end.
    if (!this.chapterAsset && i >= 0 && i < s.verses.length - 1) {
      await this.playVerse(s.verses[i + 1]);
      return;
    }
    // End of chapter.
    const nextRef = this.settings.autoContinue()
      ? this.bible.nextAvailable(s.ref.book, s.ref.chapter)
      : null;
    if (!nextRef) {
      await this.finishChapter();
      return;
    }
    const token = ++this.opToken;
    try {
      this.status.set('loading');
      const { data: chapter } = await this.bible.loadChapter(nextRef.book, nextRef.chapter);
      this.check(token);
      const book = this.bible.bookByCode(nextRef.book);
      this.followRequest.set(nextRef);
      await this.playChapter({
        ref: nextRef,
        bookName: book?.name_te ?? chapter.book_name_te,
        verses: chapter.verses.map((v) => v.number),
      });
    } catch (err) {
      if (err instanceof Superseded) return;
      await this.finishChapter();
    }
  }

  private async finishChapter(): Promise<void> {
    await this.releaseAsset();
    await this.stopService();
    this.status.set('idle');
    this.position.set(0);
    // Keep the session so the mini-player can replay the chapter; rewind to its first verse.
    const s = this.session();
    this.currentVerse.set(s?.verses[0] ?? null);
  }

  // ---- native plumbing ------------------------------------------------------------------------

  private ensureConfigured(): Promise<void> {
    if (!this.configured) {
      this.configured = (async () => {
        await NativeAudio.configure({
          focus: true, // take audio focus; pause for calls/navigation prompts
          background: true, // iOS: keep playing when backgrounded (needs UIBackgroundModes=audio)
          backgroundPlayback: true, // Android: don't auto-pause in onPause()
          showNotification: true, // lock-screen / notification controls with verse metadata
        }).catch((err) => console.warn('[player] configure failed', err));
        await NativeAudio.addListener('complete', (e) => void this.onVerseComplete(e.assetId));
        await NativeAudio.addListener('currentTime', (e) => {
          if (e.assetId !== this.assetId) return;
          if (this.chapterAsset) this.applyChapterTime(e.currentTime);
          else this.position.set(e.currentTime);
        });
        // Lock-screen / notification transport controls.
        await NativeAudio.addListener('playbackState', (e) => {
          if (e.assetId !== this.assetId || e.reason === 'complete') return;
          if (e.state === 'playing') this.status.set('playing');
          else if (e.state === 'paused' && this.status() === 'playing') this.status.set('paused');
          // In chapter mode the duration shown is the current verse's, not the recording's.
          if (!this.chapterAsset && e.duration && e.duration > 0) this.duration.set(e.duration);
        }).catch(() => undefined); // not emitted on web
      })();
    }
    return this.configured;
  }

  private async releaseAsset(): Promise<void> {
    const id = this.assetId;
    this.assetId = null;
    this.chapterAsset = null;
    this.seekSettle = null;
    if (!id) return;
    await NativeAudio.stop({ assetId: id }).catch(() => undefined);
    await NativeAudio.unload({ assetId: id }).catch(() => undefined);
  }

  private async startService(session: PlayerSession, verse: number): Promise<void> {
    if (this.serviceRunning) return;
    this.serviceRunning = true;
    await PlaybackService.start(`${session.bookName} ${session.ref.chapter}`, `Verse ${verse}`);
  }

  private async stopService(): Promise<void> {
    if (!this.serviceRunning) return;
    this.serviceRunning = false;
    await PlaybackService.stop();
  }

  private indexOfCurrent(): number {
    const s = this.session();
    const v = this.currentVerse();
    return s && v !== null ? s.verses.indexOf(v) : -1;
  }

  private check(token: number): void {
    if (token !== this.opToken) throw new Superseded();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
