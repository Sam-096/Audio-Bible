import { provideHttpClient } from '@angular/common/http';
import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import {
  PreloadAllModules,
  provideRouter,
  withComponentInputBinding,
  withPreloading,
} from '@angular/router';
import { provideIonicAngular } from '@ionic/angular/standalone';

import { routes } from './app.routes';
import { SettingsService } from './core/settings/settings.service';
import { BibleRepository } from './features/bible-reader/data/bible.repository';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Signals-only change detection: no zone.js.
    provideZonelessChangeDetection(),
    provideIonicAngular(),
    // On devices, CapacitorHttp (capacitor.config.ts) routes these requests through native HTTP.
    provideHttpClient(),
    provideRouter(routes, withComponentInputBinding(), withPreloading(PreloadAllModules)),
    provideAppInitializer(async () => {
      // inject() only works synchronously, before the first await.
      const settings = inject(SettingsService);
      const bible = inject(BibleRepository);
      await settings.load();
      // Warm the book list in the background; the reader awaits the same promise.
      bible.loadBooks().catch(() => undefined);
    }),
  ],
};
