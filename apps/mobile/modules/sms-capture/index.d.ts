export type SmsCandidate = {
  id: string;
  amountMinor: number;
  currency: string;
  transactionType: "expense" | "income";
  transactionAt: string;
  sender: string;
  merchant: string;
  accountHint: string | null;
  suggestedCategory: string;
  syncError: string | null;
};

export type SmsAccountCandidate = {
  id: string;
  institutionName: string;
  accountType: "bank" | "credit_card";
  maskedAccountNumber: string | null;
  detectedAt: number;
};

declare const SmsCapture: {
  getCaptureState(): Promise<{
    enabled: boolean;
    syncEnabled: boolean;
    syncOwnerId: string | null;
    syncAccountId: string | null;
    permissionGranted: boolean;
  }>;
  setEnabled(enabled: boolean): void;
  configureSync(
    apiUrl: string,
    token: string,
    userId: string,
    accountId: string,
    categoryIds: Record<string, string>
  ): Promise<void>;
  disableSync(): Promise<void>;
  syncPending(): Promise<void>;
  scanRecent(days: number): Promise<SmsCandidate[]>;
  discoverAccounts(days: number): Promise<SmsAccountCandidate[]>;
  getCandidates(): Promise<SmsCandidate[]>;
  removeCandidate(id: string): void;
  clearCandidates(): void;
} | null;

export default SmsCapture;
