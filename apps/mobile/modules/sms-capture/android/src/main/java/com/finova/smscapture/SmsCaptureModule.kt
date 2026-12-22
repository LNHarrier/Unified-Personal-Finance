package com.finova.smscapture

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Telephony
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SmsCaptureModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FinovaSmsCapture")

    AsyncFunction("getCaptureState") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      val syncConfig = SmsCandidateStore.syncConfig(context)
      mapOf(
        "enabled" to SmsCandidateStore.isEnabled(context),
        "syncEnabled" to (syncConfig != null),
        "syncOwnerId" to syncConfig?.userId,
        "syncAccountId" to syncConfig?.accountId,
        "permissionGranted" to (
          ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS) ==
            PackageManager.PERMISSION_GRANTED &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECEIVE_SMS) ==
            PackageManager.PERMISSION_GRANTED
          )
      )
    }

    Function("setEnabled") { enabled: Boolean ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      SmsCandidateStore.setEnabled(context, enabled)
    }

    AsyncFunction("configureSync") {
      apiUrl: String,
      token: String,
      userId: String,
      accountId: String,
      categoryIds: Map<String, String> ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      require(token.isNotBlank() && userId.isNotBlank() && accountId.isNotBlank()) {
        "A signed-in user and default account are required for SMS synchronization."
      }
      SmsCandidateStore.setSyncConfig(
        context,
        SmsSyncConfig(apiUrl, token, userId, accountId, categoryIds)
      )
      SmsCandidateStore.clearSyncErrors(context, userId)
      SmsSyncWorker.enqueue(context)
    }

    AsyncFunction("disableSync") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      SmsCandidateStore.setSyncConfig(context, null)
      SmsSyncWorker.cancel(context)
    }

    AsyncFunction("syncPending") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      val config = SmsCandidateStore.syncConfig(context)
        ?: throw IllegalStateException("Enable automatic SMS synchronization first.")
      SmsCandidateStore.clearSyncErrors(context, config.userId)
      SmsSyncWorker.enqueue(context)
    }

    AsyncFunction("scanRecent") { days: Int ->
      require(days in 1..30) { "SMS scan range must be between 1 and 30 days." }
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      check(
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS) ==
          PackageManager.PERMISSION_GRANTED
      ) { "SMS inbox permission has not been granted." }

      val since = System.currentTimeMillis() - days.toLong() * 24L * 60L * 60L * 1000L
      val candidates = mutableListOf<SmsCandidate>()
      val cursor = context.contentResolver.query(
        Uri.parse("content://sms/inbox"),
        arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
        "${Telephony.Sms.DATE} >= ?",
        arrayOf(since.toString()),
        "${Telephony.Sms.DATE} DESC"
      ) ?: throw IllegalStateException("Could not read the device SMS inbox.")

      cursor.use {
        val addressColumn = it.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
        val bodyColumn = it.getColumnIndexOrThrow(Telephony.Sms.BODY)
        val dateColumn = it.getColumnIndexOrThrow(Telephony.Sms.DATE)
        var scanned = 0
        while (scanned < 500 && it.moveToNext()) {
          scanned++
          val date = it.getLong(dateColumn)
          val candidate = SmsTransactionParser.parse(
            senderAddress = it.getString(addressColumn).orEmpty(),
            body = it.getString(bodyColumn).orEmpty(),
            receivedAt = date
          )
          if (candidate != null) candidates.add(candidate)
        }
      }
      val stored = SmsCandidateStore.add(context, candidates)
      if (SmsCandidateStore.syncConfig(context) != null) SmsSyncWorker.enqueue(context)
      stored.map { it.toMap() }
    }

    AsyncFunction("discoverAccounts") { days: Int ->
      require(days in 1..30) { "SMS scan range must be between 1 and 30 days." }
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      check(
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS) ==
          PackageManager.PERMISSION_GRANTED
      ) { "SMS inbox permission has not been granted." }

      val since = System.currentTimeMillis() - days.toLong() * 24L * 60L * 60L * 1000L
      val cursor = context.contentResolver.query(
        Uri.parse("content://sms/inbox"),
        arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
        "${Telephony.Sms.DATE} >= ?",
        arrayOf(since.toString()),
        "${Telephony.Sms.DATE} DESC"
      ) ?: throw IllegalStateException("Could not read the device SMS inbox.")

      val discovered = linkedMapOf<String, SmsAccountCandidate>()
      cursor.use {
        val addressColumn = it.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
        val bodyColumn = it.getColumnIndexOrThrow(Telephony.Sms.BODY)
        val dateColumn = it.getColumnIndexOrThrow(Telephony.Sms.DATE)
        var scanned = 0
        while (scanned < 500 && it.moveToNext()) {
          scanned++
          val candidate = SmsTransactionParser.discoverAccount(
            senderAddress = it.getString(addressColumn).orEmpty(),
            body = it.getString(bodyColumn).orEmpty(),
            receivedAt = it.getLong(dateColumn)
          )
          if (candidate != null && !discovered.containsKey(candidate.id)) {
            discovered[candidate.id] = candidate
          }
        }
      }
      discovered.values.map { it.toMap() }
    }

    AsyncFunction("getCandidates") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      SmsCandidateStore.candidates(context).map { it.toMap() }
    }

    Function("removeCandidate") { id: String ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      SmsCandidateStore.remove(context, id)
    }

    Function("clearCandidates") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("Android context is unavailable.")
      SmsCandidateStore.clear(context)
    }
  }
}
