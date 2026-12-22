import type { db } from "./db.js";

type InstallmentDatabase = Pick<typeof db, "execute">;

export type NewInstallment = {
  id: string;
  userId: string;
  loanId: string;
  installmentNumber: number;
  dueDate: string;
  principalMinor: number;
  interestMinor: number;
  feeMinor: number;
  totalMinor: number;
  createdAt: string;
  updatedAt: string;
};

export async function insertInstallments(database: InstallmentDatabase, installments: NewInstallment[]) {
  if (!installments.length) return;
  const result = await database.execute("PRAGMA table_info(installments)");
  const columns = new Set(result.rows.map((row) => String(row.name)));
  const requiredColumns = ["id", "user_id", "loan_id", "installment_number", "due_date", "principal_minor", "interest_minor", "fee_minor", "total_minor", "paid_minor", "status", "created_at", "updated_at"];
  if (requiredColumns.some((column) => !columns.has(column))) {
    throw new Error("Installment schema migration is incomplete.");
  }

  for (const installment of installments) {
    const values: Record<string, string | number> = {
      id: installment.id,
      user_id: installment.userId,
      loan_id: installment.loanId,
      installment_number: installment.installmentNumber,
      due_date: installment.dueDate,
      principal_minor: installment.principalMinor,
      interest_minor: installment.interestMinor,
      fee_minor: installment.feeMinor,
      total_minor: installment.totalMinor,
      paid_minor: 0,
      status: "scheduled",
      created_at: installment.createdAt,
      updated_at: installment.updatedAt
    };
    const legacyValues: Record<string, number> = {
      scheduled_principal_minor: installment.principalMinor,
      scheduled_interest_minor: installment.interestMinor,
      scheduled_fees_minor: installment.feeMinor,
      scheduled_total_minor: installment.totalMinor,
      paid_total_minor: 0
    };
    for (const [column, value] of Object.entries(legacyValues)) {
      if (columns.has(column)) values[column] = value;
    }
    const entries = Object.entries(values).filter(([column]) => columns.has(column));
    await database.execute({
      sql: `INSERT INTO installments (${entries.map(([column]) => column).join(",")}) VALUES (${entries.map(() => "?").join(",")})`,
      args: entries.map(([, value]) => value)
    });
  }
}
