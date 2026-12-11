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

## Android integration boundary

Use the matching Android and Java libsignal artifacts in the app build.
Review their AGPL licensing before distribution. A single serialized native
executor must drive the Signal store and the Keystore-backed vault. Snapshot
or stage the Signal store before calling the core and commit the updated
ratchet state with the outbox entry or inbound cursor as one transaction.
Persist and allocate fresh prekey IDs. Publish a bundle only after its private
records commit. Bind the application message ID and receipt contents inside
the encrypted payload, validate them before committing inbound state, and
verify the peer's identity through a trusted channel on first contact.

The included Kotlin vault is from checkpoint 04. The persisted
SignalProtocolStore adapter, React Native module registration, Swift Signal
core, and physical handset tests remain pending. AppDeploy remains the
separate browser prototype.
