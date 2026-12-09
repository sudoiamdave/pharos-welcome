import { createHash, randomBytes } from "node:crypto";
import { verifyMessage, type Address, type Hex } from "viem";
import { ATLANTIC_CHAIN_ID } from "../lib/network";
import type { Database } from "./db";
import { ApiError } from "./http";

const challengeMs = 5 * 60_000;
const sessionMs = 30 * 60_000;
const cookieName = "pharos_welcome_session";

type Session = { digest: string; wallet: Address; expiry: Date };
type Challenge = Session & { origin: string };

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function createChallenge(db: Database, address: Address, origin: string, now = Date.now()) {
  const expiry = new Date(now + challengeMs);
  const nonce = randomBytes(24).toString("hex");
  const message = [
    "Sign in to Pharos Welcome", origin, "", `Wallet: ${address}`,
    `Chain ID: ${ATLANTIC_CHAIN_ID}`, `Nonce: ${nonce}`, `Expires: ${expiry.toISOString()}`,
  ].join("\n");
  const challenges = db.collection<Challenge>("challenges");
  const active = { expiry: { $gt: new Date(now) } };
  await db.transaction("challenge-capacity", async (session) => {
    if (await challenges.countDocuments(active, { session, limit: 1000 }) >= 1000 ||
        await challenges.countDocuments({ ...active, wallet: address }, { session, limit: 5 }) >= 5) {
      throw new ApiError(429, "challenge_limit", "Too many sign-in requests. Try again in a few minutes.");
    }
    await challenges.insertOne({ digest: hashText(message), wallet: address, origin, expiry }, { session });
  });
  return { message, expiresAt: expiry.getTime() };
}

function expiredChallenge() {
  return new ApiError(401, "challenge_expired", "This sign-in request has expired or already used its one signature.");
}

export async function startSession(db: Database, address: Address, message: string, signature: Hex, origin: string, now?: number) {
  const challenges = db.collection<Challenge>("challenges");
  const criteria = { digest: hashText(message), wallet: address, origin };
  const match = await challenges.findOne({ ...criteria, expiry: { $gt: new Date(now ?? Date.now()) } });
  if (!match) throw expiredChallenge();
  let verified = false;
  try {
    verified = await verifyMessage({ address, message, signature });
  } catch {
    throw new ApiError(401, "invalid_signature", "The wallet signature could not be verified.");
  }
  if (!verified) throw new ApiError(401, "invalid_signature", "The wallet signature could not be verified.");
  const token = randomBytes(32).toString("hex");
  const sessions = db.collection<Session>("sessions");
  await db.transaction(null, async (session) => {
    const completedAt = now ?? Date.now();
    const consumed = await challenges.deleteOne({ ...criteria, expiry: { $gt: new Date(completedAt) } }, { session });
    if (!consumed.deletedCount) throw expiredChallenge();
    await sessions.insertOne({ digest: hashText(token), wallet: address, expiry: new Date(completedAt + sessionMs) }, { session });
  });
  return token;
}

export async function sessionAddress(db: Database, token: string, now = Date.now()): Promise<Address | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await db.collection<Session>("sessions").findOne({ digest: hashText(token), expiry: { $gt: new Date(now) } });
  return row?.wallet ?? null;
}

export async function requireSession(db: Database, request: Request): Promise<Address> {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)pharos_welcome_session=([0-9a-f]{64})(?=;|$)/)?.[1] ?? "";
  const address = await sessionAddress(db, token);
  if (!address) throw new ApiError(401, "session_required", "Sign in with your wallet to continue.");
  return address;
}

export function sessionCookie(token: string, origin: string): string {
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionMs / 1000}${secure}`;
}

export async function endSession(db: Database, request: Request, origin: string): Promise<string> {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)pharos_welcome_session=([0-9a-f]{64})(?=;|$)/)?.[1];
  if (token) await db.collection<Session>("sessions").deleteOne({ digest: hashText(token) });
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  return `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}
