package com.quietline.mobile

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.signal.libsignal.protocol.SignalProtocolAddress
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class QuietlineDeviceTest {
    @Test
    fun keystoreBackedEndpointRecoversAndReturnsReceipts() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.noBackupFilesDir, "quietline-test-" + UUID.randomUUID())
        check(directory.mkdir())
        val alicePath = File(directory, "alice")
        val bobPath = File(directory, "bob")
        val aliceAddress = SignalProtocolAddress(UUID.randomUUID().toString(), 1)
        val bobAddress = SignalProtocolAddress(UUID.randomUUID().toString(), 1)

        fun endpoint(file: File, local: SignalProtocolAddress, peer: SignalProtocolAddress): QuietlineEndpoint {
            val vault = QuietlineStateVault(file)
            return QuietlineEndpoint(object : QuietlineEndpoint.Vault {
                override fun read() = vault.read()
                override fun write(snapshot: ByteArray) = vault.write(snapshot)
            }, local, peer)
        }

        try {
            var alice = endpoint(alicePath, aliceAddress, bobAddress)
            var bob = endpoint(bobPath, bobAddress, aliceAddress)
            alice.establish(bob.publishableBundle())
            val sample = "Quietline device test 🌱"
            alice.queueText(sample)
            val outgoing = requireNotNull(alice.pending())
            val encryptedFile = alicePath.readBytes()
            assertFalse(String(encryptedFile, Charsets.ISO_8859_1).contains("Quietline device test"))

            alice = endpoint(alicePath, aliceAddress, bobAddress)
            bob = endpoint(bobPath, bobAddress, aliceAddress)
            assertEquals(outgoing, alice.pending())
            assertArrayEquals(encryptedFile, alicePath.readBytes())

            assertTrue(bob.applyChatEvent(1, outgoing))
            bob = endpoint(bobPath, bobAddress, aliceAddress)
            assertEquals(1L, bob.cursor())
            assertEquals(sample, bob.chat().single().text())
            assertFalse(bob.applyChatEvent(1, outgoing))
            val delivered = requireNotNull(bob.pending())
            assertTrue(alice.applyChatEvent(2, delivered))
            alice.accepted(outgoing.id())
            bob.accepted(delivered.id())
            assertEquals("delivered", alice.chat().single().status())

            bob.queueReadReceipt(outgoing.id())
            bob.queueReadReceipt(outgoing.id())
            val read = requireNotNull(bob.pending())
            assertTrue(alice.applyChatEvent(3, read))
            assertNotNull(bob.pending())
            bob.accepted(read.id())
            assertEquals(null, bob.pending())
            assertEquals("read", endpoint(alicePath, aliceAddress, bobAddress).chat().single().status())
        } finally {
            directory.deleteRecursively()
        }
    }
}
