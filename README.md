# Quietline Android test app

This React Native Android project packages the Android Signal module, the
Keystore-backed endpoint vault, a native HTTPS client, and a single
conversation screen. It targets a manually provisioned pair and is
separate from the AppDeploy browser demo.

## Build

Use Node.js 24, JDK 21, and the Android SDK, build tools and NDK versions
pinned in `android/build.gradle`. The Gradle wrapper and npm lockfile are
included. Install dependencies with `npm ci` and run `./gradlew :app:assembleDebug` from `android/`. Install the resulting debug APK on each handset. This build bundles JavaScript into the APK.
Use the debug build only for the handset test. Review libsignal's AGPL
terms and configure proper release signing before distributing.

## Run a two-phone test

1. On a test relay host, generate two distinct tokens with
   `openssl rand -hex 32` and two device UUIDs. Set the tokens in
   `QUIETLINE_DEVICE_A` and `QUIETLINE_DEVICE_B` and run
   `node relay/start.mjs` with Node.js 24. The process listens on loopback.
   Put it behind HTTPS with a certificate trusted by both phones.
   `relay/Caddyfile.example` shows the two proxied routes.
2. Assign opposite slots. Enter each handset's UUID and the other
   handset's peer UUID. Give each phone only its own slot token.
   The token is held in memory and must be entered again after app restart.
3. On the receiving handset, create a public bundle. Copy it through a
   trusted channel and import it on the sending handset. Verify the
   pairing material came from the intended handset. Open chat on both.
4. Take the receiving handset offline. Send sample text, reopen both apps,
   and reconnect the receiver. Press **Sync** to fetch the message.
   Press **Sync** on the sender to see its delivery receipt. On the
   receiver, enable read receipts at connection time if you want to test
   **Mark as read**, then sync the sender again to see the result.

The prototype supports one peer per installation, 128 stored chat messages
and 64 queued envelopes. The relay supports only the two configured slots.
This build uses manual sync and a foreground sync trigger. Public account
signup, native push, iOS, and production relay deployment are pending.

## Build checks and device test

The GitHub Actions workflow at `.github/workflows/android-debug.yml`
builds the bundled debug APK and the instrumentation APK. It publishes the
files as a workflow artifact. It runs on matching pull requests or on
manual dispatch after this source directory is placed at a repository root.

On a connected Android test device, run
`./gradlew :app:connectedDebugAndroidTest` from `android/`. The test creates
two endpoints in one app sandbox and verifies Signal session recovery from
Keystore-encrypted files, exact ciphertext reuse, duplicate handling, and
the delivered-to-read transition. The separate two-phone test above verifies
the app interface and relay between devices.

TypeScript checks, Metro bundling, and the local relay test passed. Locally
verified Gradle startup using the downloaded distribution. Gradle could not
resolve React Native's Foojay toolchain plugin in this workspace, and the
Android SDK manager could not load its remote package manifests. No native
APK or instrumentation execution was verified here. The CI workflow has
not been run from this workspace.

## Run the offline delivery test without an Android SDK

The JVM harness compiles the same Java endpoint source used by the Android
app. It runs separate sender and receiver processes around the local relay.
It simulates a lost acknowledgement, restarts the relay while the receiver
is offline, then checks exact ciphertext reuse, duplicate replay handling,
and encrypted delivery and read states. The harness uses private temporary
fixture files with no Keystore. It does not exercise the Kotlin module,
Android networking, or the app UI.

With Node.js 24, JDK 21, and the official `libsignal-client:0.109.1` and
`kotlin-stdlib:2.2.20` JARs:

```sh
npm ci --prefix verification/node
./verification/test-jvm.sh /path/to/libsignal-client-0.109.1.jar /path/to/kotlin-stdlib-2.2.20.jar
```
