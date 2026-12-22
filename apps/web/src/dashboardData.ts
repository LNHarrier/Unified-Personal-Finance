type BalanceAccount = {
  account_type: string;
  currency: string;
  balanceMinor: number;
};

export function getAvailableBalanceMinor(accounts: readonly BalanceAccount[], currency: string): number {
  const normalizedCurrency = currency.toUpperCase();
  return accounts
    .filter(account =>
      (account.account_type === "bank" || account.account_type === "cash") &&
      account.currency.toUpperCase() === normalizedCurrency
    )
    .reduce((total, account) => total + account.balanceMinor, 0);
}
