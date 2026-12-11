package com.quietline.mobile

import android.content.Context
import java.io.File

/** Instantiate once per endpoint and use a single serialized executor. */
internal class AndroidEndpointVault(context: Context) : QuietlineEndpoint.Vault {
    private val vault = QuietlineStateVault(File(context.noBackupFilesDir, "quietline-endpoint-v1.bin"))

    override fun read(): ByteArray? = vault.read()

    override fun write(snapshot: ByteArray) = vault.write(snapshot)
}
