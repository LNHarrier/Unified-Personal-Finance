import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { api } from "./api";
import { parseAxioCsv, sourceAccountDetails, sourceAccountIdempotencyKey, type CsvImportRow } from "./axioCsvImport";

type AccountOption = { id: string; name: string; currency: string; institution_name?: string|null; masked_account_number?: string|null };
type CategoryOption = { id: string; name: string; category_type: "income" | "expense" };
type ReviewRow = CsvImportRow & {
  accountId: string;
  categoryId: string;
  include: boolean;
  result?: "imported" | "duplicate" | "failed";
  resultMessage?: string;
};

function suggestAccount(source: string, accounts: AccountOption[]): string {
  if (!source) return "";
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const exact = accounts.filter(account =>
    [account.name, account.institution_name ?? "", account.masked_account_number ?? ""]
      .some(value => normalize(value) === normalize(source))
  );
  if (exact.length === 1) return exact[0].id;

  const sourceDigits = source.replace(/\D/g, "");
  if (sourceDigits.length < 4) return "";
  const lastFour = sourceDigits.slice(-4);
  const matches = accounts.filter(account => {
    const accountDigits = `${account.name} ${account.institution_name ?? ""} ${account.masked_account_number ?? ""}`.replace(/\D/g, "");
    return accountDigits.length >= 4 && accountDigits.slice(-4) === lastFour;
  });
  return matches.length === 1 ? matches[0].id : "";
}

function normalizeSourceAccount(source: string): string {
  return source.trim().toLowerCase().replace(/\s+/g, " ");
}

function suggestCategory(source: string, type: CsvImportRow["transactionType"], categories: CategoryOption[]): string {
  if (!source || !type) return "";
  const label = source.trim().toLowerCase();
  const aliases: Record<string, string> = {
    "food & drinks": "food",
    "food and drinks": "food",
    groceries: "food",
    grocery: "food",
    fuel: "transport",
    commute: "transport",
    medical: "health",
    healthcare: "health",
    utilities: "bills",
    rent: "housing",
    miscellaneous: "other"
  };
  const suggested = aliases[label] ?? label;
  return categories.find(category => category.category_type === type && category.name.trim().toLowerCase() === suggested)?.id ?? "";
}

function amountLabel(amountMinor: number | null): string {
  return amountMinor === null
    ? "—"
    : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(amountMinor / 100);
}

function transactionDescription(row: ReviewRow): string {
  const details = [
    row.description || "Imported transaction",
    row.note ? `Note: ${row.note}` : "",
    row.tags ? `Tags: ${row.tags}` : ""
  ].filter(Boolean);
  return [...details.join(" · ")].slice(0, 500).join("");
}

function statusLabel(row: ReviewRow): string {
  if (row.result === "imported") return "Imported";
  if (row.result === "duplicate") return "Already imported";
  if (row.result === "failed") return row.resultMessage || "Failed — retry available";
  if (row.status === "error") return row.message || "Needs review";
  if (row.status === "excluded") return "Skipped by source";
  if (row.possibleDuplicate) return "Repeated source reference — review";
  if (!row.accountId) return row.sourceAccount ? "Source account needs confirmation" : "Choose an account";
  return "Ready";
}

export function ImportPage({
  accounts,
  categories,
  onImported,
  onGoAccounts
}: {
  accounts: AccountOption[];
  categories: CategoryOption[];
  onImported: () => void;
  onGoAccounts: () => void;
}) {
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [createdAccounts, setCreatedAccounts] = useState<AccountOption[]>([]);
  const [createSourceAccounts, setCreateSourceAccounts] = useState(false);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const fileInput = useRef<HTMLInputElement>(null);

  const visibleAccounts = useMemo(() => {
    const byId = new Map([...accounts, ...createdAccounts]
      .filter(account => account.currency === "INR")
      .map(account => [account.id, account]));
    return [...byId.values()];
  }, [accounts, createdAccounts]);
  const sourceAccountsToCreate = useMemo(() => {
    const sources = new Map<string, string>();
    for (const row of rows) {
      if (row.status !== "ready" || !row.include || row.accountId || !row.sourceAccount.trim()) continue;
      sources.set(normalizeSourceAccount(row.sourceAccount), row.sourceAccount.trim());
    }
    return [...sources.values()].filter(source => !suggestAccount(source, visibleAccounts));
  }, [rows, visibleAccounts]);

  const counts = useMemo(() => ({
    ready: rows.filter(row => row.status === "ready").length,
    excluded: rows.filter(row => row.status === "excluded").length,
    invalid: rows.filter(row => row.status === "error").length,
    imported: rows.filter(row => row.result === "imported").length,
    duplicates: rows.filter(row => row.result === "duplicate" || row.possibleDuplicate).length,
    selected: rows.filter(row => row.status === "ready" && row.include && !["imported", "duplicate"].includes(row.result ?? "")).length,
    missingAccount: rows.some(row => row.status === "ready" && row.include && !row.accountId && !row.sourceAccount.trim() && !["imported", "duplicate"].includes(row.result ?? "")),
    needsAccountConsent: sourceAccountsToCreate.length > 0 && !createSourceAccounts
  }), [rows, sourceAccountsToCreate, createSourceAccounts]);

  const updateRow = (rowNumber: number, patch: Partial<ReviewRow>) => {
    setRows(current => current.map(row => row.rowNumber === rowNumber ? { ...row, ...patch } : row));
  };

  const selectFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    setRows([]);
    setCreatedAccounts([]);
    setCreateSourceAccounts(false);
    setFileName(file.name);
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setError("Choose a CSV statement. Excel and PDF imports are not available yet.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("Choose a CSV smaller than 10 MB.");
      return;
    }
    setReading(true);
    try {
      const parsed = await parseAxioCsv(await file.text());
      setRows(parsed.map(row => ({
        ...row,
        accountId: row.status === "ready" ? suggestAccount(row.sourceAccount, accounts.filter(account => account.currency === "INR")) : "",
        categoryId: row.status === "ready" ? suggestCategory(row.sourceCategory, row.transactionType, categories) : "",
        include: row.status === "ready"
      })));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read this CSV.");
    } finally {
      setReading(false);
    }
  };

  const importRows = async () => {
    if (saving || counts.selected === 0 || counts.missingAccount || counts.needsAccountConsent) return;
    setSaving(true);
    setError("");
    const candidates = rows.filter(row =>
      row.status === "ready" && row.include && row.sourceReference &&
      !["imported", "duplicate"].includes(row.result ?? "")
    );
    setProgress({ done: 0, total: candidates.length });
    let posted = false;
    let accountAdded = false;
    try {
      const resolvedAccounts = new Map<string, string>();
      const sources = new Map<string, string>();
      for (const row of candidates) {
        if (!row.accountId && row.sourceAccount.trim()) sources.set(normalizeSourceAccount(row.sourceAccount), row.sourceAccount.trim());
      }
      const newlyCreated: AccountOption[] = [];
      for (const [normalizedSource, source] of sources) {
        let accountId = suggestAccount(source, visibleAccounts);
        if (!accountId) {
          const details = sourceAccountDetails(source);
          const result = await api<{ id: string }>("/api/v1/accounts", {
            method: "POST",
            body: JSON.stringify({
              ...details,
              accountType: "bank",
              linkMethod: "manual",
              ownershipConfirmed: true,
              currency: "INR",
              openingBalanceMinor: 0,
              idempotencyKey: await sourceAccountIdempotencyKey(source)
            })
          });
          accountId = result.id;
          accountAdded = true;
          newlyCreated.push({ id: accountId, name: details.name, currency: "INR", institution_name: details.institutionName, masked_account_number: details.maskedAccountNumber });
        }
        resolvedAccounts.set(normalizedSource, accountId);
        for (const row of candidates) {
          if (!row.accountId && normalizeSourceAccount(row.sourceAccount) === normalizedSource) updateRow(row.rowNumber, { accountId });
        }
      }
      if (newlyCreated.length) setCreatedAccounts(current => {
        const byId=new Map(current.map(account=>[account.id,account]));
        for(const account of newlyCreated)byId.set(account.id,account);
        return [...byId.values()];
      });
      const resolvedCandidates = candidates.map(row => ({
        ...row,
        accountId: row.accountId || resolvedAccounts.get(normalizeSourceAccount(row.sourceAccount)) || ""
      }));
      for (let index = 0; index < resolvedCandidates.length; index++) {
        const row = resolvedCandidates[index];
        try {
          const result = await api<{ duplicate?: boolean }>("/api/v1/transactions", {
            method: "POST",
            body: JSON.stringify({
              transactionType: row.transactionType,
              amountMinor: row.amountMinor,
              currency: "INR",
              accountId: row.accountId,
              categoryId: row.categoryId || undefined,
              description: transactionDescription(row),
              transactionAt: row.transactionAt,
              idempotencyKey: `import:${row.sourceReference}`,
              sourceType: "import",
              sourceReference: row.sourceReference
            })
          });
          updateRow(row.rowNumber, { result: result.duplicate ? "duplicate" : "imported", resultMessage: undefined });
          posted = true;
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "Could not import this transaction.";
          updateRow(row.rowNumber, { result: "failed", resultMessage: message });
          setError(`Import stopped at row ${row.rowNumber}: ${message}. Retry is safe; successful rows will not be posted again.`);
          setProgress({ done: index + 1, total: candidates.length });
          break;
        }
        setProgress({ done: index + 1, total: candidates.length });
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not prepare source accounts from this CSV.";
      setError(`Could not prepare the import: ${message}. No transaction rows were posted.`);
    } finally {
      setSaving(false);
      if (posted || accountAdded) onImported();
    }
  };
  const missingSourceAccountData = rows.some(row => row.status === "ready" && row.include && !row.sourceAccount.trim());
  const needsAccountMapping = rows.some(row => row.status === "ready" && row.include && !row.accountId && !row.sourceAccount.trim());
  const mappedAccountIds = new Set(rows
    .filter(row => row.status === "ready" && row.include && !row.sourceAccount.trim() && row.accountId)
    .map(row => row.accountId));
  const mappedAccountForSourceMissingRows = mappedAccountIds.size === 1 ? [...mappedAccountIds][0] : "";

  return <section className="import-page">
    <article className="panel import-intro">
      <div>
        <p className="eyebrow">STATEMENT IMPORT</p>
        <h2>Bring your spending into Finova</h2>
        <p className="muted">Choose an Axio expense-report CSV, review every row, map it to your accounts and categories, then confirm. Source accounts can be added as manual trackers with your consent.</p>
      </div>
      <label className="primary import-file-button">
        {reading ? "Reading CSV…" : "Choose CSV file"}
        <input ref={fileInput} type="file" accept=".csv,text/csv" onChange={event => void selectFile(event)} disabled={reading || saving} />
      </label>
      <p className="privacy-note">The file is parsed in this browser. Report metadata is ignored; the source file is never uploaded. Only the transactions you confirm are sent to your account.</p>
    </article>

    {error && <p className="error import-error" role="alert">{error}</p>}
    {fileName && <p className="muted import-filename">Selected: {fileName}</p>}
    {visibleAccounts.length === 0 && sourceAccountsToCreate.length === 0 && <article className="panel import-empty">
      <h3>Add an INR account before importing</h3>
      <p className="muted">This CSV has no usable source account details. Add an account first, then map the imported rows to it.</p>
      <button className="secondary" onClick={onGoAccounts}>Go to accounts</button>
    </article>}

    {rows.length > 0 && <>
      <section className="import-summary">
        <article><span>Transaction rows</span><b>{counts.ready}</b></article>
        <article><span>Excluded</span><b>{counts.excluded}</b></article>
        <article><span>Needs review</span><b>{counts.invalid}</b></article>
        <article><span>Imported</span><b>{counts.imported}</b></article>
      </section>
      <article className="panel import-review">
        <div className="panel-head">
          <div><p className="eyebrow">REVIEW BEFORE POSTING</p><h3>Transaction preview</h3></div>
          <button className="primary" onClick={() => void importRows()} disabled={saving || counts.selected === 0 || counts.missingAccount || counts.needsAccountConsent || (visibleAccounts.length === 0 && sourceAccountsToCreate.length === 0)}>
            {saving ? `Importing ${progress.done} of ${progress.total}…` : `Import selected (${counts.selected})`}
          </button>
        </div>
        {sourceAccountsToCreate.length > 0 && <div className="source-account-create">
          <p className="muted">The CSV includes source account details that are not linked yet. Finova can add these as manual tracking accounts:</p>
          <ul>{sourceAccountsToCreate.map(source => <li key={normalizeSourceAccount(source)}>{sourceAccountDetails(source).name}</li>)}</ul>
          <label><input type="checkbox" checked={createSourceAccounts} disabled={saving} onChange={event => setCreateSourceAccounts(event.target.checked)} /> I confirm these are accounts I own or am authorized to track. Add them to Finova; this does not connect to the bank.</label>
        </div>}
        {missingSourceAccountData && <p className="muted import-hint">The CSV has no source account data for some selected rows. Map each row to an existing account below.</p>}
        {needsAccountMapping && visibleAccounts.length > 0 && <label className="import-map-all">Map rows with no source account to
          <select aria-label="Map rows with no source account" value={mappedAccountForSourceMissingRows} disabled={saving} onChange={event => {
            const accountId=event.target.value;
            setRows(current => current.map(row =>
              row.status === "ready" && row.include && !row.sourceAccount.trim() ? { ...row, accountId } : row
            ));
          }}>
            <option value="">Choose account…</option>{visibleAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
        </label>}
        {counts.needsAccountConsent && <p className="error">Confirm account ownership before Finova creates manual tracking accounts from this CSV.</p>}
        <p className="muted import-hint">Dates and times are interpreted as India Standard Time. Rows marked “neither an expense nor income” are excluded as transfers or other non-spending entries. Potential duplicates are shown for review; they are not silently discarded.</p>
        {counts.missingAccount && <p className="error">Assign an account to every selected row, or uncheck rows you do not want to import.</p>}
        <div className="import-table-wrap">
          <table className="import-table">
            <thead><tr><th>Import</th><th>Date</th><th>Merchant / details</th><th>Amount</th><th>Source account</th><th>Map account</th><th>Category</th><th>Status</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.rowNumber} className={row.status !== "ready" ? "row-muted" : ""}>
              <td><input aria-label={`Include CSV row ${row.rowNumber}`} type="checkbox" checked={row.include} disabled={row.status !== "ready" || saving || row.result === "imported" || row.result === "duplicate"} onChange={event => updateRow(row.rowNumber, { include: event.target.checked })} /></td>
              <td>{row.transactionAt ? new Date(row.transactionAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}</td>
              <td><strong>{row.description || "Unspecified transaction"}</strong>{(row.note || row.tags || row.sourceCategory) && <small>{[row.sourceCategory, row.note, row.tags].filter(Boolean).join(" · ")}</small>}</td>
              <td className={row.transactionType ?? ""}>{row.amountMinor === null ? "—" : `${row.transactionType === "expense" ? "−" : row.transactionType === "income" ? "+" : ""}${amountLabel(row.amountMinor)}`}</td>
              <td>{row.sourceAccount || "Unspecified"}</td>
              <td><select aria-label={`Account for CSV row ${row.rowNumber}`} value={row.accountId} disabled={row.status !== "ready" || saving || row.result === "imported" || row.result === "duplicate"} onChange={event => updateRow(row.rowNumber, { accountId: event.target.value })}>
                <option value="">Choose account…</option>{visibleAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select></td>
              <td><select aria-label={`Category for CSV row ${row.rowNumber}`} value={row.categoryId} disabled={row.status !== "ready" || saving || row.result === "imported" || row.result === "duplicate"} onChange={event => updateRow(row.rowNumber, { categoryId: event.target.value })}>
                <option value="">Uncategorized</option>{categories.filter(category => category.category_type === row.transactionType).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select></td>
              <td><span className={row.result === "failed" || row.status === "error" ? "import-status error" : row.result === "imported" ? "import-status success" : "import-status"}>{statusLabel(row)}</span>{row.message && row.status === "error" && <small>{row.message}</small>}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {saving && <p className="muted" aria-live="polite">Posting transactions one at a time. If the connection fails, retrying will not duplicate completed rows.</p>}
      </article>
    </>}
  </section>;
}
