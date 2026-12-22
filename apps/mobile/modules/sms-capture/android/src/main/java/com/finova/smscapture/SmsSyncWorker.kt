package com.finova.smscapture

import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.TimeUnit

internal data class SmsSyncConfig(
  val apiUrl: String,
  val token: String,
  val userId: String,
  val accountId: String,
  val categoryIds: Map<String, String>
)

internal class SmsSyncWorker(context: Context, parameters: WorkerParameters) :
  CoroutineWorker(context, parameters) {

  override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
    try {
      synchronize()
    } catch (error: IOException) {
      Log.w(TAG, "Network unavailable while synchronizing SMS transactions.", error)
      Result.retry()
    } catch (error: Exception) {
      Log.e(TAG, "SMS transaction synchronization failed.", error)
      SmsCandidateStore.candidates(applicationContext)
        .filter { it.ownerId != null }
        .forEach { SmsCandidateStore.setSyncError(applicationContext, it.id, "Could not sync this transaction. Review it and try again.") }
      Result.failure()
    }
  }

  private fun synchronize(): Result {
    val context = applicationContext
    val config = SmsCandidateStore.syncConfig(context) ?: return Result.success()
    validateApiUrl(config.apiUrl)

    val candidates = SmsCandidateStore.candidates(context)
    if (candidates.isEmpty()) return Result.success()

    val ownedCandidates = candidates.filter { it.ownerId == config.userId }
    candidates.filter { it.ownerId == null || it.ownerId != config.userId }.forEach {
      SmsCandidateStore.setSyncError(
        context,
        it.id,
        "Not synced: this message was detected under a different signed-in account. Review it before adding."
      )
    }
    if (ownedCandidates.isEmpty()) return Result.success()

    val identityResponse = request(config, "/api/v1/users/me")
    if (identityResponse.statusCode == 408 || identityResponse.statusCode == 429 || identityResponse.statusCode >= 500) {
      return Result.retry()
    }
    if (identityResponse.statusCode !in 200..299) {
      val message = if (identityResponse.statusCode == 401 || identityResponse.statusCode == 403) {
        "Sign in again to synchronize this transaction."
      } else {
        "Could not verify the signed-in account. Review this transaction."
      }
      ownedCandidates.forEach { SmsCandidateStore.setSyncError(context, it.id, message) }
      return Result.success()
    }
    val verifiedUserId = JSONObject(identityResponse.body).getJSONObject("user").getString("id")
    if (verifiedUserId != config.userId) {
      ownedCandidates.forEach {
        SmsCandidateStore.setSyncError(context, it.id, "Not synced: the authenticated account has changed.")
      }
      return Result.success()
    }

    for (candidate in ownedCandidates) {
      if (isStopped) return Result.success()
      val currentConfig = SmsCandidateStore.syncConfig(context) ?: return Result.success()
      if (currentConfig.userId != config.userId || currentConfig.accountId != config.accountId ||
        currentConfig.token != config.token
      ) return Result.success()
      if (candidate.syncError != null) continue
      val categoryId = config.categoryIds[candidate.suggestedCategory.lowercase(Locale.ROOT)]
        ?: config.categoryIds[if (candidate.transactionType == "income") "other income" else "other"]
      if (categoryId.isNullOrBlank()) {
        SmsCandidateStore.setSyncError(context, candidate.id, "Choose a category for this transaction in SMS settings.")
        continue
      }
      val transaction = JSONObject().apply {
        put("transactionType", candidate.transactionType)
        put("amountMinor", candidate.amountMinor)
        put("currency", candidate.currency)
        put("accountId", config.accountId)
        put("categoryId", categoryId)
        put("description", candidate.merchant)
        put("transactionAt", candidate.transactionAt)
        put("sourceType", "sms")
        put("sourceReference", candidate.id)
      }
      val operation = JSONObject().apply {
        put("deviceId", "android-sms")
        put("idempotencyKey", "sms:${candidate.id}")
        put("operationType", "transaction")
        put("payload", transaction)
      }
      val response = request(config, "/api/v1/sync/operations", operation)
      if (response.statusCode in 200..299) {
        SmsCandidateStore.remove(context, candidate.id)
      } else if (response.statusCode == 408 || response.statusCode == 429 || response.statusCode >= 500) {
        return Result.retry()
      } else {
        val message = try {
          JSONObject(response.body).optString("message").ifBlank { "The server rejected this transaction. Review its details." }
        } catch (_: Exception) {
          "The server rejected this transaction. Review its details."
        }
        SmsCandidateStore.setSyncError(context, candidate.id, message)
        if (response.statusCode == 401 || response.statusCode == 403) {
          ownedCandidates.filter { it.id != candidate.id }.forEach {
            SmsCandidateStore.setSyncError(context, it.id, "Sign in again to synchronize this transaction.")
          }
          return Result.success()
        }
      }
    }
    return Result.success()
  }

  private fun request(config: SmsSyncConfig, path: String, body: JSONObject? = null): Response {
    val connection = URL(config.apiUrl.trimEnd('/') + path).openConnection() as HttpURLConnection
    try {
      connection.requestMethod = if (body == null) "GET" else "POST"
      connection.connectTimeout = 15_000
      connection.readTimeout = 20_000
      connection.instanceFollowRedirects = false
      connection.setRequestProperty("Authorization", "Bearer ${config.token}")
      if (body != null) {
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
      }
      val statusCode = connection.responseCode
      val stream = if (statusCode in 200..299) connection.inputStream else connection.errorStream
      val responseBody = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
      return Response(statusCode, responseBody)
    } finally {
      connection.disconnect()
    }
  }

  private fun validateApiUrl(value: String) {
    val uri = Uri.parse(value)
    val host = uri.host?.lowercase(Locale.ROOT)
      ?: throw IllegalArgumentException("The SMS synchronization server URL is invalid.")
    val secure = uri.scheme == "https"
    val emulatorOnlyHttp = uri.scheme == "http" && host in setOf("localhost", "127.0.0.1", "10.0.2.2")
    require((secure || emulatorOnlyHttp) && uri.encodedUserInfo == null && uri.query == null && uri.fragment == null) {
      "SMS synchronization requires a secure HTTPS server."
    }
  }

  private data class Response(val statusCode: Int, val body: String)

  companion object {
    private const val TAG = "FinovaSmsSync"
    private const val UNIQUE_WORK_NAME = "finova_sms_transaction_sync"

    fun enqueue(context: Context) {
      val request = OneTimeWorkRequestBuilder<SmsSyncWorker>()
        .setConstraints(
          Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        )
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork(UNIQUE_WORK_NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    fun cancel(context: Context) {
      WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_WORK_NAME)
    }
  }
}
