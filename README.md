# Speak Lord · తెలుగు బైబిల్ ఆడియో

Open-source Telugu Bible audio reader for Android & iOS. Pick a book, chapter or verse and listen to
pre-generated Telugu audio, with background and lock-screen playback, verse highlighting, and offline
caching.

```
F:\Speak-Lord
├── mobile/     Ionic 8 + Angular 21 (standalone, Signals, zoneless) + Capacitor 8 → Android & iOS
├── backend/    FastAPI + SQLAlchemy/Alembic (PostgreSQL) + Redis queue + S3/MinIO + TTS worker
├── infra/      docker-compose stack, .env.example, Windows run/build guide  ← start here
└── .github/    CI (backend tests, app tests + release APK) + unsigned iOS IPA build
```

**Quick start:** see [`infra/README.md`](infra/README.md) for exact Windows commands to run the
backend, build the APK, and produce a sideloadable `.ipa`.

## How it works

```
 Ionic app ──GET /api/v1/books, /books/{b}/chapters/{c}──▶ FastAPI ──▶ PostgreSQL
     │                                                          │
     │  GET /api/v1/audio/{b}/{c}  (poll until complete)        │ missing/stale verse audio
     │◀── per-verse status + short-lived presigned URLs ────────┤──▶ Redis queue ──▶ TTS worker
     │                                                                              │
     └── saves MP3s on device (Filesystem), plays natively ◀── MinIO ◀── upload MP3 ───────┘
                                                      telugu-bible/{book}/{chapter}/{verse}_{voice}.mp3
```

* **Audio is generated once per verse and voice, then cached everywhere.** `audio_assets.text_hash`
  covers the normalised text, voice, and pipeline revision. Editing a verse regenerates only that
  verse.
* **Telugu normaliser** (`backend/app/services/telugu_normalizer.py`): Telugu/ASCII digits become
  words (`150` → `నూట యాభై`), and `23:1` becomes `ఇరవై మూడవ అధ్యాయము, ఒకటవ వచనము`.
* **Pluggable TTS** (`backend/app/workers/engines/`): `sarvam` (Sarvam AI Bulbul: natural, native
  Telugu pronunciation; default once `SARVAM_API_KEY` is set), `espeak` (offline, zero setup) and
  `http` (any OpenAI-compatible speech server hosting an open-source Telugu model).
* **App playback:** `@capgo/capacitor-native-audio` plays each verse through the native player
  (MediaPlayer / AVAudioPlayer), so it keeps going with the screen locked; an Android
  `mediaPlayback` foreground service keeps the process alive. The app auto-advances verse by verse
  and on into the next chapter, highlighting and scrolling to the active verse. Speed: 0.75×, 1×,
  1.25×. Each verse MP3 is saved under `Directory.Data` the first time and replayed from disk.

## API

| Method | Path | Description |
|---|---|---|
| GET | `/health/live`, `/health/ready` | Liveness; readiness (DB, Redis, S3) |
| GET | `/api/v1/books` | 66 books (Telugu + English names), loaded chapters |
| GET | `/api/v1/books/{book}/chapters/{n}` | Verses + previous/next chapter |
| GET | `/api/v1/voices` | Enabled voices |
| GET | `/api/v1/audio/{book}/{n}[/{verse}]?voice=` | Per-verse audio status + presigned URLs; queues missing audio unless `TTS_ON_DEMAND=false` |
| POST | `/api/v1/voice/navigate` | Multipart `file` (spoken request) → Sarvam STT → `(book, chapter, verse)` + stored audio URLs |

## Development

```powershell
# Backend unit/API tests (SQLite, no services needed)
cd F:\Speak-Lord\backend
py -3 -m venv .venv; .\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\python -m pytest; .\.venv\Scripts\python -m ruff check .

# Mobile (Node 22)
cd F:\Speak-Lord\mobile
npm ci; npm test; npm start        # http://localhost:4200
```

## Bible text

The sample verses (Psalm 23; John 1:1–14) were transcribed for this demo in the wording of the
traditional public-domain Telugu Bible (Bible Society "Old Version"). They have **not** been
proofread against a printed edition. Verify them against an authoritative public-domain source
before production use, and make sure any full text you import is licensed for redistribution.

## License

MIT. See [LICENSE](LICENSE).
