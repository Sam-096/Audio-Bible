import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { ChapterAudio } from '../../../core/models/api.models';
import { SettingsService } from '../../../core/settings/settings.service';
import { JsonStore } from '../../../core/storage/json-store.service';
import { BibleRepository } from '../../bible-reader/data/bible.repository';
import { AudioRepository } from '../data/audio.repository';
import { AudioCacheService } from './audio-cache.service';
import { AudioPlayerService } from './audio-player.service';

type Listener = (e: { assetId: string; currentTime?: number }) => void;

const native = vi.hoisted(() => {
  const listeners = new Map<string, (e: never) => void>();
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  const record =
    (method: string) =>
    async (args: Record<string, unknown> = {}): Promise<void> => {
      calls.push({ method, args });
    };
  return {
    listeners,
    calls,
    api: {
      configure: record('configure'),
      preload: record('preload'),
      play: record('play'),
      pause: record('pause'),
      resume: record('resume'),
      stop: record('stop'),
      unload: record('unload'),
      setRate: record('setRate'),
      setCurrentTime: record('setCurrentTime'),
      addListener: async (name: string, fn: (e: never) => void) => {
        listeners.set(name, fn);
        return { remove: async () => undefined };
      },
    },
  };
});

vi.mock('@capgo/native-audio', () => ({ NativeAudio: native.api }));

const verseUrls = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    verse: i + 1,
    status: 'ready' as const,
    url: `https://api.test/v/${i + 1}.mp3`,
    duration_ms: 4000,
    cache_key: `telugu-bible/PSA/23/${i + 1}_v.mp3#h${i + 1}`,
  }));

const withChapterFile: ChapterAudio = {
  book_code: 'PSA',
  chapter: 23,
  voice_id: 'v',
  complete: true,
  url_expires_in: 900,
  verses: verseUrls(3),
  chapter_file: {
    url: 'https://api.test/chapter.mp3?v=abc',
    cache_key: 'telugu-bible/PSA/23/chapter_v.mp3#abc',
    size: 1000,
    duration_ms: 14000,
    verses: [
      { verse: 1, start_ms: 0, duration_ms: 4000 },
      { verse: 2, start_ms: 4700, duration_ms: 4000 },
      { verse: 3, start_ms: 9400, duration_ms: 4600 },
    ],
  },
};

const session = { ref: { book: 'PSA', chapter: 23 }, bookName: 'కీర్తనలు', verses: [1, 2, 3] };

describe('AudioPlayerService', () => {
  let player: AudioPlayerService;
  let playlist: ChapterAudio;
  let saved: ChapterAudio | null;
  let cachedChapter: string | null;
  const fetchPlaylist = vi.fn();
  const resolveChapter = vi.fn(async () => 'file:///chapter.mp3');
  const resolveVerse = vi.fn(async (v: { verse: number }) => `file:///verse-${v.verse}.mp3`);

  const emit = (name: string, e: Parameters<Listener>[0]) =>
    (native.listeners.get(name) as unknown as Listener)(e);
  const callsOf = (method: string) => native.calls.filter((c) => c.method === method);
  const lastAssetId = () => callsOf('preload').at(-1)?.args['assetId'] as string;

  beforeEach(() => {
    native.calls.length = 0;
    playlist = structuredClone(withChapterFile);
    saved = null;
    cachedChapter = null;
    fetchPlaylist.mockReset().mockImplementation(async () => playlist);
    resolveChapter.mockClear();
    resolveVerse.mockClear();

    TestBed.configureTestingModule({
      providers: [
        { provide: AudioRepository, useValue: { chapterAudio: fetchPlaylist } },
        {
          provide: AudioCacheService,
          useValue: {
            cachedUri: async (key: string) => (key.includes('chapter') ? cachedChapter : null),
            resolveChapter,
            resolve: resolveVerse,
            prefetch: () => undefined,
          },
        },
        {
          provide: JsonStore,
          useValue: { get: async () => saved, set: async () => undefined },
        },
        { provide: BibleRepository, useValue: { nextAvailable: () => null } },
        {
          provide: SettingsService,
          useValue: { speed: () => 1, autoContinue: () => false },
        },
      ],
    });
    player = TestBed.inject(AudioPlayerService);
  });

  it('plays the whole chapter as one recording, starting at the chosen verse', async () => {
    await player.playChapter(session, 2);

    expect(resolveChapter).toHaveBeenCalledTimes(1);
    expect(resolveVerse).not.toHaveBeenCalled();
    expect(callsOf('preload')).toHaveLength(1);
    expect(callsOf('preload')[0].args['assetPath']).toBe('file:///chapter.mp3');
    expect(callsOf('play')[0].args['time']).toBe(4.7);
    expect(player.status()).toBe('playing');
    expect(player.currentVerse()).toBe(2);
  });

  it('follows the playback position from verse to verse, through the gaps', async () => {
    await player.playChapter(session);
    await new Promise((r) => setTimeout(r, 650)); // past the post-seek settle window
    const assetId = lastAssetId();

    emit('currentTime', { assetId, currentTime: 2 });
    expect(player.currentVerse()).toBe(1);
    expect(player.position()).toBe(2);
    expect(player.duration()).toBe(4);

    emit('currentTime', { assetId, currentTime: 4.3 }); // the pause after verse 1
    expect(player.currentVerse()).toBe(1);

    emit('currentTime', { assetId, currentTime: 10 });
    expect(player.currentVerse()).toBe(3);
    expect(player.position()).toBeCloseTo(0.6);
    expect(player.duration()).toBe(4.6);
  });

  it('seeks within the loaded recording for next, previous and verse taps', async () => {
    await player.playChapter(session);
    const preloads = callsOf('preload').length;

    await player.next();
    expect(callsOf('setCurrentTime').at(-1)?.args['time']).toBe(4.7);
    expect(player.currentVerse()).toBe(2);

    await player.jumpTo(3);
    expect(callsOf('setCurrentTime').at(-1)?.args['time']).toBe(9.4);

    await player.previous(); // position < 3 s into verse 3: back to verse 2
    expect(callsOf('setCurrentTime').at(-1)?.args['time']).toBe(4.7);

    expect(callsOf('preload')).toHaveLength(preloads); // no new download or asset
    expect(fetchPlaylist).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale position event right after a seek', async () => {
    await player.playChapter(session);
    await player.jumpTo(3);
    emit('currentTime', { assetId: lastAssetId(), currentTime: 1 }); // from before the seek
    expect(player.currentVerse()).toBe(3);
  });

  it('treats the end of the recording as the end of the chapter', async () => {
    await player.playChapter(session);
    emit('complete', { assetId: lastAssetId() });
    await new Promise((r) => setTimeout(r, 0));

    expect(player.status()).toBe('idle');
    expect(player.currentVerse()).toBe(1);
    expect(callsOf('preload')).toHaveLength(1); // did not start verse 2 on its own
  });

  it('falls back to verse files when the server has no chapter recording', async () => {
    delete playlist.chapter_file;
    await player.playChapter(session, 1);

    expect(resolveChapter).not.toHaveBeenCalled();
    expect(callsOf('preload')[0].args['assetPath']).toBe('file:///verse-1.mp3');

    emit('complete', { assetId: lastAssetId() });
    await vi.waitFor(() => expect(callsOf('preload')).toHaveLength(2));
    expect(callsOf('preload')[1].args['assetPath']).toBe('file:///verse-2.mp3');
  });

  it('plays a cached chapter offline from the saved playlist', async () => {
    saved = structuredClone(withChapterFile);
    cachedChapter = 'file:///cached-chapter.mp3';
    fetchPlaylist.mockRejectedValue(new Error('offline'));

    await player.playChapter(session);

    expect(resolveChapter).not.toHaveBeenCalled();
    expect(callsOf('preload')[0].args['assetPath']).toBe('file:///cached-chapter.mp3');
    expect(player.status()).toBe('playing');
  });
});
