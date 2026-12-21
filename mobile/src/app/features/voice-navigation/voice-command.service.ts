import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { ApiClient, ApiError } from '../../core/api/api-client.service';
import { VoiceNavigateResult } from '../../core/models/api.models';
import { environment } from '../../../environments/environment';
import { BibleRepository } from '../bible-reader/data/bible.repository';
import { AudioPlayerService } from '../audio-player/services/audio-player.service';

export type VoiceState = 'idle' | 'recording' | 'processing';

/** Longest request we record; Sarvam's synchronous STT accepts < 30 s. */
export const MAX_RECORDING_MS = 8_000;
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

export interface VoiceOutcome {
  ok: boolean;
  /** Telugu, shown first. */
  message: string;
  /** English gloss, shown second and smaller. */
  gloss?: string;
  transcript?: string;
  /** Resolved passage, e.g. "కీర్తనల గ్రంథము 23:4", when the server understood the request. */
  label?: string;
}

/** Sarvam matches the upload's Content-Type exactly: send "audio/webm", not "audio/webm;codecs=opus". */
export function baseMimeType(type: string): string {
  return type.split(';', 1)[0].trim() || 'audio/webm';
}

/**
 * Mic button flow: record a short spoken request ("యోహాను మూడవ అధ్యాయం పదహారవ వచనం") with
 * MediaRecorder, POST it to /api/v1/voice/navigate (Sarvam STT + reference parser on the server),
 * then open the resolved chapter and play the stored verse audio.
 *
 * Recording uses the WebView's getUserMedia: Android asks for RECORD_AUDIO at first use (declared
 * in AndroidManifest.xml), iOS shows NSMicrophoneUsageDescription (Info.plist).
 */
@Injectable({ providedIn: 'root' })
export class VoiceCommandService {
  private readonly api = inject(ApiClient);
  private readonly bible = inject(BibleRepository);
  private readonly player = inject(AudioPlayerService);
  private readonly router = inject(Router);

  readonly state = signal<VoiceState>('idle');
  /** Result of the last request (set by finish(), including auto-stop), for the UI to announce. */
  readonly outcome = signal<VoiceOutcome | null>(null);
  readonly isBusy = computed(() => this.state() !== 'idle');
  /** Recording start time (ms epoch), for the listening sheet's countdown. */
  readonly startedAt = signal<number | null>(null);
  readonly supported =
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined';

  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private finished: Promise<Blob> | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private levelBuf: Uint8Array<ArrayBuffer> | null = null;

  /**
   * Current microphone loudness, 0..1 (RMS of the time-domain signal). Read on animation frames
   * by the listening sheet's waveform; 0 when not recording or Web Audio is unavailable.
   */
  level(): number {
    const a = this.analyser;
    const buf = this.levelBuf;
    if (!a || !buf) return 0;
    a.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) {
      const x = (v - 128) / 128;
      sum += x * x;
    }
    return Math.min(1, Math.sqrt(sum / buf.length) * 3.2);
  }

  /** Starts recording. Resolves once the mic is live. */
  async start(): Promise<void> {
    if (this.state() !== 'idle') return;
    this.outcome.set(null);
    if (!this.supported) throw new Error('Voice input is not supported on this device.');
    // Don't record our own verse audio.
    if (this.player.isPlaying()) await this.player.toggle();

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      throw new Error('Microphone permission is needed to use voice search.');
    }
    const mimeType = MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported?.(t));
    const recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    this.finished = new Promise<Blob>((resolve) => {
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () =>
        resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' }));
    });
    recorder.start();
    this.recorder = recorder;
    this.attachAnalyser(this.stream);
    this.startedAt.set(Date.now());
    this.state.set('recording');
    this.stopTimer = setTimeout(() => void this.finish(), MAX_RECORDING_MS);
  }

  /** Stops recording, sends it, and navigates/plays. Returns a message for a toast. */
  async finish(): Promise<VoiceOutcome> {
    if (this.state() !== 'recording') return { ok: false, message: '' };
    const outcome = await this.process();
    this.outcome.set(outcome);
    return outcome;
  }

  private async process(): Promise<VoiceOutcome> {
    const blob = await this.stopRecording();
    if (!blob) return { ok: false, message: 'ఏమీ రికార్డ్ కాలేదు', gloss: 'Nothing was recorded.' };
    if (blob.size < 1_000) {
      this.state.set('idle');
      return {
        ok: false,
        message: 'చాలా చిన్నది. పుస్తకం, అధ్యాయం చెప్పండి',
        gloss: 'Too short. Say a book and chapter, e.g. “కీర్తనలు 23”.',
      };
    }
    this.state.set('processing');
    try {
      const result = await this.send(blob);
      return await this.open(result);
    } catch (err) {
      return voiceFailure(err);
    } finally {
      this.state.set('idle');
    }
  }

  cancel(): void {
    void this.stopRecording();
    this.state.set('idle');
  }

  async send(blob: Blob): Promise<VoiceNavigateResult> {
    const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    const form = new FormData();
    // Re-wrap so the multipart part carries a bare MIME type (no ;codecs=...).
    form.append('file', new Blob([blob], { type: baseMimeType(blob.type) }), `request.${ext}`);
    if (environment.defaultVoice) form.append('voice', environment.defaultVoice);
    // The chapter on screen, so "తర్వాతి అధ్యాయం" (next chapter) or "పదవ వచనం" resolve from here.
    const here = /^\/read\/([1-3]?[A-Za-z]{2,3})\/(\d+)/.exec(this.router.url);
    if (here) form.append('current', `${here[1].toUpperCase()}.${here[2]}`);
    return this.api.postForm<VoiceNavigateResult>('/api/v1/voice/navigate', form);
  }

  /** Navigate to the resolved reference and start playback from the requested verse. */
  async open(result: VoiceNavigateResult): Promise<VoiceOutcome> {
    const ref = result.reference;
    const label = `${ref.book_name_te} ${ref.chapter}${ref.verse ? ':' + ref.verse : ''}`;
    await this.router.navigate(['/read', ref.book_code, ref.chapter], { replaceUrl: true });
    if (!result.available) {
      return {
        ok: false,
        transcript: result.transcript,
        label,
        message: 'ఈ అధ్యాయం ఇంకా అందుబాటులో లేదు',
        gloss: "This chapter's text isn't available yet.",
      };
    }
    const { data: chapter } = await this.bible.loadChapter(ref.book_code, ref.chapter);
    void this.player.playChapter(
      {
        ref: { book: ref.book_code, chapter: ref.chapter },
        bookName: chapter.book_name_te,
        verses: chapter.verses.map((v) => v.number),
      },
      result.start_verse ?? undefined,
    );
    return {
      ok: true,
      transcript: result.transcript,
      label,
      message: 'వినిపిస్తున్నాం',
      gloss: 'Playing now',
    };
  }

  private async stopRecording(): Promise<Blob | null> {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    const recorder = this.recorder;
    const finished = this.finished;
    this.recorder = null;
    this.finished = null;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    const blob = finished ? await finished : null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.detachAnalyser();
    this.startedAt.set(null);
    return blob;
  }

  private attachAnalyser(stream: MediaStream): void {
    const Ctx =
      globalThis.AudioContext ??
      (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    try {
      this.audioCtx = new Ctx();
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      this.audioCtx.createMediaStreamSource(stream).connect(analyser);
      this.analyser = analyser;
      this.levelBuf = new Uint8Array(analyser.fftSize);
    } catch {
      this.detachAnalyser(); // waveform is cosmetic; recording still works
    }
  }

  private detachAnalyser(): void {
    void this.audioCtx?.close().catch(() => undefined);
    this.audioCtx = null;
    this.analyser = null;
    this.levelBuf = null;
  }
}

/**
 * Listener-facing copy for a failed voice request. Raw service text (MIME types, status codes)
 * goes to the console only; the one exception is the parser's "Heard X, but…" line, which tells
 * the listener what was understood.
 */
export function voiceFailure(err: unknown): VoiceOutcome {
  console.warn('[voice] request failed', err);
  if (err instanceof ApiError) {
    if (err.kind === 'offline' || err.kind === 'timeout') {
      return { ok: false, message: 'ఇంటర్నెట్ కనెక్షన్ లేదు', gloss: 'No internet connection.' };
    }
    if (err.code === 'speech_not_configured') {
      return {
        ok: false,
        message: 'వాయిస్ శోధన ఇప్పుడు అందుబాటులో లేదు',
        gloss: "Voice search isn't available right now. Choose from the list instead.",
      };
    }
    if (err.code === 'reference_not_recognized') {
      return { ok: false, message: 'బైబిల్ వచనం గుర్తించలేదు', gloss: err.message };
    }
  }
  return {
    ok: false,
    message: 'మాట అర్థం కాలేదు. మళ్ళీ చెప్పండి',
    gloss: "Couldn't make that out. Please say it again.",
  };
}
