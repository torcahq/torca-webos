/** Reads `.env` in the app's folder, if there is one. Values already set win. Imported first, for its effect. */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, ".env");
if (existsSync(file)) process.loadEnvFile(file);
