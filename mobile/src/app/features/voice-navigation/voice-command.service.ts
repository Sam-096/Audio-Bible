import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { ApiClient } from '../../core/api/api-client.service';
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
  message: string;
  transcript?: string;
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
  readonly supported =
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined';

  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private finished: Promise<Blob> | null = null;

  /** Starts recording. Resolves once the mic is live. */
  async start(): Promise<void> {
    if (this.state() !== 'idle') return;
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
    if (!blob) return { ok: false, message: 'Nothing was recorded.' };
    if (blob.size < 1_000) {
      this.state.set('idle');
      return {
        ok: false,
        message: 'Too short. Hold on and say a book and chapter, e.g. “కీర్తనలు 23”.',
      };
    }
    this.state.set('processing');
    try {
      const result = await this.send(blob);
      return await this.open(result);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Voice search failed.' };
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
    form.append('file', blob, `request.${ext}`);
    if (environment.defaultVoice) form.append('voice', environment.defaultVoice);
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
        message: `${label}: this chapter's text isn't on the server yet.`,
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
    return { ok: true, transcript: result.transcript, message: `▶ ${label}` };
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
    return blob;
  }
}
