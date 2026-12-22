"use strict";

const enabled = process.env.NEW_RELIC_ENABLED === "true";
const licenseKey = process.env.NEW_RELIC_LICENSE_KEY?.trim() ?? "";

if (enabled && !licenseKey) {
  process.emitWarning("New Relic is enabled without a license key; monitoring will remain disabled.");
}

const sensitiveAttributeExclusions = [
  "request.parameters.*",
  "request.headers.*",
  "response.headers.*",
  "request.uri",
  "request.path",
  "http.url",
  "url.full",
  "db.statement",
  "sql",
  "user.*",
  "account.*",
  "transaction.*",
  "financial.*"
];

exports.config = {
  agent_enabled: enabled && licenseKey.length > 0,
  app_name: [process.env.NEW_RELIC_APP_NAME || "Finova API"],
  license_key: licenseKey,
  allow_all_headers: false,
  distributed_tracing: {
    enabled: process.env.NEW_RELIC_DISTRIBUTED_TRACING_ENABLED !== "false"
  },
  audit_log: {
    enabled: false
  },
  logging: {
    enabled: process.env.NEW_RELIC_LOG_ENABLED !== "false",
    level: process.env.NEW_RELIC_LOG_LEVEL || "warn",
    filepath: process.env.NEW_RELIC_LOG || "stderr"
  },
  attributes: {
    enabled: true,
    exclude: sensitiveAttributeExclusions
  },
  transaction_tracer: {
    record_sql: "obfuscated",
    attributes: {
      enabled: true,
      exclude: sensitiveAttributeExclusions
    }
  },
  transaction_events: {
    attributes: {
      enabled: true,
      exclude: sensitiveAttributeExclusions
    }
  },
  error_collector: {
    enabled: true,
    attributes: {
      enabled: false
    }
  },
  strip_exception_messages: {
    enabled: true
  },
  application_logging: {
    forwarding: {
      enabled: false
    },
    local_decorating: {
      enabled: false
    },
    metrics: {
      enabled: true
    }
  }
};
