import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.speaklord.app',
  appName: 'Speak Lord',
  webDir: 'dist/mobile/browser',
  android: {
    // The WebView is served from https://localhost; allow it to reach a plain-HTTP LAN backend
    // during POC testing. Remove once the API is behind HTTPS.
    allowMixedContent: true,
  },
  plugins: {
    // Route fetch/XHR through native HTTP on devices: no CORS preflights, no mixed-content blocks.
    CapacitorHttp: { enabled: true },
    // Verse MP3s are plain files; skip the optional HLS (m3u8) stack (~4 MB smaller APK).
    NativeAudio: { hls: false },
  },
};

export default config;
