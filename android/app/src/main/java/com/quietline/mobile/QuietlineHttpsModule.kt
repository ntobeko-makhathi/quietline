package com.quietline.mobile

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.ByteArrayOutputStream
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import javax.net.ssl.HttpsURLConnection

class QuietlineHttpsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    override fun getName() = "QuietlineHttps"

    override fun invalidate() {
        worker.shutdownNow()
        super.invalidate()
    }

    @ReactMethod
    fun request(destination: String, authorization: String, body: String?, promise: Promise) {
        try {
            worker.execute {
                try {
                    val target = URI(destination)
                    require(target.scheme == "https" && target.host != null && target.userInfo == null)
                    require(Regex("^Bearer [a-fA-F0-9]{64}$").matches(authorization))
                    val connection = target.toURL().openConnection() as HttpsURLConnection
                    try {
                        connection.instanceFollowRedirects = false
                        connection.connectTimeout = 8000
                        connection.readTimeout = 8000
                        connection.useCaches = false
                        connection.requestMethod = if (body == null) "GET" else "POST"
                        connection.setRequestProperty("Authorization", authorization)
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
                        promise.resolve(Arguments.createMap().apply {
                            putInt("status", status)
                            putString("body", payload)
                        })
                    } finally {
                        connection.disconnect()
                    }
                } catch (_: Exception) {
                    promise.reject("E_HTTPS", "Quietline could not reach its HTTPS relay")
                }
            }
        } catch (_: RejectedExecutionException) {
            promise.reject("E_HTTPS", "Quietline transport is closed")
        }
    }
}
