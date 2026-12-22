import { createClient } from "@libsql/client";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { config } from "./config.js";

if (config.databaseUrl.startsWith("file:")) {
  const path = config.databaseUrl.slice(5);
  if (path !== ":memory:" && !path.includes("cache=")) {
    await mkdir(dirname(path), { recursive: true });
  }
}

export const db = createClient({
  url: config.databaseUrl,
  authToken: process.env.DATABASE_AUTH_TOKEN,
});
