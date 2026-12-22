import { describe, expect, it } from "vitest";
import { parseAxioCsv, sourceAccountDetails, sourceAccountIdempotencyKey } from "./axioCsvImport";

const expenseRow = '"01-12-2026","11:51 AM","Cafe, Market","4,494.06","DR","Bank •• 1234","Yes","No","Food & Drinks","#Online","Lunch"';

function statement(rows: string[]) {
  return [
    '"Report","Personal expense report"',
    '"Name","Example User"',
    '"Phone","0000000000"',
    '"Email","example@example.test"',
    '"DATE","TIME","PLACE","AMOUNT","DR/CR","ACCOUNT","EXPENSE","INCOME","CATEGORY","TAGS","NOTE"',
    ...rows
  ].join("\r\n");
}

describe("Axio CSV import parser", () => {
  it("finds the transaction header after report metadata and normalizes rupee transactions", async () => {
    const rows = await parseAxioCsv(statement([
      expenseRow,
      '"02-12-2026","12:00 PM","Refund","150.00","CR","Bank •• 1234","No","Yes","Other income","","Returned item"',
      '"02-12-2026","01:00 PM","Own account transfer","1,000.00","CR","Bank •• 1234","No","No","Transfer","",""'
    ]));

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      rowNumber: 6,
      transactionType: "expense",
      amountMinor: 449406,
      transactionAt: "2026-12-01T06:21:00.000Z",
      description: "Cafe, Market",
      sourceAccount: "Bank •• 1234",
      sourceCategory: "Food & Drinks",
      tags: "#Online",
      note: "Lunch",
      status: "ready"
    });
    expect(rows[0].sourceReference).toMatch(/^[a-f\d]{64}$/);
    expect(rows[1]).toMatchObject({ transactionType: "income", amountMinor: 15000, status: "ready" });
    expect(rows[2]).toMatchObject({ status: "excluded", message: expect.stringContaining("neither an expense nor income") });
    expect(JSON.stringify(rows)).not.toContain("Example User");
    expect(JSON.stringify(rows)).not.toContain("0000000000");
    expect(JSON.stringify(rows)).not.toContain("example@example.test");
  });

  it("assigns distinct repeatable fingerprints to identical statement rows", async () => {
    const csv = statement([expenseRow, expenseRow]);
    const first = await parseAxioCsv(csv);
    const second = await parseAxioCsv(csv);

    expect(first[0].sourceReference).not.toBe(first[1].sourceReference);
    expect(first.map(row => row.sourceReference)).toEqual(second.map(row => row.sourceReference));
  });

  it("flags repeated explicit provider references for review", async () => {
    const csv = [
      '"DATE","AMOUNT","DR/CR","ACCOUNT","PLACE","REFERENCE"',
      '"03-12-2026","10.00","DR","Bank 1234","Cafe","txn-1"',
      '"03-12-2026","11.00","DR","Bank 1234","Cafe","txn-1"'
    ].join("\n");
    const rows = await parseAxioCsv(csv);

    expect(rows[0].sourceReference).toBe(rows[1].sourceReference);
    expect(rows[0].possibleDuplicate).toBe(false);
    expect(rows[1].possibleDuplicate).toBe(true);
  });

  it("accepts source-account columns and permits mapping when no account data is present", async () => {
    const sourceAccountRows=await parseAxioCsv([
      '"DATE","AMOUNT","DR/CR","SOURCE ACCOUNT","PLACE"',
      '"03-12-2026","10.00","DR","Kotak 6378","Cafe"'
    ].join("\n"));
    const rowsWithoutAccountData=await parseAxioCsv([
      '"DATE","AMOUNT","DR/CR","PLACE"',
      '"03-12-2026","10.00","DR","Cafe"'
    ].join("\n"));

    expect(sourceAccountRows[0]?.sourceAccount).toBe("Kotak 6378");
    expect(rowsWithoutAccountData[0]).toMatchObject({sourceAccount:"",status:"ready"});
  });

  it("masks imported source account numbers and generates stable account idempotency keys", async () => {
    expect(sourceAccountDetails("Kotak 1234567890")).toEqual({
      name:"Kotak ••••7890",
      institutionName:"Kotak",
      maskedAccountNumber:"••••7890"
    });
    expect(sourceAccountDetails("6378").name).toBe("Imported account ••••6378");
    expect(sourceAccountDetails("Bank x 1234").institutionName).toBe("Bank");
    expect(await sourceAccountIdempotencyKey("Kotak 6378")).toBe(await sourceAccountIdempotencyKey(" kotak   6378 "));
  });

  it("keeps malformed dated or priced rows visible as errors", async () => {
    const rows = await parseAxioCsv(statement([
      '"31-02-2026","11:51 AM","Bad date","10.00","DR","Bank •• 1234","Yes","No","Food","",""',
      '"03-12-2026","11:51 AM","Bad amount","5,55","DR","Bank •• 1234","Yes","No","Food","",""'
    ]));

    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.status === "error")).toBe(true);
    expect(rows[0].message).toContain("Date or time is invalid");
    expect(rows[1].message).toContain("Amount is missing, invalid");
  });

  it("rejects malformed CSV quoting and unsupported reports", async () => {
    await expect(parseAxioCsv('"unfinished')).rejects.toThrow("unfinished quoted field");
    await expect(parseAxioCsv("Date,Amount\n01-12-2026,20")).rejects.toThrow("Could not find a transaction header");
  });
});
