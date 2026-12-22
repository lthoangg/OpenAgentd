package app.openagentd.shell

import android.security.keystore.KeyPermanentlyInvalidatedException
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException
import java.security.KeyStoreException
import javax.crypto.AEADBadTagException

/**
 * The read-failure classification of `KeystoreSecretStore`: a temporary
 * Keystore error must keep the saved entry, and only data that is unreadable
 * for good may be dropped (the same rule `CloudKeyStore` applies to the
 * account keys).
 */
class KeystoreSecretStoreTest {
    @Test
    fun dataSealedUnderAnotherKeyIsForgotten() {
        // A backup restored after this phone made a new key: the ciphertext
        // can never be read again.
        assertEquals(ReadFailure.Forget, classifyReadFailure(AEADBadTagException("tag mismatch")))
    }

    @Test
    fun aPermanentlyInvalidatedKeyIsForgotten() {
        assertEquals(ReadFailure.Forget, classifyReadFailure(KeyPermanentlyInvalidatedException()))
    }

    @Test
    fun malformedStoredDataIsForgotten() {
        // What `Base64.decode` and the GCM parameter checks throw on bytes
        // that are not a stored credential at all.
        assertEquals(ReadFailure.Forget, classifyReadFailure(IllegalArgumentException("bad base64")))
    }

    @Test
    fun aTemporaryKeystoreFailureKeepsTheEntry() {
        // A Keystore that is busy or unavailable for the moment: the entry
        // stays and the read reports an error instead of "no key".
        assertEquals(ReadFailure.Keep, classifyReadFailure(KeyStoreException("provider unavailable")))
        assertEquals(ReadFailure.Keep, classifyReadFailure(IOException("keystore busy")))
        assertEquals(ReadFailure.Keep, classifyReadFailure(Exception("something else")))
    }
}
