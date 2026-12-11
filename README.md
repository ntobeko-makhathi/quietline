# Quietline Android test app

This React Native Android project packages the Android Signal module, the
Keystore-backed endpoint vault, a native HTTPS client, and a single
conversation screen. It targets a manually provisioned pair and is
separate from the AppDeploy browser demo.

## Build

Use Node.js 24, JDK 21, and the Android SDK, build tools and NDK versions
pinned in `android/build.gradle`. The Gradle wrapper and npm lockfile are
included. Install dependencies with `npm ci`, start Metro with
`npm start`, then run `npm run android` with the test handset connected.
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

## Verification

TypeScript type checking, the Metro Android bundle, and the local relay integration test passed.
An Android APK build was attempted. The Gradle wrapper could not download
its distribution in the workspace, which also lacks the Android SDK.
The Kotlin/Keystore integration and physical handset flow still need
verification in an Android build.
