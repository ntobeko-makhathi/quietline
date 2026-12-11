# Quietline Signal interoperability checkpoint

The Java core is designed for use from Quietline's Kotlin Android layer. It
uses libsignal 0.109.1 for signed EC and Kyber prekey bundles, session
establishment, first-message and established-session envelopes, and
peer identity pinning on subsequent exchanges.

## Test on a JVM

Use JDK 21, Node.js 24, and the official Maven artifacts for
`org.signal:libsignal-client:0.109.1` (Signal Maven repository) and
`org.jetbrains.kotlin:kotlin-stdlib:2.2.20` (Maven Central).
The JARs are external dependencies. The smoke test uses native libsignal
on the host platform and two in-memory endpoints.

```sh
npm ci --prefix node
./test-jvm.sh /path/to/libsignal-client-0.109.1.jar /path/to/kotlin-stdlib-2.2.20.jar
```

The smoke test checks prekey encryption, one-time prekey removal, established
session receipt ciphertext, tamper rejection with a successful valid retry,
and rejection of a replacement identity. The payload bytes used for receipts
are fixtures. The native store is responsible for applying actual delivery
and read events.

## Persistent Android endpoint

`QuietlineEndpoint` stages each operation against a deserialized Signal store.
It commits the ratchet with the exact queued ciphertext or with the
authenticated inbound event and replay cursor. A failed commit discards the
working copy. It accepts one fixed peer, one pending send, and one pending
inbound event. Event handlers must be idempotent by UUID because a process
can restart after handling an event and before clearing its pending record.

`AndroidEndpointVault` connects the Java store to the existing Keystore and
atomic-file vault. Instantiate one endpoint writer and keep all operations
serialized. Use the matching Java and Android libsignal artifacts. Review their
AGPL licensing before distribution.

The second JVM test uses an in-memory vault to restore serialized state into
new endpoint objects. It covers stable ciphertext, rollback when a snapshot
write fails, message ID substitution, cursor recovery, and a ratcheted reply.
It does not exercise Android Keystore or kill a real app process.

## Shared event format

The encrypted payload begins with a 16-byte UUID in network byte order,
then a version byte set to 1, then a type byte. Type 1 is UTF-8 text
(1–4094 bytes). Types 2 and 3 are delivered and read receipts containing
one 16-byte target UUID. The outer UUID must match the decrypted UUID.
Use `receiveEvent` to validate the body before committing the replay cursor.

The interoperability test obtains a Java public prekey bundle, sends a
multilingual text event from Node via the relay, reopens the Java endpoint
in a fresh JVM, and returns a Signal-encrypted receipt to Node through the
same relay. It tests substitution of the outer event ID. This is a local
integration fixture. Android and iOS builds, verified React Native module
registration, and physical-device tests are still pending.

## React Native Android module

Copy the Java and Kotlin sources under `src/` into the Android app module,
and the SDK-independent TypeScript files `messaging.ts`, `native-bridge.ts`,
and `relay-transport.ts` under the client's source directory. Use a React
Native Android build with legacy Native Modules support and register
`QuietlineSignalPackage()` in the application's package list. Configure the
paired endpoint once per module lifetime with the two provisioned UUIDs,
its local relay slot, and the read receipt preference. Exchange public
bundles using a trusted setup channel and check the intended peer's identity.
No signup or public bundle directory is included. The native vault supports
one endpoint per app installation in this development slice.

Pass `NativeModules.QuietlineSignal` into `connectQuietline` together with a
native HTTPS request implementation that rejects redirects and a device token
provider. Use `sync()` when the app is active or regains connectivity, and
repeat while it returns `more`. The native `messages()` method returns the
local chat view after sync. The adapter queues a delivery receipt atomically
with the received text and cursor. Read receipts respect the configured
preference. This development store holds up to 128 chat messages and 64
outgoing envelopes.

The Kotlin React Native registration and Android Keystore path have not been
compiled or exercised in an Android application in this environment. JVM
tests exercise the Java endpoint and typed chat transactions. Swift and the
physical two-device test remain pending.
