import { ChangeDetectionStrategy, Component, effect, inject, untracked } from '@angular/core';
import { IonButton, IonIcon, IonSpinner, ToastController } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import { mic, stop } from 'ionicons/icons';

import { VoiceCommandService } from './voice-command.service';

/**
 * Toolbar mic: tap to start listening, tap again to send (auto-sends after 8 s).
 * Say e.g. "యోహాను మూడవ అధ్యాయం పదహారవ వచనం", "కీర్తనలు 23" or "Psalm 23 verse 4".
 */
@Component({
  selector: 'app-mic-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonButton, IonIcon, IonSpinner],
  template: `
    @if (voice.supported) {
      @switch (voice.state()) {
        @case ('recording') {
          <ion-button class="recording" (click)="toggle()" aria-label="Stop listening and search">
            <ion-icon slot="icon-only" name="stop" />
          </ion-button>
        }
        @case ('processing') {
          <ion-button disabled aria-label="Finding the passage">
            <ion-spinner name="dots" />
          </ion-button>
        }
        @default {
          <ion-button (click)="toggle()" aria-label="Voice search: say a book, chapter and verse">
            <ion-icon slot="icon-only" name="mic" />
          </ion-button>
        }
      }
    }
  `,
  styles: `
    .recording {
      --color: var(--ion-color-danger, #c5000f);
      animation: pulse 1.2s ease-in-out infinite;
    }
    @keyframes pulse {
      50% {
        opacity: 0.45;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .recording {
        animation: none;
      }
    }
  `,
})
export class MicButtonComponent {
  protected readonly voice = inject(VoiceCommandService);
  private readonly toasts = inject(ToastController);

  constructor() {
    // Announce every finished request (tap-to-stop or 8 s auto-stop).
    effect(() => {
      const outcome = this.voice.outcome();
      if (outcome?.message)
        untracked(() => void this.toast(outcome.message, outcome.ok, outcome.transcript));
    });
  }

  async toggle(): Promise<void> {
    if (this.voice.state() === 'recording') {
      await this.voice.finish();
      return;
    }
    try {
      await this.voice.start();
      await this.toast(
        'Listening… say e.g. “కీర్తనలు 23” or “John 3:16”. Tap ■ when done.',
        true,
        undefined,
        2500,
      );
    } catch (err) {
      await this.toast(
        err instanceof Error ? err.message : 'Could not start the microphone.',
        false,
      );
    }
  }

  private async toast(
    message: string,
    ok: boolean,
    transcript?: string,
    duration = 3500,
  ): Promise<void> {
    await this.toasts
      .getTop()
      .then((t) => t?.dismiss())
      .catch(() => undefined);
    const toast = await this.toasts.create({
      message: transcript && !ok ? `“${transcript}”: ${message}` : message,
      duration: ok ? duration : 5000,
      position: 'top',
      color: ok ? undefined : 'warning',
      cssClass: 'voice-toast',
    });
    await toast.present();
  }
}

addIcons({ mic, stop });
