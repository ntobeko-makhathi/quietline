# Quietline Signal integration checkpoint

This checkpoint exercises the transport contract for one direct conversation between two pre-provisioned development devices. It uses Node.js 24 with SQLite for local testing. It has no hosted dependencies, analytics, or ad SDKs.

## Run locally

Run `npm ci` and `npm test` with Node.js 24. The dependency is pinned to `@signalapp/libsignal-client@0.109.1` (AGPL-3.0-only per package metadata). The Node binding needs a supported native environment. To start the relay manually, set `QUIETLINE_DEVICE_A` and `QUIETLINE_DEVICE_B` to independently generated 32-byte hex tokens (for example, use `openssl rand -hex 32` twice), then run `node start.mjs`. Keep the tokens private. The server binds to localhost. Use a fresh database for a different device pair.

## Transport contract

- `POST /envelopes` accepts a client message UUID, a Signal message type, and base64 ciphertext. It returns a decimal sequence string after persistence. Reusing an ID with the same envelope returns the same sequence.
- `GET /inbox?after=0` returns up to 32 recipient envelopes in order. Call again if `hasMore` is true. On the client, persist the cursor with each successfully processed envelope. Keep sequences as strings at the API boundary.
- Both endpoints require a development device bearer token. The relay derives the sender and recipient from the credential. The relay checks the wire format but cannot determine whether a base64 payload was encrypted.
- SQLite stores sequence, sender, recipient, client message ID, protocol type, and ciphertext. This local lab retains envelopes until the database is removed.

`mobile.ts` is a TypeScript orchestration contract for the React Native client. It queues sends and receipts through a native store and serializes sync calls. The native store and HTTP transport implementation are still needed. The baseline relay test uses opaque random bytes. The Signal integration test runs two ephemeral Node endpoints around the same relay. It checks signed prekey session establishment, real ciphertext persistence across a relay restart, tamper rejection, encrypted delivery and read receipts, and rejection of a changed peer identity. Endpoint keys and ratchet state live in memory for this fixture. Restarting the relay is covered. Restarting either endpoint is outside this fixture.

## Next integration milestone

Wire up Swift and Kotlin libsignal bridges, public prekey registration and claims, peer identity verification, and native encrypted persistence. Then send a real encrypted message while a physical phone is offline, restart both apps, and confirm ordered replay, decryption, and encrypted receipts. The production relay still needs PostgreSQL, account and device endpoint authorization, TLS, retention controls, realtime delivery hints, and abuse controls.

## Persistent endpoint checkpoint

`endpoint-store.mjs` implements the TypeScript mobile contract in Node. It
keeps the identity, prekeys, ratchet state, queued ciphertext, receipts,
and replay cursor together in one authenticated encrypted SQLite snapshot.
It commits changes before exposing any new outbound envelope. A failed
operation discards its working copy, and a stale writer is rejected.

The storage key is supplied by the test harness. The checkpoint has no
Keychain or Keystore integration. Keep the storage key outside the endpoint
database. This single-snapshot store is meant for bounded development tests.
A mobile implementation needs platform-protected wrapping keys and a
transactional message store suitable for long histories.

The persistence test closes and reopens both endpoint databases, simulates
a lost acknowledgement after a successful relay write, and confirms that
resending the exact ciphertext results in one received message. It also
checks cursor recovery and encrypted delivery and read receipts. The test
runs in Node on one machine. The React Native native bindings and physical
device test remain separate milestones.
