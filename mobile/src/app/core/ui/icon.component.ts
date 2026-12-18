import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Speak Lord icon set: authored on a 24px grid, 1.75 stroke, round caps and joins, so every glyph
 * shares one weight. Filled shapes (play, pause, stop) are used only for the transport controls,
 * where a solid target reads faster for listeners with low vision.
 *
 * Icons are decorative by default (aria-hidden); the surrounding button carries the label.
 */
const STROKE: Record<string, string> = {
  mic: 'M12 3.5a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3Z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21 M8.5 21h7',
  'chevron-down': 'm6 9.5 6 6 6-6',
  'chevron-left': 'm14.5 6-6 6 6 6',
  'chevron-right': 'm9.5 6 6 6-6 6',
  close: 'M6.5 6.5l11 11 M17.5 6.5l-11 11',
  // "Aa": reading settings
  'text-size':
    'M3 18.5 8 6l5 12.5 M4.6 14.5h6.8 M20.75 12.75v5.75 M20.75 15.6a2.85 2.85 0 1 1-5.7 0 2.85 2.85 0 0 1 5.7 0Z',
  moon: 'M19.5 14.2A7.5 7.5 0 0 1 9.8 4.5a7.5 7.5 0 1 0 9.7 9.7Z',
  sun: 'M12 8.25a3.75 3.75 0 1 0 0 7.5 3.75 3.75 0 0 0 0-7.5Z M12 2.75v1.5 M12 19.75v1.5 M2.75 12h1.5 M19.75 12h1.5 M5.46 5.46l1.06 1.06 M17.48 17.48l1.06 1.06 M5.46 18.54l1.06-1.06 M17.48 6.52l1.06-1.06',
  'cloud-off':
    'M3.5 3.5l17 17 M8.2 8.2A4.5 4.5 0 0 0 7 17h10.5 M10.6 6.6A5.5 5.5 0 0 1 17.9 10a3.5 3.5 0 0 1 2.4 5.6',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4.5v4h-4',
  search: 'M10.75 4.5a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5Z m4.5 10.75L20 20',
  alert: 'M12 3.75a8.25 8.25 0 1 0 0 16.5 8.25 8.25 0 0 0 0-16.5Z M12 8v4.75 M12 16h.01',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  book: 'M12 6.5C10.4 5.2 8 4.75 4.5 4.75v13.5c3.5 0 5.9.45 7.5 1.75 1.6-1.3 4-1.75 7.5-1.75V4.75c-3.5 0-5.9.45-7.5 1.75Z M12 6.5V20',
  speed: 'M5.2 17.5a8 8 0 1 1 13.6 0 M12 13.25l3.5-4',
  download: 'M12 4v11 M7.5 10.5 12 15l4.5-4.5 M5 19.5h14',
  server: 'M4.5 5.5h15v5h-15z M4.5 13.5h15v5h-15z M8 8h.01 M8 16h.01',
};

const FILL: Record<string, string> = {
  play: 'M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6Z',
  pause:
    'M7 5h3.25v14H7a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm6.75 0H17a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-3.25V5Z',
  stop: 'M7.5 6h9A1.5 1.5 0 0 1 18 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 16.5v-9A1.5 1.5 0 0 1 7.5 6Z',
  'skip-back':
    'M6 5.5a1 1 0 0 1 2 0v13a1 1 0 0 1-2 0v-13Zm12.5.6v11.8a1 1 0 0 1-1.55.83l-8.4-5.9a1 1 0 0 1 0-1.66l8.4-5.9a1 1 0 0 1 1.55.83Z',
  'skip-forward':
    'M18 5.5a1 1 0 0 0-2 0v13a1 1 0 0 0 2 0v-13ZM5.5 6.1v11.8a1 1 0 0 0 1.55.83l8.4-5.9a1 1 0 0 0 0-1.66l-8.4-5.9A1 1 0 0 0 5.5 6.1Z',
};

export type IconName = keyof typeof STROKE | keyof typeof FILL;

@Component({
  selector: 'sl-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', class: 'sl-icon' },
  template: `
    <svg viewBox="0 0 24 24" focusable="false">
      @if (filled()) {
        <path [attr.d]="d()" fill="currentColor" />
      } @else {
        <path
          [attr.d]="d()"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      }
    </svg>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex-shrink: 0;
      width: 1em;
      height: 1em;
      font-size: 24px;
      line-height: 1;
      vertical-align: middle;
    }
    svg {
      width: 100%;
      height: 100%;
      overflow: visible;
    }
  `,
})
export class IconComponent {
  readonly name = input.required<IconName>();
  protected readonly filled = computed(() => this.name() in FILL);
  protected readonly d = computed(() => FILL[this.name()] ?? STROKE[this.name()] ?? '');
}
