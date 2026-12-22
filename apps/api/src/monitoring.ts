import type { FastifyInstance, FastifyRequest } from "fastify";

type TelemetryAttributes = Record<string, string | number | boolean>;

export type NewRelicAgent = {
  recordCustomEvent: (eventType: string, attributes: TelemetryAttributes) => void;
  noticeError: (error: Error, attributes?: TelemetryAttributes) => void;
};

export function isNewRelicAgent(value: unknown): value is NewRelicAgent {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "recordCustomEvent") === "function" &&
    typeof Reflect.get(value, "noticeError") === "function";
}

declare module "fastify" {
  interface FastifyRequest {
    finovaRequestStartedAt?: bigint;
    finovaErrorType?: string;
  }
}

let agent: NewRelicAgent | undefined;
let warningEmitted = false;

export function configureTelemetryAgent(telemetryAgent: NewRelicAgent): void {
  agent = telemetryAgent;
}

function warnTelemetryFailure(): void {
  if (warningEmitted) return;
  warningEmitted = true;
  console.warn("New Relic telemetry recording failed; API request handling continues.");
}

function safeEndpoint(request: FastifyRequest): string {
  const route = request.routeOptions.url;
  return typeof route === "string" && route.startsWith("/") ? route : "unmatched";
}

function classifyError(error: Error): string {
  if (error.name === "ZodError") return "ValidationError";
  if (error.name === "LedgerError") return "LedgerError";
  return "ApplicationError";
}

function recordCustomEvent(eventType: string, attributes: TelemetryAttributes): void {
  try {
    agent?.recordCustomEvent(eventType, attributes);
  } catch {
    warnTelemetryFailure();
  }
}

function recordException(errorType: string, attributes: TelemetryAttributes): void {
  try {
    agent?.noticeError(new Error(errorType), attributes);
  } catch {
    warnTelemetryFailure();
  }
}

export function registerApiMonitoring(app: FastifyInstance): void {
  app.addHook("onRequest", (request, reply, done) => {
    request.finovaRequestStartedAt = process.hrtime.bigint();
    reply.header("x-correlation-id", request.id);
    done();
  });

  app.addHook("onError", (request, _reply, error, done) => {
    request.finovaErrorType = classifyError(error);
    done();
  });

  app.addHook("onResponse", (request, reply, done) => {
    const elapsed = request.finovaRequestStartedAt === undefined
      ? 0
      : Number(process.hrtime.bigint() - request.finovaRequestStartedAt) / 1_000_000;
    const isApplicationError = reply.statusCode >= 500;
    const commonAttributes: TelemetryAttributes = {
      method: request.method,
      endpoint: safeEndpoint(request),
      statusCode: reply.statusCode,
      responseTimeMs: Math.round(elapsed * 1000) / 1000,
      timestamp: Date.now(),
      correlationId: request.id,
      applicationError: isApplicationError
    };

    recordCustomEvent("FinovaApiRequest", commonAttributes);
    if (isApplicationError) {
      const errorType = request.finovaErrorType ?? "HttpServerError";
      const errorAttributes = { ...commonAttributes, errorType };
      recordCustomEvent("FinovaApiError", errorAttributes);
      recordException(errorType, errorAttributes);
    }
    done();
  });
}
