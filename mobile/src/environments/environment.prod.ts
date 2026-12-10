// Production build (`npm run build`), the one bundled into the Android/iOS apps.
// Point this at the address your PHONE uses to reach the backend:
//   Android emulator -> http://10.0.2.2:8000
//   Real phone (same Wi-Fi) -> http://<your PC's LAN IP>:8000
//   Vercel  -> https://<your-project>.vercel.app   (no /api/v1, no trailing slash)
// CI and scripts can rewrite it with: npm run set-api-url -- <url>
// Users can also override it at runtime in the app's Settings sheet.
export const environment = {
  production: true,
  /** FastAPI backend. No trailing slash. */
  apiBaseUrl: 'http://192.168.1.20:8000',
  /** TTS voice id (GET /api/v1/voices). Empty = server default (sarvam-te if configured). */
  defaultVoice: '',
};
