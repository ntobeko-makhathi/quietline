package com.quietline.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Called from the native Signal store, on its single serialized executor.
 * Keep the file in Context.noBackupFilesDir. No key enters React Native JS.
 */
internal class QuietlineStateVault(
    private val file: File,
    private val alias: String = "quietline.state.v1",
    domain: String = "Quietline Android state v1",
) {
    private val snapshot = AtomicFile(file)
    private val aad = domain.toByteArray(Charsets.UTF_8)

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(alias, null)
        if (existing != null) return existing as SecretKey
        check(create) { "Quietline storage key is unavailable" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
            generateKey()
        }
    }

    fun read(): ByteArray? {
        val bytes = try {
            snapshot.readFully()
        } catch (error: java.io.FileNotFoundException) {
            if (file.exists() || File(file.path + ".bak").exists() || File(file.path + ".new").exists()) throw error
            return null
        }
        check(bytes.size >= 28) { "Quietline state is truncated" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD(aad)
        return cipher.doFinal(bytes, 12, bytes.size - 12)
    }

    fun write(state: ByteArray) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val hasState = file.exists() || File(file.path + ".bak").exists() || File(file.path + ".new").exists()
        cipher.init(Cipher.ENCRYPT_MODE, key(create = !hasState))
        check(cipher.iv.size == 12) { "Unexpected GCM nonce size" }
        cipher.updateAAD(aad)
        val encrypted = cipher.iv + cipher.doFinal(state)
        val output = snapshot.startWrite()
        try {
            output.write(encrypted)
            snapshot.finishWrite(output)
        } catch (error: Exception) {
            snapshot.failWrite(output)
            throw error
        }
    }
}
