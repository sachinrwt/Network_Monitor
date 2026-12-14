import fs from "node:fs";
import path from "node:path";

/**
 * Parse a .env file into a plain key-value object without external dependencies.
 */
export function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function loadRootEnv(envPath = path.resolve(process.cwd(), ".env")) {
  const fileVars = fs.existsSync(envPath)
    ? parseDotEnv(fs.readFileSync(envPath, "utf8"))
    : {};
  return { ...fileVars, ...process.env };
}

export function parseVerifyTls(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return true;
  }
  const cleaned = String(raw).trim();
  const lowered = cleaned.toLowerCase();
  if (["1", "true", "yes"].includes(lowered)) return true;
  if (["0", "false", "no"].includes(lowered)) return false;
  return cleaned;
}
