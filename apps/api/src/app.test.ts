import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";

process.env.DATABASE_URL="file::memory:?cache=shared";

type TelemetryEvent={eventType:string;attributes:Record<string,string|number|boolean>};
const telemetryEvents:TelemetryEvent[]=[];
const telemetryExceptions:Array<{message:string;attributes:Record<string,string|number|boolean>}>= [];
const {configureTelemetryAgent}=await import("./monitoring.js");
const {validateProductionConfiguration}=await import("./config.js");
const {db}=await import("./db.js");
const {migrate}=await import("./schema.js");
const testTelemetryAgent={
  recordCustomEvent:(eventType:string,attributes:Record<string,string|number|boolean>)=>telemetryEvents.push({eventType,attributes}),
  noticeError:(error:Error,attributes:Record<string,string|number|boolean>={})=>telemetryExceptions.push({message:error.message,attributes})
};
configureTelemetryAgent(testTelemetryAgent);
const {createApp}=await import("./app.js");
const app=await createApp();

beforeAll(async()=>{await app.ready();});
afterAll(async()=>{await app.close();});

async function createUserWithAccount(){
  const email=`${randomUUID()}@example.com`;
  const phoneNumber=`+1415${Math.floor(1000000+Math.random()*8999999)}`;
  const password="SafePassword123!";
  const registrationIp=`198.51.${Math.floor(Math.random()*256)}.${Math.floor(Math.random()*256)}`;
  const registered=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:registrationIp,payload:{email,phoneNumber,displayName:"Test User",password}});
  if(registered.statusCode!==201)throw new Error(`Test user registration failed: ${registered.statusCode}`);
  const {token,user}=registered.json<{token:string;user:{id:string}}>();
  const accountResponse=await app.inject({method:"POST",url:"/api/v1/accounts",headers:{authorization:`Bearer ${token}`},payload:{name:"Primary bank",accountType:"bank",currency:"INR",openingBalanceMinor:100000,ownershipConfirmed:true}});
  const account=accountResponse.json<{id:string}>();
  const categoriesResponse=await app.inject({method:"GET",url:"/api/v1/categories",headers:{authorization:`Bearer ${token}`}});
  const categories=categoriesResponse.json<{items:Array<{id:string;name:string;category_type:string}>}>().items;
  return {token,userId:user.id,email,phoneNumber,password,accountId:account.id,categories};
}

describe("Finova API",()=>{
  it("requires secure production authentication and database configuration",()=>{
    const valid={NODE_ENV:"production",DATABASE_URL:"libsql://db.example.com",DATABASE_AUTH_TOKEN:"database-token",JWT_SECRET:"S".repeat(40),CORS_ORIGINS:"https://app.example.com"};
    expect(()=>validateProductionConfiguration(valid)).not.toThrow();
    expect(()=>validateProductionConfiguration({...valid,JWT_SECRET:undefined})).toThrow(/JWT_SECRET/);
    expect(()=>validateProductionConfiguration({...valid,JWT_SECRET:"development-only-secret-change-before-production-32-chars"})).toThrow(/JWT_SECRET/);
    expect(()=>validateProductionConfiguration({...valid,DATABASE_URL:"file:./data/finova.db"})).toThrow(/DATABASE_URL/);
    expect(()=>validateProductionConfiguration({...valid,DATABASE_AUTH_TOKEN:""})).toThrow(/DATABASE_AUTH_TOKEN/);
    expect(()=>validateProductionConfiguration({...valid,CORS_ORIGINS:"http://app.example.com"})).toThrow(/CORS_ORIGINS/);
  });

  it("registers, logs in, and creates an opening-balance account",async()=>{
    const user=await createUserWithAccount();
    expect(user.accountId).toBeTruthy();
    const login=await app.inject({method:"POST",url:"/api/v1/auth/login",payload:{email:user.email.toUpperCase(),password:user.password}});
    expect(login.statusCode).toBe(200);
    const loginToken=login.json<{token:string}>().token;
    const identity=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${loginToken}`}});
    expect(identity.json<{user:{id:string}}>().user.id).toBe(user.userId);
  });

  it("returns ledger balances with the account list",async()=>{
    const user=await createUserWithAccount();
    const response=await app.inject({method:"GET",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`}});
    expect(response.statusCode).toBe(200);
    expect(response.json<{items:Array<{id:string;balanceMinor:number}>}>().items).toEqual([
      expect.objectContaining({id:user.accountId,balanceMinor:100000})
    ]);
  });

  it("registers with email, mobile and password without verifying ownership or creating financial accounts",async()=>{
    const email=`${randomUUID()}@example.com`;
    const phoneNumber=`+1415${Math.floor(1000000+Math.random()*8999999)}`;
    const password="SafePassword123!";
    const registration=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.20",payload:{email,phoneNumber,displayName:"Credential User",password}});
    expect(registration.statusCode).toBe(201);
    const {token,user}=registration.json<{token:string;user:{id:string;email:string;phoneNumber:string;displayName:string}}>();
    expect(user).toMatchObject({email,phoneNumber,displayName:"Credential User"});
    const persisted=await db.execute({sql:"SELECT phone_verified_at FROM users WHERE id=?",args:[user.id]});
    expect(persisted.rows[0]?.phone_verified_at).toBeNull();
    const passwordRow=await db.execute({sql:"SELECT password_hash FROM users WHERE id=?",args:[user.id]});
    const passwordHash=String(passwordRow.rows[0]?.password_hash);
    expect(passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(passwordHash).not.toBe(password);
    const identity=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${token}`}});
    expect(identity.json<{user:{id:string;email:string|null;phoneNumber:string|null}}>().user).toMatchObject({id:user.id,email,phoneNumber});
    const accounts=await app.inject({method:"GET",url:"/api/v1/accounts",headers:{authorization:`Bearer ${token}`}});
    expect(accounts.json<{items:unknown[]}>().items).toHaveLength(0);
    const login=await app.inject({method:"POST",url:"/api/v1/auth/login",payload:{email,password}});
    expect(login.statusCode).toBe(200);
    expect(login.json<{user:{id:string}}>().user.id).toBe(user.id);
    const badPassword=await app.inject({method:"POST",url:"/api/v1/auth/login",payload:{email,password:"NotThePassword123!"}});
    expect(badPassword.statusCode).toBe(401);
  });

  it("allows the actual local Web origin and reflects CORS headers on preflight",async()=>{
    for(const origin of ["http://127.0.0.1:5173","http://localhost:5173"]){
      const response=await app.inject({
        method:"OPTIONS",
        url:"/api/v1/auth/register",
        headers:{
          origin,
          "access-control-request-method":"POST",
          "access-control-request-headers":"content-type"
        }
      });
      expect(response.statusCode).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe(origin);
    }
  });

  it("keeps an active session alive with a rolling inactivity window until logout",async()=>{
    const user=await createUserWithAccount();
    const created=await db.execute({sql:"SELECT expires_at FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 1",args:[user.userId]});
    const firstExpiry=Date.parse(String(created.rows[0]?.expires_at));
    expect(firstExpiry).toBeGreaterThan(Date.now()+29*24*60*60*1000);

    const nearExpiry=new Date(Date.now()+10*24*60*60*1000).toISOString();
    await db.execute({sql:"UPDATE sessions SET expires_at=? WHERE user_id=?",args:[nearExpiry,user.userId]});
    const authenticated=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${user.token}`}});
    expect(authenticated.statusCode).toBe(200);
    const renewed=await db.execute({sql:"SELECT expires_at FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 1",args:[user.userId]});
    expect(Date.parse(String(renewed.rows[0]?.expires_at))).toBeGreaterThan(Date.now()+29*24*60*60*1000);

    const logout=await app.inject({method:"POST",url:"/api/v1/auth/logout",headers:{authorization:`Bearer ${user.token}`}});
    expect(logout.statusCode).toBe(200);
    const afterLogout=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${user.token}`}});
    expect(afterLogout.statusCode).toBe(401);
  });

  it("rejects a session after its inactivity expiry",async()=>{
    const user=await createUserWithAccount();
    await db.execute({sql:"UPDATE sessions SET expires_at=? WHERE user_id=?",args:[new Date(Date.now()-1000).toISOString(),user.userId]});
    const response=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${user.token}`}});
    expect(response.statusCode).toBe(401);
  });

  it("links verified manual and SMS account records without duplicating masked accounts",async()=>{
    const user=await createUserWithAccount();
    const payload={name:"HDFC Bank account ••••1234",accountType:"bank",institutionName:"HDFC Bank",maskedAccountNumber:"••••1234",linkMethod:"sms",ownershipConfirmed:true,currency:"INR",idempotencyKey:"sms-account:first-discovery"};
    const first=await app.inject({method:"POST",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`},payload});
    expect(first.statusCode).toBe(201);
    const firstId=first.json<{id:string}>().id;
    const duplicate=await app.inject({method:"POST",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`},payload:{...payload,idempotencyKey:"sms-account:second-discovery"}});
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json<{id:string;duplicate:boolean}>()).toEqual({id:firstId,duplicate:true});
    const accounts=await app.inject({method:"GET",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`}});
    expect(accounts.json<{items:Array<Record<string,unknown>>}>().items).toEqual(expect.arrayContaining([
      expect.objectContaining({id:firstId,link_method:"sms",masked_account_number:"••••1234",ownership_confirmation_method:"user_attestation"})
    ]));
    const unconfirmed=await app.inject({method:"POST",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`},payload:{name:"Other",accountType:"bank"}});
    expect(unconfirmed.statusCode).toBe(400);
  });

  it("rejects duplicate and malformed email/mobile registration inputs",async()=>{
    const user=await createUserWithAccount();
    const duplicateEmail=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.21",payload:{email:user.email,phoneNumber:"+14155550901",displayName:"Another User",password:"SafePassword123!"}});
    const duplicatePhone=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.22",payload:{email:`${randomUUID()}@example.com`,phoneNumber:user.phoneNumber,displayName:"Another User",password:"SafePassword123!"}});
    const malformedPhone=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.23",payload:{email:`${randomUUID()}@example.com`,phoneNumber:"4155550100",displayName:"Another User",password:"SafePassword123!"}});
    expect(duplicateEmail.statusCode).toBe(409);
    expect(duplicatePhone.statusCode).toBe(409);
    expect(malformedPhone.statusCode).toBe(400);
    const retiredOtpRoute=await app.inject({method:"POST",url:"/api/v1/auth/otp/start",headers:{authorization:`Bearer ${user.token}`},payload:{}});
    expect(retiredOtpRoute.statusCode).toBe(404);
  });

  it("prevents concurrent registrations from creating duplicate profiles",async()=>{
    const payload={email:`${randomUUID()}@example.com`,phoneNumber:`+1415${Math.floor(1000000+Math.random()*8999999)}`,displayName:"Concurrent User",password:"SafePassword123!"};
    const responses=await Promise.all([1,2].map(()=>app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.50",payload})));
    expect(responses.map(response=>response.statusCode).sort()).toEqual([201,409]);
    const rows=await db.execute({sql:"SELECT COUNT(*) AS count FROM users WHERE email=?",args:[payload.email]});
    expect(Number(rows.rows[0]?.count)).toBe(1);
  });

  it("rejects passwords beyond bcrypt's UTF-8 input limit before creating profiles",async()=>{
    const baseEmail=`${randomUUID()}@example.com`;
    const passwords=["short", "a".repeat(73), "😀".repeat(19)];
    for(const [index,password] of passwords.entries()){
      const response=await app.inject({
        method:"POST",
        url:"/api/v1/auth/register",
        remoteAddress:`192.0.2.${30+index}`,
        payload:{email:`${index}.${baseEmail}`,phoneNumber:`+1415555012${index}`,displayName:"Password Test",password}
      });
      expect(response.statusCode).toBe(400);
    }
    const rows=await db.execute({sql:"SELECT COUNT(*) AS count FROM users WHERE email LIKE ?",args:[`%.${baseEmail}`]});
    expect(Number(rows.rows[0]?.count)).toBe(0);
  });

  it("changes a password only after reauthentication and revokes prior sessions",async()=>{
    const user=await createUserWithAccount();
    const secondLogin=await app.inject({method:"POST",url:"/api/v1/auth/login",remoteAddress:"192.0.2.71",payload:{email:user.email,password:user.password}});
    const secondToken=secondLogin.json<{token:string}>().token;
    const wrongPassword=await app.inject({method:"POST",url:"/api/v1/users/me/password/change",remoteAddress:"192.0.2.72",headers:{authorization:`Bearer ${user.token}`},payload:{currentPassword:"wrong-password",newPassword:"NewSafePassword456!"}});
    expect(wrongPassword.statusCode).toBe(401);
    const samePassword=await app.inject({method:"POST",url:"/api/v1/users/me/password/change",remoteAddress:"192.0.2.73",headers:{authorization:`Bearer ${user.token}`},payload:{currentPassword:user.password,newPassword:user.password}});
    expect(samePassword.statusCode).toBe(400);

    const changed=await app.inject({method:"POST",url:"/api/v1/users/me/password/change",remoteAddress:"192.0.2.74",headers:{authorization:`Bearer ${user.token}`},payload:{currentPassword:user.password,newPassword:"NewSafePassword456!"}});
    expect(changed.statusCode).toBe(200);
    const replacementToken=changed.json<{token:string;expiresAt:string}>().token;
    expect(replacementToken).toBeTruthy();
    expect(Date.parse(changed.json<{expiresAt:string}>().expiresAt)).toBeGreaterThan(Date.now()+29*24*60*60*1000);
    for(const previousToken of [user.token,secondToken]){
      const revoked=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${previousToken}`}});
      expect(revoked.statusCode).toBe(401);
    }
    const authenticated=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${replacementToken}`}});
    expect(authenticated.statusCode).toBe(200);
    const oldPasswordLogin=await app.inject({method:"POST",url:"/api/v1/auth/login",remoteAddress:"192.0.2.75",payload:{email:user.email,password:user.password}});
    const newPasswordLogin=await app.inject({method:"POST",url:"/api/v1/auth/login",remoteAddress:"192.0.2.76",payload:{email:user.email,password:"NewSafePassword456!"}});
    expect(oldPasswordLogin.statusCode).toBe(401);
    expect(newPasswordLogin.statusCode).toBe(200);
  },20000);

  it("rolls back user and initialization rows when registration setup fails",async()=>{
    const email=`${randomUUID()}@example.com`;
    const phoneNumber=`+1415${Math.floor(1000000+Math.random()*8999999)}`;
    const payload={email,phoneNumber,displayName:"Atomic Registration",password:"SafePassword123!"};
    await db.execute("CREATE TRIGGER fail_registration_category BEFORE INSERT ON categories BEGIN SELECT RAISE(ABORT,'forced category failure'); END");
    try{
      const failed=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.40",payload});
      expect(failed.statusCode).toBe(500);
      const leftovers=await db.execute({
        sql:"SELECT (SELECT COUNT(*) FROM users WHERE email=?) AS users,(SELECT COUNT(*) FROM chart_of_accounts WHERE account_code IN ('equity','income','expense') AND user_id=(SELECT id FROM users WHERE email=?)) AS ledgers",
        args:[email,email]
      });
      expect(Number(leftovers.rows[0]?.users)).toBe(0);
      expect(Number(leftovers.rows[0]?.ledgers)).toBe(0);
    }finally{
      await db.execute("DROP TRIGGER fail_registration_category");
    }
    const retry=await app.inject({method:"POST",url:"/api/v1/auth/register",remoteAddress:"192.0.2.41",payload});
    expect(retry.statusCode).toBe(201);
  });

  it("links a mobile number to the existing source profile only after current-password confirmation",async()=>{
    const user=await createUserWithAccount();
    const otherUser=await createUserWithAccount();
    const phoneNumber=`+1415${Math.floor(1000000+Math.random()*8999999)}`;
    const unauthenticated=await app.inject({method:"POST",url:"/api/v1/users/me/phone/link",remoteAddress:"192.0.2.14",payload:{phoneNumber,password:user.password}});
    expect(unauthenticated.statusCode).toBe(401);
    const invalid=await app.inject({method:"POST",url:"/api/v1/users/me/phone/link",headers:{authorization:`Bearer ${user.token}`},payload:{phoneNumber,password:"wrong-password"}});
    expect(invalid.statusCode).toBe(401);
    const linked=await app.inject({method:"POST",url:"/api/v1/users/me/phone/link",headers:{authorization:`Bearer ${user.token}`},payload:{phoneNumber,password:user.password}});
    expect(linked.statusCode).toBe(200);
    expect(linked.json<{user:{id:string;phoneNumber:string;phoneVerified:boolean}}>().user).toEqual({id:user.userId,phoneNumber,phoneVerified:false});
    const duplicate=await app.inject({method:"POST",url:"/api/v1/users/me/phone/link",headers:{authorization:`Bearer ${otherUser.token}`},payload:{phoneNumber,password:otherUser.password}});
    expect(duplicate.statusCode).toBe(409);
    const identity=await app.inject({method:"GET",url:"/api/v1/users/me",headers:{authorization:`Bearer ${user.token}`}});
    expect(identity.json<{user:{id:string;phoneNumber:string}}>().user).toMatchObject({id:user.userId,phoneNumber});
    const persisted=await db.execute({sql:"SELECT phone_verified_at FROM users WHERE id=?",args:[user.userId]});
    expect(persisted.rows[0]?.phone_verified_at).toBeNull();
    const accounts=await app.inject({method:"GET",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`}});
    expect(accounts.json<{items:Array<{id:string}>}>().items.map(account=>account.id)).toContain(user.accountId);
  });

  it("rejects unauthenticated account access",async()=>{
    const response=await app.inject({method:"GET",url:"/api/v1/accounts"});
    expect(response.statusCode).toBe(401);
  });

  it("reports session database failures as server errors instead of invalid sessions",async()=>{
    const user=await createUserWithAccount();
    await db.execute("DROP TABLE sessions");
    try{
      const response=await app.inject({method:"GET",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`}});
      expect(response.statusCode).toBe(500);
      expect(response.json<{message:string}>().message).toBe("An unexpected server error occurred.");
    }finally{
      await migrate();
    }
  });

  it("records correlated request telemetry without URLs, headers, or sensitive values",async()=>{
    telemetryEvents.length=0;
    const response=await app.inject({
      method:"GET",
      url:"/api/v1/accounts?search=PrivateBankName",
      headers:{authorization:"Bearer do-not-log-this-token"}
    });
    const correlationId=String(response.headers["x-correlation-id"]);
    const event=telemetryEvents.filter(item=>item.eventType==="FinovaApiRequest").at(-1);

    expect(response.statusCode).toBe(401);
    expect(correlationId).toMatch(/^[a-f\d-]{36}$/i);
    expect(response.json<{requestId:string}>().requestId).toBe(correlationId);
    expect(event?.attributes).toMatchObject({
      method:"GET",
      endpoint:"/api/v1/accounts",
      statusCode:401,
      correlationId,
      applicationError:false
    });
    expect(typeof event?.attributes.timestamp).toBe("number");
    expect(typeof event?.attributes.responseTimeMs).toBe("number");
    expect(JSON.stringify(event)).not.toContain("PrivateBankName");
    expect(JSON.stringify(event)).not.toContain("do-not-log-this-token");
  });

  it("posts SMS transactions atomically and updates history, reports and categories",async()=>{
    const {token,accountId,categories}=await createUserWithAccount();
    const sourceReference="a".repeat(64);
    const payload={transactionType:"expense",amountMinor:125050,currency:"INR",accountId,categoryId:categories.find(item=>item.name==="Food"&&item.category_type==="expense")!.id,description:"Zomato",transactionAt:"2026-03-01T10:30:00.000Z",idempotencyKey:`sms:${sourceReference}`,sourceType:"sms",sourceReference};
    const first=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload});
    expect(first.statusCode).toBe(201);
    const saved=first.json<{id:string;duplicate:boolean}>();
    expect(saved.duplicate).toBe(false);

    const replay=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload});
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{id:string;duplicate:boolean}>()).toEqual({id:saved.id,journalEntryId:expect.any(String),duplicate:true});

    const history=await app.inject({method:"GET",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`}});
    expect(history.json<{items:Array<{source_type:string;category_name:string}>}>().items).toEqual([
      expect.objectContaining({source_type:"sms",category_name:"Food"})
    ]);
    const summary=await app.inject({method:"GET",url:"/api/v1/reports/summary",headers:{authorization:`Bearer ${token}`}});
    expect(summary.json<{expenseMinor:number}>().expenseMinor).toBe(125050);
    const balance=await app.inject({method:"GET",url:`/api/v1/accounts/${accountId}/balance`,headers:{authorization:`Bearer ${token}`}});
    expect(balance.json<{balanceMinor:number}>().balanceMinor).toBe(-25050);
    const report=await app.inject({method:"GET",url:"/api/v1/reports/categories",headers:{authorization:`Bearer ${token}`}});
    expect(report.json<{items:Array<{category_name:string;amount_minor:number}>}>().items).toEqual([
      expect.objectContaining({category_name:"Food",amount_minor:125050})
    ]);
  });

  it("returns tenant-scoped monthly insights and alerts when an active budget reaches its threshold",async()=>{
    const owner=await createUserWithAccount();
    const other=await createUserWithAccount();
    const nowParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const nowDate=`${nowParts.get("year")}-${nowParts.get("month")}-${nowParts.get("day")}`;
    const monthStart=`${nowParts.get("year")}-${nowParts.get("month")}-01`;
    const transaction=await app.inject({
      method:"POST",
      url:"/api/v1/transactions",
      headers:{authorization:`Bearer ${owner.token}`},
      payload:{transactionType:"expense",amountMinor:12000,currency:"INR",accountId:owner.accountId,categoryId:owner.categories.find(item=>item.name==="Food"&&item.category_type==="expense")!.id,description:"Groceries",transactionAt:`${nowDate}T06:30:00.000Z`,idempotencyKey:`insight:${randomUUID()}`}
    });
    expect(transaction.statusCode).toBe(201);
    const budget=await app.inject({
      method:"POST",
      url:"/api/v1/budgets",
      headers:{authorization:`Bearer ${owner.token}`},
      payload:{name:"Monthly spending",periodType:"monthly",startDate:monthStart,endDate:nowDate,totalLimitMinor:10000,currency:"INR"}
    });
    expect(budget.statusCode).toBe(201);
    const insights=await app.inject({method:"GET",url:"/api/v1/reports/insights",headers:{authorization:`Bearer ${owner.token}`}});
    const body=insights.json<{period:{from:string;to:string};totals:{expenseMinor:number};items:Array<{type:string;severity:string}>}>();
    expect(insights.statusCode).toBe(200);
    expect(body.period).toEqual({from:monthStart,to:nowDate,previousFrom:expect.any(String),previousTo:expect.any(String)});
    expect(body.totals.expenseMinor).toBe(12000);
    expect(body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({type:"budget",severity:"warning"}),
      expect.objectContaining({type:"top_category",severity:"info"})
    ]));
    const otherInsights=await app.inject({method:"GET",url:"/api/v1/reports/insights",headers:{authorization:`Bearer ${other.token}`}});
    expect(otherInsights.json<{totals:{expenseMinor:number}}>().totals.expenseMinor).toBe(0);
  });

  it("filters report dates by the user's local calendar day, inclusive at both ends",async()=>{
    const user=await createUserWithAccount();
    const foodCategory=user.categories.find(item=>item.name==="Food"&&item.category_type==="expense")!.id;
    const entries=[
      {transactionAt:"2025-12-31T18:29:59.000Z",amountMinor:111},
      {transactionAt:"2025-12-31T18:30:00.000Z",amountMinor:222},
      {transactionAt:"2026-01-31T18:29:59.000Z",amountMinor:333},
      {transactionAt:"2026-01-31T18:30:00.000Z",amountMinor:444}
    ];
    for(const entry of entries){
      const response=await app.inject({
        method:"POST",
        url:"/api/v1/transactions",
        headers:{authorization:`Bearer ${user.token}`},
        payload:{transactionType:"expense",amountMinor:entry.amountMinor,currency:"INR",accountId:user.accountId,categoryId:foodCategory,description:"Date boundary",transactionAt:entry.transactionAt,idempotencyKey:`date-range:${entry.amountMinor}`}
      });
      expect(response.statusCode).toBe(201);
    }
    const query="from=2026-01-01&to=2026-01-31";
    const summary=await app.inject({method:"GET",url:`/api/v1/reports/summary?${query}`,headers:{authorization:`Bearer ${user.token}`}});
    expect(summary.json<{expenseMinor:number}>().expenseMinor).toBe(555);
    const categories=await app.inject({method:"GET",url:`/api/v1/reports/categories?${query}`,headers:{authorization:`Bearer ${user.token}`}});
    expect(categories.json<{items:Array<{amount_minor:number}>}>().items[0]?.amount_minor).toBe(555);
    const invalidRange=await app.inject({method:"GET",url:"/api/v1/reports/summary?from=2026-02-01&to=2026-01-01",headers:{authorization:`Bearer ${user.token}`}});
    expect(invalidRange.statusCode).toBe(400);
  });

  it("returns actual monthly cash flow and ledger-derived net-worth trends",async()=>{
    const user=await createUserWithAccount();
    const dateParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const today=`${dateParts.get("year")}-${dateParts.get("month")}-${dateParts.get("day")}`;
    for(const [transactionType,amountMinor] of [["income",10000],["expense",2500]] as const){
      const response=await app.inject({
        method:"POST",
        url:"/api/v1/transactions",
        headers:{authorization:`Bearer ${user.token}`},
        payload:{transactionType,amountMinor,currency:"INR",accountId:user.accountId,description:"Trend fixture",transactionAt:`${today}T12:00:00.000Z`,idempotencyKey:`trend:${transactionType}:${randomUUID()}`}
      });
      expect(response.statusCode).toBe(201);
    }
    const response=await app.inject({method:"GET",url:"/api/v1/reports/trends?months=6",headers:{authorization:`Bearer ${user.token}`}});
    const body=response.json<{currency:string;items:Array<{month:string;incomeMinor:number;expenseMinor:number;netCashFlowMinor:number;netWorthMinor:number}>;dailyItems:Array<{date:string;expenseMinor:number}>}>();
    const current=body.items.find(item=>item.month===today.slice(0,7));
    expect(response.statusCode).toBe(200);
    expect(body.currency).toBe("INR");
    expect(body.items).toHaveLength(6);
    expect(current).toMatchObject({incomeMinor:10000,expenseMinor:2500,netCashFlowMinor:7500,netWorthMinor:107500});
    expect(body.dailyItems).toHaveLength(30);
    expect(body.dailyItems.find(item=>item.date===today)?.expenseMinor).toBe(2500);
  });

  it("does not add foreign-currency amounts into base-currency summary values",async()=>{
    const user=await createUserWithAccount();
    const foreignAccount=await app.inject({
      method:"POST",
      url:"/api/v1/accounts",
      headers:{authorization:`Bearer ${user.token}`},
      payload:{name:"USD wallet",accountType:"bank",currency:"USD",openingBalanceMinor:25000,ownershipConfirmed:true}
    });
    const accountId=foreignAccount.json<{id:string}>().id;
    const posted=await app.inject({
      method:"POST",
      url:"/api/v1/transactions",
      headers:{authorization:`Bearer ${user.token}`},
      payload:{transactionType:"expense",amountMinor:1250,currency:"USD",accountId,description:"Foreign purchase",idempotencyKey:`currency:${randomUUID()}`}
    });
    expect(posted.statusCode).toBe(201);
    const summary=await app.inject({method:"GET",url:"/api/v1/reports/summary",headers:{authorization:`Bearer ${user.token}`}});
    expect(summary.json<{currency:string;expenseMinor:number;assetsMinor:number}>()).toMatchObject({currency:"INR",expenseMinor:0,assetsMinor:100000});
  });

  it("lists only the authenticated user's upcoming recurring payments",async()=>{
    const owner=await createUserWithAccount();
    const other=await createUserWithAccount();
    const dateParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const today=`${dateParts.get("year")}-${dateParts.get("month")}-${dateParts.get("day")}`;
    for(const user of [owner,other]){
      const recurring=await app.inject({
        method:"POST",
        url:"/api/v1/recurring-rules",
        headers:{authorization:`Bearer ${user.token}`},
        payload:{transactionType:"expense",amountMinor:24500,currency:"INR",accountId:user.accountId,frequency:"monthly",startDate:today}
      });
      expect(recurring.statusCode).toBe(201);
    }
    const response=await app.inject({method:"GET",url:"/api/v1/reminders/upcoming",headers:{authorization:`Bearer ${owner.token}`}});
    const body=response.json<{from:string;to:string;items:Array<{type:string;amountMinor:number;accountName:string}>}>();
    expect(response.statusCode).toBe(200);
    expect(body.from).toBe(today);
    expect(body.items).toEqual([
      expect.objectContaining({type:"recurring",amountMinor:24500,accountName:"Primary bank"})
    ]);
  });

  it("shows a positive credit-card opening liability on its upcoming due date",async()=>{
    const user=await createUserWithAccount();
    const dateParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const today=`${dateParts.get("year")}-${dateParts.get("month")}-${dateParts.get("day")}`;
    const [year,month,day]=today.split("-").map(Number);
    const dueDay=day<=25?day+5:5;
    const account=await app.inject({
      method:"POST",
      url:"/api/v1/accounts",
      headers:{authorization:`Bearer ${user.token}`},
      payload:{name:"Travel card",accountType:"credit_card",currency:"INR",openingBalanceMinor:50000,ownershipConfirmed:true}
    });
    const accountId=account.json<{id:string}>().id;
    const creditCard=await app.inject({
      method:"POST",
      url:"/api/v1/credit-cards",
      headers:{authorization:`Bearer ${user.token}`},
      payload:{accountId,cardName:"Travel card",creditLimitMinor:500000,dueDay}
    });
    expect(creditCard.statusCode).toBe(201);
    const balance=await app.inject({method:"GET",url:`/api/v1/accounts/${accountId}/balance`,headers:{authorization:`Bearer ${user.token}`}});
    expect(balance.json<{balanceMinor:number}>().balanceMinor).toBe(50000);
    const reminders=await app.inject({method:"GET",url:"/api/v1/reminders/upcoming",headers:{authorization:`Bearer ${user.token}`}});
    expect(reminders.json<{items:Array<{type:string;amountMinor:number}>}>().items).toEqual(expect.arrayContaining([
      expect.objectContaining({type:"credit_card",amountMinor:50000})
    ]));
  });

  it("returns upcoming loan installments with their remaining balance",async()=>{
    const user=await createUserWithAccount();
    const dateParts=new Map(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const today=`${dateParts.get("year")}-${dateParts.get("month")}-${dateParts.get("day")}`;
    const start=new Date(`${today}T00:00:00.000Z`);
    start.setUTCDate(start.getUTCDate()-20);
    const startDate=start.toISOString().slice(0,10);
    const dueDate=new Date(start);
    dueDate.setUTCMonth(dueDate.getUTCMonth()+1);
    const account=await app.inject({
      method:"POST",
      url:"/api/v1/accounts",
      headers:{authorization:`Bearer ${user.token}`},
      payload:{name:"Home loan",accountType:"loan",currency:"INR",openingBalanceMinor:0,ownershipConfirmed:true}
    });
    const loanAccountId=account.json<{id:string}>().id;
    const loan=await app.inject({
      method:"POST",
      url:"/api/v1/loans",
      headers:{authorization:`Bearer ${user.token}`},
      payload:{accountId:loanAccountId,lenderName:"Housing lender",loanType:"home",originalPrincipalMinor:120000,interestRate:"8.5",startDate,tenureMonths:12}
    });
    expect(loan.statusCode).toBe(201);
    const reminders=await app.inject({method:"GET",url:"/api/v1/reminders/upcoming",headers:{authorization:`Bearer ${user.token}`}});
    expect(reminders.statusCode).toBe(200);
    expect(reminders.json<{items:Array<{type:string;title:string;dueDate:string;amountMinor:number}>}>().items).toEqual(expect.arrayContaining([
      expect.objectContaining({type:"installment",title:"Housing lender installment",dueDate:dueDate.toISOString().slice(0,10),amountMinor:10000})
    ]));
  });

  it("posts imported transactions through the ledger and makes import retries idempotent",async()=>{
    const {token,accountId,categories}=await createUserWithAccount();
    const sourceReference="c".repeat(64);
    const payload={transactionType:"expense",amountMinor:449406,currency:"INR",accountId,categoryId:categories.find(item=>item.name==="Food"&&item.category_type==="expense")!.id,description:"Cafe · Note: Lunch · Tags: #Online",transactionAt:"2026-12-01T06:21:00.000Z",idempotencyKey:`import:${sourceReference}`,sourceType:"import",sourceReference};
    const first=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload});
    expect(first.statusCode).toBe(201);
    const saved=first.json<{id:string}>();
    const replay=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload});
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{id:string;duplicate:boolean}>()).toEqual({id:saved.id,journalEntryId:expect.any(String),duplicate:true});
    const conflict=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload:{...payload,amountMinor:500000}});
    expect(conflict.statusCode).toBe(409);
    const history=await app.inject({method:"GET",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`}});
    expect(history.json<{items:Array<{source_type:string}>}>().items).toEqual([
      expect.objectContaining({source_type:"import"})
    ]);
    const invalid=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload:{...payload,sourceReference:"not-a-hash"}});
    expect(invalid.statusCode).toBe(400);
  });

  it("rejects idempotency-key reuse with a different payload and keeps one posting",async()=>{
    const {token,accountId}=await createUserWithAccount();
    const payload={transactionType:"income",amountMinor:50000,currency:"INR",accountId,description:"Salary",transactionAt:"2026-03-02T10:00:00.000Z",idempotencyKey:"salary-replay"};
    const first=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload});
    expect(first.statusCode).toBe(201);
    const conflict=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload:{...payload,amountMinor:60000}});
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json<{code:string}>().code).toBe("IDEMPOTENCY_CONFLICT");
    const history=await app.inject({method:"GET",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`}});
    expect(history.json<{items:Array<unknown>}>().items).toHaveLength(1);
  });

  it("deduplicates concurrent transaction retries without duplicate journal postings",async()=>{
    const {token,userId,accountId}=await createUserWithAccount();
    const payload={transactionType:"expense",amountMinor:2200,currency:"INR",accountId,description:"Metro",transactionAt:"2026-03-03T08:00:00.000Z",idempotencyKey:"parallel-retry"};
    const responses=await Promise.all([1,2].map(()=>app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload})));
    expect(responses.map(response=>response.statusCode).sort()).toEqual([200,201]);
    const {db}=await import("./db.js");
    const rows=await db.execute({sql:"SELECT COUNT(*) AS transactions,COUNT(DISTINCT journal_entry_id) AS journals FROM transactions WHERE user_id=? AND idempotency_key=?",args:[userId,"parallel-retry"]});
    expect(Number(rows.rows[0].transactions)).toBe(1);
    expect(Number(rows.rows[0].journals)).toBe(1);
  });

  it("rolls back journal and transaction rows when the audit write fails",async()=>{
    const {token,userId,accountId}=await createUserWithAccount();
    const {db}=await import("./db.js");
    await db.execute("CREATE TRIGGER fail_transaction_audit BEFORE INSERT ON audit_log WHEN NEW.entity_type='transaction' BEGIN SELECT RAISE(ABORT,'forced audit failure'); END");
    try {
      telemetryEvents.length=0;
      telemetryExceptions.length=0;
      const response=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`},payload:{transactionType:"expense",amountMinor:1234,currency:"INR",accountId,description:"Atomic failure",idempotencyKey:"atomic-failure"}});
      expect(response.statusCode).toBe(500);
      const errorEvent=telemetryEvents.filter(item=>item.eventType==="FinovaApiError").at(-1);
      expect(errorEvent?.attributes).toMatchObject({statusCode:500,errorType:"ApplicationError",applicationError:true});
      expect(JSON.stringify(errorEvent)).not.toContain("forced audit failure");
      expect(telemetryExceptions[0]?.message).toBe("ApplicationError");
      const rows=await db.execute({sql:"SELECT (SELECT COUNT(*) FROM transactions WHERE user_id=? AND idempotency_key=?) AS transactions,(SELECT COUNT(*) FROM journal_entries WHERE user_id=? AND description='Atomic failure') AS journals",args:[userId,"atomic-failure",userId]});
      expect(Number(rows.rows[0].transactions)).toBe(0);
      expect(Number(rows.rows[0].journals)).toBe(0);
    } finally {
      await db.execute("DROP TRIGGER fail_transaction_audit");
    }
  });

  it("keeps serving requests when New Relic telemetry recording throws",async()=>{
    configureTelemetryAgent({
      recordCustomEvent:()=>{throw new Error("sensitive telemetry transport detail");},
      noticeError:()=>{throw new Error("sensitive telemetry transport detail");}
    });
    try {
      const response=await app.inject({method:"GET",url:"/health"});
      expect(response.statusCode).toBe(200);
      expect(response.headers["x-correlation-id"]).toBeTruthy();
    } finally {
      configureTelemetryAgent(testTelemetryAgent);
    }
  });

  it("makes offline sync operations durable and rejects conflicting operation replays",async()=>{
    const {token,userId,accountId}=await createUserWithAccount();
    const operation={deviceId:"device-1",idempotencyKey:"offline-sms-1",operationType:"transaction",payload:{transactionType:"income",amountMinor:7300,currency:"INR",accountId,description:"Cashback",transactionAt:"2026-03-04T12:00:00.000Z"}};
    const first=await app.inject({method:"POST",url:"/api/v1/sync/operations",headers:{authorization:`Bearer ${token}`},payload:operation});
    expect(first.statusCode).toBe(201);
    expect(first.json<{status:string}>().status).toBe("completed");
    const replay=await app.inject({method:"POST",url:"/api/v1/sync/operations",headers:{authorization:`Bearer ${token}`},payload:operation});
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{status:string}>().status).toBe("duplicate");
    const conflict=await app.inject({method:"POST",url:"/api/v1/sync/operations",headers:{authorization:`Bearer ${token}`},payload:{...operation,payload:{...operation.payload,amountMinor:9000}}});
    expect(conflict.statusCode).toBe(409);
    const history=await app.inject({method:"GET",url:"/api/v1/transactions",headers:{authorization:`Bearer ${token}`}});
    expect(history.json<{items:Array<unknown>}>().items).toHaveLength(1);
  });

  it("keeps captured and imported transactions isolated to the authenticated user's accounts and categories",async()=>{
    const owner=await createUserWithAccount();
    const other=await createUserWithAccount();
    const foodCategory=owner.categories.find(item=>item.name==="Food"&&item.category_type==="expense")!;
    const response=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${other.token}`},payload:{transactionType:"expense",amountMinor:1000,currency:"INR",accountId:owner.accountId,categoryId:foodCategory.id,sourceType:"sms",sourceReference:"b".repeat(64),idempotencyKey:`sms:${"b".repeat(64)}`}});
    expect(response.statusCode).toBe(400);
    const importReference="d".repeat(64);
    const importResponse=await app.inject({method:"POST",url:"/api/v1/transactions",headers:{authorization:`Bearer ${other.token}`},payload:{transactionType:"expense",amountMinor:1000,currency:"INR",accountId:owner.accountId,categoryId:foodCategory.id,sourceType:"import",sourceReference:importReference,idempotencyKey:`import:${importReference}`}});
    expect(importResponse.statusCode).toBe(400);
    const otherHistory=await app.inject({method:"GET",url:"/api/v1/transactions",headers:{authorization:`Bearer ${other.token}`}});
    expect(otherHistory.json<{items:Array<unknown>}>().items).toHaveLength(0);
  });

  it("posts transfers atomically and rejects conflicting transfer replays",async()=>{
    const user=await createUserWithAccount();
    const second=await app.inject({method:"POST",url:"/api/v1/accounts",headers:{authorization:`Bearer ${user.token}`},payload:{name:"Savings",accountType:"bank",currency:"INR",openingBalanceMinor:0,ownershipConfirmed:true}});
    const toAccountId=second.json<{id:string}>().id;
    const payload={fromAccountId:user.accountId,toAccountId,amountMinor:10000,currency:"INR",idempotencyKey:"transfer-replay"};
    const first=await app.inject({method:"POST",url:"/api/v1/transfers",headers:{authorization:`Bearer ${user.token}`},payload});
    expect(first.statusCode).toBe(201);
    const replay=await app.inject({method:"POST",url:"/api/v1/transfers",headers:{authorization:`Bearer ${user.token}`},payload});
    expect(replay.statusCode).toBe(200);
    const conflict=await app.inject({method:"POST",url:"/api/v1/transfers",headers:{authorization:`Bearer ${user.token}`},payload:{...payload,amountMinor:11000}});
    expect(conflict.statusCode).toBe(409);
    const [fromBalance,toBalance]=await Promise.all([
      app.inject({method:"GET",url:`/api/v1/accounts/${user.accountId}/balance`,headers:{authorization:`Bearer ${user.token}`}}),
      app.inject({method:"GET",url:`/api/v1/accounts/${toAccountId}/balance`,headers:{authorization:`Bearer ${user.token}`}})
    ]);
    expect(fromBalance.json<{balanceMinor:number}>().balanceMinor).toBe(90000);
    expect(toBalance.json<{balanceMinor:number}>().balanceMinor).toBe(10000);
  });
});
