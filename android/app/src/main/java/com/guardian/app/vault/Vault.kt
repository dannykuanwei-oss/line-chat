package com.guardian.app.vault

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/** 保險箱裡的一筆資料。 */
data class VaultEntry(
    val title: String,
    val username: String,
    val password: String,
    val note: String = ""
)

/**
 * 🔐 密碼保險箱 —— 用「主密碼」把你的帳號密碼加密鎖在本機。
 *
 * 加密方式(全部離線,不上傳):
 *  - 以主密碼 + 隨機 salt 透過 PBKDF2WithHmacSHA256(15 萬次)導出 256-bit 金鑰
 *  - 用 AES-256-GCM(含隨機 IV 與驗證標籤)加密整包資料
 *  - 檔案只存 salt / iv / 密文,主密碼本身永不存檔
 *
 * 忘記主密碼 = 無法解開(這正是安全的重點),所以 UI 要提醒使用者。
 */
object Vault {

    private const val FILE = "vault.dat"
    private const val ITER = 150_000
    private const val KEY_BITS = 256
    private const val SALT_LEN = 16
    private const val IV_LEN = 12
    private const val TAG_BITS = 128
    private const val MAGIC = "VSVAULT1"

    private fun file(ctx: Context) = File(ctx.filesDir, FILE)

    /** 是否已經建立過保險箱(設過主密碼)。 */
    fun isInitialized(ctx: Context): Boolean = file(ctx).exists()

    private fun deriveKey(master: CharArray, salt: ByteArray): ByteArray {
        val spec = PBEKeySpec(master, salt, ITER, KEY_BITS)
        val skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        return skf.generateSecret(spec).encoded
    }

    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)
    private fun unb64(s: String) = Base64.decode(s, Base64.NO_WRAP)

    private fun encrypt(master: String, entries: List<VaultEntry>): ByteArray {
        val rnd = SecureRandom()
        val salt = ByteArray(SALT_LEN).also { rnd.nextBytes(it) }
        val iv = ByteArray(IV_LEN).also { rnd.nextBytes(it) }
        val key = deriveKey(master.toCharArray(), salt)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, iv))

        val arr = JSONArray()
        for (e in entries) {
            arr.put(JSONObject().apply {
                put("t", e.title); put("u", e.username); put("p", e.password); put("n", e.note)
            })
        }
        // 明文開頭放 MAGIC,解密後用來驗證主密碼是否正確
        val plain = (MAGIC + arr.toString()).toByteArray(Charsets.UTF_8)
        val ct = cipher.doFinal(plain)

        val out = JSONObject().apply {
            put("v", 1); put("iter", ITER)
            put("salt", b64(salt)); put("iv", b64(iv)); put("ct", b64(ct))
        }
        return out.toString().toByteArray(Charsets.UTF_8)
    }

    /** 建立新的空保險箱並設定主密碼。 */
    fun create(ctx: Context, master: String) {
        file(ctx).writeBytes(encrypt(master, emptyList()))
    }

    /** 用主密碼嘗試解開;密碼錯或檔案壞回傳 null。 */
    fun unlock(ctx: Context, master: String): List<VaultEntry>? {
        return try {
            val obj = JSONObject(String(file(ctx).readBytes(), Charsets.UTF_8))
            val salt = unb64(obj.getString("salt"))
            val iv = unb64(obj.getString("iv"))
            val ct = unb64(obj.getString("ct"))
            val key = deriveKey(master.toCharArray(), salt)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, iv))
            val plain = String(cipher.doFinal(ct), Charsets.UTF_8)
            if (!plain.startsWith(MAGIC)) return null
            val json = plain.substring(MAGIC.length)
            val arr = JSONArray(json)
            val list = ArrayList<VaultEntry>(arr.length())
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                list.add(VaultEntry(o.optString("t"), o.optString("u"), o.optString("p"), o.optString("n")))
            }
            list
        } catch (e: Exception) {
            // GCM 驗證失敗(密碼錯)或檔案損毀
            null
        }
    }

    /** 以主密碼重新加密並存回(新增/修改/刪除後呼叫)。 */
    fun save(ctx: Context, master: String, entries: List<VaultEntry>): Boolean {
        return try { file(ctx).writeBytes(encrypt(master, entries)); true }
        catch (e: Exception) { false }
    }

    /** 整個刪除保險箱(忘記主密碼時重來)。 */
    fun destroy(ctx: Context): Boolean = try { file(ctx).delete() } catch (e: Exception) { false }
}
