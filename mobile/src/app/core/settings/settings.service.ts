import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { Preferences } from '@capacitor/preferences';

import { environment } from '../../../environments/environment';
import { setMotionPreference } from '../../features/bible-reader/motion/book-motion';
import { ChapterRef } from '../models/api.models';

export type ThemeMode = 'light' | 'dark';
/** Page style, independent of day/night: printed-Bible ivory, or the original Swiss white. */
export type ReadingTheme = 'ivory' | 'standard';
/** Page-turn and Bible-opening animations: follow the phone's Reduce Motion setting, or override it. */
export type MotionPreference = 'system' | 'on' | 'off';
export const PLAYBACK_SPEEDS = [0.75, 1.0, 1.25] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export const FONT_SCALE_MIN = 0.85;
export const FONT_SCALE_MAX = 1.6;

interface PersistedSettings {
  theme: ThemeMode;
  readingTheme: ReadingTheme;
  motion: MotionPreference;
  fontScale: number;
  speed: PlaybackSpeed;
  autoContinue: boolean;
  apiBaseUrlOverride: string;
  lastRead: ChapterRef | null;
}

const STORAGE_KEY = 'speaklord.settings.v1';

/**
 * User preferences as signals, persisted with @capacitor/preferences
 * (SharedPreferences / UserDefaults on device, localStorage in the browser).
 */
@Injectable({ providedIn: 'root' })
export class SettingsService {
  private readonly document = inject(DOCUMENT);

  readonly theme = signal<ThemeMode>(this.systemTheme());
  readonly readingTheme = signal<ReadingTheme>('ivory');
  readonly motion = signal<MotionPreference>('system');
  /** Multiplier for the verse font size (1 = 20px). */
  readonly fontScale = signal(1);
  readonly speed = signal<PlaybackSpeed>(1.0);
  /** At the end of a chapter, continue with the next chapter that has text. */
  readonly autoContinue = signal(true);
  /** Runtime override of environment.apiBaseUrl (empty = use the build's value). */
  readonly apiBaseUrlOverride = signal('');
  readonly lastRead = signal<ChapterRef | null>(null);

  readonly apiBaseUrl = computed(() =>
    (this.apiBaseUrlOverride().trim() || environment.apiBaseUrl).replace(/\/+$/, ''),
  );

  private loaded = false;

  constructor() {
    // Apply theme to <html> (Ionic dark palette is driven by the .ion-palette-dark class).
    effect(() => {
      const dark = this.theme() === 'dark';
      this.document.documentElement.classList.toggle('ion-palette-dark', dark);
      this.document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    });
    effect(() => {
      this.document.documentElement.classList.toggle(
        'sl-theme-ivory',
        this.readingTheme() === 'ivory',
      );
    });
    effect(() => setMotionPreference(this.motion()));
    effect(() => {
      this.document.documentElement.style.setProperty(
        '--verse-font-scale',
        String(this.fontScale()),
      );
    });
    // Persist on any change (after the initial load, so defaults never clobber saved values).
    effect(() => {
      const snapshot: PersistedSettings = {
        theme: this.theme(),
        readingTheme: this.readingTheme(),
        motion: this.motion(),
        fontScale: this.fontScale(),
        speed: this.speed(),
        autoContinue: this.autoContinue(),
        apiBaseUrlOverride: this.apiBaseUrlOverride(),
        lastRead: this.lastRead(),
      };
      if (this.loaded) {
        void Preferences.set({ key: STORAGE_KEY, value: JSON.stringify(snapshot) });
      }
    });
  }

  /** Called once from an app initializer, before the first route renders. */
  async load(): Promise<void> {
    try {
      const { value } = await Preferences.get({ key: STORAGE_KEY });
      if (value) {
        const s = JSON.parse(value) as Partial<PersistedSettings>;
        if (s.theme === 'light' || s.theme === 'dark') this.theme.set(s.theme);
        if (s.readingTheme === 'ivory' || s.readingTheme === 'standard')
          this.readingTheme.set(s.readingTheme);
        if (s.motion === 'system' || s.motion === 'on' || s.motion === 'off')
          this.motion.set(s.motion);
        if (typeof s.fontScale === 'number') this.setFontScale(s.fontScale);
        if (PLAYBACK_SPEEDS.includes(s.speed as PlaybackSpeed))
          this.speed.set(s.speed as PlaybackSpeed);
        if (typeof s.autoContinue === 'boolean') this.autoContinue.set(s.autoContinue);
        if (typeof s.apiBaseUrlOverride === 'string')
          this.apiBaseUrlOverride.set(s.apiBaseUrlOverride);
        if (s.lastRead?.book && s.lastRead.chapter > 0) this.lastRead.set(s.lastRead);
      }
    } catch (err) {
      console.warn('[settings] could not load, using defaults', err);
    } finally {
      this.loaded = true;
    }
  }

  toggleTheme(): void {
    this.theme.update((t) => (t === 'dark' ? 'light' : 'dark'));
  }

  setFontScale(value: number): void {
    const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, value));
    this.fontScale.set(Math.round(clamped * 100) / 100);
  }

  cycleSpeed(): PlaybackSpeed {
    const i = PLAYBACK_SPEEDS.indexOf(this.speed());
    const next = PLAYBACK_SPEEDS[(i + 1) % PLAYBACK_SPEEDS.length];
    this.speed.set(next);
    return next;
  }

  private systemTheme(): ThemeMode {
    return this.document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }
}
