import { createRequire } from "node:module";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { configureTelemetryAgent, isNewRelicAgent } from "./monitoring.js";

try {
  const telemetryAgent: unknown = createRequire(import.meta.url)("newrelic");
  if (isNewRelicAgent(telemetryAgent)) configureTelemetryAgent(telemetryAgent);
  else console.warn("New Relic API unavailable; API telemetry is disabled.");
} catch {
  console.warn("New Relic could not initialize; API will continue without telemetry.");
}

const app=await createApp();
await app.listen({port:config.port,host:config.host});
