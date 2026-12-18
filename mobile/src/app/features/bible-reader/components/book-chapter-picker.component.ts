import {
  ChangeDetectionStrategy,
  Component,
  Input,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonLabel,
  IonSearchbar,
  IonSegment,
  IonSegmentButton,
  IonToolbar,
  ModalController,
} from '@ionic/angular/standalone';

import { IconComponent } from '../../../core/ui/icon.component';
import { FAMILIES, familyOf } from '../../../core/models/book-families';
import { Book, ChapterRef, Testament } from '../../../core/models/api.models';
import { BibleRepository } from '../data/bible.repository';

/**
 * Two-step sheet: pick one of the 66 books (OT/NT tabs + search, grouped by family under ruled
 * heads), then a chapter from a ruled grid. Chapters whose Telugu text isn't on the server yet are
 * shown but disabled. Dismisses with a ChapterRef, or nothing when closed.
 */
@Component({
  selector: 'app-book-chapter-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonHeader,
    IonToolbar,
    IonButton,
    IconComponent,
    IonContent,
    IonSearchbar,
    IonSegment,
    IonSegmentButton,
    IonLabel,
  ],
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <div class="bar">
          @if (selectedBook(); as book) {
            <button type="button" class="icon-btn back" (click)="selectedBook.set(null)">
              <sl-icon name="chevron-left" />
              <span class="visually-hidden">పుస్తకాలకు తిరిగి · Back to books</span>
            </button>
            <h2 class="sheet-title" lang="te">{{ book.name_te }}</h2>
          } @else {
            <h2 class="sheet-title">
              <span lang="te">పుస్తకాలు</span>
              <span class="en" lang="en">Books</span>
            </h2>
          }
          <button type="button" class="icon-btn" (click)="close()">
            <sl-icon name="close" />
            <span class="visually-hidden">మూసివేయి · Close</span>
          </button>
        </div>
      </ion-toolbar>

      @if (!selectedBook()) {
        <div class="filters">
          <ion-segment [value]="testament()" (ionChange)="setTestament($event.detail.value)">
            <ion-segment-button value="OT"
              ><ion-label lang="te">పాత నిబంధన</ion-label></ion-segment-button
            >
            <ion-segment-button value="NT"
              ><ion-label lang="te">క్రొత్త నిబంధన</ion-label></ion-segment-button
            >
          </ion-segment>
          <ion-searchbar
            class="search"
            placeholder="వెతకండి · Search…"
            [debounce]="120"
            [value]="query()"
            (ionInput)="query.set($event.detail.value ?? '')"
          />
        </div>
      }
    </ion-header>

    <ion-content>
      @if (selectedBook(); as book) {
        <div class="book-hero">
          <p class="book-line">
            <span class="mark" [style.background]="famVar(book)" aria-hidden="true"></span>
            <span lang="en">{{ book.name_en }}</span>
            <span>{{ book.chapter_count }} అధ్యాయాలు</span>
          </p>
          @if (book.available_chapters.length < book.chapter_count) {
            <p class="book-note">
              <span lang="te">బూడిద రంగు అధ్యాయాలు ఇంకా అందుబాటులో లేవు</span>
              <span lang="en">Grey chapters aren't available yet.</span>
            </p>
          }
        </div>
        <div class="chapter-grid" role="list" [attr.aria-label]="book.name_te">
          @for (n of chapterNumbers(); track n) {
            <div role="listitem" class="cell">
              <button
                type="button"
                class="chapter"
                [class.current]="book.code === current()?.book && n === current()?.chapter"
                [attr.aria-current]="
                  book.code === current()?.book && n === current()?.chapter ? 'true' : null
                "
                [disabled]="!isAvailable(book, n)"
                [attr.aria-label]="book.name_te + ' ' + n"
                (click)="choose(book, n)"
              >
                {{ n }}
              </button>
            </div>
          }
        </div>
      } @else if (loading()) {
        <div class="center" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <span class="visually-hidden">లోడ్ అవుతోంది · Loading</span>
        </div>
      } @else if (loadError()) {
        <div class="center">
          <p><strong lang="te">పుస్తకాలు లోడ్ కాలేదు</strong><br />{{ loadError() }}</p>
          <ion-button class="primary-action" (click)="reload()">
            <span lang="te">మళ్ళీ ప్రయత్నించండి</span>&nbsp;·&nbsp;Try again
          </ion-button>
        </div>
      } @else {
        @for (group of groups(); track group.family.id) {
          <section class="family">
            <h3 class="family-head">
              <span
                class="mark"
                [style.background]="'var(--sl-fam-' + group.family.id + ')'"
                aria-hidden="true"
              ></span>
              <span lang="te">{{ group.family.te }}</span>
              <small lang="en">{{ group.family.en }}</small>
            </h3>
            <ul class="books">
              @for (book of group.books; track book.code) {
                <li>
                  <button
                    type="button"
                    class="book"
                    [class.current]="book.code === current()?.book"
                    [attr.aria-current]="book.code === current()?.book ? 'true' : null"
                    (click)="openBook(book)"
                  >
                    <span class="names">
                      <strong lang="te">{{ book.name_te }}</strong>
                      <small lang="en">{{ book.name_en }}</small>
                    </span>
                    <span class="count">
                      @if (book.code === current()?.book) {
                        <span class="now">ఇప్పుడు</span>
                      }
                      @if (
                        book.available_chapters.length &&
                        book.available_chapters.length < book.chapter_count
                      ) {
                        {{ book.available_chapters.length }} / {{ book.chapter_count }}
                      } @else {
                        {{ book.chapter_count }}
                      }
                      అధ్యాయాలు
                    </span>
                    <sl-icon name="chevron-right" />
                  </button>
                </li>
              }
            </ul>
          </section>
        } @empty {
          <div class="center">
            <p>
              <strong lang="te">ఏ పుస్తకమూ సరిపోలలేదు</strong><br />
              <span lang="en">No books match “{{ query() }}”.</span>
            </p>
          </div>
        }
      }
    </ion-content>
  `,
  styles: `
    .bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding-top: 8px;
    }
    .sheet-title {
      flex: 1;
      min-width: 0;
      margin: 0;
      padding-left: 8px;
      font-size: var(--sl-text-2xl);
      font-weight: 700;
      line-height: 1.5;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sheet-title .en {
      margin-left: 8px;
      font-size: var(--sl-text-md);
      font-weight: 400;
      color: var(--ion-color-medium);
    }
    .back + .sheet-title {
      padding-left: 0;
    }
    .icon-btn {
      display: grid;
      place-items: center;
      flex-shrink: 0;
      width: var(--sl-target);
      height: var(--sl-target);
      border: 0;
      background: none;
      color: var(--sl-ink);
      transition: transform var(--sl-dur-1) var(--sl-ease-out);
    }
    .icon-btn:active {
      transform: scale(0.95);
    }
    .icon-btn sl-icon {
      font-size: 22px;
    }
    .filters {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 4px var(--sl-gutter) 16px;
      background: var(--ion-background-color);
      box-shadow: inset 0 -1px 0 var(--sl-rule);
    }
    ion-searchbar.search {
      --box-shadow: none;
      padding: 0;
    }

    .center {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 12px;
      padding: 40px var(--sl-gutter);
      line-height: 1.6;
    }
    .center p {
      margin: 0;
      color: var(--ion-color-medium);
    }
    .center strong {
      color: var(--sl-ink);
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

    /* ---- Families: a heavy rule, a square colour mark, then the books ------------------------ */
    .family {
      padding: 0 var(--sl-gutter);
    }
    .family-head {
      display: flex;
      align-items: baseline;
      gap: 10px;
      margin: 28px 0 0;
      padding: 10px 0 8px;
      border-top: 2px solid var(--sl-ink);
      font-size: var(--sl-text-md);
      font-weight: 700;
      line-height: 1.5;
    }
    .family-head small {
      font-size: var(--sl-text-sm);
      font-weight: 400;
      color: var(--ion-color-medium);
    }
    .mark {
      flex-shrink: 0;
      width: 10px;
      height: 10px;
    }
    .books {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .book {
      display: flex;
      align-items: center;
      gap: 12px;
      width: calc(100% + 2 * var(--sl-gutter));
      min-height: 64px;
      margin: 0 calc(var(--sl-gutter) * -1);
      padding: 8px var(--sl-gutter);
      border: 0;
      border-top: 1px solid var(--sl-rule);
      background: none;
      color: var(--sl-ink);
      font: inherit;
      text-align: left;
      transition: background-color var(--sl-dur-2) ease;
    }
    .book:active,
    .book.current {
      background: var(--sl-tint);
    }
    .names {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-width: 0;
    }
    .names strong {
      font-size: var(--sl-text-lg);
      font-weight: 700;
      line-height: 1.5;
    }
    .names small {
      font-size: var(--sl-text-sm);
      color: var(--ion-color-medium);
      line-height: 1.4;
    }
    .count {
      flex-shrink: 0;
      font-size: var(--sl-text-sm);
      color: var(--ion-color-medium);
    }
    .now {
      margin-right: 8px;
      color: var(--sl-red);
      font-weight: 700;
    }
    .book sl-icon {
      flex-shrink: 0;
      font-size: 18px;
      color: var(--ion-color-medium);
    }
    @media (hover: hover) and (pointer: fine) {
      .book:hover {
        background: var(--sl-tint);
      }
    }

    /* ---- Chapters: a ruled grid ------------------------------------------------------------------ */
    .book-hero {
      padding: 4px var(--sl-gutter) 16px;
    }
    .book-line {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 0;
      font-size: var(--sl-text-md);
      line-height: 1.6;
    }
    .book-line span:not(.mark) + span::before {
      content: '· ';
      color: var(--ion-color-medium);
    }
    .book-note {
      display: flex;
      flex-direction: column;
      margin: 6px 0 0;
      font-size: var(--sl-text-sm);
      line-height: 1.5;
      color: var(--ion-color-medium);
    }
    .chapter-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
      gap: 1px;
      margin: 0 var(--sl-gutter) 32px;
      border: 1px solid var(--sl-rule);
      background: var(--sl-rule);
    }
    .cell {
      display: grid;
      background: var(--ion-background-color);
    }
    .chapter {
      aspect-ratio: 1;
      min-height: var(--sl-target);
      border: 0;
      background: var(--ion-background-color);
      color: var(--sl-ink);
      font: inherit;
      font-size: var(--sl-text-lg);
      font-weight: 700;
      transition: background-color var(--sl-dur-2) ease;
    }
    .chapter:active:not(:disabled) {
      background: var(--sl-tint);
    }
    .chapter:disabled {
      color: var(--sl-disabled);
      font-weight: 400;
    }
    .chapter.current {
      background: var(--sl-ink);
      color: var(--sl-paper);
    }
    @media (hover: hover) and (pointer: fine) {
      .chapter:hover:not(:disabled):not(.current) {
        background: var(--sl-tint);
      }
    }
  `,
})
export class BookChapterPickerComponent implements OnInit {
  private readonly modalCtrl = inject(ModalController);
  private readonly bible = inject(BibleRepository);

  /**
   * Currently open chapter (highlighted). ModalController assigns componentProps as plain
   * properties (not via setInput), so this is a setter feeding a signal rather than input().
   */
  @Input() set currentRef(value: ChapterRef | null) {
    this.current.set(value);
  }
  readonly current = signal<ChapterRef | null>(null);

  readonly testament = signal<Testament>('OT');
  readonly query = signal('');
  readonly selectedBook = signal<Book | null>(null);
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);

  readonly filteredBooks = computed(() => {
    const q = this.query().trim().toLowerCase();
    const books = this.bible.books();
    // Searching spans both testaments.
    if (q) {
      return books.filter(
        (b) =>
          b.name_te.includes(q) ||
          b.name_en.toLowerCase().includes(q) ||
          b.code.toLowerCase() === q,
      );
    }
    return books.filter((b) => b.testament === this.testament());
  });

  /** Books grouped by family (transit lines), in canonical order. */
  readonly groups = computed(() =>
    FAMILIES.map((family) => ({
      family,
      books: this.filteredBooks().filter((b) => familyOf(b.code, b.testament) === family.id),
    })).filter((g) => g.books.length),
  );

  readonly chapterNumbers = computed(() => {
    const book = this.selectedBook();
    return book ? Array.from({ length: book.chapter_count }, (_, i) => i + 1) : [];
  });

  // Inputs (componentProps) are bound after construction, so start in ngOnInit.
  async ngOnInit(): Promise<void> {
    if (!this.bible.books().length) await this.reload();
    const cur = this.current();
    const book = cur ? this.bible.bookByCode(cur.book) : undefined;
    if (book) this.testament.set(book.testament);
  }

  async reload(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(null);
    try {
      await this.bible.loadBooks(true);
    } catch (err) {
      this.loadError.set(err instanceof Error ? err.message : 'Could not load books.');
    } finally {
      this.loading.set(false);
    }
  }

  setTestament(value: unknown): void {
    if (value === 'OT' || value === 'NT') this.testament.set(value);
  }

  openBook(book: Book): void {
    // Single-chapter-with-text books jump straight in.
    if (book.chapter_count === 1 && this.isAvailable(book, 1)) {
      this.choose(book, 1);
      return;
    }
    this.selectedBook.set(book);
  }

  famVar(book: Book): string {
    return 'var(--sl-fam-' + familyOf(book.code, book.testament) + ')';
  }

  isAvailable(book: Book, chapter: number): boolean {
    return book.available_chapters.includes(chapter);
  }

  choose(book: Book, chapter: number): void {
    void this.modalCtrl.dismiss({ book: book.code, chapter } satisfies ChapterRef, 'select');
  }

  close(): void {
    void this.modalCtrl.dismiss(null, 'cancel');
  }
}
