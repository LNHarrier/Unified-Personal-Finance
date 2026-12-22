package com.finova.smscapture

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object SmsCandidateStore {
  private const val TAG = "FinovaSmsCapture"
  private const val PREFS = "finova_sms_capture"
  private const val CANDIDATES = "encrypted_candidates"
  private const val SYNC_CONFIG = "encrypted_sync_config"
  private const val ENABLED = "capture_enabled"
  private const val KEY_ALIAS = "finova_sms_candidates_v1"
  private const val MAX_CANDIDATES = 200
  private const val RETENTION_MS = 30L * 24L * 60L * 60L * 1000L

  fun isEnabled(context: Context): Boolean = preferences(context).getBoolean(ENABLED, false)

  fun setEnabled(context: Context, enabled: Boolean) {
    check(preferences(context).edit().putBoolean(ENABLED, enabled).commit()) {
      "Could not save SMS capture preference."
    }
  }

  @Synchronized
  fun candidates(context: Context): List<SmsCandidate> {
    val stored = preferences(context).getString(CANDIDATES, null) ?: return emptyList()
    val json = decrypt(stored)
    val array = JSONArray(json)
    val result = mutableListOf<SmsCandidate>()
    for (index in 0 until array.length()) {
      val item = array.getJSONObject(index)
      val candidate = fromJson(item)
      if (System.currentTimeMillis() - candidate.detectedAt < RETENTION_MS) result.add(candidate)
    }
    if (result.size != array.length()) save(context, result)
    return result
  }

  @Synchronized
  fun add(context: Context, incoming: List<SmsCandidate>): List<SmsCandidate> {
    val all = candidates(context).associateBy { it.id }.toMutableMap()
    val ownerId = syncConfig(context)?.userId
    incoming.forEach { candidate ->
      if (!all.containsKey(candidate.id)) {
        all[candidate.id] = candidate.copy(ownerId = ownerId)
      }
    }
    val recent = all.values
      .sortedByDescending { it.detectedAt }
      .take(MAX_CANDIDATES)
    save(context, recent)
    return recent
  }

  @Synchronized
  fun remove(context: Context, id: String) {
    save(context, candidates(context).filterNot { it.id == id })
  }

  @Synchronized
  fun clear(context: Context) {
    check(preferences(context).edit().remove(CANDIDATES).commit()) {
      "Could not clear SMS candidates."
    }
  }

  @Synchronized
  fun setSyncConfig(context: Context, config: SmsSyncConfig?) {
    val editor = preferences(context).edit()
    if (config == null) {
      editor.remove(SYNC_CONFIG)
    } else {
      val categories = JSONObject()
      config.categoryIds.forEach { (name, id) -> categories.put(name, id) }
      val json = JSONObject().apply {
        put("apiUrl", config.apiUrl)
        put("token", config.token)
        put("userId", config.userId)
        put("accountId", config.accountId)
        put("categoryIds", categories)
      }
      editor.putString(SYNC_CONFIG, encrypt(json.toString()))
    }
    check(editor.commit()) { "Could not save encrypted SMS synchronization settings." }
  }

  @Synchronized
  fun syncConfig(context: Context): SmsSyncConfig? {
    val stored = preferences(context).getString(SYNC_CONFIG, null) ?: return null
    val json = JSONObject(decrypt(stored))
    val categoriesJson = json.getJSONObject("categoryIds")
    val categories = mutableMapOf<String, String>()
    categoriesJson.keys().forEach { key -> categories[key] = categoriesJson.getString(key) }
    return SmsSyncConfig(
      apiUrl = json.getString("apiUrl"),
      token = json.getString("token"),
      userId = json.getString("userId"),
      accountId = json.getString("accountId"),
      categoryIds = categories
    )
  }

  @Synchronized
  fun setSyncError(context: Context, id: String, error: String) {
    save(context, candidates(context).map {
      if (it.id == id) it.copy(syncError = error.take(240)) else it
    })
  }

  @Synchronized
  fun clearSyncErrors(context: Context, ownerId: String) {
    save(context, candidates(context).map {
      if (it.ownerId == ownerId) it.copy(syncError = null) else it
    })
  }

  private fun save(context: Context, candidates: List<SmsCandidate>) {
    val array = JSONArray()
    candidates.forEach { candidate ->
      array.put(JSONObject().apply {
        put("id", candidate.id)
        put("amountMinor", candidate.amountMinor)
        put("currency", candidate.currency)
        put("transactionType", candidate.transactionType)
        put("transactionAt", candidate.transactionAt)
        put("sender", candidate.sender)
        put("merchant", candidate.merchant)
        put("accountHint", candidate.accountHint)
        put("suggestedCategory", candidate.suggestedCategory)
        put("detectedAt", candidate.detectedAt)
        put("ownerId", candidate.ownerId)
        put("syncError", candidate.syncError)
      })
    }
    val encrypted = encrypt(array.toString())
    check(preferences(context).edit().putString(CANDIDATES, encrypted).commit()) {
      "Could not save encrypted SMS candidates."
    }
  }

  private fun fromJson(item: JSONObject) = SmsCandidate(
    id = item.getString("id"),
    amountMinor = item.getLong("amountMinor"),
    currency = item.getString("currency"),
    transactionType = item.getString("transactionType"),
    transactionAt = item.getString("transactionAt"),
    sender = item.getString("sender"),
    merchant = item.getString("merchant"),
    accountHint = item.optString("accountHint").takeIf { it.isNotBlank() && it != "null" },
    suggestedCategory = item.getString("suggestedCategory"),
    detectedAt = item.getLong("detectedAt"),
    ownerId = item.optString("ownerId").takeIf { it.isNotBlank() && it != "null" },
    syncError = item.optString("syncError").takeIf { it.isNotBlank() && it != "null" }
  )

  private fun preferences(context: Context): SharedPreferences =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun encrypt(value: String): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    val combined = cipher.iv + encrypted
    return Base64.encodeToString(combined, Base64.NO_WRAP)
  }

  private fun decrypt(value: String): String {
    val combined = Base64.decode(value, Base64.NO_WRAP)
    require(combined.size > 12) { "Encrypted SMS candidate data is malformed." }
    val iv = combined.copyOfRange(0, 12)
    val encrypted = combined.copyOfRange(12, combined.size)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
    return String(cipher.doFinal(encrypted), Charsets.UTF_8)
  }

  private fun secretKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .build()
    )
    return try {
      generator.generateKey()
    } catch (error: Exception) {
      Log.e(TAG, "Unable to initialize encrypted SMS candidate storage.", error)
      throw IllegalStateException("Encrypted SMS candidate storage is unavailable.", error)
    }
  }
}
