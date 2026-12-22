export type CsvImportRow = {
  rowNumber: number;
  transactionType: "expense" | "income" | null;
  amountMinor: number | null;
  transactionAt: string | null;
  description: string;
  sourceAccount: string;
  sourceCategory: string;
  tags: string;
  note: string;
  sourceReference: string | null;
  possibleDuplicate?: boolean;
  status: "ready" | "excluded" | "error";
  message?: string;
};

type Column = "date" | "time" | "description" | "amount" | "direction" | "account" | "expense" | "income" | "category" | "tags" | "note" | "reference";

const aliases: Record<Column, string[]> = {
  date: ["DATE", "TRANSACTION DATE"],
  time: ["TIME", "TRANSACTION TIME"],
  description: ["PLACE", "DESCRIPTION", "MERCHANT", "PAYEE"],
  amount: ["AMOUNT", "TRANSACTION AMOUNT"],
  direction: ["DR CR", "DRCR", "DIRECTION", "DEBIT CREDIT"],
  account: ["ACCOUNT", "ACCOUNT NAME", "SOURCE ACCOUNT"],
  expense: ["EXPENSE", "IS EXPENSE"],
  income: ["INCOME", "IS INCOME"],
  category: ["CATEGORY"],
  tags: ["TAGS", "TAG"],
  note: ["NOTE", "NOTES", "REMARKS"],
  reference: ["REFERENCE", "REFERENCE ID", "TRANSACTION ID", "REF NO", "REF ID"]
};

function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  const input = text.replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += character;
      }
    } else if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === '"' || (closedQuote && !/\s/.test(character) && character !== "," && character !== "\n" && character !== "\r")) {
      throw new Error("The CSV contains a misplaced quote.");
    } else if (character === ",") {
      record.push(field);
      field = "";
      closedQuote = false;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
      closedQuote = false;
    } else {
      if (!closedQuote) field += character;
    }
  }
  if (quoted) throw new Error("The CSV contains an unfinished quoted field.");
  if (!records.length && !record.length && !field.length) return records;
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

function clean(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return trimmed.startsWith("'") ? trimmed.slice(1).trim() : trimmed;
}

function normalizeHeader(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9]+/g, " ").trim().toUpperCase();
}

function parseAmount(value: string): number | null {
  const amount = clean(value);
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return null;
  const minor = Math.round(Number(amount.replace(/,/g, "")) * 100);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

function parseTransactionAt(dateValue: string, timeValue: string): string | null {
  const date = clean(dateValue);
  let year: number;
  let month: number;
  let day: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(date);
    if (!match) return null;
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  }

  const time = clean(timeValue);
  let hour = 0;
  let minute = 0;
  let second = 0;
  if (time) {
    const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(time);
    if (!timeMatch) return null;
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2]);
    second = Number(timeMatch[3] ?? 0);
    const meridiem = timeMatch[4]?.toUpperCase();
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (meridiem === "PM" ? 12 : 0);
    } else if (hour > 23) {
      return null;
    }
  }
  if (minute > 59 || second > 59) return null;

  const localDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (localDate.getUTCFullYear() !== year || localDate.getUTCMonth() !== month - 1 || localDate.getUTCDate() !== day) return null;
  return new Date(localDate.getTime() - 330 * 60_000).toISOString();
}

function parseFlag(value: string): boolean | null {
  const flag = clean(value).toLowerCase();
  if (["yes", "y", "true", "1"].includes(flag)) return true;
  if (["no", "n", "false", "0"].includes(flag)) return false;
  return null;
}

function directionType(value: string): "expense" | "income" | null {
  const direction = clean(value).toUpperCase();
  if (["DR", "DEBIT", "WITHDRAWAL"].includes(direction)) return "expense";
  if (["CR", "CREDIT", "DEPOSIT"].includes(direction)) return "income";
  return null;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function sourceAccountDetails(source: string) {
  const digits=source.replace(/\D/g,"");
  const lastFour=digits.length>=4?digits.slice(-4):"";
  const institutionName=source
    .replace(/(?:[xX]{2,}|[xX](?=\s*\d)|[•●*·]{2,}|\d+)/g," ")
    .replace(/[•●*·]/g," ")
    .replace(/\s+/g," ")
    .trim()
    .slice(0,100);
  const name=institutionName
    ?`${institutionName}${lastFour?` ••••${lastFour}`:""}`
    :lastFour?`Imported account ••••${lastFour}`:"Imported account";
  return {
    name:name.slice(0,100),
    institutionName:institutionName||undefined,
    maskedAccountNumber:lastFour?`••••${lastFour}`:undefined
  };
}

export async function sourceAccountIdempotencyKey(source: string) {
  const normalized=source.trim().toLowerCase().replace(/\s+/g," ");
  return `import-account:${await sha256(`source-account|${normalized}`)}`;
}

export async function parseAxioCsv(text: string): Promise<CsvImportRow[]> {
  if (new TextEncoder().encode(text).length > 10 * 1024 * 1024) throw new Error("Choose a CSV smaller than 10 MB.");
  const records = parseCsv(text);
  const headerIndex = records.findIndex(record => {
    const headers = record.map(normalizeHeader);
    return aliases.date.some(name => headers.includes(name)) &&
      aliases.amount.some(name => headers.includes(name)) &&
      aliases.direction.some(name => headers.includes(name));
  });
  if (headerIndex < 0) throw new Error("Could not find a transaction header row with date, amount and direction columns.");

  const headers = records[headerIndex].map(normalizeHeader);
  const columns = Object.fromEntries(
    (Object.keys(aliases) as Column[]).map(column => [
      column,
      headers.findIndex(header => aliases[column].includes(header))
    ])
  ) as Record<Column, number>;
  const data = records.slice(headerIndex + 1)
    .map((record, offset) => ({ record, rowNumber: headerIndex + offset + 2 }))
    .filter(({ record }) => record.some(value => value.trim()));
  if (data.length > 2000) throw new Error("This CSV has more than 2,000 rows. Split it into smaller files.");

  const parsed = data.flatMap(({ record, rowNumber }): CsvImportRow[] => {
    const get = (column: Column) => columns[column] < 0 ? "" : clean(record[columns[column]]);
    const date = get("date");
    if (!date) return [];

    const description = get("description");
    const sourceAccount = get("account");
    const sourceCategory = get("category");
    const tags = get("tags");
    const note = get("note");
    const amountMinor = parseAmount(get("amount"));
    const transactionAt = parseTransactionAt(date, get("time"));
    const direction = directionType(get("direction"));
    const expenseFlag = columns.expense < 0 ? null : parseFlag(get("expense"));
    const incomeFlag = columns.income < 0 ? null : parseFlag(get("income"));
    const messages: string[] = [];

    if (amountMinor === null) messages.push("Amount is missing, invalid, or outside the supported range.");
    if (transactionAt === null) messages.push("Date or time is invalid.");
    if (!direction) messages.push("Debit/credit direction is not recognized.");
    if (expenseFlag === true && incomeFlag === true) messages.push("A row cannot be both an expense and income.");

    let transactionType: "expense" | "income" | null = null;
    if (!messages.length) {
      if (expenseFlag === true) transactionType = "expense";
      else if (incomeFlag === true) transactionType = "income";
      else if (expenseFlag === false || incomeFlag === false) {
        return [{
          rowNumber, transactionType: direction, amountMinor, transactionAt, description, sourceAccount,
          sourceCategory, tags, note, sourceReference: null, status: "excluded",
          message: "Marked as neither an expense nor income in the source report."
        }];
      } else {
        transactionType = direction;
      }
      if (transactionType !== direction) messages.push("Expense/income flag conflicts with the debit/credit direction.");
    }

    if (messages.length || !transactionType || amountMinor === null || transactionAt === null) {
      return [{
        rowNumber, transactionType, amountMinor, transactionAt, description, sourceAccount, sourceCategory, tags, note,
        sourceReference: null, status: "error", message: messages.join(" ")
      }];
    }
    return [{
      rowNumber, transactionType, amountMinor, transactionAt, description, sourceAccount, sourceCategory, tags, note,
      sourceReference: null, status: "ready"
    }];
  });

  const occurrences = new Map<string, number>();
  const withReferences: CsvImportRow[] = [];
  for (const row of parsed) {
    if (row.status !== "ready") {
      withReferences.push(row);
      continue;
    }
    const source = data.find(item => item.rowNumber === row.rowNumber)?.record ?? [];
    const reference = columns.reference < 0 ? "" : clean(source[columns.reference]);
    const normalizedFields = [row.transactionAt, row.amountMinor, row.transactionType, row.description, row.sourceAccount, row.sourceCategory, row.tags, row.note]
      .map(value => String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim());
    const signature = reference
      ? `reference|${row.sourceAccount.toLowerCase()}|${reference.toLowerCase()}`
      : `row|${normalizedFields.join("|")}`;
    const occurrence = (occurrences.get(signature) ?? 0) + 1;
    occurrences.set(signature, occurrence);
    const sourceReference = await sha256(reference ? signature : `${signature}|${occurrence}`);
    withReferences.push({ ...row, sourceReference, possibleDuplicate: Boolean(reference && occurrence > 1) });
  }
  if (!withReferences.length) throw new Error("No transaction rows were found under the report header.");
  return withReferences;
}
