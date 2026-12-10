import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonInput,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonNote,
  IonRange,
  IonSegment,
  IonSegmentButton,
  IonTitle,
  IonToggle,
  IonToolbar,
  ModalController,
} from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { close, moon, sunny, text } from 'ionicons/icons';
import { firstValueFrom, timeout } from 'rxjs';

import { environment } from '../../../../environments/environment';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  PLAYBACK_SPEEDS,
  PlaybackSpeed,
  SettingsService,
} from '../../../core/settings/settings.service';
import { AudioCacheService } from '../../audio-player/services/audio-cache.service';

@Component({
  selector: 'app-settings-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonList,
    IonListHeader,
    IonItem,
    IonLabel,
    IonToggle,
    IonRange,
    IonSegment,
    IonSegmentButton,
    IonInput,
    IonNote,
  ],
  template: `
    <ion-header>
      <ion-toolbar>
        <ion-title>Reading settings</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="dismiss()" aria-label="Close">
            <ion-icon slot="icon-only" name="close" />
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding-bottom">
      <ion-list lines="none">
        <ion-item>
          <ion-icon
            slot="start"
            [name]="settings.theme() === 'dark' ? 'moon' : 'sunny'"
            aria-hidden="true"
          />
          <ion-toggle [checked]="settings.theme() === 'dark'" (ionChange)="settings.toggleTheme()">
            Dark mode
          </ion-toggle>
        </ion-item>

        <ion-list-header><ion-label>Text size · అక్షర పరిమాణం</ion-label></ion-list-header>
        <ion-item>
          <ion-range
            aria-label="Telugu text size"
            [min]="fontMin"
            [max]="fontMax"
            [step]="0.05"
            [value]="settings.fontScale()"
            (ionInput)="onFontScale($event.detail.value)"
          >
            <span slot="start" class="a-small">అ</span>
            <span slot="end" class="a-large">అ</span>
          </ion-range>
        </ion-item>
        <p class="preview" aria-hidden="true">యెహోవా నా కాపరి; నాకు లేమి కలుగదు.</p>

        <ion-list-header><ion-label>Playback</ion-label></ion-list-header>
        <ion-item>
          <ion-label>Speed</ion-label>
          <ion-segment
            slot="end"
            class="speed"
            [value]="settings.speed()"
            (ionChange)="onSpeed($event.detail.value)"
          >
            @for (s of speeds; track s) {
              <ion-segment-button [value]="s"
                ><ion-label>{{ s }}×</ion-label></ion-segment-button
              >
            }
          </ion-segment>
        </ion-item>
        <ion-item>
          <ion-toggle
            [checked]="settings.autoContinue()"
            (ionChange)="settings.autoContinue.set($event.detail.checked)"
          >
            Continue to next chapter
          </ion-toggle>
        </ion-item>

        @if (cache.enabled) {
          <ion-item>
            <ion-label>
              Downloaded audio
              <p>{{ formatBytes(cache.usageBytes()) }} saved on this device</p>
            </ion-label>
            <ion-button
              slot="end"
              fill="outline"
              size="small"
              (click)="clearCache()"
              [disabled]="!cache.usageBytes()"
            >
              Clear
            </ion-button>
          </ion-item>
        }

        <ion-list-header><ion-label>Server</ion-label></ion-list-header>
        <ion-item>
          <ion-input
            label="API address"
            labelPlacement="stacked"
            type="url"
            inputmode="url"
            autocapitalize="off"
            [placeholder]="defaultUrl"
            [value]="settings.apiBaseUrlOverride()"
            (ionChange)="settings.apiBaseUrlOverride.set(($event.detail.value ?? '').trim())"
          />
        </ion-item>
        <ion-item>
          <ion-note>Leave blank to use the build default ({{ defaultUrl }}).</ion-note>
          <ion-button slot="end" size="small" fill="clear" (click)="testConnection()"
            >Test</ion-button
          >
        </ion-item>
        @if (connection(); as c) {
          <p class="status" [class.ok]="c.ok">{{ c.message }}</p>
        }
      </ion-list>
    </ion-content>
  `,
  styles: `
    .a-small {
      font-size: 14px;
      padding-right: 8px;
    }
    .a-large {
      font-size: 24px;
      padding-left: 8px;
    }
    .preview {
      margin: 4px 16px 8px;
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--ion-card-background);
      border: 1px solid var(--ion-border-color);
      font-size: calc(20px * var(--verse-font-scale, 1));
      line-height: 1.85;
    }
    .speed {
      max-width: 220px;
    }
    .status {
      margin: 4px 16px;
      font-size: 14px;
      color: var(--ion-color-danger);
    }
    .status.ok {
      color: var(--ion-color-success);
    }
  `,
})
export class SettingsSheetComponent implements OnInit {
  protected readonly settings = inject(SettingsService);
  protected readonly cache = inject(AudioCacheService);
  private readonly modalCtrl = inject(ModalController);
  private readonly http = inject(HttpClient);

  protected readonly fontMin = FONT_SCALE_MIN;
  protected readonly fontMax = FONT_SCALE_MAX;
  protected readonly speeds = PLAYBACK_SPEEDS;
  protected readonly defaultUrl = environment.apiBaseUrl;
  protected readonly connection = signal<{ ok: boolean; message: string } | null>(null);

  ngOnInit(): void {
    void this.cache.refreshUsage();
  }

  onFontScale(value: unknown): void {
    if (typeof value === 'number') this.settings.setFontScale(value);
  }

  onSpeed(value: unknown): void {
    const speed = Number(value) as PlaybackSpeed;
    if (PLAYBACK_SPEEDS.includes(speed)) this.settings.speed.set(speed);
  }

  async clearCache(): Promise<void> {
    await this.cache.clear();
  }

  async testConnection(): Promise<void> {
    const base = this.settings.apiBaseUrl();
    this.connection.set({ ok: true, message: `Checking ${base} …` });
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

addIcons({ close, moon, sunny, text });
