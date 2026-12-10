# Speak Lord · తెలుగు బైబిల్ ఆడియో

Open-source Telugu Bible audio reader for Android & iOS. Pick a book, chapter or verse and listen to
pre-generated Telugu audio, with background and lock-screen playback, verse highlighting, and offline
caching.

```
F:\Speak-Lord
├── mobile/     Flutter app (Android + iOS): feature-first, Riverpod, just_audio + audio_service
├── backend/    FastAPI + SQLAlchemy/Alembic (PostgreSQL) + Redis queue + S3/MinIO + TTS worker
├── infra/      docker-compose stack, .env.example, Windows run/build guide  ← start here
└── .github/    CI (backend tests, Flutter analyze/test/APK) + unsigned iOS IPA build
```

**Quick start:** see [`infra/README.md`](infra/README.md) for exact Windows commands to run the
backend, build the APK, and produce a sideloadable `.ipa`.

## How it works

```
 Flutter app ──GET /api/v1/books, /books/{b}/chapters/{c}──▶ FastAPI ──▶ PostgreSQL
     │                                                          │
     │  GET /api/v1/audio/{b}/{c}  (poll until complete)        │ missing/stale verse audio
     │◀── per-verse status + short-lived presigned URLs ────────┤──▶ Redis queue ──▶ TTS worker
     │                                                                              │
     └── downloads MP3s to device cache, then plays ◀── MinIO ◀── upload MP3 ───────┘
                                                      telugu-bible/{book}/{chapter}/{verse}_{voice}.mp3
```

* **Audio is generated once per verse and voice, then cached everywhere.** `audio_assets.text_hash`
  covers the normalised text, voice, and pipeline revision. Editing a verse regenerates only that
  verse.
* **Telugu normaliser** (`backend/app/services/telugu_normalizer.py`): Telugu/ASCII digits become
  words (`150` → `నూట యాభై`), and `23:1` becomes `ఇరవై మూడవ అధ్యాయము, ఒకటవ వచనము`.
* **Pluggable TTS** (`backend/app/workers/engines/`): `espeak` (offline, zero setup) and `http`
  (any OpenAI-compatible speech server hosting an open-source Telugu model such as Svara TTS).
* **App playback:** one queue item per verse, so lock-screen next/previous moves by verse. The app
  auto-advances to the next chapter and the reader follows it, highlighting and scrolling to the
  active verse. Speed control runs 0.75×–2×. The whole chapter is downloaded before playback starts,
  so it later plays offline.

## API

| Method | Path | Description |
|---|---|---|
| GET | `/health/live`, `/health/ready` | Liveness; readiness (DB, Redis, S3) |
| GET | `/api/v1/books` | 66 books (Telugu + English names), loaded chapters |
| GET | `/api/v1/books/{book}/chapters/{n}` | Verses + previous/next chapter |
| GET | `/api/v1/voices` | Enabled voices |
| GET | `/api/v1/audio/{book}/{n}[/{verse}]?voice=` | Per-verse audio status + presigned URLs; queues missing audio |

## Development

```powershell
# Backend unit/API tests (SQLite, no services needed)
cd F:\Speak-Lord\backend
py -3 -m venv .venv; .\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\python -m pytest; .\.venv\Scripts\python -m ruff check .

# Mobile
cd F:\Speak-Lord\mobile
flutter analyze; flutter test
```

## Bible text

The sample verses (Psalm 23; John 1:1–14) were transcribed for this demo in the wording of the
traditional public-domain Telugu Bible (Bible Society "Old Version"). They have **not** been
proofread against a printed edition. Verify them against an authoritative public-domain source
before production use, and make sure any full text you import is licensed for redistribution.

## License

MIT. See [LICENSE](LICENSE).
