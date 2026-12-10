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

The app requests audio on demand. To synthesise the sample chapters ahead of time:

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

### Neural Telugu voice (optional)

The default voice `te-espeak` (eSpeak NG) is fully offline but robotic. For natural speech, run an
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

## 2. Build the Android APK

### Option A — Flutter installed on Windows

Install the [Flutter SDK](https://docs.flutter.dev/get-started/install/windows/mobile) and Android Studio, then:

```powershell
cd F:\Speak-Lord\mobile
flutter doctor
flutter pub get
flutter test
flutter build apk --release --dart-define=API_BASE_URL=http://192.168.1.20:8000
# Output: F:\Speak-Lord\mobile\build\app\outputs\flutter-apk\app-release.apk
adb install -r build\app\outputs\flutter-apk\app-release.apk
```

Run on an emulator with hot reload: `flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8000`

### Option B — no Flutter install (Docker)

```powershell
cd F:\Speak-Lord\mobile
docker run --rm --memory=4g --memory-swap=4g `
  -e GRADLE_OPTS="-Dorg.gradle.workers.max=2 -Xmx2048m" `
  -v "${PWD}:/app" -w /app `
  -v speaklord-pub-cache:/root/.pub-cache -v speaklord-gradle:/root/.gradle `
  ghcr.io/cirruslabs/flutter:stable `
  bash -c "flutter pub get && flutter build apk --release --dart-define=API_BASE_URL=http://192.168.1.20:8000"
```

> **Memory:** `GRADLE_OPTS` only sizes Gradle's launcher. The Gradle *daemon* (the big one) is
> capped in `mobile/android/gradle.properties` at 2 GB heap, 2 workers, with Kotlin compiled
> in-process, down from Flutter's 8 GB template default. `--memory=4g` makes Docker kill a runaway
> build instead of starving Windows. The first build downloads the Android SDK and Gradle
> dependencies and can take 10–20 min; later builds reuse the cache volumes.

> Release builds are signed with the debug key so they install directly. Add your own keystore in
> `android/app/build.gradle.kts` before publishing to Play.

---

## 3. Build the unsigned iOS `.ipa` (no Mac needed) and sideload

iOS apps can only be compiled on macOS, so `.github/workflows/build_ios_unsigned.yml` builds on a
GitHub-hosted `macos-latest` runner:
`flutter build ios --release --no-codesign` → `Payload/Runner.app` → `Runner.ipa` → workflow artifact.

One-time: push this repo to GitHub (requires [Git](https://git-scm.com/download/win) and [GitHub CLI](https://cli.github.com/)):

```powershell
cd F:\Speak-Lord
git init -b main
git add .
git commit -m "Speak Lord POC"
gh auth login
gh repo create speak-lord --private --source . --push
```

Trigger the build and download the IPA:

```powershell
gh workflow run build_ios_unsigned.yml -f api_base_url=http://192.168.1.20:8000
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

## Troubleshooting

| Symptom | Fix |
|---|---|
| `pull access denied for minio/minio` | Expected. Set `MINIO_IMAGE` / `MC_IMAGE` in `.env` (see step 1). |
| `/health/ready` shows `"storage": "error"` | MinIO not running or wrong credentials; check `docker compose logs minio minio-init`. |
| App: "No connection to the server" | Wrong `API_BASE_URL`, firewall rule missing, or phone not on the same network. |
| Books load, audio never plays on phone | `S3_PUBLIC_ENDPOINT_URL` not reachable from the phone (must not be `localhost` for real devices). |
| Audio stuck at "preparing…" | `docker compose logs worker`. Failed verses retry 3× and are then marked `failed`; retry with `GET /api/v1/audio/PSA/23?retry_failed=true`. |
| Running the backend natively on Windows: `psycopg ... DLL load failed ... Application Control policy` | Windows Smart App Control blocks psycopg's native libpq. Use the Docker stack (the API runs on Linux there). Unit tests use SQLite and run natively anyway. |
