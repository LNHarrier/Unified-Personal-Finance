import {describe,it,expect} from "vitest";
import {createClient} from "@libsql/client";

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
});
