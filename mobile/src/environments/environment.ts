// Development build (`npm start`, `ng build --configuration development`).
// Browser preview talks to the backend on this PC.
export const environment = {
  production: false,
  /** FastAPI backend. No trailing slash. */
  apiBaseUrl: 'http://localhost:8000',
  /** TTS voice id (GET /api/v1/voices). Empty = server default (sarvam-te if configured). */
  defaultVoice: '',
};
