import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * App-local native plugin (android/app/src/main/java/com/speaklord/app/PlaybackServicePlugin.java).
 * Runs an Android foreground service of type mediaPlayback while a chapter is playing so the OS
 * doesn't kill the backgrounded app. iOS needs no service (UIBackgroundModes=audio) and the web
 * has nothing to keep alive, so both are no-ops.
 */
interface PlaybackServicePlugin {
  start(options: { title: string; text?: string }): Promise<void>;
  stop(): Promise<void>;
}

const native = registerPlugin<PlaybackServicePlugin>('PlaybackService');
const isAndroid = Capacitor.getPlatform() === 'android';

export const PlaybackService = {
  async start(title: string, text?: string): Promise<void> {
    if (!isAndroid) return;
    try {
      await native.start({ title, text });
    } catch (err) {
      // Not fatal: audio still plays in the foreground.
      console.warn('[playback-service] start failed', err);
    }
  },
  async stop(): Promise<void> {
    if (!isAndroid) return;
    await native.stop().catch(() => undefined);
  },
};
