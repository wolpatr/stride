# Stride mobile

The Stride mobile app is the Flutter client for a self-hosted Stride server (Android and
iOS, including the Wear OS and Apple Watch companion apps). It records GPS activities,
queues them durably for upload, imports workouts from Health Connect / HealthKit, keeps a
local offline copy of the account's records from `GET /sync`, and talks only to the Stride
server the user configures.

## Provenance and license

This directory is a rebranded fork of the upstream **Endurain Flutter app**:

- Upstream repository: <https://github.com/endurain-project/endurain-flutter>
- Imported release: tag **`v0.15.1+32`** (2026-12-24), commit
  `db150e08a9aa422f898110c0f221ce2b6fa11715`
- Upstream license: GNU Affero General Public License v3.0, preserved verbatim in
  [`LICENSE`](LICENSE)

Stride credits Endurain and its contributors for the original application. The upstream
Endurain name, logo and trademark assets are not part of Stride's product surface; see the
repository root [`NOTICE`](../NOTICE) and [`ATTRIBUTION.md`](../ATTRIBUTION.md) for the
full attribution notice. Stride is distributed under the GNU Affero General Public License
v3.0.

## What this foundation includes

- Complete Stride rebrand: display name `Stride`, Dart package `stride`, Android
  application ID / namespace `com.stride.stride` (Wear OS shares the same application ID;
  the Stride server's default mobile SSO callback is
  `com.stride.stride:/auth/sso/callback`, so the app matches that identifier),
  iOS bundle identifiers `com.stride.stride` (targets use `com.stride.stride.watchkitapp`,
  `.watchkitapp.widgets`, `.LiveActivity` and `.RunnerTests`), SSO callback
  `com.stride.stride:/auth/sso/callback` (the default `ALLOWED_REDIRECT_URIS` of a Stride
  server), Stride icons and splash assets, and UI/native strings and build metadata
  rebranded (`pubspec.yaml` version starts at `0.1.0+1`).
- Configurable Stride server URL in the sign-in screen, including plain `http://` for
  local/self-hosted servers (with the login warning) and optional server discovery at
  `/.well-known/stride`.
- Mobile first-party auth against the Stride API: `POST /api/v1/auth/login` with PKCE
  `S256` challenge, MFA and forced-password-change steps, token exchange at
  `POST /api/v1/auth/sessions/{session_id}/tokens`, `X-Device-Id` support, and refresh-token
  rotation at `POST /api/v1/auth/refresh` with single-flight refresh and session clearing on
  a final `401`.
- Offline copy driven by `GET /api/v1/sync`: `SyncModule` / `SyncRepository` walk every
  page (`num_records=200`, stored `next_cursor`), apply changes and tombstones atomically
  in `sync.db` scoped by origin-qualified connection profile, rebuild the copy from scratch
  on `410 urn:stride:error:sync-expired`, and refresh on launch, sign-in and app resume.
  Sign-out deletes the local copy with the other local account data.
- Idempotent activity uploads: multipart upload to `POST /api/v1/activities/upload` with a
  quoted RFC 9651 `Idempotency-Key` (the durable local record id or the health-import
  source id), handling `409 urn:stride:error:idempotency-key-in-flight` by waiting, and the
  existing job polling / metrics / type-fix flow.
- Companion-watch handoffs from the Wear OS and Apple Watch apps are deduplicated through
  a durable ledger and stored as pending local activities; a handoff whose recorded
  account is not the one signed in on the phone, or any handoff while signed out
  (including a late delivery after sign-out deletes local data), is acknowledged to the
  watch and dropped without storing it or queuing it to Health.
- Retained upstream behaviour: background GPS recording (native Android foreground
  service and iOS location background mode), pause and movement auto-pause, external BLE
  sensors, Health Connect / HealthKit import and save, local activity persistence with
  retry backoff, and the durable upload queue.
- Error problem types use the Stride URNs (`urn:stride:error:*`) and build-time defines use
  `STRIDE_*` names (`STRIDE_CRASH_REPORTING_DSN`, `STRIDE_CLOUD_BASE_URL`,
  `STRIDE_ALLOWED_TILE_HOSTS`; opt-in crash reporting stays inactive without a DSN).
- Activity details render the route map and interactive replay on the existing
  `flutter_map` raster layer (`lib/shared/map`): route casing and base line, direction
  chevrons, start/finish and split markers, a toggleable pace/speed/heart-rate gradient
  with legend and sample tooltip, synced elevation and splits charts, and replay with
  play/pause, scrubber, 1x/2x/4x/8x speeds, split jumps, an interpolated marker,
  travelled/remaining route, current-stat HUD, follow camera, reduced-motion support and
  keyboard/accessibility controls. Streams and laps come from the existing Stride API, and
  privacy-hidden fields stay hidden. A MapLibre-backed Flutter map backend remains a
  separate follow-on.

### Known limitations

- A watch workout recorded in guest mode (without an account signed in on the phone) and
  received while the phone is signed out is acknowledged to the watch and dropped, not
  held for the next sign-in. It is ingested only if an account is signed in when the
  handoff arrives.

## Requirements

- Flutter **3.50.3** (Dart 3.14.3), pinned by `.flutter-version`.
- Android builds: Android SDK with API 37 (compileSdk 37 / minor 0, Wear OS compileSdk
  37.1), JDK 17 or 21, Gradle wrapper (Gradle 9.9.4 is downloaded by the wrapper).
- iOS builds: macOS with current Xcode (iOS 17+, watchOS 10+), CocoaPods if plugins need it,
  and Apple signing credentials for a device/archive build.

## Run against a local Stride server

1. Start the Stride stack from the repository root (see the root `README.md`):

   ```bash
   cp .env.example .env
   cp docker-compose.yml.example docker-compose.yml
   # edit .env: LOCAL_PATH, DB_PASSWORD, POSTGRES_PASSWORD, SECRET_KEY, FERNET_KEY,
   # and STRIDE_HOST=http://localhost:8080
   docker compose up -d --build
   curl -f http://localhost:8080/api/v1/about
   ```

   `ALLOWED_REDIRECT_URIS` defaults to `com.stride.stride:/auth/sso/callback`, which is
   this app's callback. If you override it, keep that exact address in the list for SSO.
   The first-run administrator setup token is written to the backend logs.

2. Fetch packages and run the app on a simulator/emulator or device:

   ```bash
   cd mobile
   flutter pub get
   flutter run
   ```

3. In the app open **Settings → Sign in / connect server** and enter the server URL:

   - Android emulator reaching the host machine: `http://10.0.2.2:8080`
   - iOS simulator: `http://localhost:8080`
   - Physical Android device over USB: run
     `adb reverse tcp:8080 tcp:8080` and use `http://localhost:8080`
   - Physical device on the LAN: use the host's LAN address, for example
     `http://192.168.1.20:8080`
   - A server behind HTTPS: use its public `https://` address

   The app starts in local guest mode (you can record without signing in). Sign in with a
   Stride account; password login uses mobile PKCE exchange and returns tokens only after
   the exchange. Optional SSO opens the system browser and returns through
   `com.stride.stride:/auth/sso/callback`.

4. Sign in triggers the first `GET /sync` walk in the background; the local copy and cursor
   live in the app support directory (`sync.db`). Pull the app back to the foreground to
   refresh it.

## Build for Android (debug)

```bash
cd mobile
flutter pub get
flutter build apk --debug
```

The output is `build/app/outputs/flutter-apk/app-debug.apk`. For a quick install on a
connected device/emulator use `flutter run --debug` or `flutter install --debug`.

The Wear OS app (`android/wear`) is a separate Gradle build and is not packed by
`flutter build apk`; it shares the phone's `com.stride.stride` application ID and signing
key. The phone app also builds without the Wear OS link with
`flutter build apk --debug --android-project-arg=stride.wearable=false`; the standalone
watch build is run from `mobile/android` with
`./gradlew -p wear assembleDebug` (and `testDebugUnitTest lintDebug`).

A release build requires an upload keystore and `android/key.properties` or the
`ANDROID_KEYSTORE_*` environment variables; never commit them (they are gitignored). No
keystore or release signing is configured in this repository.

## Build the phone APK on Windows

`tool/build_apk.ps1` builds the release APK for the phone with the Wear OS link disabled and
prints the artifact path. Point it at the Flutter SDK, a JDK 17 or 21, and the Android SDK;
it verifies each toolchain and stops with an error when a path is missing or the JDK
version is wrong:

```powershell
cd mobile
.\tool\build_apk.ps1 `
  -FlutterSdk C:\flutter `
  -JavaHome C:\jdk-17 `
  -AndroidSdk "$env:LOCALAPPDATA\Android\Sdk"
```

The parameters default to the `FLUTTER_SDK`, `JAVA_HOME` and `ANDROID_HOME` (or
`ANDROID_SDK_ROOT`) environment variables. Android SDK platform 37.0, build-tools 37.0.0
and the NDK that Flutter 3.50.3 expects are required.

Without `ANDROID_KEYSTORE_*` upload-key credentials and without
`android/key.properties` the script signs the APK with the standard Android debug
keystore (`%USERPROFILE%\.android\debug.keystore`), creating it with `keytool` from the
JDK when it does not exist yet, and says so. With `android/key.properties` present the
script leaves signing to Gradle, which reads that file. A debug-signed release APK is
fine for personal sideloading; a keystore for distribution belongs outside the
repository, with its path and passwords in the ignored `android/key.properties` or the
environment.

The artifact is `build\app\outputs\flutter-apk\app-release.apk`.

## Build for iOS

Requires macOS with Xcode (cannot be done on Linux). Debug simulator build:

```bash
cd mobile
flutter pub get
flutter build ios --simulator --debug
```

Unsigned device debug build:

```bash
flutter build ios --debug --no-codesign
```

For a signed device build or App Store archive, open `ios/Runner.xcworkspace` in Xcode,
select the `Runner` scheme, set your Apple development team for the `Runner`, `StrideWatch`,
`StrideWatchWidgets` and `StrideLiveActivity` targets, then build/archive, or run
`flutter build ipa --release` with the signing environment configured. Bundle identifiers
are under `com.stride.stride`; the watch and widget targets have their own suffixes.

## Verification record

Host: Linux x86_64 (2 vCPU, ~3.8 GB RAM, ~6 GB free disk during verification), no Xcode,
no Android SDK/JDK preinstalled, no macOS/iOS toolchain, no physical device.

Scratch Flutter SDK (outside the repository, never committed):
`/home/hermes/firstmate/data/stride-mobile-foundation/flutter` from
`https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.50.3-stable.tar.xz`
(Flutter 3.50.3, Dart 3.14.3).

| Check | Exact command | Result |
| --- | --- | --- |
| Flutter SDK | `flutter --version` (SDK path above) | Flutter 3.50.3, stable channel, Dart 3.14.3, engine `9512202666`, framework `493b58a7f9` |
| Dependencies | `flutter pub get` in `mobile/` | `Got dependencies!` |
| Localizations | `flutter gen-l10n` in `mobile/` | Succeeded; generated `lib/l10n/app_localizations*.dart` |
| Formatting | `dart format --output=none --set-exit-if-changed .` | `Formatted 745 files (0 changed)`; exit 0 |
| Static analysis | `flutter analyze` | `No issues found!` |
| Tests | `flutter test` | `All tests passed!` (3165 tests, 27:07 total) |
| Android debug APK | `flutter build apk --debug` (then direct `./gradlew assembleDebug -Pstride.wearable=false --console=plain -Dorg.gradle.jvmargs=...` with scratch JDK 17 and Android SDK) | **Not completed (disk/RAM limit).** `flutter build apk --debug` failed with `Gradle build daemon disappeared unexpectedly` (3072 MB heap on a 3.8 GB host). With scratch Temurin JDK 17, Android SDK Platform 36/37.0, Build-Tools 36/37.0.0 and NDK 28.2.13676358, `:app:compileDebugKotlin`, `:app:compileDebugJavaWithJavac` and the Flutter debug kernel compile succeeded; APK packaging then failed at `:app:mergeDebugNativeLibs` with `java.io.IOException: No space left on device` despite repeated cache cleanup. No APK was produced. |

### What could not be verified on this Linux host

- **iOS build and watchOS targets**: requires macOS and Xcode; not built, not signed, and
  `ios/Runner.xcworkspace` / Swift tests were not run.
- **App Store / TestFlight and Google Play submission**: no store credentials, signing
  certificates, provisioning profiles, or release keystore; store packaging and review
  flows were not attempted.
- **On-device behaviour**: background GPS recording, pause/auto-pause, Health Connect on
  Android, HealthKit on iOS, BLE sensors, Wear OS and Apple Watch companion sync, and
  secure-storage/keychain interactions need emulators or physical devices and were not run
  here. The Dart unit/widget suite runs on the host instead.
- **Android debug APK packaging**: the Kotlin/Java compile and Flutter debug kernel
  compilation were verified with the scratch toolchain, but the final Gradle packaging
  (`mergeDebugNativeLibs` / APK assembly) could not complete on this shared host because
  the filesystem ran out of space (`No space left on device`) and the 3.8 GB RAM host could
  not sustain the default 3072 MB Gradle heap. The exact attempt commands and failure are
  recorded in the table above; no APK was produced.
- **Android release build**: requires an upload keystore and signing credentials; not
  attempted.
