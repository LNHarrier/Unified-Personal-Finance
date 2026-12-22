package com.finova.smscapture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneOffset

class SmsTransactionParserTest {
  @Test
  fun parsesDebitAmountMerchantDateAndAccountHint() {
    val receivedAt = 1_740_000_000_000L
    val parsed = SmsTransactionParser.parse(
      "HDFCBK",
      "Rs. 1,250.50 debited from A/c XX1234 at AMAZON on 12-02-2025.",
      receivedAt
    )

    assertNotNull(parsed)
    assertEquals(125050L, parsed!!.amountMinor)
    assertEquals("expense", parsed.transactionType)
    assertEquals("AMAZON", parsed.merchant)
    assertEquals("••••1234", parsed.accountHint)
    assertEquals(
      LocalDate.of(2025, 2, 12).atStartOfDay().toInstant(ZoneOffset.UTC).toString(),
      parsed.transactionAt
    )
    assertEquals("Shopping", parsed.suggestedCategory)
  }

  @Test
  fun discoversMaskedBankAndCreditCardAccountsFromFinancialSms() {
    val bank = SmsTransactionParser.discoverAccount(
      "HDFCBK",
      "Rs. 1,250.50 debited from A/c XX1234 at AMAZON.",
      1_740_000_000_000L
    )
    assertNotNull(bank)
    assertEquals("HDFC Bank", bank!!.institutionName)
    assertEquals("bank", bank.accountType)
    assertEquals("••••1234", bank.maskedAccountNumber)

    val card = SmsTransactionParser.discoverAccount(
      "HDFCCC",
      "Your credit card XX4321 purchase of INR 2,499 at AMAZON was approved.",
      1_740_000_000_000L
    )
    assertNotNull(card)
    assertEquals("HDFC Bank", card!!.institutionName)
    assertEquals("credit_card", card.accountType)
    assertEquals("••••4321", card.maskedAccountNumber)
  }

  @Test
  fun accountDiscoveryIgnoresOtpPromotionsAndUnrecognizedSenders() {
    assertNull(SmsTransactionParser.discoverAccount("HDFCBK", "Your OTP is 123456.", 1_740_000_000_000L))
    assertNull(SmsTransactionParser.discoverAccount("HDFCBK", "Special offer, shop today!", 1_740_000_000_000L))
    assertNull(SmsTransactionParser.discoverAccount("UNKNOWN", "Rs. 500 debited at AMAZON.", 1_740_000_000_000L))
  }

  @Test
  fun parsesCreditAndMasksPersonalSenderNumbers() {
    val parsed = SmsTransactionParser.parse(
      "+919876543210",
      "INR 500 credited to your account as salary.",
      1_740_000_000_000L
    )

    assertNotNull(parsed)
    assertEquals("income", parsed!!.transactionType)
    assertEquals("SMS sender ••••3210", parsed.sender)
    assertEquals("Salary", parsed.suggestedCategory)
  }

  @Test
  fun parsesUpiDebitAndPreservesAccountHint() {
    val parsed = SmsTransactionParser.parse(
      "SBIUPI",
      "Rs. 750 debited from A/c XX1234 to SWIGGY via UPI on 03-03-2025. UPI Ref 456",
      1_740_000_000_000L
    )

    assertNotNull(parsed)
    assertEquals(75_000L, parsed!!.amountMinor)
    assertEquals("expense", parsed.transactionType)
    assertEquals("SWIGGY", parsed.merchant)
    assertEquals("••••1234", parsed.accountHint)
    assertEquals("Food", parsed.suggestedCategory)
  }

  @Test
  fun parsesCardPurchaseWithMaskedCardHint() {
    val parsed = SmsTransactionParser.parse(
      "HDFCCC",
      "Your card XX4321 purchase of INR 2,499.00 at AMAZON on 2025-03-03 is approved.",
      1_740_000_000_000L
    )

    assertNotNull(parsed)
    assertEquals(249_900L, parsed!!.amountMinor)
    assertEquals("expense", parsed.transactionType)
    assertEquals("AMAZON", parsed.merchant)
    assertEquals("••••4321", parsed.accountHint)
    assertEquals("Shopping", parsed.suggestedCategory)
  }

  @Test
  fun parsesRefundAsIncomeAndIgnoresFailedOrIncompleteAlerts() {
    val refund = SmsTransactionParser.parse(
      "BANK",
      "Refund of Rs. 1,250.00 credited to account from AMAZON on 04-03-2025.",
      1_740_000_000_000L
    )
    assertNotNull(refund)
    assertEquals("income", refund!!.transactionType)
    assertEquals(125_000L, refund.amountMinor)

    val rejected = listOf(
      "Rs. 500 debited at AMAZON, but the transaction failed.",
      "Your account was debited at AMAZON.",
      "Rs. 500 debited and credited due to a reversal."
    )
    rejected.forEach { assertNull(SmsTransactionParser.parse("BANK", it, 1_740_000_000_000L)) }
  }

  @Test
  fun ignoresOtpPromotionsPersonalMessagesAndAmbiguousMoneyAlerts() {
    val samples = listOf(
      "Your OTP is 123456.",
      "Special offer! Get 20% cashback when you shop today.",
      "I'll pay you Rs. 500 tomorrow.",
      "Your account balance is Rs. 10,000."
    )
    samples.forEach { message ->
      assertNull(SmsTransactionParser.parse("BANK", message, 1_740_000_000_000L))
    }
  }

  @Test
  fun createsStableFingerprintForTheSameTransactionMessage() {
    val message = "Rs 42.00 debited at METRO on 2025-02-12"
    val first = SmsTransactionParser.parse("BANK", message, 1_740_000_000_000L)
    val second = SmsTransactionParser.parse("BANK", message, 1_740_000_000_000L)

    assertNotNull(first)
    assertEquals(first!!.id, second!!.id)
  }

  @Test
  fun fingerprintChangesWhenAmountOrMerchantChanges() {
    val base = "Rs 42.00 debited at METRO on 2025-02-12"
    val first = SmsTransactionParser.parse("BANK", base, 1_740_000_000_000L)
    val differentAmount = SmsTransactionParser.parse("BANK", "Rs 43.00 debited at METRO on 2025-02-12", 1_740_000_000_000L)
    val differentMerchant = SmsTransactionParser.parse("BANK", "Rs 42.00 debited at UBER on 2025-02-12", 1_740_000_000_000L)

    assertNotNull(first)
    assertNotNull(differentAmount)
    assertNotNull(differentMerchant)
    assertNotEquals(first!!.id, differentAmount!!.id)
    assertNotEquals(first.id, differentMerchant!!.id)
  }

  @Test
  fun fingerprintDistinguishesSeparateBankReferencesForOtherwiseSimilarTransactions() {
    val first = SmsTransactionParser.parse(
      "BANK",
      "Rs 42.00 debited at METRO on 2025-02-12 Ref 111111",
      1_740_000_000_000L
    )
    val second = SmsTransactionParser.parse(
      "BANK",
      "Rs 42.00 debited at METRO on 2025-02-12 Ref 222222",
      1_740_000_000_000L
    )

    assertNotNull(first)
    assertNotNull(second)
    assertNotEquals(first!!.id, second!!.id)
  }
}
