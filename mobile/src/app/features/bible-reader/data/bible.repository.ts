import { Injectable, inject, signal } from '@angular/core';

import { ApiClient, ApiError } from '../../../core/api/api-client.service';
import { Book, Chapter } from '../../../core/models/api.models';
import { JsonStore } from '../../../core/storage/json-store.service';

export interface Loaded<T> {
  data: T;
  /** True when served from the offline cache because the network failed. */
  stale: boolean;
}

/**
 * Bible text: network-first, falling back to the offline copy saved on every successful fetch,
 * so previously opened chapters stay readable without a connection.
 */
@Injectable({ providedIn: 'root' })
export class BibleRepository {
  private readonly api = inject(ApiClient);
  private readonly store = inject(JsonStore);

  /** All 66 books, once loaded (shared by the picker and the reader). */
  readonly books = signal<Book[]>([]);
  private booksRequest: Promise<Loaded<Book[]>> | null = null;

  loadBooks(force = false): Promise<Loaded<Book[]>> {
    if (!force && this.booksRequest) return this.booksRequest;
    this.booksRequest = this.networkFirst('books', () =>
      this.api.get<Book[]>('/api/v1/books'),
    ).then(
      (res) => {
        this.books.set([...res.data].sort((a, b) => a.position - b.position));
        return res;
      },
      (err) => {
        this.booksRequest = null; // allow retry
        throw err;
      },
    );
    return this.booksRequest;
  }

  loadChapter(book: string, chapter: number): Promise<Loaded<Chapter>> {
    const code = book.toUpperCase();
    return this.networkFirst(`chapter.${code}.${chapter}`, () =>
      this.api.get<Chapter>(`/api/v1/books/${encodeURIComponent(code)}/chapters/${chapter}`),
    );
  }

  bookByCode(code: string): Book | undefined {
    return this.books().find((b) => b.code === code.toUpperCase());
  }

  /** Next chapter (in canonical order, across books) that has text on the server. */
  nextAvailable(book: string, chapter: number): { book: string; chapter: number } | null {
    const books = this.books();
    const start = books.findIndex((b) => b.code === book.toUpperCase());
    if (start < 0) return null;
    for (let i = start; i < books.length; i++) {
      const later = books[i].available_chapters.filter((c) => i > start || c > chapter);
      if (later.length) return { book: books[i].code, chapter: Math.min(...later) };
    }
    return null;
  }

  private async networkFirst<T>(key: string, fetcher: () => Promise<T>): Promise<Loaded<T>> {
    try {
      const data = await fetcher();
      void this.store.set(key, data);
      return { data, stale: false };
    } catch (err) {
      // 404 is an authoritative answer; don't mask it with stale data.
      if (err instanceof ApiError && err.kind === 'not_found') throw err;
      const cached = await this.store.get<T>(key);
      if (cached) return { data: cached, stale: true };
      throw err;
    }
  }
}
