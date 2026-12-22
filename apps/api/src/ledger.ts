export class LedgerError extends Error {}

export interface JournalLine {
  ledgerAccountId: string;
  debitMinor: bigint;
  creditMinor: bigint;
}

export function validateJournal(lines: JournalLine[]) {
  if (lines.length < 2) throw new LedgerError("A journal entry requires at least two lines.");
  let debits = 0n;
  let credits = 0n;
  for (const line of lines) {
    if (line.debitMinor < 0n || line.creditMinor < 0n) throw new LedgerError("Amounts cannot be negative.");
    if ((line.debitMinor > 0n) === (line.creditMinor > 0n)) throw new LedgerError("Each line must be either debit or credit.");
    debits += line.debitMinor;
    credits += line.creditMinor;
  }
  if (debits !== credits) throw new LedgerError("Journal entry is not balanced.");
}
