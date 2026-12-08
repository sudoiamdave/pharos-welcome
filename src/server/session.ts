import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { verifyMessage, type Address, type Hex } from "viem";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import { inTransaction } from "./db";
import { ApiError } from "./http";

const challengeMs = 5 * 60_000;
const sessionMs = 30 * 60_000;
const cookieName = "pharos_welcome_session";

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function createChallenge(db: DatabaseSync, address: Address, origin: string, now = Date.now()) {
  const expiry = now + challengeMs;
  const nonce = randomBytes(24).toString("hex");
  const message = [
    "Sign in to Pharos Welcome", origin, "", `Wallet: ${address}`,
    `Chain ID: ${ATLANTIC_CHAIN_ID}`, `Nonce: ${nonce}`, `Expires: ${new Date(expiry).toISOString()}`,
  ].join("\n");
  inTransaction(db, () => {
    db.prepare("DELETE FROM challenges WHERE expiry <= ?").run(now);
    const total = db.prepare("SELECT COUNT(*) AS count FROM challenges").get();
    const own = db.prepare("SELECT COUNT(*) AS count FROM challenges WHERE wallet = ?").get(address);
    if (Number(total?.count) >= 1000 || Number(own?.count) >= 5) {
      throw new ApiError(429, "challenge_limit", "Too many sign-in requests. Try again in a few minutes.");
    }
    db.prepare("INSERT INTO challenges VALUES (?, ?, ?, ?)").run(hashText(message), address, origin, expiry);
  });
  return { message, expiresAt: expiry };
}

export async function startSession(db: DatabaseSync, address: Address, message: string, signature: Hex, origin: string, now?: number) {
  const time = now ?? Date.now();
  const digest = hashText(message);
  const match = db.prepare("SELECT 1 FROM challenges WHERE digest=? AND wallet=? AND origin=? AND expiry>?").get(digest, address, origin, time);
  if (!match) throw new ApiError(401, "challenge_expired", "This sign-in request has expired or already used its one signature.");
  let verified = false;
  try {
    verified = await verifyMessage({ address, message, signature });
  } catch {
    throw new ApiError(401, "invalid_signature", "The wallet signature could not be verified.");
  }
  if (!verified) throw new ApiError(401, "invalid_signature", "The wallet signature could not be verified.");
  const token = randomBytes(32).toString("hex");
  const completedAt = now ?? Date.now();
  inTransaction(db, () => {
    const deleted = db.prepare("DELETE FROM challenges WHERE digest=? AND expiry>?").run(digest, completedAt);
    if (!deleted.changes) throw new ApiError(401, "challenge_expired", "This sign-in request has expired or already used its one signature.");
    db.prepare("DELETE FROM sessions WHERE expiry <= ?").run(completedAt);
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(hashText(token), address, completedAt + sessionMs);
  });
  return token;
}

export function sessionAddress(db: DatabaseSync, token: string, now = Date.now()): Address | null {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = db.prepare("SELECT wallet FROM sessions WHERE digest=? AND expiry>?").get(hashText(token), now);
  return (row?.wallet as Address | undefined) ?? null;
}

export function requireSession(db: DatabaseSync, request: Request): Address {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)pharos_welcome_session=([0-9a-f]{64})(?=;|$)/)?.[1] ?? "";
  const address = sessionAddress(db, token);
  if (!address) throw new ApiError(401, "session_required", "Sign in with your wallet to continue.");
  return address;
}

export function sessionCookie(token: string, origin: string): string {
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionMs / 1000}${secure}`;
}

export function endSession(db: DatabaseSync, request: Request, origin: string): string {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)pharos_welcome_session=([0-9a-f]{64})(?=;|$)/)?.[1];
  if (token) db.prepare("DELETE FROM sessions WHERE digest=?").run(hashText(token));
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}
