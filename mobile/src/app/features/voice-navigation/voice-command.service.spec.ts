import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { VoiceNavigateResult } from '../../core/models/api.models';
import { AudioPlayerService } from '../audio-player/services/audio-player.service';
import { BibleRepository } from '../bible-reader/data/bible.repository';
import { VoiceCommandService } from './voice-command.service';

const RESULT: VoiceNavigateResult = {
  transcript: 'కీర్తనలు 23వ అధ్యాయం 4వ వచనం',
  language_code: 'te-IN',
  reference: {
    book_code: 'PSA',
    book_name_te: 'కీర్తనల గ్రంథము',
    book_name_en: 'Psalms',
    chapter: 23,
    verse: 4,
    matched: 'కీర్తనలు',
  },
  available: true,
  start_verse: 4,
  audio: null,
};

describe('VoiceCommandService', () => {
  let service: VoiceCommandService;
  let http: HttpTestingController;
  const navigate = vi.fn().mockResolvedValue(true);
  const playChapter = vi.fn().mockResolvedValue(undefined);
  const loadChapter = vi.fn().mockResolvedValue({
    stale: false,
    data: {
      book_code: 'PSA',
      book_name_te: 'కీర్తనల గ్రంథము',
      number: 23,
      verse_count: 6,
      previous: 22,
      next: 24,
      verses: [1, 2, 3, 4, 5, 6].map((n) => ({ number: n, text: `v${n}` })),
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: Router, useValue: { navigate } },
        { provide: AudioPlayerService, useValue: { playChapter, isPlaying: () => false } },
        { provide: BibleRepository, useValue: { loadChapter } },
      ],
    });
    service = TestBed.inject(VoiceCommandService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('uploads the recording as multipart to /voice/navigate', async () => {
    const pending = service.send(
      new Blob([new Uint8Array(2000)], { type: 'audio/webm;codecs=opus' }),
    );
    const req = http.expectOne('http://localhost:8000/api/v1/voice/navigate');
    expect(req.request.method).toBe('POST');
    const body = req.request.body as FormData;
    const file = body.get('file') as File;
    expect(file.name).toBe('request.webm');
    expect(file.size).toBe(2000);
    expect(body.has('voice')).toBe(false); // server default voice (sarvam-te when configured)
    req.flush(RESULT);
    expect(await pending).toEqual(RESULT);
  });

  it('opens the resolved chapter and plays from the requested verse', async () => {
    const outcome = await service.open(RESULT);
    expect(navigate).toHaveBeenCalledWith(['/read', 'PSA', 23], { replaceUrl: true });
    expect(loadChapter).toHaveBeenCalledWith('PSA', 23);
    expect(playChapter).toHaveBeenCalledWith(
      { ref: { book: 'PSA', chapter: 23 }, bookName: 'కీర్తనల గ్రంథము', verses: [1, 2, 3, 4, 5, 6] },
      4,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('23:4');
  });

  it('navigates but does not play when the chapter text is missing', async () => {
    const outcome = await service.open({ ...RESULT, available: false, start_verse: null });
    expect(navigate).toHaveBeenCalled();
    expect(playChapter).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
  });

  it('surfaces the server explanation when no reference is recognised', async () => {
    const pending = service.send(new Blob([new Uint8Array(2000)], { type: 'audio/mp4' }));
    const req = http.expectOne('http://localhost:8000/api/v1/voice/navigate');
    expect((req.request.body as FormData).get('file')).toHaveProperty('name', 'request.m4a');
    req.flush(
      {
        error: {
          code: 'reference_not_recognized',
          message: 'Heard “hello”, but couldn’t find a Bible reference.',
        },
      },
      { status: 422, statusText: 'Unprocessable' },
    );
    await expect(pending).rejects.toThrow(/couldn’t find a Bible reference/);
  });
});
