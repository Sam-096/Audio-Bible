import { inject } from '@angular/core';
import { Routes } from '@angular/router';

import { SettingsService } from './core/settings/settings.service';

export const DEFAULT_CHAPTER = { book: 'PSA', chapter: 23 };

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    // Resume where the user left off.
    redirectTo: () => {
      const last = inject(SettingsService).lastRead() ?? DEFAULT_CHAPTER;
      return `/read/${last.book}/${last.chapter}`;
    },
  },
  {
    path: 'read/:book/:chapter',
    loadComponent: () =>
      import('./features/bible-reader/pages/reader.page').then((m) => m.ReaderPage),
  },
  { path: '**', redirectTo: '' },
];
