import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { IonButton, IonIcon, IonProgressBar, IonSpinner } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { alertCircle, pause, play, playSkipBack, playSkipForward, refresh } from 'ionicons/icons';

import { ChapterRef, sameChapter } from '../../../core/models/api.models';
import { SettingsService } from '../../../core/settings/settings.service';
import { AudioPlayerService, PlayerSession } from '../services/audio-player.service';

/**
 * Persistent bottom player. Controls the active session; if nothing is playing yet, the play
 * button starts the chapter on screen (`displayed`).
 */
@Component({
  selector: 'app-mini-player',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonButton, IonIcon, IonSpinner, IonProgressBar],
  template: `
    <div class="player" role="region" aria-label="Audio player">
      <ion-progress-bar
        [value]="player.progress()"
        [type]="player.status() === 'waiting' ? 'indeterminate' : 'determinate'"
      />
      <div class="row">
        <button
          type="button"
          class="info"
          (click)="openSession.emit(target()?.ref ?? null)"
          [disabled]="!otherChapterPlaying()"
        >
          <span class="title">{{ title() }}</span>
          <span class="subtitle" [class.error]="player.status() === 'error'">{{ subtitle() }}</span>
        </button>

        <div class="controls">
          <ion-button
            fill="clear"
            shape="round"
            aria-label="Previous verse"
            [disabled]="!player.hasPrevious()"
            (click)="player.previous()"
          >
            <ion-icon slot="icon-only" name="play-skip-back" />
          </ion-button>

          @if (player.isBusy()) {
            <div class="main busy" aria-label="Loading"><ion-spinner name="crescent" /></div>
          } @else if (player.status() === 'error') {
            <ion-button class="main" shape="round" aria-label="Retry" (click)="player.retry()">
              <ion-icon slot="icon-only" name="refresh" />
            </ion-button>
          } @else {
            <ion-button
              class="main"
              shape="round"
              [attr.aria-label]="player.isPlaying() ? 'Pause' : 'Play'"
              [disabled]="!target()"
              (click)="togglePlay()"
            >
              <ion-icon slot="icon-only" [name]="player.isPlaying() ? 'pause' : 'play'" />
            </ion-button>
          }

          <ion-button
            fill="clear"
            shape="round"
            aria-label="Next verse"
            [disabled]="!player.hasNext()"
            (click)="player.next()"
          >
            <ion-icon slot="icon-only" name="play-skip-forward" />
          </ion-button>

          <ion-button
            class="speed"
            fill="outline"
            size="small"
            [attr.aria-label]="'Playback speed ' + settings.speed()"
            (click)="settings.cycleSpeed()"
          >
            {{ settings.speed() }}×
          </ion-button>
        </div>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .player {
      background: var(--sl-player-bg);
      box-shadow: var(--sl-player-shadow);
      padding-bottom: var(--ion-safe-area-bottom, 0);
    }
    ion-progress-bar {
      height: 3px;
      --background: transparent;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px 8px 16px;
    }
    .info {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      background: none;
      border: 0;
      padding: 0;
      color: inherit;
      font: inherit;
      text-align: left;
    }
    .title {
      font-weight: 600;
      font-size: 16px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .subtitle {
      font-size: 13px;
      color: var(--ion-color-medium);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .subtitle.error {
      color: var(--ion-color-danger);
      white-space: normal;
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 2px;
    }
    .main {
      --padding-start: 0;
      --padding-end: 0;
      width: 52px;
      height: 52px;
      margin: 0 2px;
    }
    .main.busy {
      display: grid;
      place-items: center;
    }
    .speed {
      --padding-start: 8px;
      --padding-end: 8px;
      min-width: 52px;
      font-variant-numeric: tabular-nums;
      margin-left: 4px;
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

  /** What the controls act on: the active session, else the chapter on screen. */
  protected readonly target = computed(() => this.player.session() ?? this.displayed());

  protected readonly otherChapterPlaying = computed(() => {
    const s = this.player.session();
    return !!s && !sameChapter(s.ref, this.displayed()?.ref);
  });

  protected readonly title = computed(() => {
    const t = this.target();
    if (!t) return 'Speak Lord';
    const v = this.player.session() ? this.player.currentVerse() : null;
    return v ? `${t.bookName} ${t.ref.chapter}:${v}` : `${t.bookName} ${t.ref.chapter}`;
  });

  protected readonly subtitle = computed(() => {
    const t = this.target();
    switch (this.player.status()) {
      case 'loading':
        return 'Loading…';
      case 'waiting':
        return 'Preparing audio on the server…';
      case 'error':
        return this.player.error() ?? 'Playback failed';
      case 'playing':
      case 'paused': {
        const s = this.player.session();
        const v = this.player.currentVerse();
        const pos = s && v ? `Verse ${s.verses.indexOf(v) + 1} of ${s.verses.length}` : '';
        return this.otherChapterPlaying() ? `${pos} · tap to open` : pos;
      }
      default:
        return t ? `${t.verses.length} verses · tap play to listen` : 'Choose a chapter';
    }
  });

  togglePlay(): void {
    const s = this.player.session();
    const d = this.displayed();
    if (!s && d) {
      void this.player.playChapter(d);
      return;
    }
    void this.player.toggle();
  }
}

addIcons({ alertCircle, pause, play, playSkipBack, playSkipForward, refresh });
