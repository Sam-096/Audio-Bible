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
  IonContent,
  IonFooter,
  IonHeader,
  IonRefresher,
  IonRefresherContent,
  IonToolbar,
  ModalController,
} from '@ionic/angular/standalone';

import { ApiError } from '../../../core/api/api-client.service';
import { Chapter, ChapterRef, sameChapter } from '../../../core/models/api.models';
import { SettingsService } from '../../../core/settings/settings.service';
import { IconComponent } from '../../../core/ui/icon.component';
import { MiniPlayerComponent } from '../../audio-player/components/mini-player.component';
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

const HINT_KEY = 'sl.hint.verse-tap.v1';

@Component({
  selector: 'app-reader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonHeader,
    IonToolbar,
    IonButton,
    IonContent,
    IonFooter,
    IonRefresher,
    IonRefresherContent,
    MiniPlayerComponent,
    IconComponent,
  ],
  template: `
    <ion-header class="ion-no-border" [class.ruled]="compact()">
      <ion-toolbar>
        <div class="bar">
          <!-- Large-title pattern: the compact title appears once the chapter head scrolls away. -->
          <button
            type="button"
            class="compact-title"
            [class.shown]="compact() || state().kind !== 'ready'"
            [attr.aria-hidden]="compact() || state().kind !== 'ready' ? null : 'true'"
            [attr.tabindex]="compact() || state().kind !== 'ready' ? null : -1"
            (click)="openPicker()"
          >
            <span lang="te">{{ heading() }}</span>
            <sl-icon name="chevron-down" />
            <span class="visually-hidden">, అధ్యాయం మార్చండి · choose chapter</span>
          </button>
          <button type="button" class="tool" (click)="openSettings()">
            <span class="glyph" lang="te" aria-hidden="true"
              ><span class="small">అ</span><span class="large">అ</span></span
            >
            <span class="visually-hidden">చదివే సెట్టింగ్‌లు · Reading settings</span>
          </button>
        </div>
      </ion-toolbar>
    </ion-header>

    <ion-content #content>
      <ion-refresher slot="fixed" (ionRefresh)="refresh($event)">
        <ion-refresher-content />
      </ion-refresher>

      @switch (state().kind) {
        @case ('loading') {
          <div class="page skeleton" role="status">
            <span class="visually-hidden">లోడ్ అవుతోంది · Loading chapter</span>
            <span class="sk sk-num"></span>
            <span class="sk sk-title"></span>
            @for (w of skeletonLines; track $index) {
              <span class="sk" [style.width.%]="w"></span>
            }
          </div>
        }
        @case ('error') {
          @let err = errorState();
          <div class="page empty">
            <sl-icon class="empty-icon" [name]="err?.notFound ? 'book' : 'cloud-off'" />
            @if (err?.notFound) {
              <h1 lang="te">ఈ అధ్యాయం ఇంకా అందుబాటులో లేదు</h1>
              <p lang="en">This chapter's Telugu text isn't available yet.</p>
              <ion-button class="primary-action" (click)="openPicker()">
                <span lang="te">మరో అధ్యాయం ఎంచుకోండి</span>&nbsp;·&nbsp;Choose another
              </ion-button>
            } @else {
              <h1 lang="te">కనెక్ట్ కాలేదు</h1>
              <p lang="en">{{ err?.message }}</p>
              <ion-button class="primary-action" (click)="load()">
                <sl-icon name="refresh" slot="start" class="btn-icon" />
                <span lang="te">మళ్ళీ ప్రయత్నించండి</span>&nbsp;·&nbsp;Try again
              </ion-button>
            }
          </div>
        }
        @case ('ready') {
          @let ch = loaded()!;
          <article class="page" lang="te" #article>
            @if (isStale()) {
              <p class="notice" role="status">
                <sl-icon name="cloud-off" />
                <span>ఆఫ్‌లైన్ · సేవ్ చేసిన పాఠం</span>
                <span class="en" lang="en">Offline · saved text</span>
              </p>
            }

            <header class="chapter-head" #head>
              <h1>
                <button type="button" class="head-button" (click)="openPicker()">
                  <span class="numeral">{{ ch.number }}</span>
                  <span class="book">
                    <span class="book-name">{{ ch.book_name_te }}</span>
                    <sl-icon name="chevron-down" />
                  </span>
                  <span class="visually-hidden">, అధ్యాయం మార్చండి · choose chapter</span>
                </button>
              </h1>
              <p class="meta">
                <span>{{ ch.verses.length }} వచనాలు</span>
                <span lang="en">{{ ch.verses.length }} verses</span>
                @if (silent()) {
                  <span class="tag">వచనం మాత్రమే · <span lang="en">Text only</span></span>
                }
              </p>
            </header>

            @if (showHint()) {
              <p class="hint">
                <span>వచనంపై నొక్కితే అక్కడి నుండి వినిపిస్తుంది</span>
                <span class="en" lang="en">Tap a verse to listen from there</span>
              </p>
            }

            <div class="verses">
              <div
                class="now-band"
                aria-hidden="true"
                [class.on]="band()"
                [style.transform]="
                  band()
                    ? 'translateY(' + band()!.top + 'px) scaleY(' + band()!.height / 100 + ')'
                    : null
                "
              ></div>

              <span id="verse-hint" class="visually-hidden"
                >నొక్కితే ఈ వచనం నుండి వినిపిస్తుంది · Activate to listen from this verse</span
              >
              @for (verse of ch.verses; track verse.number) {
                <p
                  class="verse"
                  role="button"
                  tabindex="0"
                  aria-describedby="verse-hint"
                  [id]="'verse-' + verse.number"
                  [class.active]="verse.number === activeVerse()"
                  [attr.aria-current]="verse.number === activeVerse() ? 'true' : null"
                  (click)="playFrom(verse.number)"
                  (keydown.enter)="playFrom(verse.number)"
                  (keydown.space)="$event.preventDefault(); playFrom(verse.number)"
                >
                  <span class="num">{{ verse.number }}</span>
                  <span class="text">{{ verse.text }}</span>
                </p>
              }
            </div>
          </article>

          <nav class="chapter-nav" aria-label="అధ్యాయాలు · Chapters">
            <button
              type="button"
              class="nav-btn"
              [disabled]="!ch.previous"
              (click)="goTo(ch.previous)"
            >
              <span class="dir"><sl-icon name="chevron-left" /> <span lang="te">మునుపటి</span></span>
              <strong lang="te">{{ ch.book_name_te }} {{ ch.previous ?? '' }}</strong>
            </button>
            <button
              type="button"
              class="nav-btn next"
              [disabled]="!ch.next"
              (click)="goTo(ch.next)"
            >
              <span class="dir"><span lang="te">తరువాతి</span> <sl-icon name="chevron-right" /></span>
              <strong lang="te">{{ ch.book_name_te }} {{ ch.next ?? '' }}</strong>
            </button>
          </nav>
        }
      }
    </ion-content>

    <ion-footer class="ion-no-border">
      <app-mini-player
        [displayed]="displayedSession()"
        (openSession)="openRef($event)"
        (pick)="openPicker()"
      />
    </ion-footer>
  `,
  styles: `
    /* ---- Header ---------------------------------------------------------------------------- */
    ion-header {
      transition: box-shadow var(--sl-dur-2) ease;
    }
    ion-header.ruled {
      box-shadow: inset 0 -1px 0 var(--sl-rule);
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .compact-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      min-height: var(--sl-target);
      padding: 0 8px;
      border: 0;
      background: none;
      color: var(--sl-ink);
      font: inherit;
      font-size: var(--sl-text-lg);
      font-weight: 700;
      opacity: 0;
      transform: translateY(4px);
      pointer-events: none;
      transition:
        opacity var(--sl-dur-2) ease,
        transform var(--sl-dur-2) var(--sl-ease-out);
    }
    .compact-title.shown {
      opacity: 1;
      transform: none;
      pointer-events: auto;
    }
    .compact-title > span:first-child {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .compact-title sl-icon {
      flex-shrink: 0;
      font-size: 18px;
    }
    .tool {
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
    .tool:active,
    .compact-title:active {
      transform: scale(0.97);
    }
    .glyph {
      display: inline-flex;
      align-items: baseline;
      gap: 1px;
      font-weight: 700;
      line-height: 1;
    }
    .glyph .small {
      font-size: 14px;
    }
    .glyph .large {
      font-size: 22px;
    }

    /* ---- Page grid ---------------------------------------------------------------------------- */
    .page {
      position: relative;
      max-width: var(--sl-measure);
      margin: 0 auto;
      padding: 8px var(--sl-gutter) 32px;
    }

    /* ---- Loading: ruled placeholders that pulse, never shimmer ---------------------------- */
    .skeleton {
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .sk {
      display: block;
      height: 14px;
      background: var(--sl-tint);
      animation: sl-pulse 1.4s ease-in-out infinite;
    }
    .sk-num {
      width: 96px;
      height: 64px;
      margin-top: 18px;
    }
    .sk-title {
      width: 56%;
      height: 26px;
      margin-bottom: 18px;
    }

    /* ---- Empty / error: flush left ---------------------------------------------------------- */
    .empty {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      padding-top: 48px;
    }
    .empty-icon {
      font-size: 40px;
      margin-bottom: 16px;
    }
    .empty h1 {
      margin: 0;
      padding-top: 16px;
      border-top: 2px solid var(--sl-ink);
      width: 100%;
      font-size: var(--sl-text-2xl);
      font-weight: 700;
      line-height: 1.5;
    }
    .empty p {
      margin: 0 0 24px;
      max-width: 40ch;
      color: var(--ion-color-medium);
      line-height: 1.6;
    }
    .btn-icon {
      font-size: 20px;
      margin-right: 8px;
    }

    .notice,
    .hint {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      column-gap: 8px;
      margin: 0 0 16px;
      padding: 10px 0;
      border-bottom: 1px solid var(--sl-rule);
      font-size: calc(var(--sl-text-sm) * var(--sl-ui-scale));
      line-height: 1.6;
    }
    .notice sl-icon {
      font-size: 18px;
    }
    .notice .en,
    .hint .en {
      color: var(--ion-color-medium);
    }
    .hint {
      margin: -8px 0 20px;
      font-weight: 600;
    }

    /* ---- Chapter head: a heavy rule, a large numeral, the book name -------------------------- */
    .chapter-head {
      margin: 12px 0 24px;
      padding-top: 12px;
      border-top: 2px solid var(--sl-ink);
    }
    .chapter-head h1 {
      margin: 0;
    }
    .head-button {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      width: 100%;
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
    }
    .numeral {
      font-size: min(var(--sl-text-display), 24vw);
      font-weight: 700;
      line-height: 1;
      letter-spacing: -0.04em;
      margin-left: -0.04em;
    }
    .book {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      max-width: 100%;
      margin-top: 4px;
      font-size: min(calc(var(--sl-text-3xl) * var(--sl-ui-scale)), 36px);
      font-weight: 700;
      line-height: 1.45;
    }
    .book-name {
      overflow-wrap: normal;
      word-break: keep-all;
    }
    .book sl-icon {
      flex-shrink: 0;
      font-size: 0.75em;
      transition: transform var(--sl-dur-1) var(--sl-ease-out);
    }
    .head-button:active .book sl-icon {
      transform: translateY(2px);
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 4px 14px;
      margin: 4px 0 0;
      font-size: calc(var(--sl-text-sm) * var(--sl-ui-scale));
      color: var(--ion-color-medium);
      line-height: 1.6;
    }
    .tag {
      color: var(--sl-ink);
      font-weight: 700;
    }

    /* ---- Verses: numbers hang in their own column; text keeps one left edge ------------------ */
    .verses {
      position: relative;
    }
    /* The now-band: one neutral tint that travels to the verse being spoken. */
    .now-band {
      position: absolute;
      top: 0;
      left: calc(var(--sl-gutter) * -1);
      right: calc(var(--sl-gutter) * -1);
      height: 100px;
      background: var(--sl-tint);
      transform-origin: top;
      opacity: 0;
      pointer-events: none;
      transition:
        transform var(--sl-dur-3) var(--sl-ease-out),
        opacity var(--sl-dur-2) ease;
    }
    .now-band.on {
      opacity: 1;
    }
    .verse {
      position: relative;
      display: grid;
      grid-template-columns: 2.5rem 1fr;
      margin: 0 calc(var(--sl-gutter) * -1);
      padding: 8px var(--sl-gutter);
      font-size: calc(var(--sl-text-xl) * var(--verse-font-scale, 1));
      line-height: var(--sl-leading-telugu);
      cursor: pointer;
      scroll-margin: 120px;
      -webkit-tap-highlight-color: transparent;
    }
    .verse:focus-visible {
      outline-offset: -2px;
    }
    .num {
      padding-top: 0.5em;
      font-size: 0.62em;
      font-weight: 700;
      line-height: 1.6;
      color: var(--ion-color-medium);
      transition: color var(--sl-dur-2) ease;
    }
    .verse.active .num {
      color: var(--sl-red);
    }
    .verse:active:not(.active) {
      background: var(--sl-tint);
    }
    @media (hover: hover) and (pointer: fine) {
      .verse:hover .num {
        color: var(--sl-ink);
      }
      .verse.active:hover .num {
        color: var(--sl-red);
      }
    }

    /* ---- Chapter navigation: two ruled cells -------------------------------------------------- */
    .chapter-nav {
      display: grid;
      grid-template-columns: 1fr 1fr;
      max-width: var(--sl-measure);
      margin: 0 auto 32px;
      padding: 0 var(--sl-gutter);
    }
    .nav-btn {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      min-height: 72px;
      padding: 12px 12px 12px 0;
      border: 0;
      border-top: 2px solid var(--sl-ink);
      background: none;
      color: var(--sl-ink);
      font: inherit;
      text-align: left;
      transition: background-color var(--sl-dur-2) ease;
    }
    .nav-btn.next {
      align-items: flex-end;
      padding: 12px 0 12px 12px;
      text-align: right;
      border-left: 1px solid var(--sl-rule);
    }
    .dir {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: calc(var(--sl-text-sm) * var(--sl-ui-scale));
      color: var(--ion-color-medium);
    }
    .dir sl-icon {
      font-size: 16px;
    }
    .nav-btn strong {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: calc(var(--sl-text-md) * var(--sl-ui-scale));
      line-height: 1.6;
    }
    .nav-btn:active:not(:disabled) {
      background: var(--sl-tint);
    }
    .nav-btn:disabled {
      visibility: hidden;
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
  private readonly article = viewChild<ElementRef<HTMLElement>>('article');
  private readonly head = viewChild<ElementRef<HTMLElement>>('head');

  /** Where the now-band sits (offset within the verse list), or null when nothing plays here. */
  protected readonly band = signal<{ top: number; height: number } | null>(null);
  /** The chapter head has scrolled out of view: show the compact title in the bar. */
  protected readonly compact = signal(false);
  /** First-run hint, until the listener taps a verse once. */
  protected readonly showHint = signal(!readFlag(HINT_KEY));

  protected readonly skeletonLines = [100, 94, 98, 62, 100, 90, 97, 74];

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

  /** The server has no audio for the chapter on screen (known after a first play attempt). */
  protected readonly silent = computed(() => this.player.isSilent(this.ref()));

  protected readonly heading = computed(() => {
    const ch = this.loaded();
    if (ch) return `${ch.book_name_te} ${ch.number}`;
    const book = this.bible.books().find((b) => b.code === this.ref().book);
    if (book) return `${book.name_te} ${this.ref().chapter}`;
    return this.errorState()?.notFound ? 'అధ్యాయం దొరకలేదు' : 'Speak Lord';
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

  /** Verse to highlight: only when the player is on this chapter and has audio for it. */
  protected readonly activeVerse = computed(() => {
    const s = this.player.session();
    const st = this.player.status();
    return s && sameChapter(s.ref, this.ref()) && st !== 'idle' && st !== 'unavailable'
      ? this.player.currentVerse()
      : null;
  });

  constructor() {
    // The now-band follows the spoken verse, and re-measures when text reflows
    // (font size change, rotation, late font load).
    effect((onCleanup) => {
      const verse = this.activeVerse();
      const article = this.article()?.nativeElement;
      this.settings.fontScale();
      if (!article || verse === null) {
        this.band.set(null);
        return;
      }
      const measure = () => {
        const el = article.querySelector<HTMLElement>('#verse-' + verse);
        this.band.set(el ? { top: el.offsetTop, height: el.offsetHeight } : null);
      };
      const raf = requestAnimationFrame(measure);
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
      ro?.observe(article);
      onCleanup(() => {
        cancelAnimationFrame(raf);
        ro?.disconnect();
      });
    });

    // Large title: watch the chapter head leave the viewport.
    effect((onCleanup) => {
      const head = this.head()?.nativeElement;
      if (!head || typeof IntersectionObserver === 'undefined') {
        this.compact.set(false);
        return;
      }
      const io = new IntersectionObserver(([entry]) => this.compact.set(!entry.isIntersecting), {
        rootMargin: '-56px 0px 0px 0px',
      });
      io.observe(head);
      onCleanup(() => io.disconnect());
    });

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
    if (this.showHint()) {
      this.showHint.set(false);
      writeFlag(HINT_KEY);
    }
    const playingHere = sameChapter(this.player.session()?.ref, session.ref);
    if (playingHere && this.player.currentVerse() === verse && this.activeVerse() !== null) {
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
      // Auto-height: every setting is visible without dragging.
      breakpoints: [0, 1],
      initialBreakpoint: 1,
      handle: true,
      cssClass: ['sheet-modal', 'auto-sheet'],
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

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    localStorage.setItem(key, '1');
  } catch {
    /* private mode: the hint simply shows again next time */
  }
}
