import {describe,it,expect} from "vitest";
import {createClient} from "@libsql/client";
import {insertInstallments} from "./installments.js";

process.env.DATABASE_URL="file::memory:?cache=private";
const {db}=await import("./db.js");
const {migrate}=await import("./schema.js");

describe("schema migrations",()=>{
  it("preserves existing credentials, phone verification and references during migration",async()=>{
    await db.execute("PRAGMA foreign_keys = ON");
    await db.execute(`CREATE TABLE users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
      phone_number TEXT UNIQUE, phone_verified_at TEXT,
      default_currency TEXT NOT NULL DEFAULT 'INR', time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`);
    await db.execute(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
      revoked_at TEXT, created_at TEXT NOT NULL
    )`);
    await db.execute(`CREATE TABLE accounts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, account_type TEXT NOT NULL, institution_name TEXT,
      masked_account_number TEXT, currency TEXT NOT NULL DEFAULT 'INR',
      opening_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      idempotency_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(user_id,idempotency_key)
    )`);
    await db.execute({
      sql:"INSERT INTO users (id,email,display_name,password_hash,phone_number,phone_verified_at,created_at,updated_at) VALUES ('user-1','legacy@example.com','Legacy User','hash','+14155550123','2026-01-02','2026-01-01','2026-01-01')",
      args:[]
    });
    await db.execute({
      sql:"INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES ('session-1','user-1','hash','2027-01-01','2026-01-01')",
      args:[]
    });
    await db.execute({
      sql:"INSERT INTO accounts (id,user_id,name,account_type,opening_date,created_at,updated_at) VALUES ('account-1','user-1','Source account','bank','2026-01-01','2026-01-01','2026-01-01')",
      args:[]
    });

    await migrate();

    const user=await db.execute({sql:"SELECT email,phone_number,phone_verified_at,password_hash FROM users WHERE id='user-1'",args:[]});
    const sessions=await db.execute({sql:"SELECT user_id FROM sessions WHERE id='session-1'",args:[]});
    const accounts=await db.execute({sql:"SELECT user_id,link_method,ownership_confirmed_at FROM accounts WHERE id='account-1'",args:[]});
    const columns=await db.execute("PRAGMA table_info(users)");
    const foreignKeyErrors=await db.execute("PRAGMA foreign_key_check");

    expect(user.rows[0]).toMatchObject({email:"legacy@example.com",phone_number:"+14155550123",phone_verified_at:"2026-01-02",password_hash:"hash"});
    expect(sessions.rows[0]?.user_id).toBe("user-1");
    expect(accounts.rows[0]).toMatchObject({user_id:"user-1",link_method:"manual",ownership_confirmed_at:null});
    expect(columns.rows.find(column=>column.name==="email")?.notnull).toBe(1);
    expect(columns.rows.find(column=>column.name==="phone_number")).toBeTruthy();
    expect(foreignKeyErrors.rows).toHaveLength(0);
  });

  it("adds contact columns to the original user schema without losing linked records",async()=>{
    const legacyDb=createClient({url:"file::memory:?cache=private"});
    try{
      await legacyDb.execute("PRAGMA foreign_keys = ON");
      await legacyDb.execute(`CREATE TABLE users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
        default_currency TEXT NOT NULL DEFAULT 'INR', time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`);
      await legacyDb.execute(`CREATE TABLE sessions (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
        revoked_at TEXT, created_at TEXT NOT NULL
      )`);
      await legacyDb.execute(`CREATE TABLE accounts (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        name TEXT NOT NULL, account_type TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
        opening_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`);
      await legacyDb.execute("INSERT INTO users (id,email,display_name,password_hash,created_at,updated_at) VALUES ('legacy-no-phone','legacy-no-phone@example.com','Legacy','hash','2026-01-01','2026-01-01')");
      await legacyDb.execute("INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES ('legacy-session','legacy-no-phone','legacy-token-hash','2027-01-01','2026-01-01')");
      await legacyDb.execute("INSERT INTO accounts (id,user_id,name,account_type,opening_date,created_at,updated_at) VALUES ('legacy-account','legacy-no-phone','Source account','bank','2026-01-01','2026-01-01','2026-01-01')");

      await migrate(legacyDb);

      const user=await legacyDb.execute("SELECT email,phone_number,phone_verified_at,password_hash FROM users WHERE id='legacy-no-phone'");
      const sessions=await legacyDb.execute("SELECT user_id FROM sessions WHERE id='legacy-session'");
      const accounts=await legacyDb.execute("SELECT user_id FROM accounts WHERE id='legacy-account'");
      const accountColumns=await legacyDb.execute("PRAGMA table_info(accounts)");
      const foreignKeyErrors=await legacyDb.execute("PRAGMA foreign_key_check");
      expect(user.rows[0]).toMatchObject({email:"legacy-no-phone@example.com",phone_number:null,phone_verified_at:null,password_hash:"hash"});
      expect(sessions.rows[0]?.user_id).toBe("legacy-no-phone");
      expect(accounts.rows[0]?.user_id).toBe("legacy-no-phone");
      expect(accountColumns.rows.some(column=>column.name==="idempotency_key")).toBe(true);
      expect(foreignKeyErrors.rows).toHaveLength(0);
      await legacyDb.execute({
        sql:"INSERT INTO accounts (id,user_id,name,account_type,currency,opening_date,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
        args:["keyed-account","legacy-no-phone","Keyed account","bank","INR","2026-01-01","account-key","2026-01-01","2026-01-01"]
      });
      await expect(legacyDb.execute({
        sql:"INSERT INTO accounts (id,user_id,name,account_type,currency,opening_date,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
        args:["duplicate-keyed-account","legacy-no-phone","Duplicate keyed account","bank","INR","2026-01-01","account-key","2026-01-01","2026-01-01"]
      })).rejects.toThrow(/UNIQUE/i);
      await legacyDb.execute("UPDATE users SET phone_number='+14155550123' WHERE id='legacy-no-phone'");
      await expect(legacyDb.execute({
        sql:"INSERT INTO users (id,email,display_name,password_hash,phone_number,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
        args:["duplicate-phone","duplicate@example.com","Duplicate","hash","+14155550123","2026-01-01","2026-01-01"]
      })).rejects.toThrow(/UNIQUE/i);
    }finally{
      await legacyDb.close();
    }
  });

  it("migrates legacy installment amounts and supports writes with the legacy schema",async()=>{
    const legacyDb=createClient({url:"file::memory:?cache=private"});
    try{
      await legacyDb.execute("PRAGMA foreign_keys = ON");
      await legacyDb.execute(`CREATE TABLE users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
        default_currency TEXT NOT NULL DEFAULT 'INR', time_zone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`);
      await legacyDb.execute(`CREATE TABLE accounts (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        name TEXT NOT NULL, account_type TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
        opening_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`);
      await legacyDb.execute(`CREATE TABLE loans (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        account_id TEXT NOT NULL REFERENCES accounts(id), lender_name TEXT NOT NULL,
        loan_type TEXT NOT NULL, original_principal_minor INTEGER NOT NULL,
        interest_rate TEXT NOT NULL DEFAULT '0', start_date TEXT NOT NULL,
        end_date TEXT, tenure_months INTEGER, status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`);
      await legacyDb.execute(`CREATE TABLE installments (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        loan_id TEXT NOT NULL REFERENCES loans(id), installment_number INTEGER NOT NULL,
        due_date TEXT NOT NULL, scheduled_principal_minor INTEGER NOT NULL,
        scheduled_interest_minor INTEGER NOT NULL, scheduled_fees_minor INTEGER NOT NULL DEFAULT 0,
        scheduled_total_minor INTEGER NOT NULL, paid_total_minor INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'scheduled', actual_payment_date TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(loan_id,installment_number)
      )`);
      await legacyDb.execute("INSERT INTO users (id,email,display_name,password_hash,created_at,updated_at) VALUES ('legacy-user','legacy@example.com','Legacy','hash','2026-01-01','2026-01-01')");
      await legacyDb.execute("INSERT INTO accounts (id,user_id,name,account_type,currency,opening_date,created_at,updated_at) VALUES ('legacy-account','legacy-user','Loan account','loan','INR','2026-01-01','2026-01-01','2026-01-01')");
      await legacyDb.execute("INSERT INTO loans (id,user_id,account_id,lender_name,loan_type,original_principal_minor,start_date,created_at,updated_at) VALUES ('legacy-loan','legacy-user','legacy-account','Legacy lender','personal',20000,'2026-01-01','2026-01-01','2026-01-01')");
      await legacyDb.execute("INSERT INTO installments (id,user_id,loan_id,installment_number,due_date,scheduled_principal_minor,scheduled_interest_minor,scheduled_fees_minor,scheduled_total_minor,paid_total_minor,created_at,updated_at) VALUES ('legacy-installment','legacy-user','legacy-loan',1,'2026-02-01',10000,500,100,10600,2000,'2026-01-01','2026-01-01')");

      await migrate(legacyDb);

      const migrated=await legacyDb.execute("SELECT principal_minor,interest_minor,fee_minor,total_minor,paid_minor FROM installments WHERE id='legacy-installment'");
      expect(migrated.rows[0]).toMatchObject({principal_minor:10000,interest_minor:500,fee_minor:100,total_minor:10600,paid_minor:2000});
      await insertInstallments(legacyDb,[{
        id:"new-legacy-installment",userId:"legacy-user",loanId:"legacy-loan",installmentNumber:2,
        dueDate:"2026-03-01",principalMinor:10000,interestMinor:400,feeMinor:50,totalMinor:10450,
        createdAt:"2026-01-01",updatedAt:"2026-01-01"
      }]);
      const written=await legacyDb.execute("SELECT scheduled_principal_minor,scheduled_interest_minor,scheduled_fees_minor,scheduled_total_minor,paid_total_minor,total_minor,paid_minor FROM installments WHERE id='new-legacy-installment'");
      expect(written.rows[0]).toMatchObject({scheduled_principal_minor:10000,scheduled_interest_minor:400,scheduled_fees_minor:50,scheduled_total_minor:10450,paid_total_minor:0,total_minor:10450,paid_minor:0});
      const reminderAmounts=await legacyDb.execute("SELECT total_minor-paid_minor AS remaining_minor FROM installments WHERE user_id='legacy-user' ORDER BY installment_number");
      expect(reminderAmounts.rows.map((row)=>Number(row.remaining_minor))).toEqual([8600,10450]);
      expect((await legacyDb.execute("PRAGMA foreign_key_check")).rows).toHaveLength(0);
    }finally{
      await legacyDb.close();
    }
  });
});
