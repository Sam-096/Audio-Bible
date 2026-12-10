# Speak Lord — Self-hosting & build guide (Windows)

All commands are **PowerShell** on Windows 10/11, run from the folder shown.

| Service      | Image                         | Port (host)               | Purpose                                   |
|--------------|-------------------------------|---------------------------|-------------------------------------------|
| `postgres`   | `postgres:16-alpine`          | not published             | Books, chapters, verses, audio metadata   |
| `redis`      | `redis:7-alpine`              | not published             | TTS job queue                             |
| `minio`      | `$MINIO_IMAGE` (you choose)   | `9000` API, `127.0.0.1:9001` console | MP3 storage (S3-compatible)    |
| `minio-init` | `$MC_IMAGE` (you choose)      | —                         | One-shot: creates private bucket via `mc` |
| `migrate`    | built from `../backend`       | —                         | One-shot: `alembic upgrade head` + seed   |
| `api`        | built from `../backend`       | `8000`                    | FastAPI (`/docs` for OpenAPI UI)          |
| `worker`     | built from `../backend`       | —                         | TTS: normalise → synthesise → upload MP3  |

---

## 1. Run the backend

Prerequisites: [Docker Desktop](https://www.docker.com/products/docker-desktop/) (WSL 2 backend), running.

```powershell
cd F:\Speak-Lord\infra
Copy-Item .env.example .env
notepad .env
```

In `.env`:

1. **Change every password.**
2. **MinIO images** (`MINIO_IMAGE`, `MC_IMAGE`). MinIO stopped publishing official Docker images in
   2025: `minio/minio` and `minio/mc` no longer exist on Docker Hub. The defaults are Chainguard's
   from-source rebuilds (`cgr.dev/chainguard/minio`, `cgr.dev/chainguard/minio-client`), verified
   end-to-end with this stack. They are distroless with no shell, so `minio-init` calls `mc`
   directly (alias from `MC_HOST_local`). Keep `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` free of
   `@ : /`, because they're embedded in that URL. Pin by digest for reproducible deploys. Any other
   S3-compatible server works too: the backend only uses the S3 API.
3. **Set `S3_PUBLIC_ENDPOINT_URL`** to the address your *phone* uses to reach this PC. Audio URLs are
   presigned for that host, so a wrong value means "can't play" on the device.

   ```powershell
   # Your PC's Wi-Fi IPv4 address (use "Ethernet" if wired)
   (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "Wi-Fi").IPAddress
   ```

   | Client                     | `S3_PUBLIC_ENDPOINT_URL`     | App `API_BASE_URL`          |
   |----------------------------|------------------------------|-----------------------------|
   | Android emulator           | `http://10.0.2.2:9000`       | `http://10.0.2.2:8000`      |
   | Real phone on same Wi-Fi   | `http://192.168.x.y:9000`    | `http://192.168.x.y:8000`   |

Start everything:

```powershell
docker compose up -d --build
docker compose ps                      # migrate & minio-init should show "Exited (0)"
docker compose logs -f api worker      # Ctrl+C to stop following
```

Allow phones on your LAN through Windows Firewall (run PowerShell **as Administrator**, once):

```powershell
New-NetFirewallRule -DisplayName "Speak Lord API"   -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "Speak Lord MinIO" -Direction Inbound -Protocol TCP -LocalPort 9000 -Action Allow -Profile Private
```

### Verify

```powershell
Invoke-RestMethod http://localhost:8000/health/ready          # database/redis/storage: ok
Invoke-RestMethod http://localhost:8000/api/v1/books | Where-Object { $_.available_chapters } | Select-Object code,name_te,available_chapters
(Invoke-RestMethod http://localhost:8000/api/v1/books/PSA/chapters/23).verses | Select-Object -First 2
Start-Process http://localhost:8000/docs                     # interactive API docs
```

### Pre-generate audio (optional)

The app requests audio on demand. To synthesise the sample chapters ahead of time with the default
voice (for Sarvam, prefer the batch pre-generator below):

```powershell
docker compose run --rm migrate python scripts/seed_sample_telugu_bible.py --pregenerate
# Poll until "complete": true
(Invoke-RestMethod "http://localhost:8000/api/v1/audio/PSA/23").complete
```

### Load more Telugu text

Create a JSON file in the same shape as `backend/scripts/data/sample_verses.json`, then:

```powershell
docker compose run --rm -v "${PWD}\my_chapters.json:/data/my.json:ro" migrate `
  python scripts/seed_sample_telugu_bible.py --file /data/my.json
```

Re-importing changed text is safe: the next request for that verse sees a different `text_hash` and
regenerates its audio automatically.

### Natural Telugu voice: Sarvam AI (recommended)

Without a key the stack uses `te-espeak` (eSpeak NG): fully offline, but robotic. For natural, native
Telugu pronunciation use [Sarvam AI](https://dashboard.sarvam.ai): **Bulbul** text-to-speech for the
verse audio and **Saaras** speech-to-text for voice navigation. Both are paid hosted APIs. Each verse
is synthesised **once**, stored permanently in object storage (MinIO, or Supabase S3) as
`telugu-bible/{BOOK}/{CH}/{V}_sarvam-te.mp3`, and every later listen streams that stored MP3.

1. Create an API key in the Sarvam dashboard.
2. Put it in `infra\.env` only. That file is git-ignored; never commit the key or put it in the app.

   ```ini
   SARVAM_API_KEY=sk_...
   SARVAM_TTS_MODEL=bulbul:v3
   SARVAM_TTS_SPEAKER=kavitha  # bulbul:v3 speakers include kavitha, priya, shruti, anand, rahul, vijay
   SARVAM_PACE=0.95            # 0.5-2.0
   SARVAM_STT_MODEL=saaras:v4  # voice navigation
   SARVAM_STT_LANGUAGE=te-IN   # or "unknown" to auto-detect Telugu/English
   TTS_DEFAULT_VOICE=          # blank = sarvam-te whenever a key is set
   TTS_ON_DEMAND=true          # see below
   ```

3. Apply it: `docker compose up -d --build`. `Invoke-RestMethod http://localhost:8000/api/v1/voices`
   now lists `sarvam-te` with `is_default = True`.

#### Generate the audio once (batch pre-generator)

`backend/scripts/pregenerate_sarvam_tts.py` finds every loaded verse without current `ready` audio for
`sarvam-te`, calls Sarvam TTS (`te-IN`), encodes MP3 (ffmpeg, exact `duration_ms`), uploads it through
the storage service, and upserts `audio_assets` as `ready`. It's **idempotent**: finished verses are
skipped, so it's safe to stop (Ctrl+C, quota) and re-run. Verses whose text changed since generation
are regenerated. Always dry-run first: it prints the character count Sarvam will bill.

```powershell
cd F:\Speak-Lord\infra
# What would be generated and how many characters (no API calls, no writes):
docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --book PSA --chapter 23 --dry-run
# Generate one chapter, one book, a budgeted slice, or everything loaded:
docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --book PSA --chapter 23
docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --book JHN
docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --limit 500
docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py
```

| Flag | Meaning |
|---|---|
| `--book CODE` | Only this book (`PSA`, `JHN`, `1CO`, ...). |
| `--chapter N` | Only this chapter (needs `--book`). |
| `--limit N` | At most N verses this run (spend cap); re-run to continue. |
| `--dry-run` | List the verses and billed characters; nothing is called or written. |
| `--pause S` | Seconds between API calls (default 0.2). |

Exit code `0` = all done, `1` = some verses failed (listed; re-run retries them), `2` = aborted after
3 failures in a row (usually a bad key or exhausted quota) or the key is missing. 429/5xx responses
retry with backoff. Rows the worker is processing right now are skipped.

**`TTS_ON_DEMAND`**: with `true` (default), playing a chapter that has no stored audio queues it for
the worker, so it's generated once on first listen and stored like batch output. Set
`TTS_ON_DEMAND=false` once you've batch-generated what you publish: listening then **never** calls the
TTS API, and verses without stored audio simply have no URL.

#### Using Supabase Storage instead of MinIO

The storage service speaks plain S3 (path-style), so Supabase's S3 endpoint works unchanged. In
Supabase: Storage → create a bucket (e.g. `audio`) → Settings → S3 access keys. Then in `infra\.env`:

```ini
S3_ENDPOINT_URL=https://<project-ref>.supabase.co/storage/v1/s3
S3_PUBLIC_ENDPOINT_URL=https://<project-ref>.supabase.co/storage/v1/s3
S3_ACCESS_KEY=<s3 access key id>
S3_SECRET_KEY=<s3 secret>
S3_BUCKET=audio
S3_REGION=<project region, e.g. ap-south-1>
```

Leave them unset to keep the bundled MinIO. Presigned URLs returned to the app then point at
Supabase, and the batch script uploads there too.

#### Voice navigation (say a verse, hear the stored audio)

The reader's toolbar has a **mic** button. Tap it, say a reference, tap ■ (or it sends after 8 s):

- Telugu: "యోహాను మూడవ అధ్యాయం పదహారవ వచనం", "కీర్తనలు 23", "మొదటి కొరింథీయులకు 13 4"
- English: "John 3:16", "Psalm twenty three verse four", "first John chapter four"

The app uploads the recording to `POST /api/v1/voice/navigate`. The server transcribes it with Sarvam
STT (`saaras:v4`, `te-IN`, one short paid call), resolves `(book, chapter, verse)` with a
deterministic Telugu/English parser (`backend/app/services/reference_parser.py`: book names and
aliases, Telugu ordinals and number words, digits; no LLM), and answers with the stored audio. The app
then opens the chapter and plays from that verse. Synthesis is never triggered beyond what
`TTS_ON_DEMAND` allows.

Test it from PowerShell with any short recording:

```powershell
curl.exe -s -F "file=@C:\path\to\request.m4a" http://localhost:8000/api/v1/voice/navigate
```

| Status | Meaning |
|---|---|
| 200 | `transcript`, `reference {book_code, chapter, verse}`, `start_verse`, `available`, `audio` (presigned MP3 URLs per verse). `available=false` means that chapter's text isn't loaded yet. |
| 422 `reference_not_recognized` | Heard something, but not a Bible reference (message includes the transcript). |
| 400 / 413 | Empty upload / larger than 5 MiB. Keep requests under ~25 s. |
| 503 `speech_not_configured` / `speech_service_error` | No `SARVAM_API_KEY`, or Sarvam rejected the call (bad key, 429 quota). |

The app asks for microphone permission on first use (Android `RECORD_AUDIO`, iOS
`NSMicrophoneUsageDescription`).

### Self-hosted neural Telugu voice (optional)

To keep everything on your own hardware instead, run an
open-source Telugu TTS model (e.g. Svara TTS) behind any server exposing the OpenAI-compatible
`POST /v1/audio/speech` endpoint, then set in `.env`:

```ini
TTS_HTTP_URL=http://host.docker.internal:8880/v1/audio/speech
TTS_HTTP_MODEL=svara-tts
TTS_HTTP_VOICE=te_female
TTS_DEFAULT_VOICE=te-neural
```

`docker compose up -d` applies it; a `te-neural` voice appears at `/api/v1/voices`. To embed a model
in-process instead, implement `TTSEngine` (`backend/app/workers/engines/base.py`) and register it in
`registry.py`.

### Day-2 operations

```powershell
docker compose up -d --scale worker=3          # more TTS throughput
docker compose pull; docker compose up -d --build
docker compose exec postgres pg_dump -U speaklord speaklord > backup.sql
docker compose down                             # stop (data kept in volumes)
```

---

## 2. The app: browser preview, Capacitor sync, Android APK

Prerequisite: [Node.js 22 LTS](https://nodejs.org/). The app lives in `mobile\` (Ionic 8 +
Angular 21 + Capacitor 8).

### Where the app finds the backend

| Build | File | Default |
|---|---|---|
| `npm start` (browser) | `mobile\src\environments\environment.ts` | `http://localhost:8000` |
| `npm run build` (bundled into the APK/IPA) | `mobile\src\environments\environment.prod.ts` | `http://192.168.1.20:8000` |

Edit the file, or rewrite the production URL with one command:

```powershell
cd F:\Speak-Lord\mobile
npm run set-api-url -- http://192.168.1.20:8000     # your PC's LAN IP (emulator: http://10.0.2.2:8000)
```

You can also change it on the phone without rebuilding: **Aa (Reading settings) → Server → API
address**, then tap **Test**.

### Browser preview (fastest dev loop)

```powershell
cd F:\Speak-Lord\mobile
npm ci
npm start                 # http://localhost:4200, live reload; needs the backend from step 1
npm test                  # unit tests (Vitest)
```

In the browser, audio streams through HTML5 audio and nothing is cached. Background playback and
offline caching are native-only.

### Capacitor sync

Run this after any web change, plugin install or `capacitor.config.ts` edit, before building natively:

```powershell
cd F:\Speak-Lord\mobile
npm run build             # -> dist\mobile\browser
npx cap sync              # copies the web build + plugins into android\ and ios\
```

### Android release APK

**Option A: Android Studio on Windows.** Install it, then:

```powershell
cd F:\Speak-Lord\mobile
npm run build; npx cap sync android
cd android
$env:GRADLE_OPTS = "-Dorg.gradle.workers.max=2 -Xmx2048m"
.\gradlew.bat assembleRelease
# Output: F:\Speak-Lord\mobile\android\app\build\outputs\apk\release\app-release.apk
adb install -r app\build\outputs\apk\release\app-release.apk
```

(`npx cap open android` opens the project in Android Studio to run on an emulator or device.)

**Option B: no Android SDK install (Docker).** Run `npm run build; npx cap sync android` on Windows
first, then:

```powershell
cd F:\Speak-Lord\mobile
docker run --rm --memory=4g --memory-swap=4g `
  -e GRADLE_OPTS="-Dorg.gradle.workers.max=2 -Xmx2048m" `
  -v "${PWD}:/app" -w /app/android -v speaklord-gradle:/root/.gradle `
  ghcr.io/cirruslabs/android-sdk:36 `
  bash -c "sed -i 's/\r$//' gradlew && ./gradlew --no-daemon assembleRelease"
```

> **Memory:** `GRADLE_OPTS` only sizes Gradle's small launcher JVM. The Gradle daemon is capped in
> `mobile\android\gradle.properties` (2 GB heap, 2 workers, Kotlin in-process). `--memory=4g` makes
> Docker kill a runaway build instead of starving Windows. The first build downloads Gradle
> dependencies (several minutes); later builds reuse the `speaklord-gradle` volume.

> Release builds are signed with the debug key so they install directly. Add your own keystore in
> `mobile\android\app\build.gradle` before publishing to Google Play.

**Background audio on Android:** verses play through the native MediaPlayer (`@capgo/native-audio`)
while a `mediaPlayback` foreground service keeps the app alive. Allow the notification permission
when asked. On some phones (Xiaomi, Oppo, Samsung), also set **Battery → Unrestricted** for Speak
Lord.

---

## 3. Build the unsigned iOS `.ipa` (no Mac needed) and sideload

iOS apps can only be compiled on macOS, so `.github/workflows/build_ios_unsigned.yml` runs on a
GitHub-hosted `macos-latest` runner. The steps are: `npm ci` → `npm run build` → `npx cap sync ios`
→ `xcodebuild -workspace ios/App/App.xcworkspace -scheme App ... archive CODE_SIGNING_ALLOWED=NO` →
`Payload/App.app` → `Runner.ipa`, uploaded as a workflow artifact.

One-time: create an empty GitHub repo, then push (requires [Git](https://git-scm.com/download/win)
and [GitHub CLI](https://cli.github.com/)):

```powershell
cd F:\Speak-Lord
git remote add origin https://github.com/<your-username>/speak-lord.git
git branch -M main
git push -u origin main
```

Pushing runs CI (backend tests + Android APK artifact), but not the iOS build: macOS runner minutes
are expensive, so it only runs on demand or on a `v*` tag. Trigger it and download the IPA:

```powershell
gh auth login
gh workflow run build_ios_unsigned.yml -f api_base_url=http://192.168.1.20:8000
# or: git tag v0.1.0; git push origin v0.1.0   (uses the API_BASE_URL repo variable or the default)
gh run watch                                   # pick the run; ~10-15 min
gh run download --pattern "Runner-unsigned-ipa-*" --dir F:\Speak-Lord\dist
```

(Or in the browser: **Actions → Build unsigned iOS IPA → Run workflow**, then download the artifact zip.)

Sideload with [Sideloadly](https://sideloadly.io/) on Windows:

1. Install **iTunes and iCloud from Apple's website** (not the Microsoft Store versions) so Sideloadly can see the iPhone.
2. Connect the iPhone by USB and tap **Trust**.
3. Drag `Runner.ipa` into Sideloadly, enter your Apple ID, click **Start**.
4. On the iPhone: **Settings → General → VPN & Device Management →** trust your Apple ID.
   On iOS 16+, also enable **Settings → Privacy & Security → Developer Mode**.

Free Apple IDs: apps expire after **7 days** (re-sideload to refresh), max 3 sideloaded apps.

---

## 4. Deploy the backend to Vercel (serverless)

The FastAPI app (`backend/app/main.py`) runs unchanged as one Vercel Python Function. It serves
`/health`, `/health/ready`, `/api/v1/books`, `/api/v1/books/{b}/chapters/{n}`, `/api/v1/audio/...`
(presigned URLs to the **stored** MP3s) and `/api/v1/voice/navigate`.

**What stays off Vercel:** batch TTS (`scripts/pregenerate_sarvam_tts.py`), MP3 transcoding (ffmpeg),
migrations and the Redis TTS worker. Run them from this PC with `docker compose` (or any machine)
pointed at the **same** Postgres and bucket. With `REDIS_URL` unset, the API never queues synthesis
(`TTS_ON_DEMAND` is forced off): listeners only get audio that the batch job already stored.

What's in the repo for this:

| File | Purpose |
|---|---|
| `backend/pyproject.toml` | `[tool.vercel] entrypoint = "app.main:app"`, dependencies (kept equal to `requirements.txt` by a test), `[tool.uv] package = false` |
| `backend/.python-version` | Python 3.12 |
| `backend/vercel.json` | Function settings: `maxDuration` 60 s, 1 GB memory, `excludeFiles` (tests, scripts, alembic, caches) |
| `backend/.vercelignore` | Keeps `.venv`, tests, scripts, migrations and `.env` out of the upload |

### 4.1 External services

1. **PostgreSQL**: Supabase, Neon, or any hosted Postgres. Use the **pooled** connection string
   (Supabase "Transaction pooler", port 6543; Neon `-pooler` host). `postgres://...` URLs are fine:
   the app switches them to psycopg 3. On Vercel the app keeps no connection pool and disables
   prepared statements, which is what transaction poolers need.
2. **S3-compatible storage**: Supabase Storage (S3 endpoint), Cloudflare R2, AWS S3, or a public
   MinIO. Create the bucket yourself; the API doesn't create it.
3. **Schema, text and audio**, from this PC, against the hosted services:

   ```powershell
   cd F:\Speak-Lord\infra
   # Same values you'll give Vercel. Typed here, not saved to a file:
   $db = Read-Host "Pooled DATABASE_URL"
   $s3 = @("-e","S3_ENDPOINT_URL=https://<project-ref>.supabase.co/storage/v1/s3",
           "-e","S3_ACCESS_KEY=<key id>","-e","S3_SECRET_KEY=<secret>",
           "-e","S3_BUCKET=audio","-e","S3_REGION=<region>")
   docker compose run --rm -e DATABASE_URL=$db @s3 migrate alembic upgrade head
   docker compose run --rm -e DATABASE_URL=$db @s3 migrate python scripts/seed_sample_telugu_bible.py
   docker compose run --rm -e DATABASE_URL=$db @s3 migrate python scripts/pregenerate_sarvam_tts.py --dry-run
   docker compose run --rm -e DATABASE_URL=$db @s3 migrate python scripts/pregenerate_sarvam_tts.py
   ```

   Migrations need a **direct** (non-pooler) URL on some providers. If `alembic` fails through the
   pooler, use the direct connection string for that one command.

### 4.2 Create the Vercel project

Vercel dashboard → **Add New → Project** → import `Sam-096/Audio-Bible` →
**Root Directory: `backend`** → Framework preset: FastAPI (auto-detected) → add the variables below →
**Deploy**. Or with the CLI:

```powershell
cd F:\Speak-Lord\backend
vercel link          # pick/create the project; root directory is this folder
vercel env add DATABASE_URL production   # repeat for each variable below
vercel --prod
```

### 4.3 Environment variables (Project → Settings → Environment Variables)

| Variable | Required | Example / notes |
|---|---|---|
| `DATABASE_URL` | yes | `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres` |
| `S3_ENDPOINT_URL` | yes | `https://<project-ref>.supabase.co/storage/v1/s3` (R2: `https://<account>.r2.cloudflarestorage.com`) |
| `S3_PUBLIC_ENDPOINT_URL` | yes | Host the phone downloads from; usually the same as `S3_ENDPOINT_URL` |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | yes | Storage S3 credentials (mark **Sensitive**) |
| `S3_BUCKET` | yes | e.g. `audio` |
| `S3_REGION` | yes | Supabase: your project region; R2: `auto` |
| `REDIS_URL` | no, leave **unset** | Unset = no queue, stored audio only (recommended) |
| `SARVAM_API_KEY` | for voice search | Enables `/api/v1/voice/navigate` and makes `sarvam-te` the default voice. Mark **Sensitive** |
| `TTS_DEFAULT_VOICE` | no | Blank = `sarvam-te` when a key is set. Must match the voice you batch-generated |
| `CORS_ORIGINS` | no | JSON list. Default `["*"]`. The native app doesn't need CORS; browsers do, e.g. `["https://your-site.example"]` |
| `PRESIGNED_URL_TTL_SECONDS` | no | Default 900. Raise (e.g. 3600) for long listening sessions on slow networks |
| `ENVIRONMENT`, `LOG_LEVEL` | no | `production`, `INFO` |

`VERCEL=1` is set by Vercel itself and switches the app into serverless mode. Locally you can force
it with `SERVERLESS=true`.

### 4.4 Check the deployment

```powershell
$api = "https://<your-project>.vercel.app"
Invoke-RestMethod "$api/health"          # {"status":"ok"}
Invoke-RestMethod "$api/health/ready"    # checks: database ok, storage ok, redis disabled
Invoke-RestMethod "$api/api/v1/books" | Select-Object -First 3
(Invoke-RestMethod "$api/api/v1/audio/PSA/23").verses | Select-Object verse,status,duration_ms
```

`/health/ready` returning 503 names the failing dependency: `database` (URL, password, or the
pooler needs `?sslmode=require`) or `storage` (endpoint, keys, bucket name, region). Function logs:
Vercel → Project → Logs.

Then point the app at it (next section) with `npm run set-api-url -- $api`.

## 5. Android device testing

### 5.1 Build an APK that talks to Vercel

```powershell
cd F:\Speak-Lord\mobile
npm run set-api-url -- https://<your-project>.vercel.app   # rejects the placeholder; strips /api/v1
npm run build; npx cap sync android
docker run --rm --memory=4g --memory-swap=4g `
  -e GRADLE_OPTS="-Dorg.gradle.workers.max=2 -Xmx2048m" `
  -v "${PWD}:/app" -w /app/android -v speaklord-gradle:/root/.gradle `
  ghcr.io/cirruslabs/android-sdk:36 `
  bash -c "sed -i 's/\r$//' gradlew && ./gradlew --no-daemon assembleRelease"
Get-Item android\app\build\outputs\apk\release\app-release.apk | Select-Object FullName, Length
```

(Or Option A in section 2 with Android Studio's Gradle.) An already-installed APK can also be
pointed at Vercel without rebuilding: **Aa** (settings) → **Server → API address** → your Vercel URL.

### 5.2 Install

- **USB + adb:** enable **Developer options → USB debugging** on the phone, connect it, accept the
  prompt, then:

  ```powershell
  adb devices                      # shows your phone as "device"
  adb install -r F:\Speak-Lord\mobile\android\app\build\outputs\apk\release\app-release.apk
  ```

  `INSTALL_FAILED_UPDATE_INCOMPATIBLE` means an older build signed with a different key is
  installed: `adb uninstall com.speaklord.app`, then install again.
- **Without adb:** copy `app-release.apk` to the phone (USB file transfer, Drive, email), open it in
  Files and allow **Install unknown apps** for that app when asked.

### 5.3 Test checklist

1. **Backend reachable from the phone:** open `https://<your-project>.vercel.app/health/ready` in
   the phone's browser. Expect `"status":"ok"`.
2. **Text:** launch Speak Lord. The reader opens; tap the book/chapter title, pick **కీర్తనలు 23**.
   Telugu verses render in Noto Sans Telugu (no boxes). The **Aa** slider changes the size; dark mode
   follows the setting.
3. **Audio:** press play. Verses play in order with the current verse highlighted and scrolled into
   view; previous/next and 0.75/1.0/1.25× work. Allow the notification permission: playback continues
   with the screen off and the app in the background.
4. **Voice search:** tap the mic, allow the microphone, say "కీర్తనలు ఇరవై మూడు నాలుగవ వచనం" or
   "John 1", tap ■. The app opens that chapter and plays from the verse. (Needs `SARVAM_API_KEY` on
   Vercel.)
5. **Offline cache:** play a chapter to the end (each verse is saved on the phone as it plays), then
   turn on **Airplane mode**, force-close and reopen the app. The same chapter's text loads and its
   audio plays from local storage; chapters never opened show an offline message.
6. **Logs if something fails:** `adb logcat | Select-String -Pattern "Capacitor|chromium|NativeAudio"`,
   or `chrome://inspect` on the PC for the app's WebView console and network requests.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `pull access denied for minio/minio` | Expected. Set `MINIO_IMAGE` / `MC_IMAGE` in `.env` (see step 1). |
| `/health/ready` shows `"storage": "error"` | MinIO not running or wrong credentials; check `docker compose logs minio minio-init`. |
| App: "Cannot reach the server" | Wrong API address (fix in **Aa → Server**, or `npm run set-api-url`), firewall rule missing, or phone not on the same Wi-Fi. |
| Audio stops when the Android screen locks | Allow notifications for Speak Lord; set **Battery → Unrestricted** (aggressive OEM battery savers kill foreground services). |
| `/health/ready` on Vercel says `degraded` | See 4.4: the `checks` field names the failing dependency (database or storage). |
| Still robotic voice after adding `SARVAM_API_KEY` | `docker compose up -d` to apply `.env`; `GET /api/v1/voices` must show `sarvam-te` as default. Check `docker compose logs worker` for `Sarvam API 403` (bad key) or `429` (quota). |
| `npm install` fails with `Cannot read properties of null (reading 'edgesOut')` | npm 10 bug. Use `npm ci` (lockfile), or `npx npm@11 install`. |
| Books load, audio never plays on phone | `S3_PUBLIC_ENDPOINT_URL` not reachable from the phone (must not be `localhost` for real devices). |
| Audio stuck at "preparing…" | `docker compose logs worker`. Failed verses retry 3× and are then marked `failed`; retry with `GET /api/v1/audio/PSA/23?retry_failed=true`. |
| Running the backend natively on Windows: `psycopg ... DLL load failed ... Application Control policy` | Windows Smart App Control blocks psycopg's native libpq. Use the Docker stack (the API runs on Linux there). Unit tests use SQLite and run natively anyway. |
