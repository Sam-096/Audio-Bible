import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import {
  IonInput,
  IonLabel,
  IonRange,
  IonSegment,
  IonSegmentButton,
  IonToggle,
  ModalController,
} from '@ionic/angular/standalone';
import { firstValueFrom, timeout } from 'rxjs';

import { IconComponent } from '../../../core/ui/icon.component';
import { environment } from '../../../../environments/environment';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  PLAYBACK_SPEEDS,
  PlaybackSpeed,
  SettingsService,
} from '../../../core/settings/settings.service';
import { AudioCacheService } from '../../audio-player/services/audio-cache.service';

/**
 * Reading settings as flat, ruled sections (no nested cards), sized to its content. The server
 * address is a developer setting and stays folded away.
 */
@Component({
  selector: 'app-settings-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, IonLabel, IonToggle, IonRange, IonSegment, IonSegmentButton, IonInput],
  template: `
    <div class="sheet">
      <header class="head">
        <h2>
          <span lang="te">చదివే సెట్టింగ్‌లు</span>
          <span class="en" lang="en">Reading settings</span>
        </h2>
        <button type="button" class="icon-btn" (click)="dismiss()">
          <sl-icon name="close" />
          <span class="visually-hidden">మూసివేయి · Close</span>
        </button>
      </header>

      <section>
        <h3><span lang="te">రూపం</span> <span class="en" lang="en">Appearance</span></h3>
        <p class="label" id="page-style-label">
          <span lang="te">పేజీ</span> · <span lang="en">Page</span>
        </p>
        <ion-segment
          aria-labelledby="page-style-label"
          [value]="settings.readingTheme()"
          (ionChange)="setReadingTheme($event.detail.value)"
        >
          <ion-segment-button value="ivory">
            <ion-label><span lang="te">ఐవరీ</span> · Ivory</ion-label>
          </ion-segment-button>
          <ion-segment-button value="standard">
            <ion-label><span lang="te">సాధారణం</span> · Standard</ion-label>
          </ion-segment-button>
        </ion-segment>
        <p class="label spaced" id="motion-label">
          <span lang="te">కదలికలు</span> · <span lang="en">Animations</span>
        </p>
        <ion-segment
          aria-labelledby="motion-label"
          [value]="settings.motion()"
          (ionChange)="setMotion($event.detail.value)"
        >
          <ion-segment-button value="system">
            <ion-label><span lang="te">ఫోన్ ప్రకారం</span> · Phone</ion-label>
          </ion-segment-button>
          <ion-segment-button value="on">
            <ion-label><span lang="te">ఆన్</span> · On</ion-label>
          </ion-segment-button>
          <ion-segment-button value="off">
            <ion-label><span lang="te">ఆఫ్</span> · Off</ion-label>
          </ion-segment-button>
        </ion-segment>
        <p class="label spaced" id="light-label">
          <span lang="te">వెలుతురు</span> · <span lang="en">Light</span>
        </p>
        <ion-segment
          aria-labelledby="light-label"
          [value]="settings.theme()"
          (ionChange)="setTheme($event.detail.value)"
        >
          <ion-segment-button value="light">
            <ion-label><span lang="te">పగలు</span> · Day</ion-label>
          </ion-segment-button>
          <ion-segment-button value="dark">
            <ion-label><span lang="te">రాత్రి</span> · Night</ion-label>
          </ion-segment-button>
        </ion-segment>
      </section>

      <section>
        <h3><span lang="te">అక్షర పరిమాణం</span> <span class="en" lang="en">Text size</span></h3>
        <ion-range
          aria-label="అక్షర పరిమాణం · Text size"
          [min]="fontMin"
          [max]="fontMax"
          [step]="0.05"
          [value]="settings.fontScale()"
          (ionInput)="onFontScale($event.detail.value)"
        >
          <span slot="start" class="a-small" lang="te" aria-hidden="true">అ</span>
          <span slot="end" class="a-large" lang="te" aria-hidden="true">అ</span>
        </ion-range>
        <p class="preview" lang="te" aria-hidden="true">
          <span class="num">1</span><span>యెహోవా నా కాపరి; నాకు లేమి కలుగదు.</span>
        </p>
      </section>

      <section>
        <h3><span lang="te">వినడం</span> <span class="en" lang="en">Listening</span></h3>
        <p class="label"><span lang="te">వేగం</span> · Speed</p>
        <ion-segment [value]="settings.speed()" (ionChange)="onSpeed($event.detail.value)">
          @for (s of speeds; track s) {
            <ion-segment-button [value]="s"
              ><ion-label>{{ s }}×</ion-label></ion-segment-button
            >
          }
        </ion-segment>

        <div class="row">
          <ion-toggle
            justify="space-between"
            [checked]="settings.autoContinue()"
            (ionChange)="settings.autoContinue.set($event.detail.checked)"
          >
            <span class="toggle-label">
              <span lang="te">తరువాతి అధ్యాయానికి కొనసాగించు</span>
              <small lang="en">Continue to the next chapter</small>
            </span>
          </ion-toggle>
        </div>

        @if (cache.enabled) {
          <div class="row">
            <span class="toggle-label">
              <span lang="te">సేవ్ చేసిన ఆడియో</span>
              <small lang="en">{{ formatBytes(cache.usageBytes()) }} on this device</small>
            </span>
            <button
              type="button"
              class="text-btn"
              [class.confirm]="confirmClear()"
              (click)="clearCache()"
              [disabled]="!cache.usageBytes()"
            >
              @if (confirmClear()) {
                <span lang="te">మళ్ళీ నొక్కండి</span> · Tap again to delete
              } @else {
                <span lang="te">తొలగించు</span> · Clear
              }
            </button>
          </div>
        }
      </section>

      <details class="developer">
        <summary>
          <span lang="te">డెవలపర్</span> <span class="en" lang="en">Developer</span>
          <sl-icon name="chevron-down" />
        </summary>
        <ion-input
          class="field"
          label="API address"
          labelPlacement="stacked"
          type="url"
          inputmode="url"
          autocapitalize="off"
          autocomplete="off"
          name="api-address"
          [spellcheck]="false"
          [placeholder]="defaultUrl"
          [value]="settings.apiBaseUrlOverride()"
          (ionChange)="settings.apiBaseUrlOverride.set(($event.detail.value ?? '').trim())"
        />
        <div class="row">
          <small class="muted" lang="en">Leave blank to use {{ defaultUrl }}</small>
          <button type="button" class="text-btn" (click)="testConnection()">
            <sl-icon name="server" /> Test
          </button>
        </div>
        @if (connection(); as c) {
          <p class="status" role="status">
            <sl-icon [name]="c.ok ? 'check' : 'alert'" /> {{ c.message }}
          </p>
        }
      </details>
    </div>
  `,
  styles: `
    :host {
      display: block;
      background: var(--ion-background-color);
    }
    .sheet {
      max-height: 88vh;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 20px var(--sl-gutter) calc(24px + var(--ion-safe-area-bottom, 0px));
    }
    .head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 8px;
    }
    h2 {
      display: flex;
      flex-direction: column;
      margin: 0;
      font-size: var(--sl-text-2xl);
      font-weight: 700;
      line-height: 1.5;
    }
    .en {
      font-size: var(--sl-text-sm);
      font-weight: 400;
      color: var(--ion-color-medium);
    }
    .icon-btn {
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
    .icon-btn sl-icon {
      font-size: 22px;
    }

    section {
      margin-top: 20px;
      padding-top: 10px;
      border-top: 2px solid var(--sl-ink);
    }
    h3 {
      display: flex;
      align-items: baseline;
      gap: 8px;
      margin: 0 0 12px;
      font-size: var(--sl-text-md);
      font-weight: 700;
      line-height: 1.5;
    }
    .label.spaced {
      margin-top: 16px;
    }
    .label {
      margin: 0 0 8px;
      font-size: var(--sl-text-sm);
      color: var(--ion-color-medium);
    }

    .a-small {
      font-size: 14px;
      font-weight: 700;
    }
    .a-large {
      font-size: 26px;
      font-weight: 700;
    }
    .preview {
      display: grid;
      grid-template-columns: 2.5rem 1fr;
      margin: 8px 0 0;
      padding: 12px 0;
      border-top: 1px solid var(--sl-rule);
      font-size: calc(var(--sl-text-xl) * var(--verse-font-scale, 1));
      line-height: var(--sl-leading-telugu);
    }
    .preview .num {
      padding-top: 0.5em;
      font-size: 0.62em;
      font-weight: 700;
      line-height: 1.6;
      color: var(--sl-red);
    }

    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 64px;
      margin-top: 12px;
      border-top: 1px solid var(--sl-rule);
    }
    ion-toggle {
      width: 100%;
      min-height: 64px;
    }
    .toggle-label {
      display: flex;
      flex-direction: column;
      font-size: var(--sl-text-md);
      line-height: 1.5;
      white-space: normal;
    }
    .toggle-label small,
    .muted {
      font-size: var(--sl-text-sm);
      color: var(--ion-color-medium);
    }
    .text-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      min-height: var(--sl-target);
      padding: 0 14px;
      border: 1px solid var(--sl-ink);
      border-radius: var(--sl-radius);
      background: none;
      color: var(--sl-ink);
      font: inherit;
      font-size: var(--sl-text-sm);
      font-weight: 700;
      transition: transform var(--sl-dur-1) var(--sl-ease-out);
    }
    .text-btn:active:not(:disabled) {
      transform: scale(0.97);
    }
    .text-btn:disabled {
      border-color: var(--sl-rule);
      color: var(--sl-disabled);
    }
    .text-btn.confirm {
      background: var(--sl-ink);
      color: var(--sl-paper);
    }

    .developer {
      margin-top: 28px;
      border-top: 1px solid var(--sl-rule);
    }
    .developer summary {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: var(--sl-target);
      list-style: none;
      cursor: pointer;
      font-size: var(--sl-text-sm);
      font-weight: 700;
    }
    .developer summary::-webkit-details-marker {
      display: none;
    }
    .developer summary sl-icon {
      margin-left: auto;
      font-size: 18px;
      transition: transform var(--sl-dur-2) var(--sl-ease-out);
    }
    .developer[open] summary sl-icon {
      transform: rotate(180deg);
    }
    .field {
      --background: var(--sl-tint);
      --padding-start: 12px;
      --padding-end: 12px;
      --border-radius: var(--sl-radius);
      margin-top: 4px;
    }
    .status {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      margin: 8px 0 0;
      font-size: var(--sl-text-sm);
      line-height: 1.5;
    }
    .status sl-icon {
      flex-shrink: 0;
      font-size: 16px;
      margin-top: 2px;
    }
  `,
})
export class SettingsSheetComponent implements OnInit, OnDestroy {
  protected readonly settings = inject(SettingsService);
  protected readonly cache = inject(AudioCacheService);
  private readonly modalCtrl = inject(ModalController);
  private readonly http = inject(HttpClient);

  protected readonly fontMin = FONT_SCALE_MIN;
  protected readonly fontMax = FONT_SCALE_MAX;
  protected readonly speeds = PLAYBACK_SPEEDS;
  protected readonly defaultUrl = environment.apiBaseUrl;
  protected readonly connection = signal<{ ok: boolean; message: string } | null>(null);
  /** Clearing downloads asks for a second tap within a few seconds. */
  protected readonly confirmClear = signal(false);
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    void this.cache.refreshUsage();
  }

  ngOnDestroy(): void {
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
  }

  setMotion(value: unknown): void {
    if (value === 'system' || value === 'on' || value === 'off') this.settings.motion.set(value);
  }

  setReadingTheme(theme: unknown): void {
    if (theme === 'ivory' || theme === 'standard') this.settings.readingTheme.set(theme);
  }

  setTheme(mode: unknown): void {
    if (mode === 'light' || mode === 'dark') this.settings.theme.set(mode);
  }

  onFontScale(value: unknown): void {
    if (typeof value === 'number') this.settings.setFontScale(value);
  }

  onSpeed(value: unknown): void {
    const speed = Number(value) as PlaybackSpeed;
    if (PLAYBACK_SPEEDS.includes(speed)) this.settings.speed.set(speed);
  }

  async clearCache(): Promise<void> {
    if (!this.confirmClear()) {
      this.confirmClear.set(true);
      this.confirmTimer = setTimeout(() => this.confirmClear.set(false), 4000);
      return;
    }
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
    this.confirmClear.set(false);
    await this.cache.clear();
  }

  async testConnection(): Promise<void> {
    const base = this.settings.apiBaseUrl();
    this.connection.set({ ok: true, message: `Checking ${base}…` });
    try {
      await firstValueFrom(this.http.get(`${base}/health/live`).pipe(timeout(8000)));
      this.connection.set({ ok: true, message: `Connected to ${base}` });
    } catch {
      this.connection.set({
        ok: false,
        message: `Cannot reach ${base}. Same Wi-Fi? Firewall rule for port 8000?`,
      });
    }
  }

  formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  dismiss(): void {
    void this.modalCtrl.dismiss();
  }
}
