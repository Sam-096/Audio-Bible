# Speak Lord: mobile app

Ionic 8 + standalone Angular 21 (Signals, zoneless) + Capacitor 8, one codebase for Android and iOS.
Exact Windows commands for preview, sync and builds: [`../infra/README.md`](../infra/README.md) §2–3.

```
src/
├── environments/            environment.ts (dev) / environment.prod.ts (APK/IPA): apiBaseUrl
├── assets/fonts/            Noto Sans Telugu (variable, OFL), bundled for offline rendering
├── theme/                   palette (light/dark), @font-face
└── app/
    ├── core/                api client + error mapping, models, settings (Signals + Preferences),
    │                        JSON offline store
    └── features/
        ├── bible-reader/    repository (network-first, offline fallback), reader page,
        │                    book/chapter picker, settings sheet
        └── audio-player/    AudioPlayerService (@capgo/native-audio), AudioCacheService
                             (@capacitor/filesystem, Directory.Data), mini-player,
                             PlaybackService bridge (Android foreground service)
android/app/src/main/java/com/speaklord/app/
    PlaybackForegroundService.java   mediaPlayback foreground service (keeps audio alive)
    PlaybackServicePlugin.java       app-local Capacitor plugin that starts/stops it
```

```powershell
npm ci          # install (use npm ci; plain npm 10 "install" can hit an arborist bug)
npm start       # browser preview at http://localhost:4200
npm test        # Vitest unit tests
npm run build   # production web build -> dist/mobile/browser
npx cap sync    # copy into android/ and ios/
```
