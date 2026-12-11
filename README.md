# Quietline Android Signal core

The Java core is designed for use from Quietline's Kotlin Android layer. It
uses libsignal 0.109.1 for signed EC and Kyber prekey bundles, session
establishment, first-message and established-session envelopes, and
peer identity pinning on subsequent exchanges.

## Test on a JVM

Use JDK 21 and the official Maven artifacts for
`org.signal:libsignal-client:0.109.1` (Signal Maven repository) and
`org.jetbrains.kotlin:kotlin-stdlib:2.2.20` (Maven Central).
The JARs are external dependencies. The smoke test uses native libsignal
on the host platform and two in-memory endpoints.

```sh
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

The development event frame is a 16-byte UUID followed by application bytes.
The Node fixture uses JSON inside Signal ciphertext. The relay can carry
either encrypted format, but endpoints need a common application event
codec to interoperate. React Native module registration, Swift Signal
integration, signed-in device provisioning, and physical handset tests
remain pending. AppDeploy is the separate browser prototype.
