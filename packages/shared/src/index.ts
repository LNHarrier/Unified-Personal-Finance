export type Currency = "INR";
export type AccountType = "bank" | "cash" | "credit_card" | "loan" | "investment";

export interface Account {
  id: string;
  name: string;
  accountType: AccountType;
  institutionName?: string;
  currency: Currency;
  balanceMinor: number;
  status: "active" | "archived";
}

export interface Transaction {
  id: string;
  transactionType: "income" | "expense" | "transfer";
  amountMinor: number;
  currency: Currency;
  accountId: string;
  categoryId?: string;
  description?: string;
  transactionAt: string;
  status: "posted" | "reversed";
}
