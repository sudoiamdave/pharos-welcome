import { runtime as chainRuntime } from "./chain";
import { context, deployment, publicSettings, requireDeployment, settings } from "./config";
import { activationStatus, enroll, submitSweep } from "./enrollment";
import { addressInput, ApiError, endpoint, hexInput, input, json, limitRequests, validOrigin } from "./http";
import { adminData, scheduleSync, transactionRecord } from "./indexer";
import { createChallenge, endSession, requireSession, sessionCookie, startSession } from "./session";
import { actionInput, broadcast, prepare, setupWallet, walletStatus } from "./sponsorship";

export function configGet() {
  return endpoint(() => {
    const config = settings();
    const deployed = deployment(config);
    if (deployed) scheduleSync(context().db, chainRuntime(deployed));
    return json(publicSettings(config));
  });
}

export function walletGet(request: Request) {
  return endpoint(async () => {
    const address = addressInput(new URL(request.url).searchParams.get("address"));
    const { config, db } = context();
    const deployed = deployment(config);
    if (!deployed) return json(setupWallet(address));
    limitRequests(db, "wallet", "all", 480);
    limitRequests(db, "wallet", address, 45);
    return json(await walletStatus(db, chainRuntime(deployed), address));
  });
}

export function challengePost(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    const origin = validOrigin(request, config.origin);
    const body = await input(request);
    limitRequests(db, "challenge", "all", 200);
    return json(createChallenge(db, addressInput(body.address), origin));
  });
}

export function sessionPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    const origin = validOrigin(request, config.origin);
    const body = await input(request);
    const address = addressInput(body.address);
    if (typeof body.message !== "string" || body.message.length > 1024) {
      throw new ApiError(400, "invalid_message", "Review the current sign-in request.");
    }
    limitRequests(db, "session", address, 20);
    limitRequests(db, "session", "all", 200);
    const token = await startSession(db, address, body.message, hexInput(body.signature, 65, 65), origin);
    return json({ address }, { headers: { "Set-Cookie": sessionCookie(token, origin) } });
  });
}

export function logoutPost(request: Request) {
  return endpoint(() => {
    const { config, db } = context();
    const origin = validOrigin(request, config.origin);
    return json({ ended: true }, { headers: { "Set-Cookie": endSession(db, request, origin) } });
  });
}

export function enrollPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    validOrigin(request, config.origin);
    const wallet = requireSession(db, request);
    const chain = chainRuntime(requireDeployment(config));
    const { invite } = await input(request);
    if (typeof invite !== "string" || invite.length > 128) {
      throw new ApiError(400, "invalid_invite", "Enter a valid demo invite.");
    }
    limitRequests(db, "enroll", wallet, 10);
    const existing = await activationStatus(db, chain, wallet);
    if (existing) {
      scheduleSync(db, chain);
      return json(existing);
    }
    const activation = await enroll(db, chain, wallet, invite.trim());
    scheduleSync(db, chain);
    return json(activation, { status: activation.phase === "complete" ? 200 : 202 });
  });
}

export function sweepPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    validOrigin(request, config.origin);
    const wallet = requireSession(db, request);
    limitRequests(db, "sweep", wallet, 12);
    const chain = chainRuntime(requireDeployment(config));
    const { raw } = await input(request);
    const result = await submitSweep(db, chain, wallet, hexInput(raw, 1024));
    scheduleSync(db, chain);
    return json(result, { status: 202 });
  });
}

export function preparePost(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    validOrigin(request, config.origin);
    const wallet = requireSession(db, request);
    limitRequests(db, "prepare", wallet, 12);
    const { action } = await input(request);
    return json(await prepare(db, chainRuntime(requireDeployment(config)), wallet, actionInput(action)));
  });
}

export function broadcastPost(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    validOrigin(request, config.origin);
    const wallet = requireSession(db, request);
    limitRequests(db, "broadcast", wallet, 12);
    const { raw } = await input(request);
    return json(await broadcast(db, chainRuntime(requireDeployment(config)), wallet, hexInput(raw, 4096)), { status: 202 });
  });
}

export function adminGet(request: Request) {
  return endpoint(async () => {
    const { config, db } = context();
    const wallet = requireSession(db, request);
    limitRequests(db, "admin", wallet, 30);
    return json(await adminData(db, chainRuntime(requireDeployment(config)), wallet));
  });
}

export function transactionGet(request: Request) {
  return endpoint(() => {
    const { config, db } = context();
    const wallet = requireSession(db, request);
    const chain = chainRuntime(requireDeployment(config));
    const hash = hexInput(new URL(request.url).searchParams.get("hash"), 32, 32);
    limitRequests(db, "transaction", wallet, 60);
    const record = transactionRecord(db, chain, hash);
    if (!record || record.wallet !== wallet) throw new ApiError(404, "receipt_not_found", "No record was found for this wallet.");
    scheduleSync(db, chain);
    return json(record);
  });
}
