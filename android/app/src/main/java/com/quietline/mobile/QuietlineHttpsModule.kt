package com.quietline.mobile

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.util.UUID
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import javax.net.ssl.HttpsURLConnection

class QuietlineHttpsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    private val vault = QuietlineStateVault(
        File(context.noBackupFilesDir, "quietline-profile-v1.bin"),
        "quietline.profile.v1",
        "Quietline Android relay profile v1",
    )

    private class Profile(
        val origin: QuietlineRelayOrigin,
        val token: String,
        val local: String,
        val peer: String,
        val slot: Int,
        val readReceipts: Boolean,
        val chatOpened: Boolean,
    ) {
        fun publicFields() = Arguments.createMap().apply {
            putString("origin", origin.value())
            putString("local", local)
            putString("peer", peer)
            putInt("slot", slot)
            putBoolean("readReceipts", readReceipts)
            putBoolean("chatOpened", chatOpened)
        }

        fun encode() = JSONObject().put("origin", origin.value()).put("token", token)
            .put("local", local).put("peer", peer).put("slot", slot)
            .put("readReceipts", readReceipts).put("chatOpened", chatOpened)
            .toString().toByteArray(Charsets.UTF_8)
    }

    private fun load(): Profile? {
        val bytes = vault.read() ?: return null
        val json = JSONObject(String(bytes, Charsets.UTF_8))
        return Profile(QuietlineRelayOrigin(json.getString("origin")), json.getString("token"),
            json.getString("local"), json.getString("peer"), json.getInt("slot"),
            json.getBoolean("readReceipts"), json.getBoolean("chatOpened"))
    }

    private fun run(promise: Promise, message: String, action: () -> Any?) {
        try {
            worker.execute {
                try {
                    promise.resolve(action())
                } catch (_: Exception) {
                    promise.reject("E_HTTPS", message)
                }
            }
        } catch (_: RejectedExecutionException) {
            promise.reject("E_HTTPS", "Quietline transport is closed")
        }
    }

    @ReactMethod
    fun saveProfile(origin: String, token: String, local: String, peer: String, slot: Int,
                    readReceipts: Boolean, promise: Promise) =
        run(promise, "Quietline could not save the paired relay settings.") {
            require(Regex("^[a-fA-F0-9]{64}$").matches(token))
            val localId = UUID.fromString(local).toString()
            val peerId = UUID.fromString(peer).toString()
            require(localId != peerId && (slot == 1 || slot == 2))
            val relay = QuietlineRelayOrigin(origin)
            val old = load()
            require(old == null || (old.origin.value() == relay.value() &&
                old.local == localId && old.peer == peerId && old.slot == slot))
            val profile = Profile(relay, token, localId, peerId, slot, readReceipts, old?.chatOpened ?: false)
            vault.write(profile.encode())
            profile.publicFields()
        }

    @ReactMethod
    fun restoreProfile(promise: Promise) =
        run(promise, "Quietline could not restore the paired relay settings.") { load()?.publicFields() }

    @ReactMethod
    fun markChatOpened(promise: Promise) =
        run(promise, "Quietline could not save the chat preference.") {
            val profile = checkNotNull(load())
            if (!profile.chatOpened) vault.write(Profile(profile.origin, profile.token, profile.local, profile.peer,
                profile.slot, profile.readReceipts, true).encode())
            null
        }

    override fun getName() = "QuietlineHttps"

    override fun invalidate() {
        worker.shutdownNow()
        super.invalidate()
    }

    private fun enrollmentBody(email: String, previous: Profile?): JSONObject =
        JSONObject().put("email", email).apply {
            if (previous != null) put("expected", JSONObject()
                .put("local", previous.local).put("peer", previous.peer).put("slot", previous.slot))
        }

    private fun requestCode(origin: QuietlineRelayOrigin, email: String, previous: Profile?) {
        val body = enrollmentBody(email, previous).toString()
        val response = exchange(URI.create(origin.value() + "/enroll/request"), body, null)
        check(response.first == 202)
    }

    private fun verifyCode(origin: QuietlineRelayOrigin, email: String, code: String,
                           readReceipts: Boolean, previous: Profile?): Profile {
        val body = enrollmentBody(email, previous).put("code", code).toString()
        val response = exchange(URI.create(origin.value() + "/enroll/verify"), body, null)
        check(response.first == 200)
        val json = JSONObject(response.second)
        val token = json.getString("token")
        val local = UUID.fromString(json.getString("local")).toString()
        val peer = UUID.fromString(json.getString("peer")).toString()
        val slot = json.getInt("slot")
        require(Regex("^[a-f0-9]{64}$").matches(token) && local != peer && (slot == 1 || slot == 2))
        require(previous == null || (previous.local == local && previous.peer == peer && previous.slot == slot))
        val profile = Profile(origin, token, local, peer, slot, readReceipts, previous?.chatOpened ?: false)
        vault.write(profile.encode())
        return profile
    }

    @ReactMethod
    fun requestEnrollment(origin: String, email: String, promise: Promise) =
        run(promise, "Quietline could not request an enrollment code.") {
            check(load() == null)
            requestCode(QuietlineRelayOrigin(origin), email, null)
            null
        }

    @ReactMethod
    fun verifyEnrollment(origin: String, email: String, code: String, readReceipts: Boolean, promise: Promise) =
        run(promise, "The enrollment code was invalid, expired, or could not be checked.") {
            check(load() == null)
            verifyCode(QuietlineRelayOrigin(origin), email, code, readReceipts, null).publicFields()
        }

    @ReactMethod
    fun requestRenewal(email: String, promise: Promise) =
        run(promise, "Quietline could not request a code from the paired relay.") {
            val previous = checkNotNull(load())
            requestCode(previous.origin, email, previous)
            null
        }

    @ReactMethod
    fun verifyRenewal(email: String, code: String, promise: Promise) =
        run(promise, "The renewal code was invalid, expired, or could not be checked.") {
            val previous = checkNotNull(load())
            verifyCode(previous.origin, email, code, previous.readReceipts, previous)
            null
        }

    @ReactMethod
    fun request(destination: String, body: String?, promise: Promise) =
        run(promise, "Quietline could not reach its configured HTTPS relay") {
            val profile = checkNotNull(load())
            val response = exchange(profile.origin.requireAllowed(destination), body, profile.token)
            Arguments.createMap().apply {
                putInt("status", response.first)
                putString("body", response.second)
            }
        }

    private fun exchange(target: URI, body: String?, token: String?): Pair<Int, String> {
        val connection = target.toURL().openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8000
            connection.readTimeout = 8000
            connection.useCaches = false
            connection.requestMethod = if (body == null) "GET" else "POST"
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token)
            connection.setRequestProperty("Accept", "application/json")
            if (body != null) {
                val bytes = body.toByteArray(Charsets.UTF_8)
                require(bytes.size <= 24000)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            val payload = if (status in 200..299) connection.inputStream.use { input ->
                val output = ByteArrayOutputStream()
                val chunk = ByteArray(8192)
                val expires = android.os.SystemClock.elapsedRealtime() + 8000
                while (true) {
                    check(android.os.SystemClock.elapsedRealtime() <= expires)
                    val count = input.read(chunk)
                    if (count == -1) break
                    check(output.size() + count <= 1_048_576)
                    output.write(chunk, 0, count)
                }
                output.toString("UTF-8")
            } else ""
            return status to payload
        } finally {
            connection.disconnect()
        }
    }
}
