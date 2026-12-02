import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getRemoteVaultConfig, getVaultSecret } from "@/lib/env";

const DATA_DIR = path.join(process.cwd(), ".ultron-data");
const VAULT_FILE = path.join(DATA_DIR, "vault.enc.json");

function deriveVaultKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update(`ultron-vault-v1:${getVaultSecret()}`)
    .digest();
}

function encryptVaultBlob<T>(payload: T): string {
  const key = deriveVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([
    cipher.update(json, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
}

function decryptVaultBlob<T>(token: string): T | null {
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 28) {
      return null;
    }
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const key = deriveVaultKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString("utf8")) as T;
  } catch {
    return null;
  }
}

async function readLocalVaultMap(): Promise<Record<string, string>> {
  try {
    const raw = await fs.readFile(VAULT_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function writeLocalVaultMap(map: Record<string, string>): Promise<boolean> {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    await fs.writeFile(VAULT_FILE, JSON.stringify(map, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    return true;
  } catch {
    return false;
  }
}

export async function readEncryptedVaultKey<T>(keyName: string): Promise<T | null> {
  const remote = getRemoteVaultConfig();
  const fullKey = `ultron:vault:${keyName}`;

  if (remote.configured && remote.url && remote.token) {
    try {
      const res = await fetch(`${remote.url}/get/${encodeURIComponent(fullKey)}`, {
        headers: { Authorization: `Bearer ${remote.token}` },
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: string | null };
        if (typeof data.result === "string" && data.result.length > 0) {
          return decryptVaultBlob<T>(data.result);
        }
        return null;
      }
    } catch {
      return null;
    }
  }

  const localMap = await readLocalVaultMap();
  const cipherText = localMap[keyName];
  if (!cipherText) {
    return null;
  }
  return decryptVaultBlob<T>(cipherText);
}

export async function writeEncryptedVaultKey<T>(
  keyName: string,
  payload: T
): Promise<boolean> {
  const cipherText = encryptVaultBlob(payload);
  const remote = getRemoteVaultConfig();
  const fullKey = `ultron:vault:${keyName}`;

  if (remote.configured && remote.url && remote.token) {
    try {
      const res = await fetch(`${remote.url}/set/${encodeURIComponent(fullKey)}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${remote.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(cipherText),
      });
      if (res.ok) {
        return true;
      }
    } catch {
      return false;
    }
  }

  const localMap = await readLocalVaultMap();
  localMap[keyName] = cipherText;
  return writeLocalVaultMap(localMap);
}
