import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { IconComponent } from '../../../core/ui/icon.component';
import { ChapterRef, sameChapter } from '../../../core/models/api.models';
import { SettingsService } from '../../../core/settings/settings.service';
import { MicButtonComponent } from '../../voice-navigation/mic-button.component';
import { AudioPlayerService, PlayerSession } from '../services/audio-player.service';

interface Line {
  te: string;
  en: string;
}

/**
 * Docked player bar. Row one says where playback is; row two is the transport on a five-column
 * grid within thumb reach: voice search, previous, play, next, speed. If nothing is playing yet,
 * play starts the chapter on screen (`displayed`). A chapter without audio is a calm read-along
 * state, not an error.
 */
@Component({
  selector: 'app-mini-player',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, MicButtonComponent],
  template: `
    <section class="player" aria-label="ఆడియో ప్లేయర్ · Audio player">
      <div class="progress" aria-hidden="true">
        @if (player.status() === 'waiting') {
          <span class="indeterminate"></span>
        } @else {
          <span class="fill" [style.transform]="'scaleX(' + player.progress() + ')'"></span>
        }
      </div>

      <button
        type="button"
        class="info"
        (click)="openSession.emit(target()?.ref ?? null)"
        [disabled]="!otherChapterPlaying()"
      >
        <span class="title" lang="te">
          <span class="book">{{ target()?.bookName ?? 'Speak Lord' }}</span>
          @if (reference(); as r) {
            <span class="ref">{{ r }}</span>
          }
        </span>
        <span class="status" [attr.data-tone]="tone()" aria-live="polite">
          @if (tone() === 'alert') {
            <sl-icon name="alert" />
          } @else if (tone() === 'quiet') {
            <sl-icon name="book" />
          }
          <span lang="te">{{ line().te }}</span>
          <span class="en" lang="en">{{ line().en }}</span>
        </span>
      </button>

      <div class="transport">
        <app-mic-button (pick)="pick.emit()" />

        <button
          type="button"
          class="ctl"
          aria-label="మునుపటి వచనం · Previous verse"
          [disabled]="!player.hasPrevious() || silent()"
          (click)="player.previous()"
        >
          <sl-icon name="skip-back" />
        </button>

        @if (player.isBusy()) {
          <div class="main busy" role="img" aria-label="లోడ్ అవుతోంది · Loading">
            <span class="spinner" aria-hidden="true"></span>
          </div>
        } @else if (player.status() === 'error') {
          <button
            type="button"
            class="main"
            aria-label="మళ్ళీ ప్రయత్నించండి · Try again"
            (click)="player.retry()"
          >
            <sl-icon name="refresh" />
          </button>
        } @else {
          <button
            type="button"
            class="main"
            [attr.aria-label]="player.isPlaying() ? 'ఆపు · Pause' : 'వినండి · Play'"
            [disabled]="!target() || silent()"
            (click)="togglePlay()"
          >
            <sl-icon [name]="player.isPlaying() ? 'pause' : 'play'" />
          </button>
        }

        <button
          type="button"
          class="ctl"
          aria-label="తరువాతి వచనం · Next verse"
          [disabled]="!player.hasNext() || silent()"
          (click)="player.next()"
        >
          <sl-icon name="skip-forward" />
        </button>

        <button
          type="button"
          class="speed"
          [attr.aria-label]="'వేగం · Speed ' + settings.speed() + '×'"
          (click)="settings.cycleSpeed()"
        >
          {{ settings.speed() }}×
        </button>
      </div>
    </section>
  `,
  styles: `
    :host {
      display: block;
      background-color: var(--sl-paper);
      background-image: var(--sl-grain);
      background-size: 384px 384px;
      background-blend-mode: var(--sl-grain-blend);
      padding-bottom: var(--ion-safe-area-bottom, 0px);
    }
    .player {
      position: relative;
      max-width: var(--sl-measure);
      margin: 0 auto;
      padding: 0 var(--sl-gutter) 8px;
    }

    /* The top rule doubles as the progress line. */
    .progress {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 2px;
      background: var(--sl-rule);
      overflow: hidden;
    }
    .fill {
      position: absolute;
      inset: 0;
      transform-origin: left;
      background: var(--sl-ink);
      transition: transform var(--sl-dur-3) var(--sl-ease-out);
    }
    .indeterminate {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 30%;
      background: var(--sl-ink);
      animation: travel 1.1s var(--sl-ease-in-out) infinite;
    }
    @keyframes travel {
      from {
        transform: translateX(-100%);
      }
      to {
        transform: translateX(340%);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .indeterminate {
        width: 100%;
        animation: sl-pulse 1.2s ease-in-out infinite;
      }
    }

    .info {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      width: 100%;
      min-height: var(--sl-target);
      padding: 12px 0 4px;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
    }
    .info:disabled {
      cursor: default;
    }
    .title {
      display: flex;
      align-items: baseline;
      gap: 0.35em;
      max-width: 100%;
      font-size: calc(var(--sl-text-lg) * var(--sl-ui-scale));
      font-weight: 700;
      line-height: 1.5;
    }
    .book {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ref {
      flex-shrink: 0;
    }
    .status {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      column-gap: 6px;
      max-width: 100%;
      font-size: calc(var(--sl-text-sm) * var(--sl-ui-scale));
      line-height: 1.5;
      color: var(--ion-color-medium);
    }
    .status sl-icon {
      align-self: center;
      font-size: 16px;
      color: var(--sl-ink);
    }
    .status > [lang='te']:not(:empty)::after {
      content: ' ·';
    }
    .status[data-tone='alert'] {
      color: var(--sl-ink);
    }

    .transport {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      justify-items: center;
      align-items: center;
      min-height: 64px;
    }
    .ctl,
    .speed {
      display: grid;
      place-items: center;
      width: var(--sl-target);
      height: var(--sl-target);
      border: 0;
      background: none;
      color: var(--sl-ink);
      transition: transform var(--sl-dur-1) var(--sl-ease-out);
    }
    .ctl sl-icon {
      font-size: 24px;
    }
    .ctl:active:not(:disabled),
    .speed:active {
      transform: scale(0.95);
    }
    .ctl:disabled {
      color: var(--sl-disabled);
    }
    .speed {
      width: auto;
      min-width: var(--sl-target);
      padding: 0 6px;
      font: inherit;
      font-size: calc(var(--sl-text-md) * var(--sl-ui-scale));
      font-weight: 700;
    }

    .main {
      display: grid;
      place-items: center;
      width: 60px;
      height: 60px;
      border: 0;
      border-radius: 50%;
      background: var(--sl-ink);
      color: var(--sl-paper);
      transition:
        transform var(--sl-dur-1) var(--sl-ease-out),
        background-color var(--sl-dur-2) ease;
    }
    .main sl-icon {
      font-size: 26px;
    }
    button.main:active:not(:disabled) {
      transform: scale(0.95);
    }
    .main:disabled {
      background: var(--sl-tint);
      color: var(--sl-disabled);
    }
    .main.busy {
      background: none;
      border: 1px solid var(--sl-rule);
    }
    .spinner {
      width: 24px;
      height: 24px;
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
    @media (hover: hover) and (pointer: fine) {
      .info:not(:disabled):hover .book {
        text-decoration: underline;
        text-underline-offset: 4px;
      }
    }
  `,
})
export class MiniPlayerComponent {
  protected readonly player = inject(AudioPlayerService);
  protected readonly settings = inject(SettingsService);

  /** The chapter on screen (null while it loads or has no text). */
  readonly displayed = input<PlayerSession | null>(null);
  /** User tapped the title while another chapter is playing: navigate to it. */
  readonly openSession = output<ChapterRef | null>();
  /** Voice search handed over to the book list. */
  readonly pick = output<void>();

  /** What the controls act on: the active session, else the chapter on screen. */
  protected readonly target = computed(() => {
    const s = this.player.session();
    const d = this.displayed();
    // A silent chapter does not hold the bar once the listener has moved to another chapter.
    if (s && d && this.player.status() === 'unavailable' && !sameChapter(s.ref, d.ref)) return d;
    return s ?? d;
  });

  /** The target chapter has no audio on the server (known after a first attempt). */
  protected readonly silent = computed(() => this.player.isSilent(this.target()?.ref));

  protected readonly otherChapterPlaying = computed(() => {
    const s = this.player.session();
    return (
      !!s && this.player.status() !== 'unavailable' && !sameChapter(s.ref, this.displayed()?.ref)
    );
  });

  /** "23:3" while a verse is current, else "23". The book name truncates; this never does. */
  protected readonly reference = computed(() => {
    const t = this.target();
    if (!t) return '';
    const v = this.player.session() && !this.silent() ? this.player.currentVerse() : null;
    return v ? `${t.ref.chapter}:${v}` : `${t.ref.chapter}`;
  });

  protected readonly tone = computed<'normal' | 'alert' | 'quiet'>(() => {
    if (this.silent()) return 'quiet';
    return this.player.status() === 'error' ? 'alert' : 'normal';
  });

  protected readonly line = computed<Line>(() => {
    const t = this.target();
    if (!t) return { te: 'అధ్యాయం ఎంచుకోండి', en: 'Choose a chapter' };
    if (this.silent()) return { te: 'ఆడియో ఇంకా లేదు, చదవండి', en: 'No audio yet, read along' };
    switch (this.player.status()) {
      case 'loading':
        return { te: 'లోడ్ అవుతోంది…', en: 'Loading…' };
      case 'waiting':
        return { te: 'ఆడియో సిద్ధమవుతోంది…', en: 'Preparing audio…' };
      case 'error':
        switch (this.player.error()) {
          case 'offline':
            return { te: 'ఇంటర్నెట్ లేదు', en: 'No connection, try again' };
          case 'slow':
            return { te: 'ఆడియో ఆలస్యమవుతోంది', en: 'Audio is slow, try again' };
          default:
            return { te: 'ఆడియో ప్లే కాలేదు', en: "Couldn't play, try again" };
        }
      case 'playing':
      case 'paused': {
        const s = this.player.session();
        const v = this.player.currentVerse();
        if (!s || !v) return { te: '', en: '' };
        const i = s.verses.indexOf(v) + 1;
        const n = s.verses.length;
        return this.otherChapterPlaying()
          ? { te: `వచనం ${i} / ${n}`, en: 'tap to open' }
          : { te: `వచనం ${i} / ${n}`, en: `Verse ${i} of ${n}` };
      }
      default:
        return { te: `${t.verses.length} వచనాలు`, en: 'Tap play to listen' };
    }
  });

  togglePlay(): void {
    const s = this.player.session();
    const d = this.displayed();
    if (d && !sameChapter(s?.ref, d.ref) && (!s || this.player.status() === 'unavailable')) {
      void this.player.playChapter(d);
      return;
    }
    void this.player.toggle();
  }
}
