package com.quietline.mobile

import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import org.signal.libsignal.protocol.IdentityKey
import org.signal.libsignal.protocol.SignalProtocolAddress
import org.signal.libsignal.protocol.ecc.ECPublicKey
import org.signal.libsignal.protocol.kem.KEMPublicKey
import org.signal.libsignal.protocol.state.PreKeyBundle
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

class QuietlineSignalModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    private var endpoint: QuietlineEndpoint? = null
    private var configuredPair: Triple<String, String, Int>? = null
    private var peerSlot: Int? = null
    private var readReceipts = false

    override fun getName() = "QuietlineSignal"

    override fun invalidate() {
        worker.shutdown()
        super.invalidate()
    }

    private fun run(promise: Promise, action: () -> Any?) {
        try {
            worker.execute {
                try {
                    promise.resolve(action())
                } catch (_: Exception) {
                    promise.reject("E_QUIETLINE", "Quietline could not complete the operation")
                }
            }
        } catch (_: RejectedExecutionException) {
            promise.reject("E_QUIETLINE", "Quietline module is closed")
        }
    }

    private fun active() = checkNotNull(endpoint)

    private fun verified(): QuietlineEndpoint = active().also {
        check(it.peerVerified()) { "Compare and confirm the peer safety number first" }
    }
    private fun ReadableMap.string(key: String): String = requireNotNull(getString(key))
    private fun ReadableMap.bytes(key: String) = Base64.decode(string(key), Base64.NO_WRAP)
    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)

    @ReactMethod
    fun configure(localId: String, peerId: String, localSlot: Int, readEnabled: Boolean, promise: Promise) =
        run(promise) {
            require(localSlot == 1 || localSlot == 2)
            val local = SignalProtocolAddress(UUID.fromString(localId).toString(), 1)
            val peer = SignalProtocolAddress(UUID.fromString(peerId).toString(), 1)
            require(local != peer)
            val pair = Triple(local.name, peer.name, localSlot)
            require(configuredPair == null || configuredPair == pair)
            val configured = QuietlineEndpoint(AndroidEndpointVault(reactApplicationContext), local, peer)
            configured.cursor() // Verify that any saved state belongs to this pair.
            endpoint = configured
            configuredPair = pair
            peerSlot = 3 - localSlot
            readReceipts = readEnabled
            null
        }

    @ReactMethod
    fun createPublicBundle(promise: Promise) = run(promise) {
        val bundle = active().publishableBundle()
        Arguments.createMap().apply {
            putInt("registrationId", bundle.registrationId)
            putInt("deviceId", bundle.deviceId)
            putInt("preKeyId", bundle.preKeyId)
            putString("preKey", b64(bundle.preKey.serialize()))
            putInt("signedPreKeyId", bundle.signedPreKeyId)
            putString("signedPreKey", b64(bundle.signedPreKey.serialize()))
            putString("signature", b64(bundle.signedPreKeySignature))
            putString("identity", b64(bundle.identityKey.serialize()))
            putInt("kyberId", bundle.kyberPreKeyId)
            putString("kyberKey", b64(bundle.kyberPreKey.serialize()))
            putString("kyberSignature", b64(bundle.kyberPreKeySignature))
        }
    }

    @ReactMethod
    fun peerVerified(promise: Promise) = run(promise) { active().peerVerified() }

    @ReactMethod
    fun safetyNumber(identity: String, promise: Promise) = run(promise) {
        require(identity.length <= 128)
        active().safetyNumber(IdentityKey(Base64.decode(identity, Base64.NO_WRAP)))
    }

    @ReactMethod
    fun confirmPeer(bundle: ReadableMap, number: String, promise: Promise) = run(promise) {
        active().confirmPeer(PreKeyBundle(
            bundle.getInt("registrationId"), bundle.getInt("deviceId"),
            bundle.getInt("preKeyId"), ECPublicKey(bundle.bytes("preKey")),
            bundle.getInt("signedPreKeyId"), ECPublicKey(bundle.bytes("signedPreKey")),
            bundle.bytes("signature"), IdentityKey(bundle.bytes("identity")),
            bundle.getInt("kyberId"), KEMPublicKey(bundle.bytes("kyberKey")), bundle.bytes("kyberSignature"),
        ), number, peerSlot == 2)
        null
    }

    @ReactMethod
    fun encryptAndQueueText(text: String, promise: Promise) = run(promise) {
        verified().queueText(text)
        null
    }

    @ReactMethod
    fun nextOutbound(promise: Promise) = run(promise) {
        verified().pending()?.let { pending ->
            Arguments.createMap().apply {
                putString("clientId", pending.id().toString())
                putString("protocol", pending.envelope().protocol())
                putString("ciphertext", pending.envelope().ciphertext())
            }
        }
    }

    @ReactMethod
    fun markAccepted(id: String, seq: String, promise: Promise) = run(promise) {
        require(seq.toLong() > 0)
        verified().accepted(UUID.fromString(id))
        null
    }

    @ReactMethod
    fun inboxCursor(promise: Promise) = run(promise) { verified().cursor().toString() }

    @ReactMethod
    fun applyInbound(envelope: ReadableMap, promise: Promise) = run(promise) {
        require(envelope.getInt("sender") == peerSlot)
        verified().applyChatEvent(envelope.string("seq").toLong(), QuietlineEndpoint.Pending(
            UUID.fromString(envelope.string("clientId")),
            QuietlineSignal.Ciphertext(envelope.string("protocol"), envelope.string("ciphertext")),
        ))
        null
    }

    @ReactMethod
    fun queueReadReceipt(id: String, promise: Promise) = run(promise) {
        if (readReceipts) verified().queueReadReceipt(UUID.fromString(id))
        null
    }

    @ReactMethod
    fun messages(promise: Promise) = run(promise) {
        Arguments.createArray().apply {
            for (message in active().chat()) pushMap(Arguments.createMap().apply {
                putString("id", message.id().toString())
                putBoolean("outgoing", message.outgoing())
                putString("text", message.text())
                putString("status", message.status())
            })
        }
    }
}
