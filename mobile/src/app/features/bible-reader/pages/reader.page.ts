import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonFooter,
  IonHeader,
  IonIcon,
  IonRefresher,
  IonRefresherContent,
  IonSpinner,
  IonTitle,
  IonToolbar,
  ModalController,
} from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import {
  chevronBack,
  chevronDown,
  chevronForward,
  cloudOfflineOutline,
  textOutline,
} from 'ionicons/icons';

import { ApiError } from '../../../core/api/api-client.service';
import { Chapter, ChapterRef, sameChapter } from '../../../core/models/api.models';
import { SettingsService } from '../../../core/settings/settings.service';
import { MiniPlayerComponent } from '../../audio-player/components/mini-player.component';
import { MicButtonComponent } from '../../voice-navigation/mic-button.component';
import {
  AudioPlayerService,
  PlayerSession,
} from '../../audio-player/services/audio-player.service';
import { BookChapterPickerComponent } from '../components/book-chapter-picker.component';
import { SettingsSheetComponent } from '../components/settings-sheet.component';
import { BibleRepository } from '../data/bible.repository';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; chapter: Chapter; stale: boolean }
  | { kind: 'error'; message: string; notFound: boolean };

@Component({
  selector: 'app-reader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonFooter,
    IonSpinner,
    IonRefresher,
    IonRefresherContent,
    MiniPlayerComponent,
    MicButtonComponent,
  ],
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-title>
          <button
            type="button"
            class="title-button"
            (click)="openPicker()"
            aria-label="Choose book and chapter"
          >
            <span>{{ heading() }}</span>
            <ion-icon name="chevron-down" aria-hidden="true" />
          </button>
        </ion-title>
        <ion-buttons slot="end">
          <app-mic-button />
          <ion-button (click)="openSettings()" aria-label="Reading settings">
            <ion-icon slot="icon-only" name="text-outline" />
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    <ion-content #content>
      <ion-refresher slot="fixed" (ionRefresh)="refresh($event)">
        <ion-refresher-content />
      </ion-refresher>

      @switch (state().kind) {
        @case ('loading') {
          <div class="center"><ion-spinner /></div>
        }
        @case ('error') {
          @let err = errorState();
          <div class="center">
            @if (err?.notFound) {
              <p class="te">
                à°ˆ à°…à°§à±à°¯à°¾à°¯à°‚ à°‡à°‚à°•à°¾ à°…à°‚à°¦à±à°¬à°¾à°Ÿà±à°²à±‹ à°²à±‡à°¦à±.
              </p>
              <p>This chapter's Telugu text isn't on the server yet.</p>
              <ion-button (click)="openPicker()">Choose another chapter</ion-button>
            } @else {
              <ion-icon name="cloud-offline-outline" class="big" aria-hidden="true" />
              <p>{{ err?.message }}</p>
              <ion-button fill="outline" (click)="load()">Retry</ion-button>
              <ion-button fill="clear" (click)="openSettings()">Server settings</ion-button>
            }
          </div>
        }
        @case ('ready') {
          @let ch = loaded()!;
          @if (isStale()) {
            <div class="stale" role="status">
              <ion-icon name="cloud-offline-outline" aria-hidden="true" /> Offline: showing saved
              text
            </div>
          }
          <article class="reader" [attr.lang]="'te'">
            <h1 class="chapter-title">
              {{ ch.book_name_te }} <span>{{ ch.number }}</span>
            </h1>
            @for (verse of ch.verses; track verse.number) {
              <p
                class="verse"
                [id]="'verse-' + verse.number"
                [class.active]="verse.number === activeVerse()"
                [attr.aria-current]="verse.number === activeVerse() ? 'true' : null"
                (click)="playFrom(verse.number)"
              >
                <sup class="num">{{ verse.number }}</sup>{{ verse.text }}
              </p>
            }
          </article>

          <nav class="chapter-nav" aria-label="Chapter navigation">
            <ion-button fill="clear" [disabled]="!ch.previous" (click)="goTo(ch.previous)">
              <ion-icon slot="start" name="chevron-back" /> {{ ch.previous ?? '' }}
            </ion-button>
            <ion-button fill="clear" [disabled]="!ch.next" (click)="goTo(ch.next)">
              {{ ch.next ?? '' }} <ion-icon slot="end" name="chevron-forward" />
            </ion-button>
          </nav>
        }
      }
    </ion-content>

    <ion-footer class="ion-no-border">
      <app-mini-player [displayed]="displayedSession()" (openSession)="openRef($event)" />
    </ion-footer>
  `,
  styles: `
    .title-button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: none;
      border: 0;
      color: inherit;
      font: inherit;
      font-weight: 600;
      font-size: 19px;
      padding: 6px 4px;
    }
    .title-button ion-icon {
      font-size: 16px;
      color: var(--ion-color-medium);
    }
    .center {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 60%;
      padding: 32px 24px;
      text-align: center;
    }
    .center .te {
      font-size: 20px;
      font-weight: 600;
    }
    .big {
      font-size: 48px;
      color: var(--ion-color-medium);
    }
    .stale {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 6px;
      font-size: 13px;
      color: var(--ion-color-medium);
      background: var(--ion-toolbar-background);
    }
    .reader {
      max-width: 720px;
      margin: 0 auto;
      padding: 8px 20px 24px;
    }
    .chapter-title {
      font-size: calc(26px * var(--verse-font-scale, 1));
      font-weight: 700;
      margin: 12px 0 16px;
      line-height: 1.6;
    }
    .chapter-title span {
      color: var(--sl-verse-number);
    }
    .verse {
      font-size: calc(20px * var(--verse-font-scale, 1));
      line-height: 1.9; /* Telugu vowel signs and conjuncts need generous leading */
      margin: 0 -12px 6px;
      padding: 6px 12px;
      border-radius: 10px;
      border-left: 3px solid transparent;
      transition:
        background-color 200ms ease,
        border-color 200ms ease;
      cursor: pointer;
      scroll-margin: 96px;
    }
    .verse.active {
      background: var(--sl-active-bg);
      border-left-color: var(--sl-active-border);
    }
    .num {
      color: var(--sl-verse-number);
      font-size: 0.62em;
      font-weight: 700;
      margin-right: 6px;
      font-variant-numeric: tabular-nums;
      vertical-align: super;
      line-height: 0;
    }
    .chapter-nav {
      display: flex;
      justify-content: space-between;
      max-width: 720px;
      margin: 0 auto;
      padding: 0 8px 24px;
    }
    @media (prefers-reduced-motion: reduce) {
      .verse {
        transition: none;
      }
    }
  `,
})
export class ReaderPage {
  private readonly bible = inject(BibleRepository);
  private readonly player = inject(AudioPlayerService);
  private readonly settings = inject(SettingsService);
  private readonly modal = inject(ModalController);
  private readonly router = inject(Router);
  private readonly host = inject(ElementRef<HTMLElement>);

  /** Route params, bound by withComponentInputBinding(). */
  readonly book = input.required<string>();
  readonly chapterParam = input.required<string>({ alias: 'chapter' });

  private readonly content = viewChild<IonContent>('content');

  protected readonly state = signal<LoadState>({ kind: 'loading' });

  protected readonly ref = computed<ChapterRef>(() => ({
    book: this.book().toUpperCase(),
    chapter: Number.parseInt(this.chapterParam(), 10) || 1,
  }));

  protected readonly chapterData = computed(() => {
    const s = this.state();
    return s.kind === 'ready' ? s : null;
  });
  /** The loaded chapter, or null while loading / on error. */
  protected readonly loaded = computed(() => this.chapterData()?.chapter ?? null);
  protected readonly isStale = computed(() => this.chapterData()?.stale ?? false);
  protected readonly errorState = computed(() => {
    const s = this.state();
    return s.kind === 'error' ? s : null;
  });

  protected readonly heading = computed(() => {
    const ch = this.loaded();
    if (ch) return `${ch.book_name_te} ${ch.number}`;
    const book = this.bible.books().find((b) => b.code === this.ref().book);
    return book
      ? `${book.name_te} ${this.ref().chapter}`
      : `${this.ref().book} ${this.ref().chapter}`;
  });

  /** The on-screen chapter as a playable session. */
  protected readonly displayedSession = computed<PlayerSession | null>(() => {
    const ch = this.loaded();
    if (!ch) return null;
    return {
      ref: { book: ch.book_code, chapter: ch.number },
      bookName: ch.book_name_te,
      verses: ch.verses.map((v) => v.number),
    };
  });

  /** Verse to highlight: only when the player is on this chapter. */
  protected readonly activeVerse = computed(() => {
    const s = this.player.session();
    return s && sameChapter(s.ref, this.ref()) && this.player.status() !== 'idle'
      ? this.player.currentVerse()
      : null;
  });

  constructor() {
    // (Re)load whenever the route changes.
    effect(() => {
      const ref = this.ref();
      untracked(() => void this.load(ref));
    });

    // Auto-scroll the active verse into view.
    effect(() => {
      const verse = this.activeVerse();
      if (verse === null) return;
      untracked(() => this.scrollToVerse(verse));
    });

    // Follow playback into the next chapter (auto-continue).
    effect(() => {
      const next = this.player.followRequest();
      if (!next) return;
      untracked(() => {
        this.player.followRequest.set(null);
        if (!sameChapter(next, this.ref())) this.openRef(next);
      });
    });
  }

  async load(ref: ChapterRef = this.ref()): Promise<void> {
    const current = this.state();
    if (
      current.kind !== 'ready' ||
      !sameChapter({ book: current.chapter.book_code, chapter: current.chapter.number }, ref)
    ) {
      this.state.set({ kind: 'loading' });
    }
    try {
      const { data, stale } = await this.bible.loadChapter(ref.book, ref.chapter);
      if (!sameChapter(ref, this.ref())) return; // user navigated meanwhile
      this.state.set({ kind: 'ready', chapter: data, stale });
      this.settings.lastRead.set(ref);
      await this.content()?.scrollToTop(0);
      const verse = this.activeVerse();
      if (verse !== null) this.scrollToVerse(verse);
    } catch (err) {
      if (!sameChapter(ref, this.ref())) return;
      const notFound = err instanceof ApiError && err.kind === 'not_found';
      this.state.set({
        kind: 'error',
        notFound,
        message: err instanceof Error ? err.message : 'Could not load this chapter.',
      });
    }
  }

  async refresh(event: CustomEvent): Promise<void> {
    await Promise.all([this.load(), this.bible.loadBooks(true).catch(() => undefined)]);
    (event.target as HTMLIonRefresherElement).complete();
  }

  playFrom(verse: number): void {
    const session = this.displayedSession();
    if (!session) return;
    const playingHere = sameChapter(this.player.session()?.ref, session.ref);
    if (playingHere && this.player.currentVerse() === verse && this.player.status() !== 'idle') {
      void this.player.toggle();
    } else {
      void this.player.playChapter(session, verse);
    }
  }

  goTo(chapter: number | null): void {
    if (chapter) this.openRef({ book: this.ref().book, chapter });
  }

  openRef(ref: ChapterRef | null): void {
    if (ref) void this.router.navigate(['/read', ref.book, ref.chapter], { replaceUrl: true });
  }

  async openPicker(): Promise<void> {
    const modal = await this.modal.create({
      component: BookChapterPickerComponent,
      componentProps: { currentRef: this.ref() },
      cssClass: 'sheet-modal',
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<ChapterRef>();
    if (role === 'select' && data) this.openRef(data);
  }

  async openSettings(): Promise<void> {
    const modal = await this.modal.create({
      component: SettingsSheetComponent,
      breakpoints: [0, 0.6, 0.95],
      initialBreakpoint: 0.6,
      cssClass: 'sheet-modal',
    });
    await modal.present();
    await modal.onWillDismiss();
    // The server address may have changed: retry if this chapter failed to load.
    if (this.state().kind === 'error') void this.load();
  }

  private scrollToVerse(verse: number): void {
    // Wait a frame so a freshly rendered chapter is laid out.
    requestAnimationFrame(() => {
      const el = (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>(
        `#verse-${verse}`,
      );
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    });
  }
}

addIcons({ chevronBack, chevronDown, chevronForward, cloudOfflineOutline, textOutline });
