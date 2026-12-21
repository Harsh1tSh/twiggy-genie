import { hash, verify } from "@node-rs/argon2";
import { createHash, randomBytes } from "node:crypto";

/** argon2id with library defaults (m=19 MiB, t=2, p=1: OWASP minimum). */
export const hashPassword = (pw: string) => hash(pw);
export const verifyPassword = (hashed: string, pw: string) => verify(hashed, pw).catch(() => false);

/** Opaque random id with a readable prefix. 256 bits by default. */
export function randomId(prefix: string, bytes = 32): string {
  return `${prefix}_${randomBytes(bytes).toString("base64url")}`;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
