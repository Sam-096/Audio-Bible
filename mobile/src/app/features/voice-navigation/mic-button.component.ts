import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { ModalController } from '@ionic/angular/standalone';

import { IconComponent } from '../../core/ui/icon.component';
import { ListeningSheetComponent } from './listening-sheet.component';
import { VoiceCommandService } from './voice-command.service';

/**
 * Player-bar mic, within thumb reach: opens the listening sheet, which records a short spoken
 * request ("యోహాను మూడవ అధ్యాయం పదహారవ వచనం", "కీర్తనలు 23", "Psalm 23 verse 4") and plays the
 * passage. If the request fails, the sheet can hand over to the book list (`pick`).
 */
@Component({
  selector: 'app-mic-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (voice.supported) {
      <button
        type="button"
        class="mic"
        [class.live]="voice.isBusy()"
        [disabled]="voice.isBusy()"
        (click)="open()"
        aria-label="వాయిస్ శోధన · Voice search"
      >
        <sl-icon name="mic" />
      </button>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .mic {
      display: grid;
      place-items: center;
      width: var(--sl-target);
      height: var(--sl-target);
      border: 1px solid var(--sl-rule);
      border-radius: 50%;
      background: none;
      color: var(--sl-ink);
      transition:
        transform var(--sl-dur-1) var(--sl-ease-out),
        background-color var(--sl-dur-2) ease,
        border-color var(--sl-dur-2) ease;
    }
    .mic sl-icon {
      font-size: 22px;
    }
    .mic:active {
      transform: scale(0.95);
    }
    .mic.live {
      border-color: var(--sl-red);
      background: var(--sl-red);
      color: var(--sl-red-contrast);
    }
    @media (hover: hover) and (pointer: fine) {
      .mic:hover:not(:disabled) {
        border-color: var(--sl-ink);
      }
    }
  `,
})
export class MicButtonComponent {
  protected readonly voice = inject(VoiceCommandService);
  private readonly modal = inject(ModalController);

  /** The listener asked to choose from the book list instead. */
  readonly pick = output<void>();

  async open(): Promise<void> {
    const modal = await this.modal.create({
      component: ListeningSheetComponent,
      // Auto-height sheet: sized to its content, so the controls are never below the fold.
      breakpoints: [0, 1],
      initialBreakpoint: 1,
      handle: true,
      cssClass: ['sheet-modal', 'auto-sheet'],
    });
    await modal.present();
    const { role } = await modal.onWillDismiss();
    if (role === 'pick') this.pick.emit();
  }
}
