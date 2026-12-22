package com.finova.smscapture

import java.math.BigDecimal
import java.math.RoundingMode
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal data class SmsCandidate(
  val id: String,
  val amountMinor: Long,
  val currency: String,
  val transactionType: String,
  val transactionAt: String,
  val sender: String,
  val merchant: String,
  val accountHint: String?,
  val suggestedCategory: String,
  val detectedAt: Long,
  val ownerId: String? = null,
  val syncError: String? = null
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "id" to id,
    "amountMinor" to amountMinor,
    "currency" to currency,
    "transactionType" to transactionType,
    "transactionAt" to transactionAt,
    "sender" to sender,
    "merchant" to merchant,
    "accountHint" to accountHint,
    "suggestedCategory" to suggestedCategory,
    "syncError" to syncError
  )
}

internal data class SmsAccountCandidate(
  val id: String,
  val institutionName: String,
  val accountType: String,
  val maskedAccountNumber: String?,
  val detectedAt: Long
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "id" to id,
    "institutionName" to institutionName,
    "accountType" to accountType,
    "maskedAccountNumber" to maskedAccountNumber,
    "detectedAt" to detectedAt
  )
}

internal object SmsTransactionParser {
  private val blockedContent = Regex(
    "\\b(otp|one[ -]?time password|verification code|promo(?:tion)?|offer|unsubscribe|"
      + "loan offer|apply now|click here|win a prize|congratulations)\\b",
    RegexOption.IGNORE_CASE
  )
  private val transactionSignal = Regex(
    "\\b(debited|debit|spent|purchase|paid|withdrawn|deducted|credited|credit|"
      + "received|deposited|refund(?:ed)?|salary|cashback)\\b",
    RegexOption.IGNORE_CASE
  )
  private val debitSignal = Regex(
    "\\b(debited|debit|spent|purchase|paid|withdrawn|deducted)\\b",
    RegexOption.IGNORE_CASE
  )
  private val creditSignal = Regex(
    "\\b(credited|credit|received|deposited|refund(?:ed)?|salary|cashback)\\b",
    RegexOption.IGNORE_CASE
  )
  private val amountPattern = Regex(
    "(?:₹|\\bINR\\b|\\bRs\\.?\\s*)(\\s*[0-9][0-9,]*(?:\\.[0-9]{1,2})?)",
    RegexOption.IGNORE_CASE
  )
  private val labeledAmountPattern = Regex(
    "\\bamount(?:\\s+of)?\\s*[:=-]?\\s*(?:₹|\\bINR\\b|\\bRs\\.?\\s*)?([0-9][0-9,]*(?:\\.[0-9]{1,2})?)",
    RegexOption.IGNORE_CASE
  )
  private val accountPattern = Regex(
    "\\b(?:a/c|account|card)(?:\\s*(?:no\\.?|ending|xx|x+|\\*+))?\\s*[:#-]?\\s*[xX* -]*(\\d{4})\\b",
    RegexOption.IGNORE_CASE
  )
  private val merchantPattern = Regex(
    "\\b(?:at|to|from)\\s+([A-Za-z0-9][A-Za-z0-9 &.'_-]{1,36}?)(?=\\s+(?:on|via|ref|txn|transaction|for)|[.,;]|$)",
    RegexOption.IGNORE_CASE
  )
  private val datePatterns = listOf(
    Regex("\\b(\\d{4}-\\d{2}-\\d{2})\\b"),
    Regex("\\b(\\d{1,2}[-/]\\d{1,2}[-/]\\d{4})\\b"),
    Regex("\\b(\\d{1,2}\\s+[A-Za-z]{3,9}\\s+\\d{4})\\b")
  )
  private val institutionAliases = listOf(
    "State Bank of India" to listOf("statebankofindia", "sbi"),
    "HDFC Bank" to listOf("hdfcbank", "hdfcbk", "hdfc"),
    "ICICI Bank" to listOf("icicibank", "icicib", "icici"),
    "Axis Bank" to listOf("axisbank", "axis"),
    "Kotak Mahindra Bank" to listOf("kotakbank", "kotak"),
    "IDFC FIRST Bank" to listOf("idfcbank", "idfcfirst", "idfc"),
    "IndusInd Bank" to listOf("indusindbank", "indusind"),
    "Yes Bank" to listOf("yesbank", "yesbnk"),
    "Federal Bank" to listOf("federalbank", "federal"),
    "Bank of Baroda" to listOf("bankofbaroda", "bob"),
    "Punjab National Bank" to listOf("punjabnationalbank", "pnb"),
    "Canara Bank" to listOf("canarabank", "canara"),
    "Union Bank of India" to listOf("unionbankofindia", "unionbank"),
    "SBI Card" to listOf("sbicard")
  )

  fun parse(senderAddress: String, body: String, receivedAt: Long): SmsCandidate? {
    val text = body.trim()
    if (text.isEmpty() || blockedContent.containsMatchIn(text) || !transactionSignal.containsMatchIn(text)) {
      return null
    }

    val hasDebit = debitSignal.containsMatchIn(text)
    val hasCredit = creditSignal.containsMatchIn(text)
    if (hasDebit == hasCredit) return null
    if (Regex("\\b(reversed|reversal|cancelled|canceled|failed|declined)\\b", RegexOption.IGNORE_CASE).containsMatchIn(text)) {
      return null
    }

    val amountText = amountPattern.find(text)?.groupValues?.getOrNull(1)?.trim()
      ?: labeledAmountPattern.find(text)?.groupValues?.getOrNull(1)
      ?: return null
    val amountMinor = try {
      BigDecimal(amountText.replace(",", ""))
        .multiply(BigDecimal(100))
        .setScale(0, RoundingMode.HALF_UP)
        .longValueExact()
    } catch (_: NumberFormatException) {
      return null
    } catch (_: ArithmeticException) {
      return null
    }
    if (amountMinor <= 0L) return null

    val currency = when {
      Regex("₹|\\bINR\\b|\\bRs\\.?", RegexOption.IGNORE_CASE).containsMatchIn(text) -> "INR"
      Regex("€|\\bEUR\\b", RegexOption.IGNORE_CASE).containsMatchIn(text) -> "EUR"
      Regex("£|\\bGBP\\b", RegexOption.IGNORE_CASE).containsMatchIn(text) -> "GBP"
      Regex("\\$|\\bUSD\\b", RegexOption.IGNORE_CASE).containsMatchIn(text) -> "USD"
      else -> "INR"
    }
    val transactionAt = parseDate(text) ?: receivedAt
    val accountHint = accountPattern.find(text)?.groupValues?.getOrNull(1)?.let { "••••$it" }
    val merchant = merchantPattern.find(text)?.groupValues?.getOrNull(1)?.trim()
      ?.takeIf {
        it.isNotBlank() &&
          !Regex("^(your|my|the|a/c|account|card|bank)\\b", RegexOption.IGNORE_CASE).containsMatchIn(it) &&
          !it.matches(Regex("\\+?\\d{7,}"))
      } ?: displaySender(senderAddress)
    val transactionType = if (hasDebit) "expense" else "income"
    val category = categorize(merchant, transactionType, text)
    val fingerprintInput = listOf(
      senderAddress.trim().lowercase(Locale.ROOT),
      normalize(text),
      amountMinor.toString(),
      currency,
      transactionType,
      normalize(merchant),
      accountHint.orEmpty(),
      transactionAt / 60_000L
    ).joinToString("|")
    val id = MessageDigest.getInstance("SHA-256")
      .digest(fingerprintInput.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }

    return SmsCandidate(
      id = id,
      amountMinor = amountMinor,
      currency = currency,
      transactionType = transactionType,
      transactionAt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT).apply {
        timeZone = TimeZone.getTimeZone("UTC")
      }.format(Date(transactionAt)),
      sender = displaySender(senderAddress),
      merchant = merchant,
      accountHint = accountHint,
      suggestedCategory = category,
      detectedAt = System.currentTimeMillis()
    )
  }

  fun discoverAccount(senderAddress: String, body: String, receivedAt: Long): SmsAccountCandidate? {
    val text = body.trim()
    if (text.isEmpty() || blockedContent.containsMatchIn(text)) return null
    val senderKey = normalize(senderAddress)
    val textKey = normalize(text)
    val institution = institutionAliases
      .flatMap { (name, aliases) -> aliases.filter { alias -> senderKey.contains(alias) || textKey.contains(alias) }.map { alias -> name to alias } }
      .maxByOrNull { (_, alias) -> alias.length }
      ?.first ?: return null
    val accountMatch = accountPattern.find(text)
    if (!transactionSignal.containsMatchIn(text) && accountMatch == null) return null

    val isCreditCard = institution == "SBI Card" ||
      senderKey.contains("cc") ||
      Regex("\\bcredit\\s*card\\b", RegexOption.IGNORE_CASE).containsMatchIn(text)
    val accountType = if (isCreditCard) "credit_card" else "bank"
    val maskedNumber = accountMatch?.groupValues?.getOrNull(1)?.let { "••••$it" }
    val idSource = listOf(
      normalize(institution),
      accountType,
      maskedNumber.orEmpty(),
      if (maskedNumber == null) senderKey else ""
    ).joinToString("|")
    val id = MessageDigest.getInstance("SHA-256")
      .digest(idSource.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }
    return SmsAccountCandidate(id, institution, accountType, maskedNumber, receivedAt)
  }

  private fun parseDate(text: String): Long? {
    for (pattern in datePatterns) {
      val value = pattern.find(text)?.groupValues?.getOrNull(1) ?: continue
      val format = when {
        value.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) -> "yyyy-MM-dd"
        value.contains(Regex("[A-Za-z]")) -> "d MMMM yyyy"
        value.contains("/") -> "d/M/yyyy"
        else -> "d-M-yyyy"
      }
      val formatter = SimpleDateFormat(format, Locale.ENGLISH).apply {
        isLenient = false
        timeZone = TimeZone.getTimeZone("UTC")
      }
      try {
        return formatter.parse(value)?.time
      } catch (_: java.text.ParseException) {
        continue
      }
    }
    return null
  }

  private fun displaySender(address: String): String {
    val value = address.trim()
    return if (value.matches(Regex("\\+?\\d{7,}"))) {
      "SMS sender ••••${value.takeLast(4)}"
    } else {
      value.take(48).ifBlank { "Financial SMS" }
    }
  }

  private fun normalize(value: String): String =
    value.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]"), "")

  private fun categorize(merchant: String, type: String, message: String): String {
    if (type == "income") {
      return when {
        Regex("salary|payroll", RegexOption.IGNORE_CASE).containsMatchIn("$merchant $message") -> "Salary"
        Regex("interest", RegexOption.IGNORE_CASE).containsMatchIn("$merchant $message") -> "Interest"
        else -> "Other income"
      }
    }
    return when {
      Regex("swiggy|zomato|restaurant|grocery|supermarket|bigbasket", RegexOption.IGNORE_CASE).containsMatchIn(merchant) -> "Food"
      Regex("uber|ola|metro|irctc|fuel|petrol", RegexOption.IGNORE_CASE).containsMatchIn(merchant) -> "Transport"
      Regex("amazon|flipkart|myntra|store", RegexOption.IGNORE_CASE).containsMatchIn(merchant) -> "Shopping"
      Regex("electric|water|gas|airtel|jio|bill", RegexOption.IGNORE_CASE).containsMatchIn(merchant) -> "Bills"
      Regex("hospital|pharmacy|medical|clinic", RegexOption.IGNORE_CASE).containsMatchIn(merchant) -> "Health"
      Regex("netflix|spotify|movie|cinema", RegexOption.IGNORE_CASE).containsMatchIn(merchant) -> "Entertainment"
      else -> "Other"
    }
  }
}
