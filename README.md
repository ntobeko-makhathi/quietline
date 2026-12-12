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
   `QUIETLINE_DEVICE_A` and `QUIETLINE_DEVICE_B`. Set their matching UUIDs in
   `QUIETLINE_DEVICE_A_UUID` and `QUIETLINE_DEVICE_B_UUID`, then run
   `node relay/start.mjs` with Node.js 24. The process listens on loopback.
   Put it behind HTTPS with a certificate trusted by both phones.
   `relay/Caddyfile.example` shows the proxied routes.
2. Assign opposite slots. Enter each handset's UUID and the other
   handset's peer UUID. Give each phone only its own slot token.
   After setup the native app stores the token and pairing settings in a
   Keystore-protected, backup-excluded file. The relay URL must be a root
   HTTPS origin. The saved chat reopens after an app restart.
3. On both handsets, select **Publish my public key**, then **Fetch peer
   key**. Compare the 60 digits in person or over a trusted channel. Select
   **Safety numbers match** on both handsets, then open chat. Slot A sends
   the first message and Slot B can reply after receiving it.
4. Take the receiving handset offline. Send sample text, reopen both apps,
   and reconnect the receiver. Leave both chats in the foreground to
   see delivery sync automatically, or use **Sync** to check immediately.
   To test **Mark as read**, enable read receipts at connection time.

The prototype supports one peer per installation, 128 stored chat messages
and 64 queued envelopes. The relay supports only the two configured slots.
This build syncs while the chat is open and the app is in the foreground. Public account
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

## Public prekey directory

Each relay token authorizes one preconfigured slot and UUID. Only that slot
can publish its public bundle. Its sole configured peer can fetch it.
Publishing the same bundle is idempotent. The relay rejects generation
rollback and identity replacement. Signatures are verified by libsignal
during session establishment. Private keys stay in the endpoint vault.

The directory stores the latest published bundle, with no pool of claimable
one-time prekeys. Fetching is repeatable for the sole peer so a lost response
can be retried. Publish a fresh bundle after restarting the receiver if a
new session is needed. Account signup, multidevice prekey claims, and an
identity reset flow remain outside this test relay. The Android package still
needs a device build.

## Acknowledged mailbox cleanup

After an authenticated, decrypted message and its cursor are committed
locally, the client sends the cursor to `POST /inbox/ack`. The relay deletes
the acknowledged ciphertext rows and commits the mailbox cursor and retry
receipts in one SQLite transaction. It retains sender slot, client UUID,
sequence, and a SHA-256 digest of the protocol type and ciphertext to
recognize exact retries after deletion. These records currently have no
expiry. Unacknowledged ciphertext stays available for offline recipients.
Deletion is from the live database rows. Old WAL pages, backups, and copies
are outside this cleanup policy.

A client whose local state predates the acknowledged cursor receives a
conflict rather than silently skipping history. This relay assumes one
durable endpoint per slot. History transfer and recovery after local state
loss need a separate design. Run `npm run test:client` for the commit and
acknowledgement ordering test.

## Foreground retry behavior

The chat checks the relay immediately on foreground entry and after
local sends or read receipts. An idle chat checks every four seconds.
Transient failures retry with backoff from two to thirty seconds.
Authorization and cursor conflicts pause automatic retries and display the
relay error. Sync can also be requested manually.

Backgrounding stops new scheduled polls. A running sync pass may finish.
There is no background push service. An acknowledged mailbox cursor is
sent again after restart or an interrupted acknowledgement, and skipped
on idle polls once the current process has confirmed it.

## Restoring a pairing

JavaScript handles initial token entry. After configuration, the native
HTTPS module reads the token from its encrypted profile and adds it only
to requests for the configured origin and expected relay paths. Restoring
a profile returns the origin, device IDs, slot, and preferences to React
Native. The token stays in the native module. Redirect following is disabled.

The JVM origin test verifies that an alternate host, port, scheme, embedded
credentials, and unapproved paths are rejected. Native persistence still
requires Android-device verification.

## Mutual safety numbers

The Android bridge requires local confirmation before sending or
processing chat envelopes. The number is derived with libsignal from the
two endpoint UUIDs and their identity keys. Reversing the participants
produces the same display number. The endpoint commits the peer pin and
verification state in its encrypted snapshot. A previously pinned key
cannot be replaced by confirming a new number. Earlier snapshots still
load, but their owners must perform the comparison before chat sync.

The JVM test checks both displays, rejects an unverified key substituted
between preview and confirmation, restores the verified state after a
reopen, and exchanges an encrypted message and delivery receipt. The test
uses in-memory fixture vaults. Android screen, module, and device behavior
still require a native build.

## Email enrollment mode

On a fresh test relay database, set these server-side values:

- `QUIETLINE_DEVICE_A_UUID` and `QUIETLINE_DEVICE_B_UUID` for the paired IDs.
- `QUIETLINE_DEVICE_A_EMAIL` and `QUIETLINE_DEVICE_B_EMAIL` for the two allowed destinations.
- `QUIETLINE_OTP_SECRET` to an independent 32-byte hex secret generated with `openssl rand -hex 32`.
- `QUIETLINE_MAIL_FROM` to the sender address used by the host mail transport.
- Optionally set `QUIETLINE_SENDMAIL` to the host's sendmail-compatible executable. The default is `/usr/sbin/sendmail`.

Start the relay behind HTTPS. On each fresh handset, enter the relay origin
and its configured email, request a code, and verify it. The native HTTPS
module writes the returned credential to the paired profile, and then the
two phones complete safety-number verification. The normal manual-token
mode is still available when no OTP secret is configured.

Enrollment mode disables configured static bearer tokens. Codes expire
after ten minutes and can be used once. The relay stores a keyed verifier,
permits five guesses per code, and limits delivery per enrolled slot to
one request per minute and five per 24-hour window. Each successful
verification replaces the previous token for that slot. Use this for initial
test enrollment. Existing Signal identity and history recovery after
reinstallation require a separate flow.

The tests inject a mail adapter and do not send email. Actual delivery
depends on the relay host's mail configuration. Public account signup,
account recovery, and production abuse controls remain outside this
two-participant relay.

## Typing indicators

Sharing is off by default. In an open chat, enable **Share typing status**
to send a boolean to the relay when editing a nonempty draft. Draft contents
stay on the phone. Updates are throttled. A flag expires after seven seconds
and is cleared on send, composer clear, opt-out, or backgrounding when the
relay can be reached. The peer sees the flag with their next foreground inbox
poll.

Typing is transient routing metadata visible to the relay and the configured
peer. The relay keeps it only in process memory. It does not create a
message envelope, durable record, or background notification.

## Renew a credential on the same device

If an email-enrolled relay rejects the saved credential, open **Renew
relay access** in the conversation. Request a code for the original
enrollment email and select **Verify and reconnect**. The app sends the
request to its saved HTTPS relay. The relay checks the expected local UUID,
peer UUID, and slot before issuing a replacement token. The native profile
replaces only the credential. The Signal identity, verification state,
queued ciphertext, replay cursor, and chat history remain in the endpoint
vault. The phone starts another sync once renewal succeeds.

If the verification response is lost after rotation, request another code
after the configured cooldown. This flow assumes the same installed app
and retained vault. It does not recover message history from a lost phone.

## PostgreSQL direct-delivery module

`relay/postgres/` contains the schema, transaction-backed delivery store,
and a node-postgres pool adapter for direct conversations. It reserves
sequences under a per-conversation lock, stores ciphertext and its retry
receipt in one transaction, and authorizes mailbox reads and acknowledgements
by authenticated device UUID. Sender retry metadata survives ciphertext
cleanup. This module currently supports two fixed members per conversation.

Run `npm ci --prefix relay/postgres` and `npm test --prefix relay/postgres`.
The tests run SQL against embedded PostgreSQL (PGlite) and check ordering,
multi-page offline replay, membership isolation, retry receipts after
reopening, and rollback on routing failure. They do not test TCP pool
behavior or concurrent connections to a separate PostgreSQL server.

### Enable PostgreSQL delivery in the relay

Install the PostgreSQL dependencies with `npm ci --omit=dev --prefix relay/postgres`.
Apply `relay/postgres/schema.sql` to your PostgreSQL database as a migration.
Set `QUIETLINE_PG_URL` to the connection string, `QUIETLINE_PG_CONVERSATION`
to a stable conversation UUID, and the two configured device UUIDs. Start
`node relay/start.mjs` with a fresh path in `QUIETLINE_DB`. Startup
provisions the conversation and rejects a changed slot mapping. Keep both
database identities stable across restarts.

Android keeps the same authenticated send, inbox, and acknowledgement
routes and slot numbers. SQLite continues to hold enrollment and public
prekey data in this mode, and typing remains process-local. Use a single
HTTP relay instance for now. Existing SQLite mailboxes require an explicit
migration before switching. The relay blocks backend changes on a bound
SQLite file to avoid silently losing replay state.

The HTTP contract test uses embedded PostgreSQL. Live server connections,
multi-instance authentication and typing, and production deployment are
still pending.
