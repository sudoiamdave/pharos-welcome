import { timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { runtime as chainRuntime } from "./chain";
import { context, deployment, publicSettings, requireDeployment, settings, type Deployment } from "./config";
import type { Database } from "./db";
import { activationStatus, enroll, submitSweep, submitSweepHash } from "./enrollment";
import { addressInput, ApiError, endpoint, hexInput, input, json, limitRequests, validOrigin } from "./http";
import { adminData, runSync, transactionRecord } from "./indexer";
import { createChallenge, endSession, requireSession, sessionCookie, startSession } from "./session";
import { actionInput, broadcast, prepare, setupWallet, walletStatus } from "./sponsorship";

function scheduleSync(db: Database, deployed: Deployment) {
  after(async () => {
    try {
      await runSync(db, deployed, 3_000);
    } catch {
      console.warn("Could not access the shared Atlantic indexer state.");
    }
  });
}

export function configGet() {
  return endpoint(async () => {
    const config = settings();
    const deployed = deployment(config);
    if (deployed) scheduleSync((await context(config)).db, deployed);
    return json(publicSettings(config));
  });
}

export function walletGet(request: Request) {
  return endpoint(async () => {
    const address = addressInput(new URL(request.url).searchParams.get("address"));
    const config = settings();
    const deployed = deployment(config);
    if (!deployed) return json(setupWallet(address));
    const { db } = await context(config);
    await limitRequests(db, "wallet", "all", 480);
    await limitRequests(db, "wallet", address, 45);
    scheduleSync(db, deployed);
    return json(await walletStatus(db, chainRuntime(deployed), address));
  });
}

export function challengePost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    const origin = validOrigin(request, config.origin);
    const body = await input(request);
    await limitRequests(db, "challenge", "all", 200);
    return json(await createChallenge(db, addressInput(body.address), origin));
  });
}

export function sessionPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    const origin = validOrigin(request, config.origin);
    const body = await input(request);
    const address = addressInput(body.address);
    if (typeof body.message !== "string" || body.message.length > 1024) {
      throw new ApiError(400, "invalid_message", "Review the current sign-in request.");
    }
    await limitRequests(db, "session", address, 20);
    await limitRequests(db, "session", "all", 200);
    const token = await startSession(db, address, body.message, hexInput(body.signature, 65, 65), origin);
    return json({ address }, { headers: { "Set-Cookie": sessionCookie(token, origin) } });
  });
}

export function logoutPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    const origin = validOrigin(request, config.origin);
    return json({ ended: true }, { headers: { "Set-Cookie": await endSession(db, request, origin) } });
  });
}

export function enrollPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    validOrigin(request, config.origin);
    const wallet = await requireSession(db, request);
    const deployed = requireDeployment(config);
    const chain = chainRuntime(deployed);
    const { invite } = await input(request);
    if (!deployed.faucetWarmup && (typeof invite !== "string" || invite.length > 128)) {
      throw new ApiError(400, "invalid_invite", "Enter a valid demo invite.");
    }
    await limitRequests(db, "enroll", wallet, 10);
    const existing = await activationStatus(db, chain, wallet);
    if (existing) {
      scheduleSync(db, deployed);
      return json(existing);
    }
    const activation = await enroll(db, chain, wallet, typeof invite === "string" ? invite.trim() : undefined);
    scheduleSync(db, deployed);
    return json(activation, { status: activation.phase === "complete" ? 200 : 202 });
  });
}

export function sweepPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    validOrigin(request, config.origin);
    const wallet = await requireSession(db, request);
    await limitRequests(db, "sweep", wallet, 12);
    const deployed = requireDeployment(config);
    const body = await input(request);
    const raw = body.raw === undefined ? undefined : hexInput(body.raw, 1024);
    const hash = body.hash === undefined ? undefined : hexInput(body.hash, 32, 32);
    if ((raw === undefined) === (hash === undefined)) {
      throw new ApiError(400, "invalid_sweep", "Submit the signed activation transfer or its transaction hash.");
    }
    const result = hash
      ? await submitSweepHash(db, chainRuntime(deployed), wallet, hash)
      : await submitSweep(db, chainRuntime(deployed), wallet, raw!);
    scheduleSync(db, deployed);
    return json(result, { status: 202 });
  });
}

export function preparePost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    validOrigin(request, config.origin);
    const wallet = await requireSession(db, request);
    await limitRequests(db, "prepare", wallet, 12);
    const { action } = await input(request);
    const deployed = requireDeployment(config);
    const quote = await prepare(db, chainRuntime(deployed), wallet, actionInput(action));
    scheduleSync(db, deployed);
    return json(quote);
  });
}

export function broadcastPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    validOrigin(request, config.origin);
    const wallet = await requireSession(db, request);
    await limitRequests(db, "broadcast", wallet, 12);
    const { raw } = await input(request);
    const deployed = requireDeployment(config);
    const result = await broadcast(db, chainRuntime(deployed), wallet, hexInput(raw, 4096));
    scheduleSync(db, deployed);
    return json(result, { status: 202 });
  });
}

export function adminGet(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    const wallet = await requireSession(db, request);
    await limitRequests(db, "admin", wallet, 30);
    const deployed = requireDeployment(config);
    const data = await adminData(db, chainRuntime(deployed), wallet);
    scheduleSync(db, deployed);
    return json(data);
  });
}

export function transactionGet(request: Request) {
  return endpoint(async () => {
    const { config, db } = await context();
    const wallet = await requireSession(db, request);
    const deployed = requireDeployment(config);
    const hash = hexInput(new URL(request.url).searchParams.get("hash"), 32, 32);
    await limitRequests(db, "transaction", wallet, 60);
    const record = await transactionRecord(db, chainRuntime(deployed), hash);
    if (!record || record.wallet !== wallet) throw new ApiError(404, "receipt_not_found", "No record was found for this wallet.");
    scheduleSync(db, deployed);
    return json(record);
  });
}

export function cronGet(request: Request) {
  return endpoint(async () => {
    const secret = process.env.CRON_SECRET;
    const actual = Buffer.from(request.headers.get("authorization") ?? "");
    const expected = Buffer.from(`Bearer ${secret ?? ""}`);
    if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new ApiError(401, "cron_unauthorized", "The indexer requires a valid bearer token.");
    }
    const config = settings();
    const deployed = requireDeployment(config);
    const { db } = await context(config);
    const status = await runSync(db, deployed);
    return json({ status }, { status: status === "retry" ? 503 : 200 });
  });
}
