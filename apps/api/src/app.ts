import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import bcrypt from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db.js";
import { migrate } from "./schema.js";
import { authenticate, changePasswordAndCreateSession, createSession } from "./auth.js";
import { config } from "./config.js";
import { LedgerError, validateJournal } from "./ledger.js";
import { registerApiMonitoring } from "./monitoring.js";
import { insertInstallments } from "./installments.js";

declare module "fastify" {
  interface FastifyRequest { finovaUser?: { sessionId:string; userId:string; email:string|null; phoneNumber:string|null; phoneVerifiedAt:string|null; displayName:string } }
}

const defaultCategories = [
  ["Salary","income"],["Business","income"],["Interest","income"],["Other income","income"],
  ["Housing","expense"],["Food","expense"],["Transport","expense"],["Shopping","expense"],
  ["Health","expense"],["Bills","expense"],["Entertainment","expense"],["Travel","expense"],["Other","expense"]
] as const;

const transactionRequestSchema=z.object({
  transactionType:z.enum(["income","expense"]),
  amountMinor:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency:z.string().regex(/^[A-Za-z]{3}$/).default("INR"),
  accountId:z.string().uuid(),
  categoryId:z.string().uuid().optional(),
  description:z.string().trim().max(500).optional(),
  transactionAt:z.iso.datetime().optional(),
  idempotencyKey:z.string().trim().min(1).max(128).optional(),
  sourceType:z.enum(["manual","sms","import"]).default("manual"),
  sourceReference:z.string().trim().min(1).max(128).optional()
}).superRefine((value,context)=>{
  if(value.sourceType==="sms"&&(!value.sourceReference||! /^[a-f\d]{64}$/i.test(value.sourceReference)))context.addIssue({code:"custom",path:["sourceReference"],message:"SMS source reference must be a SHA-256 fingerprint."});
  if(value.sourceType==="sms"&&value.idempotencyKey!==`sms:${value.sourceReference}`)context.addIssue({code:"custom",path:["idempotencyKey"],message:"SMS transactions require an idempotency key based on their source fingerprint."});
  if(value.sourceType==="import"&&(!value.sourceReference||! /^[a-f\d]{64}$/i.test(value.sourceReference)))context.addIssue({code:"custom",path:["sourceReference"],message:"Import source reference must be a SHA-256 fingerprint."});
  if(value.sourceType==="import"&&value.idempotencyKey!==`import:${value.sourceReference}`)context.addIssue({code:"custom",path:["idempotencyKey"],message:"Imported transactions require an idempotency key based on their source fingerprint."});
  if(value.sourceType==="manual"&&value.sourceReference)context.addIssue({code:"custom",path:["sourceReference"],message:"Source references require an SMS or import source."});
});

const transferRequestSchema=z.object({
  fromAccountId:z.string().uuid(),
  toAccountId:z.string().uuid(),
  amountMinor:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency:z.string().regex(/^[A-Za-z]{3}$/).default("INR"),
  description:z.string().trim().max(500).optional(),
  transactionAt:z.iso.datetime().optional(),
  idempotencyKey:z.string().trim().min(1).max(128)
});

const securePasswordSchema=z.string().min(12).max(128).refine(
  (password)=>Buffer.byteLength(password,"utf8")<=72,
  {message:"Password must not exceed 72 UTF-8 bytes."}
);
const reportDateRangeSchema=z.object({from:z.iso.date().optional(),to:z.iso.date().optional()}).superRefine((value,context)=>{
  if(value.from&&value.to&&value.from>value.to)context.addIssue({code:"custom",path:["to"],message:"The end date must not be before the start date."});
});

function addDateDays(date:string,days:number){
  const value=new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate()+days);
  return value.toISOString().slice(0,10);
}

function localMidnightUtc(date:string,timeZone:string){
  const [year,month,day]=date.split("-").map(Number);
  const target=Date.UTC(year,month-1,day);
  const formatter=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  let candidate=target;
  for(let attempt=0;attempt<4;attempt++){
    const parts=new Map(formatter.formatToParts(new Date(candidate)).map(part=>[part.type,part.value]));
    const observed=Date.UTC(Number(parts.get("year")),Number(parts.get("month"))-1,Number(parts.get("day")),Number(parts.get("hour")),Number(parts.get("minute")),Number(parts.get("second")));
    const adjustment=target-observed;
    if(adjustment===0)return new Date(candidate).toISOString();
    candidate+=adjustment;
  }
  throw new Error(`Unable to calculate local date boundary for ${timeZone}.`);
}

async function ensureCategories(userId:string) {
  const now=new Date().toISOString();
  for (const [name,type] of defaultCategories) {
    await db.execute({sql:"INSERT OR IGNORE INTO categories (id,user_id,name,category_type,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",args:[randomUUID(),userId,name,type,"active",now,now]});
  }
}

async function initializeUser(userId:string,now:string,profile:{email:string;phoneNumber:string;displayName:string;passwordHash:string}) {
  await db.batch([
    {sql:"INSERT INTO users (id,email,display_name,password_hash,phone_number,phone_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,NULL,?,?)",args:[userId,profile.email,profile.displayName,profile.passwordHash,profile.phoneNumber,now,now]},
    {sql:"INSERT INTO chart_of_accounts (id,user_id,account_code,account_name,account_class,normal_balance,status,created_at) VALUES (?,?,?,?,?,?,'active',?)",args:[randomUUID(),userId,"equity","Opening Equity","equity","credit",now]},
    {sql:"INSERT INTO chart_of_accounts (id,user_id,account_code,account_name,account_class,normal_balance,status,created_at) VALUES (?,?,?,?,?,?,'active',?)",args:[randomUUID(),userId,"income","Income","income","credit",now]},
    {sql:"INSERT INTO chart_of_accounts (id,user_id,account_code,account_name,account_class,normal_balance,status,created_at) VALUES (?,?,?,?,?,?,'active',?)",args:[randomUUID(),userId,"expense","Expense","expense","debit",now]},
    ...defaultCategories.map(([name,type])=>({
      sql:"INSERT OR IGNORE INTO categories (id,user_id,name,category_type,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
      args:[randomUUID(),userId,name,type,"active",now,now]
    }))
  ],"write");
}

async function accountContext(userId:string,accountId:string) {
  return db.execute({sql:`SELECT a.*,coa.id AS ledger_id,coa.normal_balance AS ledger_normal_balance
    FROM accounts a JOIN chart_of_accounts coa ON coa.linked_financial_account_id=a.id
    WHERE a.id=? AND a.user_id=? AND a.status='active' LIMIT 1`,args:[accountId,userId]});
}

async function postJournal(userId:string,description:string,effectiveAt:string,sourceType:string,sourceId:string,lines:Array<{ledgerAccountId:string;debitMinor:bigint;creditMinor:bigint}>,currency:string) {
  validateJournal(lines);
  const now=new Date().toISOString();
  const entryId=randomUUID();
  const entryNumber=`JE-${now.replace(/\D/g,"").slice(0,16)}-${randomUUID().slice(0,8)}`;
  await db.execute({sql:"INSERT INTO journal_entries (id,user_id,entry_number,description,effective_at,source_type,source_id,status,created_at,posted_at) VALUES (?,?,?,?,?,?,?,?,?,?)",args:[entryId,userId,entryNumber,description,effectiveAt,sourceType,sourceId,"posted",now,now]});
  for (const line of lines) await db.execute({sql:"INSERT INTO journal_lines (id,journal_entry_id,ledger_account_id,debit_minor,credit_minor,currency,description,created_at) VALUES (?,?,?,?,?,?,?,?)",args:[randomUUID(),entryId,line.ledgerAccountId,Number(line.debitMinor),Number(line.creditMinor),currency,description,now]});
  return {entryId,entryNumber};
}

export async function createApp() {
  await migrate();
  const app=Fastify({logger:false,genReqId:()=>randomUUID()});
  await app.register(cors,{origin:config.corsOrigins,credentials:false,exposedHeaders:["x-correlation-id"]});
  await app.register(rateLimit,{max:300,timeWindow:"1 minute"});
  registerApiMonitoring(app);

  app.setErrorHandler((error,request,reply)=>{
    const status=error instanceof z.ZodError?400:error instanceof LedgerError?400:(error as {statusCode?:number}).statusCode??500;
    const message=status>=500?"An unexpected server error occurred.":error instanceof Error?error.message:"Unexpected error";
    reply.status(status).send({code:status===400?"VALIDATION_ERROR":status===401?"UNAUTHORIZED":status===404?"NOT_FOUND":status===409?"CONFLICT":"INTERNAL_ERROR",message,requestId:request.id});
  });

  app.addHook("onRequest",async(request,reply)=>{
    const path=request.url.split("?")[0];
    if (path==="/health" || path==="/api/v1/auth/register" || path==="/api/v1/auth/login") return;
    const auth=request.headers.authorization;
    if (!auth?.startsWith("Bearer ")) return reply.code(401).send({code:"UNAUTHORIZED",message:"Authentication required.",requestId:request.id});
    const user=await authenticate(auth.slice(7));
    if (!user) return reply.code(401).send({code:"UNAUTHORIZED",message:"Invalid or expired session.",requestId:request.id});
    request.finovaUser=user;
  });

  app.get("/health",async()=>({status:"ok"}));

  app.post("/api/v1/auth/register",{
    config:{rateLimit:{max:5,timeWindow:"15 minutes"}}
  },async(request,reply)=>{
    const body=z.object({
      email:z.string().trim().email().max(254),
      phoneNumber:z.string().regex(/^\+[1-9]\d{7,14}$/,"Enter a mobile number in international E.164 format."),
      displayName:z.string().trim().min(1).max(100),
      password:securePasswordSchema
    }).parse(request.body);
    const email=body.email.toLowerCase();
    const existing=await db.execute({sql:"SELECT id FROM users WHERE lower(email)=? OR phone_number=?",args:[email,body.phoneNumber]});
    if(existing.rows.length)return reply.code(409).send({code:"ACCOUNT_ALREADY_EXISTS",message:"An account with this email or mobile number already exists.",requestId:request.id});
    const id=randomUUID(),now=new Date().toISOString();
    const passwordHash=await bcrypt.hash(body.password,12);
    try {
      await initializeUser(id,now,{email,phoneNumber:body.phoneNumber,displayName:body.displayName,passwordHash});
    } catch(error) {
      if (String(error).toLowerCase().includes("unique")) return reply.code(409).send({code:"ACCOUNT_ALREADY_EXISTS",message:"An account with this email or mobile number already exists.",requestId:request.id});
      throw error;
    }
    const session=await createSession(id);
    return reply.code(201).send({user:{id,email,phoneNumber:body.phoneNumber,displayName:body.displayName},token:session.token,expiresAt:session.expiresAt});
  });

  app.post("/api/v1/auth/login",{
    config:{rateLimit:{max:10,timeWindow:"15 minutes"}}
  },async(request,reply)=>{
    const body=z.object({email:z.string().trim().email(),password:z.string()}).parse(request.body);
    const result=await db.execute({sql:"SELECT id,email,display_name,password_hash,status FROM users WHERE email=?",args:[body.email.toLowerCase()]});
    if (!result.rows.length || result.rows[0].status!== "active" || !result.rows[0].password_hash || !await bcrypt.compare(body.password,String(result.rows[0].password_hash))) return reply.code(401).send({code:"INVALID_CREDENTIALS",message:"Invalid email or password.",requestId:request.id});
    const row=result.rows[0];
    const session=await createSession(String(row.id));
    return {user:{id:String(row.id),email:String(row.email),displayName:String(row.display_name)},token:session.token,expiresAt:session.expiresAt};
  });

  app.post("/api/v1/auth/logout",async(request)=>{
    await db.execute({sql:"UPDATE sessions SET revoked_at=? WHERE id=? AND user_id=?",args:[new Date().toISOString(),request.finovaUser!.sessionId,request.finovaUser!.userId]});
    return {status:"logged_out"};
  });

  app.get("/api/v1/users/me",async(request)=>({user:{id:request.finovaUser!.userId,email:request.finovaUser!.email,phoneNumber:request.finovaUser!.phoneNumber,phoneVerified:!!request.finovaUser!.phoneVerifiedAt,displayName:request.finovaUser!.displayName}}));

  app.post("/api/v1/users/me/password/change",{
    config:{rateLimit:{max:5,timeWindow:"15 minutes"}}
  },async(request,reply)=>{
    const body=z.object({
      currentPassword:z.string().min(1).max(128),
      newPassword:securePasswordSchema
    }).superRefine((value,context)=>{
      if(value.currentPassword===value.newPassword)context.addIssue({code:"custom",path:["newPassword"],message:"Choose a password different from your current password."});
    }).parse(request.body);
    const result=await db.execute({
      sql:"SELECT password_hash FROM users WHERE id=? AND status='active'",
      args:[request.finovaUser!.userId]
    });
    const currentHash=result.rows[0]?.password_hash;
    if(!currentHash||!await bcrypt.compare(body.currentPassword,String(currentHash))){
      return reply.code(401).send({code:"INVALID_CREDENTIALS",message:"Current password is incorrect.",requestId:request.id});
    }
    const newHash=await bcrypt.hash(body.newPassword,12);
    const session=await changePasswordAndCreateSession(request.finovaUser!.userId,String(currentHash),newHash);
    if(!session)return reply.code(409).send({code:"PASSWORD_CHANGED",message:"Your password changed in another request. Sign in again.",requestId:request.id});
    return {token:session.token,expiresAt:session.expiresAt};
  });

  app.post("/api/v1/users/me/phone/link",{
    config:{rateLimit:{max:10,timeWindow:"15 minutes"}}
  },async(request,reply)=>{
    const body=z.object({
      phoneNumber:z.string().regex(/^\+[1-9]\d{7,14}$/,"Enter a mobile number in international E.164 format."),
      password:z.string().min(1).max(128)
    }).parse(request.body);
    const result=await db.execute({
      sql:"SELECT password_hash FROM users WHERE id=? AND status='active'",
      args:[request.finovaUser!.userId]
    });
    if(!result.rows.length||!result.rows[0].password_hash||!await bcrypt.compare(body.password,String(result.rows[0].password_hash))){
      return reply.code(401).send({code:"INVALID_CREDENTIALS",message:"Current password is incorrect.",requestId:request.id});
    }
    const now=new Date().toISOString();
    try{
      await db.execute({
        sql:"UPDATE users SET phone_number=?,phone_verified_at=NULL,updated_at=? WHERE id=?",
        args:[body.phoneNumber,now,request.finovaUser!.userId]
      });
    }catch(error){
      if(String(error).toLowerCase().includes("unique")){
        return reply.code(409).send({code:"PHONE_ALREADY_LINKED",message:"This mobile number is already associated with another account.",requestId:request.id});
      }
      throw error;
    }
    return {user:{id:request.finovaUser!.userId,phoneNumber:body.phoneNumber,phoneVerified:false}};
  });

  app.get("/api/v1/accounts",async(request)=>{
    const user=request.finovaUser!;
    const result=await db.execute({sql:`SELECT a.id,a.name,a.account_type,a.institution_name,a.masked_account_number,a.link_method,a.ownership_confirmation_method,a.ownership_confirmed_at,a.currency,a.opening_date,a.status,a.created_at,
      COALESCE((
        SELECT SUM(CASE WHEN c.normal_balance='debit' THEN jl.debit_minor-jl.credit_minor ELSE jl.credit_minor-jl.debit_minor END)
        FROM chart_of_accounts c
        JOIN journal_lines jl ON jl.ledger_account_id=c.id
        JOIN journal_entries je ON je.id=jl.journal_entry_id AND je.user_id=a.user_id AND je.status='posted'
        WHERE c.user_id=a.user_id AND c.linked_financial_account_id=a.id
      ),0) AS balanceMinor
      FROM accounts a WHERE a.user_id=? AND a.status='active' ORDER BY a.created_at DESC`,args:[user.userId]});
    return {items:result.rows};
  });

  app.post("/api/v1/accounts",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({name:z.string().trim().min(1).max(100),accountType:z.enum(["bank","cash","credit_card","loan","investment"]),institutionName:z.string().trim().max(100).optional(),maskedAccountNumber:z.string().trim().regex(/^[xX*•· -]*\d{4}$/).optional(),linkMethod:z.enum(["manual","sms"]).default("manual"),ownershipConfirmed:z.literal(true),currency:z.string().length(3).default("INR"),openingDate:z.iso.datetime().default(()=>new Date().toISOString()),openingBalanceMinor:z.number().int().optional(),idempotencyKey:z.string().trim().min(1).max(128).optional()}).parse(request.body);
    if (body.idempotencyKey) {
      const existing=await db.execute({sql:"SELECT id FROM accounts WHERE user_id=? AND idempotency_key=?",args:[user.userId,body.idempotencyKey]});
      if (existing.rows.length) return reply.send({id:String(existing.rows[0].id),duplicate:true});
    }
    if(body.maskedAccountNumber&&body.institutionName){
      const existing=await db.execute({sql:"SELECT id FROM accounts WHERE user_id=? AND status='active' AND account_type=? AND lower(institution_name)=lower(?) AND masked_account_number=?",args:[user.userId,body.accountType,body.institutionName,body.maskedAccountNumber]});
      if(existing.rows.length)return reply.send({id:String(existing.rows[0].id),duplicate:true});
    }
    const now=new Date().toISOString(),accountId=randomUUID(),ledgerId=randomUUID();
    await db.execute({sql:"INSERT INTO accounts (id,user_id,name,account_type,institution_name,masked_account_number,link_method,ownership_confirmation_method,ownership_confirmed_at,currency,opening_date,status,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",args:[accountId,user.userId,body.name,body.accountType,body.institutionName??null,body.maskedAccountNumber?.replace(/\s/g,"")??null,body.linkMethod,"user_attestation",now,body.currency.toUpperCase(),body.openingDate,"active",body.idempotencyKey??null,now,now]});
    const liability=body.accountType==="credit_card"||body.accountType==="loan";
    await db.execute({sql:"INSERT INTO chart_of_accounts (id,user_id,account_code,account_name,account_class,normal_balance,linked_financial_account_id,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)",args:[ledgerId,user.userId,`account:${accountId}`,body.name,liability?"liability":"asset",liability?"credit":"debit",accountId,"active",now]});
    if (body.openingBalanceMinor) {
      const amount=body.openingBalanceMinor>0?BigInt(body.openingBalanceMinor):-BigInt(body.openingBalanceMinor);
      const equity=await db.execute({sql:"SELECT id FROM chart_of_accounts WHERE user_id=? AND account_class='equity' LIMIT 1",args:[user.userId]});
      if (!equity.rows.length) throw new LedgerError("Opening equity account is missing.");
      const entryId=randomUUID(),openingId=randomUUID();
      const entryNumber=`JE-${now.replace(/\D/g,"").slice(0,16)}-${randomUUID().slice(0,8)}`;
      const normalBalance=liability?"credit":"debit";
      const accountDebit=body.openingBalanceMinor>0?normalBalance==="debit":normalBalance==="credit";
      const lines=accountDebit
        ? [{ledgerAccountId:ledgerId,debitMinor:amount,creditMinor:0n},{ledgerAccountId:String(equity.rows[0].id),debitMinor:0n,creditMinor:amount}]
        : [{ledgerAccountId:String(equity.rows[0].id),debitMinor:amount,creditMinor:0n},{ledgerAccountId:ledgerId,debitMinor:0n,creditMinor:amount}];
      validateJournal(lines);
      await db.execute({sql:"INSERT INTO journal_entries (id,user_id,entry_number,description,effective_at,source_type,source_id,status,created_at,posted_at) VALUES (?,?,?,?,?,?,?,?,?,?)",args:[entryId,user.userId,entryNumber,"Opening balance",body.openingDate,"opening_balance",openingId,"posted",now,now]});
      for (const line of lines) await db.execute({sql:"INSERT INTO journal_lines (id,journal_entry_id,ledger_account_id,debit_minor,credit_minor,currency,description,created_at) VALUES (?,?,?,?,?,?,?,?)",args:[randomUUID(),entryId,line.ledgerAccountId,Number(line.debitMinor),Number(line.creditMinor),body.currency.toUpperCase(),"Opening balance",now]});
      await db.execute({sql:"INSERT INTO opening_balances (id,user_id,account_id,amount_minor,effective_at,journal_entry_id,created_at) VALUES (?,?,?,?,?,?,?)",args:[openingId,user.userId,accountId,body.openingBalanceMinor,body.openingDate,entryId,now]});
    }
    return reply.code(201).send({id:accountId,duplicate:false});
  });

  app.get("/api/v1/accounts/:id/balance",async(request)=>{
    const user=request.finovaUser!;
    const params=z.object({id:z.string().uuid()}).parse(request.params);
    const context=await accountContext(user.userId,params.id);
    if (!context.rows.length) throw new LedgerError("Account not found.");
    const row=context.rows[0];
    const result=await db.execute({sql:`SELECT COALESCE(SUM(jl.debit_minor),0) debit,COALESCE(SUM(jl.credit_minor),0) credit
      FROM journal_lines jl JOIN journal_entries je ON je.id=jl.journal_entry_id
      WHERE jl.ledger_account_id=? AND je.status='posted' AND je.user_id=?`,args:[String(row.ledger_id),user.userId]});
    const debit=Number(result.rows[0]?.debit??0),credit=Number(result.rows[0]?.credit??0);
    const balanceMinor=row.ledger_normal_balance==="debit"?debit-credit:credit-debit;
    return {accountId:params.id,balanceMinor,currency:String(row.currency)};
  });

  app.get("/api/v1/categories",async(request)=>{
    const user=request.finovaUser!;
    await ensureCategories(user.userId);
    const result=await db.execute({sql:"SELECT id,name,category_type,status FROM categories WHERE (user_id=? OR user_id IS NULL) AND status='active' ORDER BY category_type,name",args:[user.userId]});
    return {items:result.rows};
  });

  app.post("/api/v1/categories",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({name:z.string().trim().min(1).max(100),categoryType:z.enum(["income","expense"]),color:z.string().optional(),icon:z.string().optional()}).parse(request.body);
    const id=randomUUID(),now=new Date().toISOString();
    await db.execute({sql:"INSERT INTO categories (id,user_id,name,category_type,icon,color,status,created_at,updated_at) VALUES (?,?,?,?,?,?, 'active',?,?)",args:[id,user.userId,body.name,body.categoryType,body.icon??null,body.color??null,now,now]});
    return reply.code(201).send({id,name:body.name,categoryType:body.categoryType});
  });

  app.post("/api/v1/transactions",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=transactionRequestSchema.parse(request.body);
    const currency=body.currency.toUpperCase();
    const transactionAt=body.transactionAt??new Date().toISOString();
    const matchesExisting=(row:object)=>{
      const value=(key:string)=>Reflect.get(row,key);
      return String(value("transaction_type"))===body.transactionType&&Number(value("amount_minor"))===body.amountMinor&&
        String(value("currency"))===currency&&String(value("account_id"))===body.accountId&&
        (value("category_id")??null)===(body.categoryId??null)&&(value("description")??null)===(body.description??null)&&
        (!body.transactionAt||String(value("transaction_at"))===body.transactionAt)&&String(value("source_type"))===body.sourceType&&
        (value("source_reference")??null)===(body.sourceReference??null);
    };
    if (body.idempotencyKey) {
      const existing=await db.execute({sql:"SELECT id,journal_entry_id,transaction_type,amount_minor,currency,account_id,category_id,description,transaction_at,source_type,source_reference FROM transactions WHERE user_id=? AND idempotency_key=?",args:[user.userId,body.idempotencyKey]});
      if (existing.rows.length) {
        if(!matchesExisting(existing.rows[0]))return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT",message:"This idempotency key was already used for a different transaction.",requestId:request.id});
        return reply.send({id:String(existing.rows[0].id),journalEntryId:String(existing.rows[0].journal_entry_id),duplicate:true});
      }
    }
    const account=await accountContext(user.userId,body.accountId);
    if (!account.rows.length) throw new LedgerError("Account not found.");
    if (String(account.rows[0].currency)!==currency) throw new LedgerError("Transaction currency must match the account.");
    if (body.categoryId) {
      const category=await db.execute({sql:"SELECT id FROM categories WHERE id=? AND (user_id=? OR user_id IS NULL) AND category_type=? AND status='active'",args:[body.categoryId,user.userId,body.transactionType]});
      if (!category.rows.length) throw new LedgerError("Category is invalid.");
    }
    const typeLedger=await db.execute({sql:"SELECT id FROM chart_of_accounts WHERE user_id=? AND account_class=? LIMIT 1",args:[user.userId,body.transactionType==="income"?"income":"expense"]});
    if (!typeLedger.rows.length) throw new LedgerError("Type ledger is missing.");
    const amount=BigInt(body.amountMinor),accountLedger=String(account.rows[0].ledger_id),typeLedgerId=String(typeLedger.rows[0].id);
    const lines=body.transactionType==="income"
      ? [{ledgerAccountId:accountLedger,debitMinor:amount,creditMinor:0n},{ledgerAccountId:typeLedgerId,debitMinor:0n,creditMinor:amount}]
      : [{ledgerAccountId:typeLedgerId,debitMinor:amount,creditMinor:0n},{ledgerAccountId:accountLedger,debitMinor:0n,creditMinor:amount}];
    validateJournal(lines);
    const id=randomUUID(),entryId=randomUUID(),now=new Date().toISOString();
    const entryNumber=`JE-${now.replace(/\D/g,"").slice(0,16)}-${randomUUID().slice(0,8)}`;
    const statements=[
      {sql:"INSERT INTO journal_entries (id,user_id,entry_number,description,effective_at,source_type,source_id,status,created_at,posted_at) VALUES (?,?,?,?,?,?,?,?,?,?)",args:[entryId,user.userId,entryNumber,body.description??body.transactionType,transactionAt,body.sourceType,body.sourceReference??id,"posted",now,now]},
      ...lines.map(line=>({sql:"INSERT INTO journal_lines (id,journal_entry_id,ledger_account_id,debit_minor,credit_minor,currency,description,created_at) VALUES (?,?,?,?,?,?,?,?)",args:[randomUUID(),entryId,line.ledgerAccountId,Number(line.debitMinor),Number(line.creditMinor),currency,body.description??body.transactionType,now]})),
      {sql:"INSERT INTO transactions (id,user_id,journal_entry_id,transaction_type,amount_minor,currency,account_id,category_id,description,transaction_at,status,source_type,source_reference,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",args:[id,user.userId,entryId,body.transactionType,body.amountMinor,currency,body.accountId,body.categoryId??null,body.description??null,transactionAt,"posted",body.sourceType,body.sourceReference??null,body.idempotencyKey??null,now,now]},
      {sql:"INSERT INTO audit_log (id,user_id,actor_id,entity_type,entity_id,action,after_data,request_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)",args:[randomUUID(),user.userId,user.userId,"transaction",id,"posted",JSON.stringify({transactionType:body.transactionType,amountMinor:body.amountMinor,accountId:body.accountId,sourceType:body.sourceType,sourceReference:body.sourceReference??null}),request.id,now]}
    ];
    try {
      await db.batch(statements,"write");
    } catch(error) {
      if(body.idempotencyKey){
        const existing=await db.execute({sql:"SELECT id,journal_entry_id,transaction_type,amount_minor,currency,account_id,category_id,description,transaction_at,source_type,source_reference FROM transactions WHERE user_id=? AND idempotency_key=?",args:[user.userId,body.idempotencyKey]});
        if(existing.rows.length){
          if(!matchesExisting(existing.rows[0]))return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT",message:"This idempotency key was already used for a different transaction.",requestId:request.id});
          return reply.send({id:String(existing.rows[0].id),journalEntryId:String(existing.rows[0].journal_entry_id),duplicate:true});
        }
      }
      throw error;
    }
    return reply.code(201).send({id,journalEntryId:entryId,duplicate:false});
  });

  app.post("/api/v1/transfers",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=transferRequestSchema.parse(request.body);
    const currency=body.currency.toUpperCase();
    if (body.fromAccountId===body.toAccountId) throw new LedgerError("Transfer accounts must be different.");
    const matchesExisting=(row:object)=>{
      const value=(key:string)=>Reflect.get(row,key);
      return String(value("transaction_type"))==="transfer"&&Number(value("amount_minor"))===body.amountMinor&&
        String(value("currency"))===currency&&String(value("account_id"))===body.fromAccountId&&
        String(value("source_reference"))===body.toAccountId&&(value("description")??null)===(body.description??"Account transfer")&&
        (!body.transactionAt||String(value("transaction_at"))===body.transactionAt);
    };
    const findExisting=()=>db.execute({sql:"SELECT id,journal_entry_id,transaction_type,amount_minor,currency,account_id,source_reference,description,transaction_at FROM transactions WHERE user_id=? AND idempotency_key=?",args:[user.userId,body.idempotencyKey]});
    const existing=await findExisting();
    if(existing.rows.length){
      if(!matchesExisting(existing.rows[0]))return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT",message:"This idempotency key was already used for a different transfer.",requestId:request.id});
      return reply.send({id:String(existing.rows[0].id),journalEntryId:String(existing.rows[0].journal_entry_id),duplicate:true});
    }
    const from=await accountContext(user.userId,body.fromAccountId),to=await accountContext(user.userId,body.toAccountId);
    if (!from.rows.length||!to.rows.length) throw new LedgerError("Transfer account not found.");
    if (String(from.rows[0].currency)!==currency||String(to.rows[0].currency)!==currency) throw new LedgerError("Transfer accounts must use the same currency.");
    const amount=BigInt(body.amountMinor);
    const id=randomUUID(),entryId=randomUUID(),now=new Date().toISOString(),transactionAt=body.transactionAt??now;
    const entryNumber=`JE-${now.replace(/\D/g,"").slice(0,16)}-${randomUUID().slice(0,8)}`;
    const statements=[
      {sql:"INSERT INTO journal_entries (id,user_id,entry_number,description,effective_at,source_type,source_id,status,created_at,posted_at) VALUES (?,?,?,?,?,?,?,?,?,?)",args:[entryId,user.userId,entryNumber,body.description??"Account transfer",transactionAt,"transfer",id,"posted",now,now]},
      {sql:"INSERT INTO journal_lines (id,journal_entry_id,ledger_account_id,debit_minor,credit_minor,currency,description,created_at) VALUES (?,?,?,?,?,?,?,?)",args:[randomUUID(),entryId,String(to.rows[0].ledger_id),Number(amount),0,currency,body.description??"Account transfer",now]},
      {sql:"INSERT INTO journal_lines (id,journal_entry_id,ledger_account_id,debit_minor,credit_minor,currency,description,created_at) VALUES (?,?,?,?,?,?,?,?)",args:[randomUUID(),entryId,String(from.rows[0].ledger_id),0,Number(amount),currency,body.description??"Account transfer",now]},
      {sql:"INSERT INTO transactions (id,user_id,journal_entry_id,transaction_type,amount_minor,currency,account_id,description,transaction_at,status,source_type,source_reference,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",args:[id,user.userId,entryId,"transfer",body.amountMinor,currency,body.fromAccountId,body.description??"Account transfer",transactionAt,"posted","transfer",body.toAccountId,body.idempotencyKey,now,now]},
      {sql:"INSERT INTO audit_log (id,user_id,actor_id,entity_type,entity_id,action,after_data,request_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)",args:[randomUUID(),user.userId,user.userId,"transaction",id,"posted",JSON.stringify({transactionType:"transfer",amountMinor:body.amountMinor,fromAccountId:body.fromAccountId,toAccountId:body.toAccountId}),request.id,now]}
    ];
    try {
      await db.batch(statements,"write");
    } catch(error) {
      const raced=await findExisting();
      if(raced.rows.length){
        if(!matchesExisting(raced.rows[0]))return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT",message:"This idempotency key was already used for a different transfer.",requestId:request.id});
        return reply.send({id:String(raced.rows[0].id),journalEntryId:String(raced.rows[0].journal_entry_id),duplicate:true});
      }
      throw error;
    }
    return reply.code(201).send({id,journalEntryId:entryId,duplicate:false});
  });

  app.get("/api/v1/reports/summary",async(request)=>{
    const user=request.finovaUser!;
    const range=reportDateRangeSchema.parse(request.query);
    const profile=await db.execute({sql:"SELECT default_currency,time_zone FROM users WHERE id=?",args:[user.userId]});
    const currency=String(profile.rows[0]?.default_currency??"INR").toUpperCase();
    const timeZone=String(profile.rows[0]?.time_zone??"Asia/Kolkata");
    const from=range.from?localMidnightUtc(range.from,timeZone):null;
    const to=range.to?localMidnightUtc(addDateDays(range.to,1),timeZone):null;
    const dateCondition="AND (? IS NULL OR julianday(transaction_at)>=julianday(?)) AND (? IS NULL OR julianday(transaction_at)<julianday(?))";
    const dateArgs=[from,from,to,to];
    const [income,expense,accountBalances]=await Promise.all([
      db.execute({sql:`SELECT COALESCE(SUM(amount_minor),0) AS total FROM transactions WHERE user_id=? AND currency=? AND transaction_type='income' AND status='posted' ${dateCondition}`,args:[user.userId,currency,...dateArgs]}),
      db.execute({sql:`SELECT COALESCE(SUM(amount_minor),0) AS total FROM transactions WHERE user_id=? AND currency=? AND transaction_type='expense' AND status='posted' ${dateCondition}`,args:[user.userId,currency,...dateArgs]}),
      db.execute({sql:`SELECT c.normal_balance,
        COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_minor ELSE 0 END),0) AS debit,
        COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_minor ELSE 0 END),0) AS credit
        FROM accounts a
        JOIN chart_of_accounts c ON c.user_id=a.user_id AND c.linked_financial_account_id=a.id
        LEFT JOIN journal_lines jl ON jl.ledger_account_id=c.id
        LEFT JOIN journal_entries je ON je.id=jl.journal_entry_id AND je.user_id=a.user_id AND je.status='posted'
        WHERE a.user_id=? AND a.status='active' AND a.currency=?
        GROUP BY c.id,c.normal_balance`,args:[user.userId,currency]})
    ]);
    let assets=0,liabilities=0;
    for (const row of accountBalances.rows) {
      const debit=Number(row.debit),credit=Number(row.credit);
      const balance=row.normal_balance==="debit"?debit-credit:credit-debit;
      if (row.normal_balance==="credit") liabilities+=balance; else assets+=balance;
    }
    return {currency,incomeMinor:Number(income.rows[0]?.total??0),expenseMinor:Number(expense.rows[0]?.total??0),assetsMinor:assets,liabilitiesMinor:liabilities,netWorthMinor:assets-liabilities};
  });

  app.get("/api/v1/reports/trends",async(request)=>{
    const user=request.finovaUser!;
    const query=z.object({months:z.coerce.number().int().min(1).max(24).default(6)}).parse(request.query);
    const profile=await db.execute({sql:"SELECT default_currency,time_zone FROM users WHERE id=?",args:[user.userId]});
    const currency=String(profile.rows[0]?.default_currency??"INR").toUpperCase();
    const timeZone=String(profile.rows[0]?.time_zone??"Asia/Kolkata");
    const localParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const currentYear=Number(localParts.get("year")),currentMonth=Number(localParts.get("month"));
    const periods=Array.from({length:query.months},(_,index)=>{
      const monthDate=new Date(Date.UTC(currentYear,currentMonth-1-(query.months-1-index),1));
      const nextMonthDate=new Date(Date.UTC(monthDate.getUTCFullYear(),monthDate.getUTCMonth()+1,1));
      const from=`${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth()+1).padStart(2,"0")}-01`;
      const to=`${nextMonthDate.getUTCFullYear()}-${String(nextMonthDate.getUTCMonth()+1).padStart(2,"0")}-01`;
      const fromUtc=localMidnightUtc(from,timeZone),toUtc=localMidnightUtc(to,timeZone);
      return {from,fromUtc,toUtc};
    });
    const trendStatements=periods.flatMap(({fromUtc,toUtc})=>[
      {sql:"SELECT transaction_type,COALESCE(SUM(amount_minor),0) AS total FROM transactions WHERE user_id=? AND currency=? AND status='posted' AND transaction_type IN ('income','expense') AND julianday(transaction_at)>=julianday(?) AND julianday(transaction_at)<julianday(?) GROUP BY transaction_type",args:[user.userId,currency,fromUtc,toUtc]},
      {sql:`SELECT c.normal_balance,COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.debit_minor ELSE 0 END),0) AS debit,COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jl.credit_minor ELSE 0 END),0) AS credit
          FROM accounts a JOIN chart_of_accounts c ON c.linked_financial_account_id=a.id AND c.user_id=a.user_id
          LEFT JOIN journal_lines jl ON jl.ledger_account_id=c.id
          LEFT JOIN journal_entries je ON je.id=jl.journal_entry_id AND je.user_id=a.user_id AND je.status='posted' AND julianday(je.effective_at)<julianday(?)
          WHERE a.user_id=? AND a.status='active' AND a.currency=? AND c.account_class IN ('asset','liability')
          GROUP BY c.id,c.normal_balance`,args:[toUtc,user.userId,currency]}
    ]);
    const today=`${currentYear}-${String(currentMonth).padStart(2,"0")}-${String(Number(localParts.get("day"))).padStart(2,"0")}`;
    const dailyFrom=addDateDays(today,-29),dailyTo=addDateDays(today,1);
    const [trendResults,dailyRows]=await Promise.all([
      db.batch(trendStatements,"read"),
      db.execute({sql:"SELECT transaction_at,amount_minor FROM transactions WHERE user_id=? AND currency=? AND transaction_type='expense' AND status='posted' AND julianday(transaction_at)>=julianday(?) AND julianday(transaction_at)<julianday(?)",args:[user.userId,currency,localMidnightUtc(dailyFrom,timeZone),localMidnightUtc(dailyTo,timeZone)]})
    ]);
    const items=periods.map(({from},index)=>{
      const totals=trendResults[index*2];
      const balances=trendResults[index*2+1];
      if(!totals||!balances)throw new Error("Trend query batch returned incomplete results.");
      const incomeMinor=Number(totals.rows.find(row=>row.transaction_type==="income")?.total??0);
      const expenseMinor=Number(totals.rows.find(row=>row.transaction_type==="expense")?.total??0);
      let assetsMinor=0,liabilitiesMinor=0;
      for(const row of balances.rows){
        const debit=Number(row.debit),credit=Number(row.credit);
        const balance=row.normal_balance==="debit"?debit-credit:credit-debit;
        if(row.normal_balance==="debit")assetsMinor+=balance;else liabilitiesMinor+=balance;
      }
      return {
        month:from.slice(0,7),
        incomeMinor,
        expenseMinor,
        netCashFlowMinor:incomeMinor-expenseMinor,
        netWorthMinor:assetsMinor-liabilitiesMinor
      };
    });
    const dayAmounts=new Map<string,number>();
    const localDayFormatter=new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"});
    for(const row of dailyRows.rows){
      const day=localDayFormatter.format(new Date(String(row.transaction_at)));
      dayAmounts.set(day,(dayAmounts.get(day)??0)+Number(row.amount_minor));
    }
    const dailyItems=Array.from({length:30},(_,index)=>{
      const date=addDateDays(dailyFrom,index);
      return {date,expenseMinor:dayAmounts.get(date)??0};
    });
    return {currency,items,dailyItems};
  });

  app.get("/api/v1/reports/insights",async(request)=>{
    const user=request.finovaUser!;
    const profile=await db.execute({sql:"SELECT time_zone,default_currency FROM users WHERE id=?",args:[user.userId]});
    const timeZone=String(profile.rows[0]?.time_zone??"Asia/Kolkata");
    const currency=String(profile.rows[0]?.default_currency??"INR").toUpperCase();
    const dateParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const year=Number(dateParts.get("year")),month=Number(dateParts.get("month")),day=Number(dateParts.get("day"));
    const pad=(value:number)=>String(value).padStart(2,"0");
    const today=`${year}-${pad(month)}-${pad(day)}`;
    const currentStart=`${year}-${pad(month)}-01`;
    const previousMonth=new Date(Date.UTC(year,month-2,1));
    const previousYear=previousMonth.getUTCFullYear(),previousMonthNumber=previousMonth.getUTCMonth()+1;
    const previousStart=`${previousYear}-${pad(previousMonthNumber)}-01`;
    const previousMonthDays=new Date(Date.UTC(year,month-1,0)).getUTCDate();
    const previousEnd=`${previousYear}-${pad(previousMonthNumber)}-${pad(Math.min(day,previousMonthDays))}`;
    const currentStartUtc=localMidnightUtc(currentStart,timeZone),tomorrowUtc=localMidnightUtc(addDateDays(today,1),timeZone);
    const previousStartUtc=localMidnightUtc(previousStart,timeZone),previousEndUtc=localMidnightUtc(addDateDays(previousEnd,1),timeZone);
    const currentTotals=await db.execute({
      sql:"SELECT transaction_type,COALESCE(SUM(amount_minor),0) AS total FROM transactions WHERE user_id=? AND currency=? AND status='posted' AND transaction_type IN ('income','expense') AND julianday(transaction_at)>=julianday(?) AND julianday(transaction_at)<julianday(?) GROUP BY transaction_type",
      args:[user.userId,currency,currentStartUtc,tomorrowUtc]
    });
    const previousExpenses=await db.execute({
      sql:"SELECT COALESCE(SUM(amount_minor),0) AS total FROM transactions WHERE user_id=? AND currency=? AND transaction_type='expense' AND status='posted' AND julianday(transaction_at)>=julianday(?) AND julianday(transaction_at)<julianday(?)",
      args:[user.userId,currency,previousStartUtc,previousEndUtc]
    });
    const categoryResult=await db.execute({
      sql:"SELECT COALESCE(c.name,'Uncategorized') AS category_name,COALESCE(SUM(t.amount_minor),0) AS amount_minor FROM transactions t LEFT JOIN categories c ON c.id=t.category_id AND (c.user_id=t.user_id OR c.user_id IS NULL) WHERE t.user_id=? AND t.currency=? AND t.transaction_type='expense' AND t.status='posted' AND julianday(t.transaction_at)>=julianday(?) AND julianday(t.transaction_at)<julianday(?) GROUP BY c.name ORDER BY amount_minor DESC LIMIT 1",
      args:[user.userId,currency,currentStartUtc,tomorrowUtc]
    });
    const budgets=await db.execute({
      sql:"SELECT id,name,total_limit_minor,currency,alert_threshold,start_date,end_date FROM budgets WHERE user_id=? AND status='active' AND start_date<=? AND end_date>=? ORDER BY created_at",
      args:[user.userId,today,today]
    });
    const budgetsWithSpend=await Promise.all(budgets.rows.map(async budget=>{
      const startUtc=localMidnightUtc(String(budget.start_date),timeZone);
      const endUtc=localMidnightUtc(addDateDays(String(budget.end_date),1),timeZone);
      const spent=await db.execute({
        sql:"SELECT COALESCE(SUM(amount_minor),0) AS spent_minor FROM transactions WHERE user_id=? AND transaction_type='expense' AND status='posted' AND currency=? AND julianday(transaction_at)>=julianday(?) AND julianday(transaction_at)<julianday(?)",
        args:[user.userId,String(budget.currency),startUtc,endUtc]
      });
      return {name:String(budget.name),total_limit_minor:Number(budget.total_limit_minor),alert_threshold:Number(budget.alert_threshold??90),spent_minor:Number(spent.rows[0]?.spent_minor??0)};
    }));
    const totalFor=(type:string)=>Number(currentTotals.rows.find(row=>row.transaction_type===type)?.total??0);
    const expenseMinor=totalFor("expense"),incomeMinor=totalFor("income"),previousExpenseMinor=Number(previousExpenses.rows[0]?.total??0);
    const items:Array<{type:string;severity:"info"|"warning";title:string;description:string}>=[];
    for(const budget of budgetsWithSpend){
      const limitMinor=Number(budget.total_limit_minor),spentMinor=Number(budget.spent_minor);
      const usagePercent=limitMinor>0?Math.round(spentMinor/limitMinor*100):0;
      if(usagePercent>=Number(budget.alert_threshold??90)){
        items.push({type:"budget",severity:"warning",title:`${String(budget.name)} budget is ${usagePercent}% used`,description:"Review this budget before making additional purchases."});
      }
    }
    if(previousExpenseMinor>0){
      const changePercent=Math.round((expenseMinor-previousExpenseMinor)/previousExpenseMinor*100);
      if(changePercent>=20&&expenseMinor-previousExpenseMinor>=500){
        items.push({type:"spending_trend",severity:"warning",title:`Spending is ${changePercent}% higher than last month at this point`,description:"Compare recent transactions and categories to understand the increase."});
      }
    }
    if(categoryResult.rows.length){
      items.push({type:"top_category",severity:"info",title:`${String(categoryResult.rows[0].category_name)} is your top spending category this month`,description:"This is based on posted expenses from the start of the month through today."});
    }
    if(!items.length){
      items.push(expenseMinor===0
        ?{type:"activity",severity:"info",title:"No expenses are posted this month yet",description:"Add or import transactions to see personalized spending insights."}
        :{type:"cash_flow",severity:"info",title:"Your spending is within active budget thresholds",description:"Insights use posted transactions and budgets for your account."});
    }
    return {
      period:{from:currentStart,to:today,previousFrom:previousStart,previousTo:previousEnd},
      totals:{incomeMinor,expenseMinor,savingsMinor:incomeMinor-expenseMinor,previousExpenseMinor},
      items
    };
  });

  app.get("/api/v1/reminders/upcoming",async(request)=>{
    const user=request.finovaUser!;
    const profile=await db.execute({sql:"SELECT time_zone FROM users WHERE id=?",args:[user.userId]});
    const timeZone=String(profile.rows[0]?.time_zone??"Asia/Kolkata");
    const dateParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const today=`${dateParts.get("year")}-${dateParts.get("month")}-${dateParts.get("day")}`;
    const horizonDate=new Date(`${today}T00:00:00.000Z`);
    horizonDate.setUTCDate(horizonDate.getUTCDate()+30);
    const horizon=horizonDate.toISOString().slice(0,10);
    const items:Array<{id:string;type:"recurring"|"installment"|"credit_card";title:string;dueDate:string;amountMinor:number;currency:string;accountName:string}>=[];

    const recurring=await db.execute({
      sql:"SELECT r.id,r.amount_minor,r.currency,r.next_occurrence,a.name AS account_name FROM recurring_rules r JOIN accounts a ON a.id=r.account_id AND a.user_id=r.user_id WHERE r.user_id=? AND r.status='active' AND r.transaction_type='expense' AND r.next_occurrence>=? AND r.next_occurrence<=? AND a.status='active'",
      args:[user.userId,today,horizon]
    });
    for(const row of recurring.rows){
      items.push({id:String(row.id),type:"recurring",title:"Recurring payment",dueDate:String(row.next_occurrence).slice(0,10),amountMinor:Number(row.amount_minor),currency:String(row.currency),accountName:String(row.account_name)});
    }

    const installments=await db.execute({
      sql:"SELECT i.id,i.due_date,i.total_minor-i.paid_minor AS remaining_minor,a.currency,l.lender_name,a.name AS account_name FROM installments i JOIN loans l ON l.id=i.loan_id AND l.user_id=i.user_id JOIN accounts a ON a.id=l.account_id AND a.user_id=l.user_id WHERE i.user_id=? AND i.status IN ('scheduled','partial') AND i.total_minor>i.paid_minor AND i.due_date>=? AND i.due_date<=? AND l.status='active' AND a.status='active'",
      args:[user.userId,today,horizon]
    });
    for(const row of installments.rows){
      items.push({id:String(row.id),type:"installment",title:`${String(row.lender_name)} installment`,dueDate:String(row.due_date),amountMinor:Number(row.remaining_minor),currency:String(row.currency),accountName:String(row.account_name)});
    }

    const cards=await db.execute({
      sql:"SELECT c.id,c.account_id,c.card_name,c.due_day,a.name AS account_name,a.currency FROM credit_cards c JOIN accounts a ON a.id=c.account_id AND a.user_id=c.user_id WHERE c.user_id=? AND c.status='active' AND c.due_day IS NOT NULL AND a.status='active'",
      args:[user.userId]
    });
    const [currentYear,currentMonth]=today.split("-").map(Number);
    for(const card of cards.rows){
      const dueDay=Number(card.due_day);
      const monthDue=(offset:number)=>{
        const targetMonth=new Date(Date.UTC(currentYear,currentMonth-1+offset,1));
        const targetYear=targetMonth.getUTCFullYear(),targetMonthNumber=targetMonth.getUTCMonth()+1;
        const daysInMonth=new Date(Date.UTC(targetYear,targetMonthNumber,0)).getUTCDate();
        return `${targetYear}-${String(targetMonthNumber).padStart(2,"0")}-${String(Math.min(dueDay,daysInMonth)).padStart(2,"0")}`;
      };
      const dueDate=monthDue(0)>=today?monthDue(0):monthDue(1);
      if(dueDate<today||dueDate>horizon)continue;
      const account=await accountContext(user.userId,String(card.account_id));
      if(!account.rows.length)continue;
      const balance=await db.execute({
        sql:"SELECT COALESCE(SUM(jl.debit_minor),0) AS debit,COALESCE(SUM(jl.credit_minor),0) AS credit FROM journal_lines jl JOIN journal_entries je ON je.id=jl.journal_entry_id WHERE jl.ledger_account_id=? AND je.status='posted' AND je.user_id=?",
        args:[String(account.rows[0].ledger_id),user.userId]
      });
      const debit=Number(balance.rows[0]?.debit??0),credit=Number(balance.rows[0]?.credit??0);
      const amountMinor=account.rows[0].ledger_normal_balance==="debit"?debit-credit:credit-debit;
      if(amountMinor>0){
        items.push({id:String(card.id),type:"credit_card",title:`${String(card.card_name)} due`,dueDate,amountMinor,currency:String(card.currency),accountName:String(card.account_name)});
      }
    }

    items.sort((left,right)=>left.dueDate.localeCompare(right.dueDate)||left.title.localeCompare(right.title));
    return {from:today,to:horizon,items};
  });

  app.get("/api/v1/reports/categories",async(request)=>{
    const user=request.finovaUser!;
    const range=reportDateRangeSchema.parse(request.query);
    const profile=await db.execute({sql:"SELECT time_zone FROM users WHERE id=?",args:[user.userId]});
    const timeZone=String(profile.rows[0]?.time_zone??"Asia/Kolkata");
    const from=range.from?localMidnightUtc(range.from,timeZone):null;
    const to=range.to?localMidnightUtc(addDateDays(range.to,1),timeZone):null;
    const result=await db.execute({
      sql:"SELECT COALESCE(c.name,'Uncategorized') category_name,t.currency,COALESCE(SUM(t.amount_minor),0) amount_minor,COUNT(*) transaction_count FROM transactions t LEFT JOIN categories c ON c.id=t.category_id AND (c.user_id=t.user_id OR c.user_id IS NULL) WHERE t.user_id=? AND t.transaction_type='expense' AND t.status='posted' AND (? IS NULL OR julianday(t.transaction_at)>=julianday(?)) AND (? IS NULL OR julianday(t.transaction_at)<julianday(?)) GROUP BY c.name,t.currency ORDER BY amount_minor DESC",
      args:[user.userId,from,from,to,to]
    });
    return {items:result.rows};
  });

  app.get("/api/v1/transactions",async(request)=>{
    const user=request.finovaUser!;
    const query=z.object({transactionType:z.enum(["income","expense","transfer"]).optional(),accountId:z.string().uuid().optional(),search:z.string().optional(),limit:z.coerce.number().int().min(1).max(500).default(100)}).parse(request.query);
    const conditions=["t.user_id=?"],args:Array<string|number>=[user.userId];
    if (query.transactionType){conditions.push("t.transaction_type=?");args.push(query.transactionType);}
    if (query.accountId){conditions.push("t.account_id=?");args.push(query.accountId);}
    if (query.search){conditions.push("(t.description LIKE ? OR a.name LIKE ?)");args.push(`%${query.search}%`,`%${query.search}%`);}
    args.push(query.limit);
    const result=await db.execute({sql:`SELECT t.id,t.transaction_type,t.amount_minor,t.currency,t.description,t.transaction_at,t.status,t.source_type,a.name account_name,c.name category_name
      FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN categories c ON c.id=t.category_id
      WHERE ${conditions.join(" AND ")} ORDER BY t.transaction_at DESC LIMIT ?`,args});
    return {items:result.rows};
  });

  app.get("/api/v1/budgets",async(request)=>{
    const user=request.finovaUser!;
    const result=await db.execute({sql:"SELECT b.*,COALESCE(SUM(t.amount_minor),0) spent_minor FROM budgets b LEFT JOIN transactions t ON t.user_id=b.user_id AND t.transaction_type='expense' AND t.status='posted' AND substr(t.transaction_at,1,10)>=b.start_date AND substr(t.transaction_at,1,10)<=b.end_date AND t.currency=b.currency WHERE b.user_id=? AND b.status='active' GROUP BY b.id ORDER BY b.created_at DESC",args:[user.userId]});
    return {items:result.rows};
  });

  app.post("/api/v1/budgets",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({name:z.string().trim().min(1).max(100),periodType:z.enum(["daily","weekly","monthly","yearly","custom"]).default("monthly"),startDate:z.iso.date(),endDate:z.iso.date(),totalLimitMinor:z.number().int().positive(),currency:z.string().length(3).default("INR"),categoryAllocations:z.array(z.object({categoryId:z.string().uuid(),limitMinor:z.number().int().positive()})).default([])}).parse(request.body);
    if (body.startDate>body.endDate) throw new LedgerError("Budget start date must not be after end date.");
    const id=randomUUID(),now=new Date().toISOString();
    await db.execute({sql:"INSERT INTO budgets (id,user_id,name,period_type,start_date,end_date,total_limit_minor,currency,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?, 'active',?,?)",args:[id,user.userId,body.name,body.periodType,body.startDate,body.endDate,body.totalLimitMinor,body.currency.toUpperCase(),now,now]});
    for (const allocation of body.categoryAllocations) await db.execute({sql:"INSERT INTO budget_categories (id,budget_id,category_id,limit_minor) VALUES (?,?,?,?)",args:[randomUUID(),id,allocation.categoryId,allocation.limitMinor]});
    return reply.code(201).send({id,name:body.name,status:"active"});
  });

  app.get("/api/v1/loans",async(request)=>{
    const user=request.finovaUser!;
    const result=await db.execute({sql:"SELECT * FROM loans WHERE user_id=? AND status='active' ORDER BY created_at DESC",args:[user.userId]});
    return {items:result.rows};
  });

  app.post("/api/v1/loans",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({accountId:z.string().uuid(),lenderName:z.string().trim().min(1).max(100),loanType:z.enum(["personal","home","vehicle","education","other"]),originalPrincipalMinor:z.number().int().positive(),interestRate:z.string().default("0"),startDate:z.iso.date(),tenureMonths:z.number().int().positive().optional()}).parse(request.body);
    const account=await db.execute({sql:"SELECT id,account_type,currency FROM accounts WHERE id=? AND user_id=? AND status='active'",args:[body.accountId,user.userId]});
    if(!account.rows.length||account.rows[0].account_type!=="loan")throw new LedgerError("Select a valid loan account.");
    const id=randomUUID(),now=new Date().toISOString();
    await db.execute({sql:"INSERT INTO loans (id,user_id,account_id,lender_name,loan_type,original_principal_minor,interest_rate,start_date,tenure_months,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?, 'active',?,?)",args:[id,user.userId,body.accountId,body.lenderName,body.loanType,body.originalPrincipalMinor,body.interestRate,body.startDate,body.tenureMonths??null,now,now]});
    if(body.tenureMonths){
      const monthlyPrincipal=Math.floor(body.originalPrincipalMinor/body.tenureMonths),start=new Date(`${body.startDate}T00:00:00.000Z`);
      const installments=[];
      for(let month=1;month<=body.tenureMonths;month++){
        const due=new Date(start);due.setUTCMonth(due.getUTCMonth()+month);
        const principal=month===body.tenureMonths?body.originalPrincipalMinor-monthlyPrincipal*(body.tenureMonths-1):monthlyPrincipal;
        installments.push({id:randomUUID(),userId:user.userId,loanId:id,installmentNumber:month,dueDate:due.toISOString().slice(0,10),principalMinor:principal,interestMinor:0,feeMinor:0,totalMinor:principal,createdAt:now,updatedAt:now});
      }
      await insertInstallments(db,installments);
    }
    return reply.code(201).send({id,status:"active"});
  });

  app.get("/api/v1/installments",async(request)=>{
    const user=request.finovaUser!;
    const result=await db.execute({sql:"SELECT i.*,l.lender_name FROM installments i JOIN loans l ON l.id=i.loan_id WHERE i.user_id=? ORDER BY i.due_date",args:[user.userId]});
    return {items:result.rows};
  });

  app.get("/api/v1/credit-cards",async(request)=>{
    const user=request.finovaUser!;
    const result=await db.execute({sql:"SELECT c.*,a.currency FROM credit_cards c JOIN accounts a ON a.id=c.account_id WHERE c.user_id=? AND c.status='active' ORDER BY c.created_at DESC",args:[user.userId]});
    return {items:result.rows};
  });

  app.post("/api/v1/credit-cards",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({accountId:z.string().uuid(),cardName:z.string().trim().min(1).max(100),issuer:z.string().trim().max(100).optional(),creditLimitMinor:z.number().int().nonnegative(),statementDay:z.number().int().min(1).max(31).optional(),dueDay:z.number().int().min(1).max(31).optional(),linkedPaymentAccountId:z.string().uuid().optional()}).parse(request.body);
    const account=await db.execute({sql:"SELECT id,account_type FROM accounts WHERE id=? AND user_id=? AND status='active'",args:[body.accountId,user.userId]});
    if(!account.rows.length||account.rows[0].account_type!=="credit_card")throw new LedgerError("Select a valid credit-card account.");
    const id=randomUUID(),now=new Date().toISOString();
    await db.execute({sql:"INSERT INTO credit_cards (id,user_id,account_id,card_name,issuer,masked_card_number,credit_limit_minor,statement_day,due_day,linked_payment_account_id,status,created_at) VALUES (?,?,?,?,?,NULL,?,?,?,?, 'active',?)",args:[id,user.userId,body.accountId,body.cardName,body.issuer??null,body.creditLimitMinor,body.statementDay??null,body.dueDay??null,body.linkedPaymentAccountId??null,now]});
    return reply.code(201).send({id,status:"active"});
  });

  app.get("/api/v1/recurring-rules",async(request)=>{
    const user=request.finovaUser!;
    const result=await db.execute({sql:"SELECT * FROM recurring_rules WHERE user_id=? AND status='active' ORDER BY next_occurrence",args:[user.userId]});
    return {items:result.rows};
  });

  app.post("/api/v1/recurring-rules",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({transactionType:z.enum(["income","expense"]),amountMinor:z.number().int().positive(),currency:z.string().length(3).default("INR"),accountId:z.string().uuid(),categoryId:z.string().uuid().optional(),frequency:z.enum(["daily","weekly","monthly","yearly"]),intervalValue:z.number().int().positive().default(1),startDate:z.iso.date(),endDate:z.iso.date().optional()}).parse(request.body);
    const account=await db.execute({sql:"SELECT id,currency FROM accounts WHERE id=? AND user_id=? AND status='active'",args:[body.accountId,user.userId]});
    if(!account.rows.length||String(account.rows[0].currency)!==body.currency.toUpperCase())throw new LedgerError("Recurring rule account is invalid.");
    const id=randomUUID(),now=new Date().toISOString();
    await db.execute({sql:"INSERT INTO recurring_rules (id,user_id,transaction_type,amount_minor,currency,account_id,category_id,frequency,interval_value,start_date,end_date,next_occurrence,auto_post_policy,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'manual_confirmation','active',?,?)",args:[id,user.userId,body.transactionType,body.amountMinor,body.currency.toUpperCase(),body.accountId,body.categoryId??null,body.frequency,body.intervalValue,body.startDate,body.endDate??null,body.startDate,now,now]});
    return reply.code(201).send({id,status:"active"});
  });

  app.post("/api/v1/sync/operations",async(request,reply)=>{
    const user=request.finovaUser!;
    const body=z.object({deviceId:z.string().trim().min(1).max(128).optional(),idempotencyKey:z.string().trim().min(1).max(128),operationType:z.enum(["transaction","transfer"]),payload:z.record(z.string(),z.unknown())}).parse(request.body);
    const payload=body.operationType==="transaction"
      ? transactionRequestSchema.parse({...body.payload,idempotencyKey:body.idempotencyKey})
      : transferRequestSchema.parse({...body.payload,idempotencyKey:body.idempotencyKey});
    const requestHash=createHash("sha256").update(JSON.stringify({operationType:body.operationType,payload})).digest("hex");
    const findExisting=()=>db.execute({sql:"SELECT id,status,request_hash,response_reference FROM sync_operations WHERE user_id=? AND idempotency_key=?",args:[user.userId,body.idempotencyKey]});
    const existing=await findExisting();
    if(existing.rows.length){
      if(String(existing.rows[0].request_hash)!==requestHash)return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT",message:"This sync key was already used for a different operation.",requestId:request.id});
      return reply.send({id:String(existing.rows[0].id),status:"duplicate",responseReference:existing.rows[0].response_reference??null});
    }

    const operationResult=await app.inject({
      method:"POST",
      url:body.operationType==="transaction"?"/api/v1/transactions":"/api/v1/transfers",
      headers:{authorization:request.headers.authorization},
      payload
    });
    if(operationResult.statusCode<200||operationResult.statusCode>=300)return reply.code(operationResult.statusCode).send(operationResult.json());
    const result=operationResult.json<{id:string}>();
    const id=randomUUID(),now=new Date().toISOString();
    try {
      await db.execute({sql:"INSERT INTO sync_operations (id,user_id,device_id,idempotency_key,operation_type,request_hash,response_reference,status,created_at,completed_at) VALUES (?,?,?,?,?,?,?,'completed',?,?)",args:[id,user.userId,body.deviceId??null,body.idempotencyKey,body.operationType,requestHash,result.id,now,now]});
    } catch(error) {
      const raced=await findExisting();
      if(raced.rows.length){
        if(String(raced.rows[0].request_hash)!==requestHash)return reply.code(409).send({code:"IDEMPOTENCY_CONFLICT",message:"This sync key was already used for a different operation.",requestId:request.id});
        return reply.send({id:String(raced.rows[0].id),status:"duplicate",responseReference:raced.rows[0].response_reference??null});
      }
      throw error;
    }
    return reply.code(201).send({id,status:"completed",responseReference:result.id});
  });

  await app.ready();
  return app;
}
