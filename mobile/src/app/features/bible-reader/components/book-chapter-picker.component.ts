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
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonNote,
  IonSearchbar,
  IonSegment,
  IonSegmentButton,
  IonSpinner,
  IonTitle,
  IonToolbar,
  ModalController,
} from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { chevronBack, close } from 'ionicons/icons';

import { Book, ChapterRef, Testament } from '../../../core/models/api.models';
import { BibleRepository } from '../data/bible.repository';

/**
 * Two-step modal: pick one of the 66 books (OT/NT tabs + search), then a chapter.
 * Chapters whose Telugu text isn't on the server yet are shown but disabled.
 * Dismisses with a ChapterRef, or nothing when closed.
 */
@Component({
  selector: 'app-book-chapter-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonSearchbar,
    IonSegment,
    IonSegmentButton,
    IonLabel,
    IonList,
    IonItem,
    IonNote,
    IonSpinner,
  ],
  template: `
    <ion-header>
      <ion-toolbar>
        @if (selectedBook(); as book) {
          <ion-buttons slot="start">
            <ion-button (click)="selectedBook.set(null)" aria-label="Back to books">
              <ion-icon slot="icon-only" name="chevron-back" />
            </ion-button>
          </ion-buttons>
          <ion-title>{{ book.name_te }}</ion-title>
        } @else {
          <ion-title>పుస్తకాలు · Books</ion-title>
        }
        <ion-buttons slot="end">
          <ion-button (click)="close()" aria-label="Close">
            <ion-icon slot="icon-only" name="close" />
          </ion-button>
        </ion-buttons>
      </ion-toolbar>

      @if (!selectedBook()) {
        <ion-toolbar>
          <ion-segment [value]="testament()" (ionChange)="setTestament($event.detail.value)">
            <ion-segment-button value="OT"><ion-label>పాత నిబంధన</ion-label></ion-segment-button>
            <ion-segment-button value="NT"><ion-label>క్రొత్త నిబంధన</ion-label></ion-segment-button>
          </ion-segment>
        </ion-toolbar>
        <ion-toolbar>
          <ion-searchbar
            placeholder="Search · వెతకండి"
            [debounce]="120"
            [value]="query()"
            (ionInput)="query.set($event.detail.value ?? '')"
          />
        </ion-toolbar>
      }
    </ion-header>

    <ion-content>
      @if (selectedBook(); as book) {
        <p class="hint">
          {{ book.name_en }} · {{ book.chapter_count }} chapters.
          @if (book.available_chapters.length < book.chapter_count) {
            Highlighted chapters have Telugu text on the server.
          }
        </p>
        <div class="chapter-grid" role="list">
          @for (n of chapterNumbers(); track n) {
            <button
              type="button"
              role="listitem"
              class="chapter"
              [class.available]="isAvailable(book, n)"
              [class.current]="book.code === current()?.book && n === current()?.chapter"
              [disabled]="!isAvailable(book, n)"
              [attr.aria-label]="book.name_en + ' chapter ' + n"
              (click)="choose(book, n)"
            >
              {{ n }}
            </button>
          }
        </div>
      } @else if (loading()) {
        <div class="center"><ion-spinner /></div>
      } @else if (loadError()) {
        <div class="center">
          <p>{{ loadError() }}</p>
          <ion-button fill="outline" (click)="reload()">Retry</ion-button>
        </div>
      } @else {
        <ion-list lines="full">
          @for (book of filteredBooks(); track book.code) {
            <ion-item
              button
              detail="false"
              (click)="openBook(book)"
              [class.current]="book.code === current()?.book"
            >
              <ion-label>
                <h2 class="te">{{ book.name_te }}</h2>
                <p>{{ book.name_en }}</p>
              </ion-label>
              <ion-note slot="end">
                @if (book.available_chapters.length) {
                  <span class="badge"
                    >{{ book.available_chapters.length }}/{{ book.chapter_count }}</span
                  >
                } @else {
                  {{ book.chapter_count }}
                }
              </ion-note>
            </ion-item>
          } @empty {
            <p class="hint">No books match “{{ query() }}”.</p>
          }
        </ion-list>
      }
    </ion-content>
  `,
  styles: `
    .hint {
      padding: 12px 16px 0;
      color: var(--ion-color-medium);
      font-size: 14px;
    }
    .center {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      padding: 48px 16px;
      text-align: center;
    }
    h2.te {
      font-size: 18px;
      font-weight: 600;
    }
    ion-item.current h2 {
      color: var(--ion-color-primary);
    }
    .badge {
      color: var(--ion-color-primary);
      font-weight: 600;
    }
    .chapter-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
      gap: 10px;
      padding: 16px;
    }
    .chapter {
      aspect-ratio: 1;
      border-radius: 12px;
      font: inherit;
      font-size: 17px;
      border: 1px solid var(--ion-border-color);
      background: transparent;
      color: var(--ion-color-medium);
      opacity: 0.55;
    }
    .chapter.available {
      opacity: 1;
      color: var(--ion-text-color);
      background: var(--ion-card-background);
      font-weight: 600;
    }
    .chapter.current {
      border: 2px solid var(--ion-color-primary);
      color: var(--ion-color-primary);
    }
    .chapter:not(:disabled):active {
      transform: scale(0.96);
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

addIcons({ chevronBack, close });
