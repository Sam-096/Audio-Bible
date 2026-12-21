import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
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
  GestureController,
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
import { Cover, Leaf, TurnDirection, prefersReducedMotion } from '../motion/book-motion';
import { Vec } from '../motion/page-geometry';
import { PageSnapshot, addGrain, capturePage, snapshotKey } from '../motion/page-snapshot';

type Book3D = typeof import('../motion/three-book');

/** What the reader needs from a turning page; the 2D Leaf and the 3D page both provide it. */
interface TurningPage {
  drag(finger: Vec): void;
  lift(): Promise<void>;
  turn(velocity?: number): Promise<void>;
  settle(): Promise<void>;
  dissolve(): Promise<void>;
  destroy(): void;
}

/** Closed cover in either medium; the 3D book lands on ``page``, a picture of the reader. */
interface ClosedCover {
  open(page?: HTMLCanvasElement): Promise<void>;
  destroy(): void;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; chapter: Chapter; stale: boolean }
  | { kind: 'error'; message: string; notFound: boolean };

const HINT_KEY = 'sl.hint.verse-tap.v1';
/** How long a turn waits for the next chapter before turning onto whatever is ready. */
const TURN_WAIT_MS = 1500;
/** The cover stays closed at least this long, so a fast load still reads as an opening. */
const COVER_MIN_MS = 420;
const COVER_MAX_MS = 4000;
/** The cover opens once per app launch. */
let coverShown = false;
const COVER_TITLE = 'పరిశుద్ధ గ్రంథము';
/** How long the reader must be still before the page's picture (for the 3D turn) is taken. */
const SNAPSHOT_STILL_MS = 1200;
/** How long the opening Bible waits for its picture of the page before it starts anyway. */
const INTRO_PICTURE_WAIT_MS = 700;

/** Phones with few cores keep every turn in 2D rather than pay for the page's picture. */
function capableDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  // Safari reports a capped core count and no memory, so judge Apple devices separately: any
  // iPhone or iPad that runs a current iOS (and therefore WebGL 2) turns a 3D page smoothly.
  const apple =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (apple) return true;
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return cores > 4 && memory >= 4;
}
const COVER_SUBTITLE = 'Speak Lord';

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

    <ion-content #content [class.sl-under-turn]="underTurn()">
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
              (click)="goTo(ch.previous, 'prev')"
            >
              <span class="dir"><sl-icon name="chevron-left" /> <span lang="te">మునుపటి</span></span>
              <strong lang="te">{{ ch.book_name_te }} {{ ch.previous ?? '' }}</strong>
            </button>
            <button
              type="button"
              class="nav-btn next"
              [disabled]="!ch.next"
              (click)="goTo(ch.next, 'next')"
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
      /* Moving between verses is movement on screen: it accelerates and settles (ease-in-out). */
      transition:
        transform 340ms cubic-bezier(0.65, 0, 0.35, 1),
        opacity var(--sl-dur-2) ease;
    }
    .now-band.on {
      opacity: 1;
    }
    @media (prefers-reduced-motion: reduce) {
      .now-band {
        transition: opacity var(--sl-dur-2) ease;
      }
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
  private readonly gestures = inject(GestureController);

  /** Route params, bound by withComponentInputBinding(). */
  readonly book = input.required<string>();
  readonly chapterParam = input.required<string>({ alias: 'chapter' });

  private readonly content = viewChild<IonContent>('content');
  private readonly contentEl = viewChild('content', { read: ElementRef<HTMLElement> });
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

  /** A leaf is up: the live page underneath is hidden until the next chapter is rendered. */
  protected readonly underTurn = signal(false);
  private leaf: TurningPage | null = null;
  private turnSeq = 0;
  private cover: ClosedCover | null = null;
  /** three.js scene code, once loaded (null: not yet, or no WebGL on this device). */
  private book3d: Book3D | null = null;
  private snapshot: PageSnapshot | null = null;
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  private capturing = false;
  private scrollEl: HTMLElement | null = null;
  private coverShownAt = 0;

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

    // Follow playback into the next chapter (auto-continue): the page turns on its own.
    effect(() => {
      const next = this.player.followRequest();
      if (!next) return;
      untracked(() => {
        this.player.followRequest.set(null);
        if (!sameChapter(next, this.ref())) void this.turnTo(next, 'next');
      });
    });

    // Keep the neighbouring chapters in memory, so a turn lands on a ready page.
    effect(() => {
      const ch = this.loaded();
      if (!ch) return;
      untracked(() => {
        if (ch.next) this.bible.prefetchChapter(ch.book_code, ch.next);
        if (ch.previous) this.bible.prefetchChapter(ch.book_code, ch.previous);
      });
    });

    // Swipe to turn: the leaf follows the finger and turns on release past a third of the page.
    effect((onCleanup) => {
      const el = this.contentEl()?.nativeElement as HTMLElement | undefined;
      if (!el) return;
      const gesture = this.createTurnGesture(el);
      onCleanup(() => gesture.destroy());
    });

    // Keep a current picture of the page for the 3D turn: retake it when the reader is still.
    effect(() => {
      this.loaded();
      this.settings.fontScale();
      this.settings.readingTheme();
      this.settings.theme();
      this.activeVerse();
      this.band();
      this.showHint();
      untracked(() => this.scheduleSnapshot());
    });
    effect((onCleanup) => {
      const content = this.content();
      if (!content) return;
      let el: HTMLElement | null = null;
      const onScroll = () => this.scheduleSnapshot();
      void content.getScrollElement().then((scroller) => {
        el = scroller;
        this.scrollEl = scroller;
        scroller.addEventListener('scroll', onScroll, { passive: true });
      });
      onCleanup(() => el?.removeEventListener('scroll', onScroll));
    });
    afterNextRender(() => {
      // Fetch three.js in the background once the first chapter is up.
      setTimeout(() => void this.loadBook3D(), 0);
    });

    // The cover: shown over the first chapter of a launch while it loads, then opened.
    afterNextRender(() => this.showCover());
    effect(() => {
      if (this.state().kind === 'loading') return;
      untracked(() => this.openCover());
    });

    // Back online after a failed load: try again by itself rather than waiting for a tap.
    const onOnline = () => {
      const state = this.state();
      if (state.kind === 'error' && !state.notFound) void this.load();
      else if (state.kind === 'ready' && state.stale) void this.load(this.ref(), true);
    };
    window.addEventListener('online', onOnline);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onOnline);
      this.leaf?.destroy();
      this.cover?.destroy();
      this.removeDesk();
      clearTimeout(this.snapshotTimer);
    });
  }

  async load(ref: ChapterRef = this.ref(), force = false): Promise<void> {
    const current = this.state();
    if (
      current.kind !== 'ready' ||
      !sameChapter({ book: current.chapter.book_code, chapter: current.chapter.number }, ref)
    ) {
      this.state.set({ kind: 'loading' });
    }
    try {
      const { data, stale } = await this.bible.loadChapter(ref.book, ref.chapter, force);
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
    await Promise.all([
      this.load(this.ref(), true),
      this.bible.loadBooks(true).catch(() => undefined),
    ]);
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

  goTo(chapter: number | null, direction: TurnDirection): void {
    if (chapter) void this.turnTo({ book: this.ref().book, chapter }, direction);
  }

  /**
   * Turn the page to ``ref``. The leaf lifts at once (the tap is acknowledged), the chapter loads
   * and renders under it, then the leaf turns away to reveal it. A second turn during the first
   * replaces it; navigation happens even if the animation cannot run.
   */
  private async turnTo(
    ref: ChapterRef,
    direction: TurnDirection,
    held?: TurningPage | null,
    velocity = 0,
  ): Promise<void> {
    const seq = ++this.turnSeq;
    if (this.leaf && this.leaf !== held) this.leaf.destroy();
    const leaf = held ?? this.makeLeaf(direction);
    this.leaf = leaf;
    if (!leaf) {
      this.underTurn.set(false);
      this.openRef(ref);
      return;
    }
    const reduce = prefersReducedMotion();
    this.underTurn.set(true);
    await Promise.all([
      reduce ? undefined : leaf.lift(),
      within(this.bible.loadChapter(ref.book, ref.chapter), TURN_WAIT_MS),
    ]);
    if (seq !== this.turnSeq) return;
    this.openRef(ref);
    await this.whenRendered(ref, TURN_WAIT_MS);
    if (seq !== this.turnSeq) return;
    this.underTurn.set(false);
    await (reduce ? leaf.dissolve() : leaf.turn(velocity));
    if (this.leaf === leaf) this.leaf = null;
    this.scheduleSnapshot(); // the new page's picture, for the next turn
  }

  /** A leaf holding a copy of the page as it is on screen now, or null when there is none. */
  private makeLeaf(direction: TurnDirection, grab?: Vec): TurningPage | null {
    const content = this.contentEl()?.nativeElement as HTMLElement | undefined;
    const article = this.article()?.nativeElement;
    if (!content || !article || this.state().kind !== 'ready') return null;
    const nav = (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>('.chapter-nav');
    // Real 3D when the page's picture is current; otherwise the 2D page, which needs none.
    const snap = this.snapshot;
    if (this.book3d && snap && snap.key === this.currentSnapshotKey()) {
      try {
        const host = (this.host.nativeElement as HTMLElement).getBoundingClientRect();
        const r = content.getBoundingClientRect();
        const box = {
          top: r.top - host.top,
          left: r.left - host.left,
          width: r.width,
          height: r.height,
        };
        return new this.book3d.Page3D(this.host.nativeElement, box, snap, direction, grab);
      } catch (err) {
        console.warn('[reader] 3D page unavailable, using 2D', err);
      }
    }
    try {
      return new Leaf(
        this.host.nativeElement,
        content,
        nav ? [article, nav] : [article],
        direction,
        grab,
      );
    } catch (err) {
      console.warn('[reader] page turn unavailable', err);
      return null;
    }
  }

  /** Resolves once ``ref`` is on screen (loaded or failed) and painted, or after ``maxMs``. */
  private whenRendered(ref: ChapterRef, maxMs: number): Promise<void> {
    const until = performance.now() + maxMs;
    return new Promise((resolve) => {
      const check = () => {
        const shown = this.state().kind !== 'loading' && sameChapter(this.ref(), ref);
        if (shown) requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        else if (performance.now() > until) resolve();
        else requestAnimationFrame(check);
      };
      check();
    });
  }

  private createTurnGesture(el: HTMLElement) {
    let leaf: TurningPage | null = null;
    let direction: TurnDirection | null = null;
    let target: ChapterRef | null = null;
    const reset = () => {
      leaf = null;
      direction = null;
      target = null;
    };
    const progress = (deltaX: number) =>
      ((direction === 'next' ? -1 : 1) * deltaX) / Math.max(el.clientWidth, 1);
    /** A screen point in the reading area's own coordinates (where the leaf lives). */
    const local = (x: number, y: number): Vec => {
      const r = el.getBoundingClientRect();
      return { x: x - r.left, y: y - r.top };
    };

    const gesture = this.gestures.create({
      el,
      gestureName: 'sl-page-turn',
      direction: 'x',
      threshold: 14,
      canStart: () => this.state().kind === 'ready' && !this.leaf,
      onMove: (d) => {
        if (!direction) {
          const ch = this.loaded();
          const want: TurnDirection = d.deltaX < 0 ? 'next' : 'prev';
          const chapter = want === 'next' ? ch?.next : ch?.previous;
          if (!ch || !chapter) return; // nothing that way: the page stays put
          direction = want;
          target = { book: ch.book_code, chapter };
          this.bible.prefetchChapter(target.book, target.chapter);
          if (!prefersReducedMotion()) {
            // The corner nearest the finger is the one that lifts.
            leaf = this.makeLeaf(want, local(d.startX, d.startY));
            this.leaf = leaf;
            if (leaf) this.underTurn.set(true);
          }
        }
        leaf?.drag(local(d.currentX, d.currentY));
      },
      onEnd: (d) => {
        if (direction && target) {
          const p = progress(d.deltaX);
          const v = (direction === 'next' ? -1 : 1) * d.velocityX;
          if (p > 0.3 || (v > 0.3 && p > 0.05)) {
            // The flick's speed (px/ms → px/s) carries into the turn.
            void this.turnTo(target, direction, leaf, v * 1000);
          } else if (leaf) {
            this.underTurn.set(false);
            const held = leaf;
            void held.settle().then(() => {
              if (this.leaf === held) this.leaf = null;
            });
          }
        }
        reset();
      },
    });
    gesture.enable();
    return gesture;
  }

  /** The desk the closed book lies on, shown at once while the 3D book is built. */
  private desk: HTMLElement | null = null;

  private showCover(): void {
    if (coverShown || prefersReducedMotion()) return;
    coverShown = true;
    const host = this.host.nativeElement as HTMLElement;
    this.desk = document.createElement('div');
    this.desk.className = 'sl-intro-desk';
    this.desk.setAttribute('aria-hidden', 'true');
    host.appendChild(this.desk);
    this.coverShownAt = performance.now();
    setTimeout(() => this.openCover(), COVER_MAX_MS); // never hold the reader hostage
    void this.loadBook3D().then(async (book) => {
      let intro: ClosedCover | null = null;
      if (book) {
        try {
          intro = await book.BookIntro.create(host, COVER_TITLE, COVER_SUBTITLE);
        } catch (err) {
          console.warn('[reader] 3D book unavailable, using 2D', err);
        }
      }
      if (!intro && !this.coverOpened) {
        try {
          intro = new Cover(host, COVER_TITLE, COVER_SUBTITLE);
        } catch {
          intro = null;
        }
      }
      // The 3D canvas fades in over the desk: take the desk away once it is covered.
      setTimeout(() => this.removeDesk(), intro ? 300 : 0);
      if (!intro) return;
      if (this.coverOpened) return intro.destroy(); // the reader moved on without it
      this.cover = intro;
      if (this.coverReady) this.openCover();
    });
  }

  private removeDesk(): void {
    this.desk?.remove();
    this.desk = null;
  }

  /** three.js and the 3D book, loaded once; null when the device has no WebGL. */
  private book3dRequest: Promise<Book3D | null> | null = null;
  private loadBook3D(): Promise<Book3D | null> {
    this.book3dRequest ??= import('../motion/three-book').then(
      (m) => {
        this.book3d = m.webglAvailable() ? m : null;
        if (this.book3d) this.scheduleSnapshot();
        return this.book3d;
      },
      (err) => {
        console.warn('[reader] 3D unavailable', err);
        return null;
      },
    );
    return this.book3dRequest;
  }

  /** Identity of what is on screen now; a snapshot is valid only while this is unchanged. */
  private currentSnapshotKey(): string | null {
    const ch = this.loaded();
    const content = this.contentEl()?.nativeElement as HTMLElement | undefined;
    if (!ch || !content) return null;
    const r = content.getBoundingClientRect();
    return snapshotKey(
      `${ch.book_code}.${ch.number}`,
      this.scrollEl?.scrollTop ?? 0,
      r.width,
      r.height,
      [
        this.settings.fontScale(),
        this.settings.readingTheme(),
        this.settings.theme(),
        this.activeVerse(),
        JSON.stringify(this.band()),
        this.showHint(),
        this.isStale(),
        this.silent(),
      ].join(','),
    );
  }

  /** Take the page's picture once the reader has been still for a moment. */
  /**
   * The page's picture costs real main-thread time (a few hundred ms on a phone), so it is taken
   * sparingly: only once the reader has been still for a while, not during playback (the
   * highlighted verse changes all the time), only at the end of the chapter (where pages are
   * turned), and only on phones with the cores to spare. Any other turn is the 2D one.
   */
  private scheduleSnapshot(delay = SNAPSHOT_STILL_MS): void {
    clearTimeout(this.snapshotTimer);
    if (!this.book3d || prefersReducedMotion() || !capableDevice()) return;
    this.snapshotTimer = setTimeout(() => {
      const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number })
        .requestIdleCallback;
      if (idle) idle(() => void this.takeSnapshot());
      else void this.takeSnapshot();
    }, delay);
  }

  private async takeSnapshot(): Promise<void> {
    const content = this.contentEl()?.nativeElement as HTMLElement | undefined;
    const article = this.article()?.nativeElement;
    const key = this.currentSnapshotKey();
    if (!content || !article || !key || this.leaf || this.capturing) return;
    if (this.snapshot?.key === key) return;
    if (this.player.status() === 'playing' || this.player.status() === 'loading') return;
    if (!this.atTurningPoint(content)) return;
    const nav = (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>('.chapter-nav');
    this.capturing = true;
    try {
      const snap = await capturePage(
        this.host.nativeElement,
        content,
        nav ? [article, nav] : [article],
        key,
      );
      if (snap.key === this.currentSnapshotKey()) this.snapshot = snap;
      else this.scheduleSnapshot(); // the page changed while drawing: try again when still
    } catch (err) {
      console.warn('[reader] page snapshot failed; turns use 2D', err);
    } finally {
      this.capturing = false;
    }
  }

  /** With the chapter's end (its navigation) on screen: where a reader turns to the next page. */
  private atTurningPoint(content: HTMLElement): boolean {
    const nav = (this.host.nativeElement as HTMLElement).querySelector<HTMLElement>('.chapter-nav');
    if (!nav) return false;
    const r = nav.getBoundingClientRect();
    const v = content.getBoundingClientRect();
    return r.top < v.bottom && r.bottom > v.top;
  }

  /** The first chapter is in: the cover may open (now, or once the book is built). */
  private coverReady = false;
  /** The opening has started, or was given up (time limit) before the book was ready. */
  private coverOpened = false;

  private openCover(): void {
    this.coverReady = true;
    const cover = this.cover;
    if (!cover) {
      // Past the time limit with no book yet: stop waiting and show the page.
      if (performance.now() - this.coverShownAt >= COVER_MAX_MS - 50) {
        this.coverOpened = true;
        this.removeDesk();
      }
      return;
    }
    this.cover = null;
    this.coverOpened = true;
    const wait = Math.max(0, COVER_MIN_MS - (performance.now() - this.coverShownAt));
    setTimeout(() => {
      const book = this.book3d && cover instanceof this.book3d.BookIntro ? cover : null;
      if (!book) return void cover.open();
      // The book lands on a picture of the real page. Wait for it briefly; if the phone is slow
      // to take it, start opening anyway and lay it on the page when it arrives.
      const picture = this.introPage();
      void within(picture, INTRO_PICTURE_WAIT_MS).then((page) => {
        if (page) book.setPage(page);
        else void picture.then((late) => late && book.setPage(late));
        void book.open();
      });
    }, wait);
  }

  /** A picture of the whole reader as it is now: the page the opening Bible lands on. */
  private async introPage(): Promise<HTMLCanvasElement | null> {
    const host = this.host.nativeElement as HTMLElement;
    const content = this.contentEl()?.nativeElement as HTMLElement | undefined;
    const article = this.article()?.nativeElement;
    if (!content || !article) return null;
    try {
      const nav = host.querySelector<HTMLElement>('.chapter-nav');
      const snap = await capturePage(host, content, nav ? [article, nav] : [article], 'intro');
      const scale = snap.canvas.width / snap.width;
      const hr = host.getBoundingClientRect();
      const cr = content.getBoundingClientRect();
      const out = document.createElement('canvas');
      out.width = Math.round(hr.width * scale);
      out.height = Math.round(hr.height * scale);
      const ctx = out.getContext('2d')!;
      ctx.fillStyle = getComputedStyle(document.documentElement)
        .getPropertyValue('--sl-paper')
        .trim();
      ctx.fillRect(0, 0, out.width, out.height);
      await addGrain(out, scale);
      ctx.drawImage(snap.canvas, (cr.left - hr.left) * scale, (cr.top - hr.top) * scale);
      return out;
    } catch (err) {
      console.warn('[reader] opening page picture failed', err);
      return null;
    }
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

/** ``promise``, or nothing after ``ms``; never rejects. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([
    promise.catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, ms)),
  ]);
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
