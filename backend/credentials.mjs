import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;

function parseKeyMaterial(raw) {
  const cleaned = String(raw || "").trim();
  if (!cleaned) return null;
  if (/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    return Buffer.from(cleaned, "hex");
  }
  try {
    const b64 = Buffer.from(cleaned, "base64");
    if (b64.length === 32 && cleaned.length >= 43) {
      return b64;
    }
  } catch {
    // Fall back to SHA-256 derivation for arbitrary passphrases
  }
  return crypto.createHash("sha256").update(cleaned, "utf8").digest();
}

export class CredentialCipher {
  constructor({
    secretKey =
      process.env.APP_ENCRYPTION_KEY ||
      process.env.UNIFI_SECRET_KEY ||
      process.env.CREDENTIAL_ENCRYPTION_KEY ||
      "",
    keyFilePath = null,
    strict = String(process.env.STRICT_SECRET_KEY || "").toLowerCase() === "true",
  } = {}) {
    this.keyVersion = "v1";
    this.keySource = "env";
    let keyBuf = parseKeyMaterial(secretKey);

    if (!keyBuf && strict) {
      throw new Error(
        "Credential encryption key unavailable: set UNIFI_SECRET_KEY (or CREDENTIAL_ENCRYPTION_KEY) in environment"
      );
    }

    if (!keyBuf && keyFilePath && keyFilePath !== ":memory:") {
      this.keySource = "key_file";
      if (fs.existsSync(keyFilePath)) {
        const fileHex = fs.readFileSync(keyFilePath, "utf8").trim();
        keyBuf = parseKeyMaterial(fileHex);
      }
      if (!keyBuf) {
        fs.mkdirSync(path.dirname(keyFilePath), { recursive: true });
        const generated = crypto.randomBytes(32).toString("hex");
        fs.writeFileSync(keyFilePath, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
        keyBuf = Buffer.from(generated, "hex");
      }
    }

    if (!keyBuf) {
      this.keySource = "ephemeral";
      keyBuf = crypto.randomBytes(32);
    }

    if (keyBuf.length !== 32) {
      throw new Error("Credential encryption key must resolve to 32 bytes (256-bit)");
    }
    this._key = keyBuf;
  }

  getStatus() {
    return {
      ready: Buffer.isBuffer(this._key) && this._key.length === 32,
      key_version: this.keyVersion,
      key_source: this.keySource,
      algorithm: ALGORITHM,
    };
  }

  encrypt(plaintext) {
    const raw = String(plaintext ?? "");
    if (!raw) {
      throw new Error("Cannot encrypt empty credential");
    }
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, this._key, iv);
    const encrypted = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      ciphertext: encrypted.toString("base64"),
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
      keyVersion: this.keyVersion,
    };
  }

  decrypt({ ciphertext, iv, authTag }) {
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      this._key,
      Buffer.from(String(iv), "base64")
    );
    decipher.setAuthTag(Buffer.from(String(authTag), "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(String(ciphertext), "base64")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  }
}

export function sanitizeSecretString(message, secrets = []) {
  let out = String(message ?? "");
  for (const s of secrets) {
    if (s && String(s).length >= 4) {
      out = out.split(String(s)).join("[REDACTED]");
    }
  }
  out = out.replace(/(X-API-Key|Authorization|Cookie|TOKEN)\s*[:=]\s*[^\s;,'"]+/gi, "$1=[REDACTED]");
  return out;
}
