# Quietline mobile integration checkpoint

This source drop adds two native device-storage components and the React Native integration boundary for the direct-message flow. It is intended to be integrated into a native React Native app target.

- Android uses a device-kept AES-GCM key in Android Keystore and an AtomicFile snapshot. The caller must use an app-private path under `Context.noBackupFilesDir`.
- iOS uses a device-only Keychain key, AES-GCM, and atomic writes with complete file protection. The caller must create an app-private directory excluded from backup.
- Both vaults are intended for a single serialized native writer and bounded development snapshots. Wire the native Signal store to commit the updated session, prekeys, outbox and replay cursor together. Never return state snapshots or wrapping keys from the native module to JavaScript.
- `native-bridge.ts` requires all six real native store methods before enabling messaging. `relay-transport.ts` requires HTTPS, validates acknowledgements, and rejects unordered replay pages. Its injected native HTTP client must honor aborts and reject redirects before resending authorization. Verify that in the mobile target.
- The local relay from checkpoint 03 listens on loopback HTTP. Mobile testing needs a separately configured HTTPS endpoint. The AppDeploy shared-key prototype uses a different contract.

## Verification

Run `npm test` on Node.js 24. The tests exercise transport request shape, receipt validation, replay cursor validation above JavaScript's safe integer limit, and failure when the native module is missing.

The Swift and Kotlin vault sources were not compiled here. Android SDK and Xcode were unavailable. The vaults are groundwork for native persistence. The libsignal Swift/Kotlin stores and module registration still need implementation. Production readiness requires physical-device tests covering locked devices, key loss, app restart, partial writes, and offline delivery.
