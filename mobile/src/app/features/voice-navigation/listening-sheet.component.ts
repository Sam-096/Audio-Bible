import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChildren,
} from '@angular/core';
import { ModalController } from '@ionic/angular/standalone';

import { IconComponent } from '../../core/ui/icon.component';
import { MAX_RECORDING_MS, VoiceCommandService, VoiceOutcome } from './voice-command.service';

type Phase =
  | { kind: 'starting' }
  | { kind: 'listening' }
  | { kind: 'finding' }
  | { kind: 'done'; outcome: VoiceOutcome }
  | { kind: 'failed'; outcome: VoiceOutcome };

const BAR_COUNT = 31;
const EXAMPLES = ['యెహోవా నా కాపరి', 'ప్రేమ అధ్యాయం', 'తర్వాతి అధ్యాయం', 'యోహాను 3:16'];

/**
 * Voice search sheet: opens listening, shows the live microphone level as a waveform on a rule and
 * an 8 s countdown, then the recognised words and the passage it resolved to. On success it closes
 * itself and playback starts; on failure it offers Try again, or the book list.
 */
@Component({
  selector: 'app-listening-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div class="sheet" [attr.data-phase]="phase().kind">
      <header class="head">
        <div class="titles">
          <h2 lang="te">{{ copy().te }}</h2>
          <p lang="en">{{ copy().en }}</p>
        </div>
        <button type="button" class="close" (click)="close()" aria-label="మూసివేయి · Close">
          <sl-icon name="close" />
        </button>
      </header>

      <div class="countdown" aria-hidden="true">
        @if (phase().kind === 'listening') {
          <span [style.animation-duration.ms]="maxMs"></span>
        }
      </div>

      <span class="visually-hidden" role="status">{{ announcement() }}</span>

      <div class="stage">
        @switch (phase().kind) {
          @case ('done') {
            @let o = doneOutcome()!;
            <div class="result">
              @if (o.transcript) {
                <p class="heard" lang="te">“{{ o.transcript }}”</p>
              }
              <p class="ref" lang="te">{{ o.label }}</p>
            </div>
          }
          @case ('failed') {
            @let o = failedOutcome()!;
            <div class="result">
              @if (o.transcript) {
                <p class="heard" lang="te">“{{ o.transcript }}”</p>
              }
              @if (o.label) {
                <p class="ref" lang="te">{{ o.label }}</p>
              }
              <p class="message">
                <sl-icon name="alert" />
                <span>
                  <strong lang="te">{{ o.message }}</strong>
                  @if (o.gloss) {
                    <span class="gloss" lang="en">{{ o.gloss }}</span>
                  }
                </span>
              </p>
            </div>
          }
          @default {
            <div class="wave" [class.live]="phase().kind === 'listening'" aria-hidden="true">
              @for (b of bars; track $index) {
                <span #bar></span>
              }
            </div>
          }
        }
      </div>

      @if (phase().kind === 'listening' || phase().kind === 'starting') {
        <div class="examples">
          <span class="label"
            ><span lang="te">ఇలా చెప్పండి</span> · <span lang="en">Try saying</span></span
          >
          <ul>
            @for (e of examples; track e) {
              <li [attr.lang]="e.startsWith('John') ? 'en' : 'te'">{{ e }}</li>
            }
          </ul>
        </div>
      }

      <footer class="actions">
        @switch (phase().kind) {
          @case ('listening') {
            <button type="button" class="primary live" (click)="finish()">
              <sl-icon name="stop" />
              <span class="visually-hidden">పూర్తయింది · Done, search</span>
            </button>
            <span class="action-label"><span lang="te">పూర్తయితే నొక్కండి</span> · Tap when done</span>
          }
          @case ('finding') {
            <div class="primary busy" aria-hidden="true"><span class="spinner"></span></div>
            <span class="action-label">&nbsp;</span>
          }
          @case ('done') {
            <div class="primary" aria-hidden="true"><sl-icon name="check" /></div>
            <span class="action-label"><span lang="te">వినిపిస్తున్నాం</span> · Playing</span>
          }
          @case ('failed') {
            <button type="button" class="primary" (click)="retry()">
              <sl-icon name="mic" />
              <span class="visually-hidden">మళ్ళీ ప్రయత్నించండి · Try again</span>
            </button>
            <span class="action-label"><span lang="te">మళ్ళీ</span> · Try again</span>
            <button type="button" class="text-action" (click)="pick()">
              <span lang="te">జాబితా నుండి ఎంచుకోండి</span>
              <span class="gloss" lang="en">Choose from the list</span>
            </button>
          }
          @default {
            <div class="primary waiting" aria-hidden="true"><sl-icon name="mic" /></div>
            <span class="action-label">&nbsp;</span>
          }
        }
      </footer>
    </div>
  `,
  styles: `
    :host {
      display: block;
      background: var(--ion-background-color);
    }
    .sheet {
      display: flex;
      flex-direction: column;
      gap: 20px;
      min-height: 440px;
      padding: 24px var(--sl-gutter) calc(20px + var(--ion-safe-area-bottom, 0px));
    }

    .head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    h2 {
      margin: 0;
      font-size: var(--sl-text-2xl);
      font-weight: 700;
      line-height: 1.5;
    }
    .titles p {
      margin: 0;
      font-size: var(--sl-text-md);
      color: var(--ion-color-medium);
      line-height: 1.5;
    }
    .close {
      display: grid;
      place-items: center;
      flex-shrink: 0;
      width: var(--sl-target);
      height: var(--sl-target);
      margin: -6px -12px 0 0;
      border: 0;
      background: none;
      color: var(--sl-ink);
    }
    .close sl-icon {
      font-size: 22px;
    }

    /* The countdown is the section rule: it drains from right to left while listening. */
    .countdown {
      position: relative;
      height: 2px;
      margin-top: -4px;
      background: var(--sl-rule);
    }
    .countdown span {
      position: absolute;
      inset: 0;
      background: var(--sl-red);
      transform-origin: left;
      animation: countdown linear forwards;
    }
    @keyframes countdown {
      from {
        transform: scaleX(1);
      }
      to {
        transform: scaleX(0);
      }
    }

    .stage {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-height: 140px;
    }
    /* Waveform on a rule: the baseline is always drawn; bars rise from it with the voice. */
    .wave {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 96px;
    }
    .wave::before {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      top: 50%;
      height: 1px;
      background: var(--sl-rule);
    }
    .wave span {
      position: relative;
      width: 4px;
      height: 100%;
      background: var(--sl-ink);
      transform: scaleY(0);
      transition: transform 90ms linear;
    }
    .wave.live span {
      background: var(--sl-red);
    }

    .result {
      animation: result-in var(--sl-dur-3) var(--sl-ease-out);
    }
    @keyframes result-in {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
    .heard {
      margin: 0 0 4px;
      font-size: var(--sl-text-lg);
      line-height: 1.7;
      color: var(--ion-color-medium);
    }
    .ref {
      margin: 0;
      font-size: 36px;
      font-weight: 700;
      line-height: 1.4;
      letter-spacing: -0.01em;
    }
    .message {
      display: flex;
      gap: 10px;
      margin: 16px 0 0;
      padding-top: 16px;
      border-top: 1px solid var(--sl-rule);
      font-size: var(--sl-text-md);
      line-height: 1.6;
    }
    .message sl-icon {
      flex-shrink: 0;
      font-size: 20px;
      margin-top: 3px;
    }
    .message strong {
      display: block;
      font-weight: 700;
    }
    .gloss {
      display: block;
      color: var(--ion-color-medium);
      font-size: var(--sl-text-sm);
      font-weight: 400;
      line-height: 1.5;
    }

    .examples .label {
      display: block;
      margin-bottom: 6px;
      font-size: var(--sl-text-sm);
      color: var(--ion-color-medium);
    }
    .examples ul {
      margin: 0;
      padding: 0;
      list-style: none;
      border-top: 1px solid var(--sl-rule);
    }
    .examples li {
      padding: 8px 0;
      border-bottom: 1px solid var(--sl-rule);
      font-size: var(--sl-text-lg);
      font-weight: 500;
      line-height: 1.6;
    }

    .actions {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .primary {
      display: grid;
      place-items: center;
      width: 72px;
      height: 72px;
      border: 0;
      border-radius: 50%;
      background: var(--sl-ink);
      color: var(--sl-paper);
      transition:
        transform var(--sl-dur-1) var(--sl-ease-out),
        background-color var(--sl-dur-2) ease;
    }
    .primary sl-icon {
      font-size: 28px;
    }
    button.primary:active {
      transform: scale(0.95);
    }
    .primary.live {
      background: var(--sl-red);
      color: var(--sl-red-contrast);
    }
    .primary.busy {
      background: none;
      border: 1px solid var(--sl-rule);
    }
    .primary.waiting {
      animation: sl-pulse 1.2s ease-in-out infinite;
    }
    .spinner {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: 2px solid var(--sl-rule);
      border-top-color: var(--sl-ink);
      animation: sl-spin 0.7s linear infinite;
    }
    @media (prefers-reduced-motion: reduce) {
      .spinner {
        animation: sl-pulse 1.2s ease-in-out infinite;
      }
    }
    .action-label {
      min-height: 1.5em;
      font-size: var(--sl-text-sm);
      font-weight: 600;
      color: var(--ion-color-medium);
    }
    .text-action {
      display: flex;
      flex-direction: column;
      align-items: center;
      min-height: var(--sl-target);
      margin-top: 4px;
      padding: 6px 16px;
      border: 0;
      background: none;
      color: var(--sl-ink);
      font: inherit;
      font-weight: 700;
      text-decoration: underline;
      text-underline-offset: 4px;
      text-decoration-thickness: 1px;
    }
    .text-action .gloss {
      text-decoration: none;
    }
  `,
})
export class ListeningSheetComponent implements OnInit, OnDestroy {
  private readonly voice = inject(VoiceCommandService);
  private readonly modalCtrl = inject(ModalController);
  private readonly barEls = viewChildren<ElementRef<HTMLSpanElement>>('bar');

  protected readonly bars = Array.from({ length: BAR_COUNT });
  protected readonly examples = EXAMPLES;
  protected readonly maxMs = MAX_RECORDING_MS;

  protected readonly phase = signal<Phase>({ kind: 'starting' });
  protected readonly doneOutcome = computed(() => {
    const p = this.phase();
    return p.kind === 'done' ? p.outcome : null;
  });
  protected readonly failedOutcome = computed(() => {
    const p = this.phase();
    return p.kind === 'failed' ? p.outcome : null;
  });

  protected readonly copy = computed(() => {
    switch (this.phase().kind) {
      case 'listening':
        return { te: 'వింటున్నాను…', en: 'Say a book, chapter and verse' };
      case 'finding':
        return { te: 'వెతుకుతున్నాను…', en: 'Finding the passage' };
      case 'done':
        return { te: 'దొరికింది', en: 'Found it' };
      case 'failed':
        return { te: 'దొరకలేదు', en: "Couldn't find that passage" };
      default:
        return { te: 'మైక్ సిద్ధమవుతోంది…', en: 'Starting the microphone' };
    }
  });

  /** One polite announcement per phase change. */
  protected readonly announcement = computed(() => {
    const p = this.phase();
    const c = this.copy();
    if (p.kind === 'done') return `${c.te}. ${p.outcome.label ?? ''}`;
    if (p.kind === 'failed') return `${p.outcome.message}. ${p.outcome.gloss ?? ''}`;
    return `${c.te}. ${c.en}`;
  });

  private raf = 0;
  private history = new Float32Array(BAR_COUNT);
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly reduceMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor() {
    // Mirror the service: recording -> listening, processing -> finding, outcome -> result.
    effect(() => {
      const state = this.voice.state();
      const outcome = this.voice.outcome();
      untracked(() => {
        if (state === 'recording') this.setListening();
        else if (state === 'processing') {
          cancelAnimationFrame(this.raf);
          this.resetBars();
          this.phase.set({ kind: 'finding' });
        } else if (outcome?.message) this.showOutcome(outcome);
      });
    });
  }

  ngOnInit(): void {
    void this.begin();
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.raf);
    if (this.closeTimer) clearTimeout(this.closeTimer);
    if (this.voice.state() === 'recording') this.voice.cancel();
  }

  protected async finish(): Promise<void> {
    await this.voice.finish();
  }

  protected retry(): void {
    void this.begin();
  }

  protected pick(): void {
    void this.modalCtrl.dismiss(null, 'pick');
  }

  protected close(): void {
    if (this.voice.state() === 'recording') this.voice.cancel();
    void this.modalCtrl.dismiss(null, 'cancel');
  }

  private async begin(): Promise<void> {
    this.phase.set({ kind: 'starting' });
    try {
      await this.voice.start();
    } catch (err) {
      console.warn('[voice] microphone unavailable', err);
      this.phase.set({
        kind: 'failed',
        outcome: {
          ok: false,
          message: 'మైక్ అందుబాటులో లేదు',
          gloss: 'The microphone is off. Allow microphone access for Speak Lord, then try again.',
        },
      });
    }
  }

  private setListening(): void {
    if (this.phase().kind === 'listening') return;
    this.phase.set({ kind: 'listening' });
    this.history.fill(0);
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
  }

  private showOutcome(outcome: VoiceOutcome): void {
    cancelAnimationFrame(this.raf);
    if (outcome.ok) {
      this.phase.set({ kind: 'done', outcome });
      this.closeTimer = setTimeout(() => void this.modalCtrl.dismiss(outcome, 'done'), 1400);
    } else {
      this.phase.set({ kind: 'failed', outcome });
    }
  }

  private resetBars(): void {
    for (const el of this.barEls()) el.nativeElement.style.transform = '';
  }

  /**
   * Scroll mic levels through the bars, mirrored from the centre outwards. With reduced motion the
   * bars do not travel: they all show the current level together.
   */
  private readonly tick = (): void => {
    if (this.phase().kind !== 'listening') return;
    const h = this.history;
    const level = this.voice.level();
    const els = this.barEls();
    if (this.reduceMotion) {
      for (const el of els) el.nativeElement.style.transform = `scaleY(${Math.max(0.04, level)})`;
    } else {
      h.copyWithin(1, 0);
      h[0] = level;
      const mid = (BAR_COUNT - 1) / 2;
      els.forEach((el, i) => {
        const dist = Math.abs(i - mid);
        const v = h[Math.min(BAR_COUNT - 1, Math.round(dist))];
        const taper = 1 - (dist / (mid + 1)) * 0.55;
        el.nativeElement.style.transform = `scaleY(${Math.max(0.04, v * taper)})`;
      });
    }
    this.raf = requestAnimationFrame(this.tick);
  };
}
