import { createHash, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { db } from "./db.js";
import { config } from "./config.js";

const secret = new TextEncoder().encode(config.jwtSecret);
const sessionIdleDays = 30;

export async function createSession(userId: string) {
  const sessionId = randomUUID();
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setJti(sessionId)
    .sign(secret);
  const now = new Date();
  const expires = new Date(now.getTime() + sessionIdleDays * 24 * 60 * 60 * 1000).toISOString();
  await db.execute({
    sql: "INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)",
    args: [sessionId,userId,createHash("sha256").update(token).digest("hex"),expires,now.toISOString()],
  });
  return { token, expiresAt: expires };
}

export async function changePasswordAndCreateSession(userId:string,currentPasswordHash:string,newPasswordHash:string) {
  const sessionId=randomUUID();
  const token=await new SignJWT({})
    .setProtectedHeader({alg:"HS256"})
    .setSubject(userId)
    .setIssuedAt()
    .setJti(sessionId)
    .sign(secret);
  const now=new Date().toISOString();
  const expires=new Date(Date.now()+sessionIdleDays*24*60*60*1000).toISOString();
  const tokenHash=createHash("sha256").update(token).digest("hex");
  const results=await db.batch([
    {sql:"UPDATE users SET password_hash=?,updated_at=? WHERE id=? AND password_hash=? AND status='active'",args:[newPasswordHash,now,userId,currentPasswordHash]},
    {sql:"UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM users WHERE id=? AND password_hash=?)",args:[now,userId,userId,newPasswordHash]},
    {sql:"INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) SELECT ?,id,?,?,? FROM users WHERE id=? AND password_hash=? AND status='active'",args:[sessionId,tokenHash,expires,now,userId,newPasswordHash]}
  ],"write");
  if(results[0]?.rowsAffected!==1)return null;
  return {token,expiresAt:expires};
}

export async function authenticate(token: string) {
  let verified;
  try {
    verified = await jwtVerify(token, secret);
  } catch {
    return null;
  }

  const sessionId = verified.payload.jti;
  const userId = verified.payload.sub;
  if (typeof sessionId !== "string" || typeof userId !== "string") return null;
  const hash = createHash("sha256").update(token).digest("hex");
  const session = await db.execute({
    sql: "SELECT s.id,s.user_id,s.expires_at,u.email,u.phone_number,u.phone_verified_at,u.display_name,u.status FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.user_id=? AND s.token_hash=? AND s.revoked_at IS NULL",
    args: [sessionId,userId,hash],
  });
  if (session.rows.length !== 1 || session.rows[0].status !== "active") return null;
  const now = new Date();
  const expiresAt = Date.parse(String(session.rows[0].expires_at));
  if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) return null;
  if (expiresAt < now.getTime() + sessionIdleDays * 12 * 60 * 60 * 1000) {
    const renewedExpiry = new Date(now.getTime() + sessionIdleDays * 24 * 60 * 60 * 1000).toISOString();
    const renewed = await db.execute({
      sql: "UPDATE sessions SET expires_at=? WHERE id=? AND user_id=? AND token_hash=? AND revoked_at IS NULL AND expires_at>?",
      args: [renewedExpiry,sessionId,userId,hash,now.toISOString()],
    });
    if (renewed.rowsAffected !== 1) return null;
  }
  return {
    sessionId,
    userId,
    email: session.rows[0].email ? String(session.rows[0].email) : null,
    phoneNumber: session.rows[0].phone_number ? String(session.rows[0].phone_number) : null,
    phoneVerifiedAt: session.rows[0].phone_verified_at ? String(session.rows[0].phone_verified_at) : null,
    displayName: String(session.rows[0].display_name)
  };
}
