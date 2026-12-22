import "dotenv/config";

const defaultJwtSecret = "development-only-secret-change-before-production-32-chars";

export function validateProductionConfiguration(environment: NodeJS.ProcessEnv) {
  if (environment.NODE_ENV !== "production") return;

  const problems: string[] = [];
  const jwtSecret = environment.JWT_SECRET ?? "";
  if (jwtSecret.length < 32 || jwtSecret === defaultJwtSecret) {
    problems.push("JWT_SECRET must be explicitly configured with at least 32 characters");
  }

  const databaseUrl = environment.DATABASE_URL ?? "";
  if (!databaseUrl.startsWith("libsql://") && !databaseUrl.startsWith("https://")) {
    problems.push("DATABASE_URL must use a remote TLS-protected libSQL endpoint");
  }
  if (!environment.DATABASE_AUTH_TOKEN?.trim()) {
    problems.push("DATABASE_AUTH_TOKEN must be configured");
  }

  const origins = (environment.CORS_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
  const hasInvalidOrigin = origins.some((origin) => {
    try {
      const parsed = new URL(origin);
      return parsed.protocol !== "https:" || parsed.origin !== origin;
    } catch {
      return true;
    }
  });
  if (origins.length === 0 || hasInvalidOrigin) {
    problems.push("CORS_ORIGINS must contain exact HTTPS origins");
  }

  if (problems.length > 0) {
    throw new Error(`Invalid production configuration: ${problems.join("; ")}.`);
  }
}

validateProductionConfiguration(process.env);

const configuredCorsOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const developmentCorsOrigins = process.env.NODE_ENV === "production"
  ? []
  : ["http://localhost:5173", "http://127.0.0.1:5173"];

export const config = {
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? "0.0.0.0",
  databaseUrl: process.env.DATABASE_URL ?? "file:./data/finova.db",
  jwtSecret: process.env.JWT_SECRET ?? defaultJwtSecret,
  otpProvider: process.env.OTP_PROVIDER ?? "",
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID ?? "",
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN ?? "",
  twilioVerifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID ?? "",
  corsOrigins: [...new Set([...configuredCorsOrigins, ...developmentCorsOrigins])],
};
