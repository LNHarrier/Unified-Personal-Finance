import { config } from "./config.js";

export interface OtpProvider {
  send(phoneNumber: string): Promise<void>;
  verify(phoneNumber: string, code: string): Promise<boolean>;
}

export class OtpServiceError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = "OtpServiceError";
    this.statusCode = statusCode;
  }
}

class TwilioVerifyProvider implements OtpProvider {
  private readonly baseUrl: string;
  private readonly authorization: string;

  constructor(accountSid: string, authToken: string, serviceSid: string) {
    this.baseUrl = `https://verify.twilio.com/v2/Services/${encodeURIComponent(serviceSid)}`;
    this.authorization = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`;
  }

  async send(phoneNumber: string) {
    await this.request("Verifications", { To: phoneNumber, Channel: "sms" });
  }

  async verify(phoneNumber: string, code: string) {
    const result = await this.request("VerificationCheck", { To: phoneNumber, Code: code });
    return result.status === "approved";
  }

  private async request(resource: string, values: Record<string, string>) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(`${this.baseUrl}/${resource}`, {
        method: "POST",
        headers: {
          Authorization: this.authorization,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams(values),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new OtpServiceError("The verification service could not process the request.", 502);
      }
      const result = await response.json() as { status?: string };
      return result;
    } catch (error) {
      if (error instanceof OtpServiceError) throw error;
      throw new OtpServiceError("The verification service is temporarily unavailable.", 502);
    } finally {
      clearTimeout(timeout);
    }
  }
}

let providerOverride: OtpProvider | null = null;

export function configureOtpProvider(provider: OtpProvider | null) {
  providerOverride = provider;
}

export function getOtpProvider(): OtpProvider {
  if (providerOverride) return providerOverride;
  if (
    config.otpProvider === "twilio" &&
    config.twilioAccountSid &&
    config.twilioAuthToken &&
    config.twilioVerifyServiceSid
  ) {
    return new TwilioVerifyProvider(
      config.twilioAccountSid,
      config.twilioAuthToken,
      config.twilioVerifyServiceSid
    );
  }
  throw new OtpServiceError("Phone verification is not configured.");
}
