import { db } from "./db.js";

export async function migrate(database: typeof db = db) {
  await database.execute("PRAGMA foreign_keys = ON");
  await database.batch([
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL, password_hash TEXT,
      phone_number TEXT UNIQUE, phone_verified_at TEXT,
      default_currency TEXT NOT NULL DEFAULT 'INR', time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
      revoked_at TEXT, created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      platform TEXT, device_name TEXT, app_version TEXT,
      last_seen_at TEXT, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active'
    )`,
    `CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, account_type TEXT NOT NULL,
      institution_name TEXT, masked_account_number TEXT,
      link_method TEXT NOT NULL DEFAULT 'manual',
      ownership_confirmation_method TEXT, ownership_confirmed_at TEXT,
      currency TEXT NOT NULL DEFAULT 'INR', opening_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', idempotency_key TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(user_id,idempotency_key)
    )`,
    `CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id),
      name TEXT NOT NULL, category_type TEXT NOT NULL,
      icon TEXT, color TEXT, status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(user_id,name,category_type)
    )`,
    `CREATE TABLE IF NOT EXISTS chart_of_accounts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      account_code TEXT NOT NULL, account_name TEXT NOT NULL,
      account_class TEXT NOT NULL, normal_balance TEXT NOT NULL,
      linked_financial_account_id TEXT REFERENCES accounts(id),
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL,
      UNIQUE(user_id,account_code)
    )`,
    `CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      entry_number TEXT NOT NULL UNIQUE, description TEXT,
      effective_at TEXT NOT NULL, source_type TEXT NOT NULL,
      source_id TEXT, status TEXT NOT NULL DEFAULT 'posted',
      reversal_of_entry_id TEXT REFERENCES journal_entries(id),
      created_at TEXT NOT NULL, posted_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS journal_lines (
      id TEXT PRIMARY KEY, journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      ledger_account_id TEXT NOT NULL REFERENCES chart_of_accounts(id),
      debit_minor INTEGER NOT NULL DEFAULT 0, credit_minor INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL, description TEXT, created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      transaction_type TEXT NOT NULL, amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
      category_id TEXT REFERENCES categories(id), payee_id TEXT,
      description TEXT, transaction_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'posted', source_type TEXT NOT NULL DEFAULT 'manual',
      source_reference TEXT, idempotency_key TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(user_id,idempotency_key)
    )`,
    `CREATE TABLE IF NOT EXISTS opening_balances (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      account_id TEXT NOT NULL REFERENCES accounts(id),
      amount_minor INTEGER NOT NULL, effective_at TEXT NOT NULL,
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      created_at TEXT NOT NULL, UNIQUE(user_id,account_id)
    )`,
    `CREATE TABLE IF NOT EXISTS budgets (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, period_type TEXT NOT NULL,
      start_date TEXT NOT NULL, end_date TEXT NOT NULL,
      total_limit_minor INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
      alert_threshold INTEGER NOT NULL DEFAULT 90,
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS budget_categories (
      id TEXT PRIMARY KEY, budget_id TEXT NOT NULL REFERENCES budgets(id),
      category_id TEXT NOT NULL REFERENCES categories(id),
      limit_minor INTEGER NOT NULL, UNIQUE(budget_id,category_id)
    )`,
    `CREATE TABLE IF NOT EXISTS loans (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      account_id TEXT NOT NULL REFERENCES accounts(id),
      lender_name TEXT NOT NULL, loan_type TEXT NOT NULL,
      original_principal_minor INTEGER NOT NULL, interest_rate TEXT NOT NULL DEFAULT '0',
      start_date TEXT NOT NULL, tenure_months INTEGER,
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS installments (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      loan_id TEXT NOT NULL REFERENCES loans(id), installment_number INTEGER NOT NULL,
      due_date TEXT NOT NULL, principal_minor INTEGER NOT NULL,
      interest_minor INTEGER NOT NULL, fee_minor INTEGER NOT NULL DEFAULT 0,
      total_minor INTEGER NOT NULL, paid_minor INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'scheduled', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(loan_id,installment_number)
    )`,
    `CREATE TABLE IF NOT EXISTS credit_cards (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      account_id TEXT NOT NULL REFERENCES accounts(id),
      card_name TEXT NOT NULL, issuer TEXT, masked_card_number TEXT,
      credit_limit_minor INTEGER NOT NULL, statement_day INTEGER, due_day INTEGER,
      linked_payment_account_id TEXT REFERENCES accounts(id),
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS recurring_rules (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      transaction_type TEXT NOT NULL, amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
      category_id TEXT REFERENCES categories(id), frequency TEXT NOT NULL,
      interval_value INTEGER NOT NULL DEFAULT 1, start_date TEXT NOT NULL,
      end_date TEXT, next_occurrence TEXT NOT NULL,
      auto_post_policy TEXT NOT NULL DEFAULT 'manual_confirmation',
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, actor_id TEXT,
      entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      action TEXT NOT NULL, before_data TEXT, after_data TEXT,
      request_id TEXT, created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sync_operations (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT,
      idempotency_key TEXT NOT NULL, operation_type TEXT NOT NULL,
      request_hash TEXT, response_reference TEXT, status TEXT NOT NULL DEFAULT 'accepted',
      created_at TEXT NOT NULL, completed_at TEXT,
      UNIQUE(user_id,idempotency_key)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id,status)`,
    `CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON transactions(user_id,transaction_at)`,
    `CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(journal_entry_id)`,
    `CREATE INDEX IF NOT EXISTS idx_chart_accounts_linked_account ON chart_of_accounts(user_id,linked_financial_account_id)`,
    `CREATE INDEX IF NOT EXISTS idx_journal_lines_ledger_entry ON journal_lines(ledger_account_id,journal_entry_id)`
  ], "write");

  const userColumns = await database.execute("PRAGMA table_info(users)");
  const existingUserColumns = new Set(userColumns.rows.map((row) => String(row.name)));
  if (!existingUserColumns.has("phone_number")) {
    await database.execute("ALTER TABLE users ADD COLUMN phone_number TEXT");
  }
  if (!existingUserColumns.has("phone_verified_at")) {
    await database.execute("ALTER TABLE users ADD COLUMN phone_verified_at TEXT");
  }
  await database.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_number ON users(phone_number)");

  const accountColumns = await database.execute("PRAGMA table_info(accounts)");
  const existingAccountColumns = new Set(accountColumns.rows.map((row) => String(row.name)));
  if (!existingAccountColumns.has("link_method")) {
    await database.execute("ALTER TABLE accounts ADD COLUMN link_method TEXT NOT NULL DEFAULT 'manual'");
  }
  if (!existingAccountColumns.has("ownership_confirmation_method")) {
    await database.execute("ALTER TABLE accounts ADD COLUMN ownership_confirmation_method TEXT");
  }
  if (!existingAccountColumns.has("ownership_confirmed_at")) {
    await database.execute("ALTER TABLE accounts ADD COLUMN ownership_confirmed_at TEXT");
  }
  if (!existingAccountColumns.has("idempotency_key")) {
    await database.execute("ALTER TABLE accounts ADD COLUMN idempotency_key TEXT");
  }
  await database.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_user_idempotency_key ON accounts(user_id,idempotency_key)");

  const installmentColumns = await database.execute("PRAGMA table_info(installments)");
  const existingInstallmentColumns = new Set(installmentColumns.rows.map((row) => String(row.name)));
  const installmentColumnBackfills: string[] = [];
  for (const [currentColumn, legacyColumn] of [
    ["principal_minor", "scheduled_principal_minor"],
    ["interest_minor", "scheduled_interest_minor"],
    ["fee_minor", "scheduled_fees_minor"],
    ["total_minor", "scheduled_total_minor"],
    ["paid_minor", "paid_total_minor"]
  ] as const) {
    if (!existingInstallmentColumns.has(currentColumn)) {
      await database.execute(`ALTER TABLE installments ADD COLUMN ${currentColumn} INTEGER NOT NULL DEFAULT 0`);
      if (existingInstallmentColumns.has(legacyColumn)) {
        installmentColumnBackfills.push(`${currentColumn}=${legacyColumn}`);
      }
    }
  }
  if (installmentColumnBackfills.length) {
    await database.execute(`UPDATE installments SET ${installmentColumnBackfills.join(",")}`);
  }
}
