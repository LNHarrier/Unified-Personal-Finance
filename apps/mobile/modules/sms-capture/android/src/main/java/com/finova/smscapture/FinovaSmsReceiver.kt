package com.finova.smscapture

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.util.Log

class FinovaSmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION ||
      !SmsCandidateStore.isEnabled(context)
    ) return

    try {
      val receivedAt = System.currentTimeMillis()
      val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
      val firstMessage = messages.firstOrNull() ?: return
      val candidate = SmsTransactionParser.parse(
        senderAddress = firstMessage.originatingAddress.orEmpty(),
        body = messages.joinToString("") { it.messageBody.orEmpty() },
        receivedAt = firstMessage.timestampMillis.takeIf { it > 0L } ?: receivedAt
      )
      val candidates = listOfNotNull(candidate)
      SmsCandidateStore.add(context, candidates)
      if (SmsCandidateStore.syncConfig(context) != null) SmsSyncWorker.enqueue(context)
    } catch (error: Exception) {
      Log.e("FinovaSmsCapture", "Unable to process an incoming SMS locally.", error)
    }
  }
}
