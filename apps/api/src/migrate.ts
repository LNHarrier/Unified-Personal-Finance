import { migrate } from "./schema.js";
import { db } from "./db.js";

await migrate();
console.log("Finova database migration complete.");
db.close();
