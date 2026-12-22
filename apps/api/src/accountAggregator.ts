export type AggregatorAccount = {
  providerReference: string;
  institutionName: string;
  accountType: "bank" | "credit_card" | "loan" | "investment";
  maskedAccountNumber: string | null;
  currency: string;
};

export type AggregatorConsent = {
  consentReference: string;
  redirectUrl: string;
  expiresAt: string;
};

export interface AccountAggregatorProvider {
  startConsent(userId: string, callbackUrl: string): Promise<AggregatorConsent>;
  listConsentedAccounts(userId: string, consentReference: string): Promise<AggregatorAccount[]>;
  revokeConsent(userId: string, consentReference: string): Promise<void>;
}
