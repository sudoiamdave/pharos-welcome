import { expect, test, type Page } from "@playwright/test";
import { encryptKeystoreJson } from "ethers";
import { encodeFunctionData, numberToHex, parseTransaction, recoverMessageAddress, recoverTransactionAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { onboardingAbi } from "../src/lib/contracts";
import type { AppConfig, TransactionRecord, WalletStatus } from "../src/lib/model";
import { browserTransferSigningHash, type BrowserTransfer } from "../src/lib/browser-transaction";
import { decodeSignedSponsoredTransaction, nativeSigningHash, parseNativeFields } from "../src/lib/native";
import { ATLANTIC_CHAIN_ID, ATLANTIC_EXPLORER, ATLANTIC_RPC, FAUCET_SPONSOR, SPONSOR_REGISTRY } from "../src/lib/network";

test.use({ reducedMotion: "reduce" });

const chainId = ATLANTIC_CHAIN_ID;
const password = "local browser test only";
const message = "Pharos Welcome browser test challenge";

// Intercept the API to test client signing and presentation states. Live evidence uses the Atlantic verification script.

function makeFixture() {
  const privateKey = generatePrivateKey();
  const address = privateKeyToAccount(privateKey).address;
  const config: AppConfig = {
    configured: true,
    chainId,
    rpcUrl: ATLANTIC_RPC,
    explorerUrl: ATLANTIC_EXPLORER,
    registry: SPONSOR_REGISTRY,
    onboarding: privateKeyToAccount(generatePrivateKey()).address,
    sponsor: privateKeyToAccount(generatePrivateKey()).address,
    funder: privateKeyToAccount(generatePrivateKey()).address,
  };
  const status: WalletStatus = {
    configured: true, chainId, address, balanceWei: "0", active: true, registered: false, hasBadge: false,
    remaining: 2, limit: 2, used: 0, eligibility: "eligible",
    actions: [{ id: "register", eligible: true }, { id: "claimBadge", eligible: false, reason: "Register first." }],
    history: [],
  };
  return { privateKey, address, config, status };
}

async function mockAuth(page: Page, address: Address | (() => Address | undefined)) {
  const expectedAddress = () => typeof address === "function" ? address() : address;
  await page.route("**/api/auth/challenge", async (route) => {
    expect(route.request().postDataJSON().address).toBe(expectedAddress());
    await route.fulfill({ json: { message } });
  });
  await page.route("**/api/auth/session", async (route) => {
    const { signature } = route.request().postDataJSON();
    expect(await recoverMessageAddress({ message, signature })).toBe(expectedAddress());
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
}

async function connectKeyfile(page: Page, fixture: ReturnType<typeof makeFixture>) {
  const json = await encryptKeystoreJson({ address: fixture.address, privateKey: fixture.privateKey }, password, {
    scrypt: { N: 1024, r: 8, p: 1 },
  });
  await page.goto("/demo");
  await page.getByRole("button", { name: "Other wallet options" }).click();
  let dialog = page.getByRole("dialog", { name: "Connect your wallet" });
  await dialog.getByRole("button", { name: /Use saved test wallet/ }).click();
  dialog = page.getByRole("dialog", { name: "Use saved test wallet" });
  await dialog.getByLabel("Encrypted JSON keyfile").setInputFiles({
    name: "testnet-fixture.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await dialog.getByLabel("Keyfile password").fill(password);
  await dialog.getByRole("button", { name: "Connect testnet wallet" }).click();
  await expect(dialog).toBeHidden();
}

function currentStep(page: Page) {
  return page.getByRole("tabpanel", { name: "Guide" }).locator('[aria-current="step"]');
}

async function openWalletDetails(page: Page) {
  await page.getByText("Wallet details", { exact: true }).click();
}

test("a preactivated keyfile signs a native envelope and shows confirmation only after a receipt", async ({ page }) => {
  const fixture = makeFixture();
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  let record: TransactionRecord | undefined;
  let finalized = false;
  let allowQuote = false;

  await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...fixture.status,
    registered: finalized,
    used: finalized ? 1 : 0,
    remaining: finalized ? 1 : 2,
    history: record ? [finalized
      ? { ...record, status: "confirmed", payer: "sponsor", feeWei: "42000000000000", blockNumber: "1", timestamp: Date.parse("2026-12-10T03:15:00Z") }
      : record] : [],
  } }));
  await mockAuth(page, fixture.address);
  await page.route("**/api/sponsor/prepare", async (route) => {
    expect(route.request().postDataJSON().action).toBe("register");
    if (!allowQuote) {
      await route.fulfill({ status: 409, json: { code: "unavailable", message: "The sponsor cannot cover this action." } });
      return;
    }
    await route.fulfill({ json: {
      transaction: {
        chainId, nonce: "1", maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "175000",
        to: fixture.config.onboarding, value: "0", data, payer: fixture.config.sponsor, payerData: "0x",
      },
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    } });
  });
  await page.route("**/api/sponsor/broadcast", async (route) => {
    const { raw } = route.request().postDataJSON();
    const { fields, sender, hash } = await decodeSignedSponsoredTransaction(raw as Hex);
    expect(sender).toBe(fixture.address);
    expect(fields.data).toBe(data);
    expect(fields.chainId).toBe(chainId);
    expect(fields.payer.toLowerCase()).toBe(fixture.config.sponsor!.toLowerCase());
    record = { hash, wallet: sender, action: "register", status: "pending", payer: "unresolved", feeWei: null, blockNumber: null, timestamp: null };
    await route.fulfill({ json: { hash } });
  });

  await connectKeyfile(page, fixture);
  await openWalletDetails(page);
  await expect(page.getByRole("region", { name: "Your wallet", exact: true }).getByText("0 PHRS", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The sponsor cannot cover this action." })).toBeVisible();
  expect(record).toBeUndefined();
  allowQuote = true;
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("region", { name: "Confirming your registration" }).getByText("Pending", { exact: true })).toBeVisible();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  const receiptButton = page.getByRole("button", { name: "View registration receipt" });
  await receiptButton.click();
  const receipt = page.getByRole("dialog", { name: "Transaction receipt" });
  await expect(receipt).toBeVisible();
  await expect(receipt.getByText("Awaiting fee attribution", { exact: true })).toBeVisible();
  await expect(receipt.getByText(record!.hash, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(receipt).toBeHidden();
  await expect(receiptButton).toBeFocused();
  finalized = true;
  await page.getByRole("button", { name: "Check transaction status" }).click();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
  await receiptButton.click();
  await expect(receipt.getByText("Sponsor", { exact: true })).toBeVisible();
  await expect(receipt.locator("time")).toHaveAttribute("datetime", "2026-12-10T03:15:00.000Z");
  await expect(receipt.getByRole("link", { name: /Open in Atlantic Explorer/i })).toHaveAttribute("href", new RegExp("/tx/0x[0-9a-f]{64}$"));
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 of 2 actions", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  await expect(currentStep(page)).toHaveText(/Wallet/);
});

test("campaign warmup signs for FaucetSponsor and shows the verified payer and used registration", async ({ page }) => {
  const fixture = makeFixture();
  const config = { ...fixture.config, sponsorshipMode: "faucet-warmup", sponsorshipPayer: FAUCET_SPONSOR };
  let record: TransactionRecord | undefined;
  let finalized = false;
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });

  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...fixture.status, sponsorshipMode: "faucet-warmup", limit: 1, remaining: finalized ? 0 : 1,
    used: finalized ? 1 : 0, registered: finalized, eligibility: finalized ? "exhausted" : "eligible",
    actions: [
      { id: "register", eligible: !finalized },
      { id: "claimBadge", eligible: false, reason: "Badge claims require WelcomeSponsor." },
    ],
    history: record ? [finalized
      ? { ...record, status: "confirmed", payer: "sponsor", sponsorshipPayer: FAUCET_SPONSOR, feeWei: "82473000000000", blockNumber: "2" }
      : record] : [],
  } }));
  await mockAuth(page, fixture.address);
  await page.route("**/api/sponsor/prepare", async (route) => {
    expect(route.request().postDataJSON().action).toBe("register");
    await route.fulfill({ json: {
      transaction: {
        chainId, nonce: "1", maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "100000",
        to: config.onboarding, value: "0", data, payer: FAUCET_SPONSOR, payerData: "0x",
      },
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    } });
  });
  await page.route("**/api/sponsor/broadcast", async (route) => {
    const { fields, sender, hash } = await decodeSignedSponsoredTransaction(route.request().postDataJSON().raw as Hex);
    expect(sender).toBe(fixture.address);
    expect(fields.payer.toLowerCase()).toBe(FAUCET_SPONSOR);
    expect(fields.data).toBe(data);
    record = { hash, wallet: sender, action: "register", status: "pending", payer: "unresolved", feeWei: null, blockNumber: null, timestamp: null };
    await route.fulfill({ json: { hash } });
  });

  await connectKeyfile(page, fixture);
  await openWalletDetails(page);
  await expect(page.getByText("1 of 1 registrations", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("region", { name: "Confirming your registration" }).getByText("Pending", { exact: true })).toBeVisible();
  finalized = true;
  await page.getByRole("button", { name: "Check transaction status" }).click();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("0 of 1 registrations", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and claim badge" })).toHaveCount(0);
  await page.getByRole("button", { name: "View registration receipt" }).click();
  await expect(page.getByRole("dialog").getByText("FaucetSponsor", { exact: true })).toBeVisible();
});

test("importing an account key connects the exact address and downloads an encrypted backup", async ({ page }) => {
  const fixture = makeFixture();
  const key = generatePrivateKey();
  const account = privateKeyToAccount(key);

  await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
  await page.route("**/api/wallet?**", (route) => {
    const address = new URL(route.request().url()).searchParams.get("address");
    expect(address).toBe(account.address);
    return route.fulfill({ json: {
      ...fixture.status, address: account.address, active: true, eligibility: "eligible",
      limit: 1, remaining: 1, actions: [{ id: "register", eligible: true }],
    } });
  });
  await mockAuth(page, account.address);

  await page.goto("/demo");
  await page.getByRole("button", { name: "Other wallet options" }).click();
  const menu = page.getByRole("dialog", { name: "Connect your wallet" });
  await menu.getByRole("button", { name: /Import account key/ }).click();
  const dialog = page.getByRole("dialog", { name: "Import account key" });
  await dialog.getByLabel("Private key").fill(key);
  await dialog.getByLabel("Backup password").fill(password);
  await dialog.getByLabel("Confirm password").fill(password);

  const backupReady = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Import wallet and download backup" }).click();
  expect((await backupReady).suggestedFilename()).toBe(`pharos-atlantic-${account.address.slice(2, 10)}.json`);
  await expect(dialog).toBeHidden();
  await expect(currentStep(page)).toHaveText(/Join sponsorship/);
  await expect(page.getByRole("heading", { name: "Register your wallet" })).toBeVisible();
});

test("a new visitor creates a wallet and advances through activation, registration, and a sponsored test", async ({ page }) => {
  const fixture = makeFixture();
  const playground = privateKeyToAccount(generatePrivateKey()).address;
  const config = { ...fixture.config, playground, sponsorshipMode: "faucet-warmup", sponsorshipPayer: FAUCET_SPONSOR };
  const registrationData = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const testData = "0x82fe1c9b";
  const price = 1_000_000_000n;
  const grant = 1_000_000_000_000_000n;
  const sweep = { to: config.funder!, valueWei: (grant - price * 21_000n).toString(), gas: "21000", priceWei: String(price), nonce: 0 };
  let visitor: Address | undefined;
  let activation: "fresh" | "funded" | "complete" = "fresh";
  let history: TransactionRecord[] = [];
  let registered = false;
  let testCount = 0;
  let wrongTarget = false;

  function settle(status: "confirmed" | "failed") {
    history = history.map((entry, index) => index !== 0 ? entry : {
      ...entry, status, payer: "sponsor", sponsorshipPayer: FAUCET_SPONSOR, feeWei: "82473000000000", blockNumber: String(history.length),
    });
  }

  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/wallet?**", (route) => {
    const address = new URL(route.request().url()).searchParams.get("address") as Address;
    visitor ??= address;
    expect(address).toBe(visitor);
    expect(address).not.toBe(fixture.address);
    return route.fulfill({ json: {
      ...fixture.status, address, sponsorshipMode: "faucet-warmup",
      active: activation !== "fresh", balanceWei: activation === "funded" ? String(grant) : "0",
      activation: activation === "funded" ? { phase: "sweep", sweep } : activation === "complete" ? { phase: "complete" } : undefined,
      limit: Number(activation === "complete"), remaining: Number(activation === "complete" && !registered), used: Number(registered),
      registered, eligibility: activation !== "complete" ? "activation-required" : testCount === 3 ? "exhausted" : "eligible",
      playground: registered ? { used: testCount, limit: 3, remaining: 3 - testCount } : undefined,
      actions: [
        { id: "register", eligible: activation === "complete" && !registered },
        { id: "runTest", eligible: registered && testCount < 3 },
      ],
      history,
    } });
  });
  await mockAuth(page, () => visitor);
  await page.route("**/api/enroll", async (route) => {
    expect(route.request().postDataJSON()).toEqual({});
    activation = "funded";
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/activation/sweep", async (route) => {
    const { raw: serializedTransaction } = route.request().postDataJSON() as { raw: `0x02${string}` };
    expect(await recoverTransactionAddress({ serializedTransaction })).toBe(visitor);
    expect(parseTransaction(serializedTransaction)).toMatchObject({ chainId, value: BigInt(sweep.valueWei), gas: 21_000n });
    activation = "complete";
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/sponsor/prepare", async (route) => {
    expect(route.request().postDataJSON().action).toBe(registered ? "runTest" : "register");
    await route.fulfill({ json: {
      transaction: {
        chainId, nonce: String(history.length + 1), maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "100000",
        to: registered && !wrongTarget ? playground : config.onboarding,
        value: "0", data: registered ? testData : registrationData, payer: FAUCET_SPONSOR, payerData: "0x",
      },
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    } });
  });
  await page.route("**/api/sponsor/broadcast", async (route) => {
    const { fields, sender, hash } = await decodeSignedSponsoredTransaction(route.request().postDataJSON().raw as Hex);
    expect(sender).toBe(visitor);
    expect(fields).toMatchObject({
      chainId, to: (registered ? playground : config.onboarding!).toLowerCase(),
      data: registered ? testData : registrationData, value: 0n, payer: FAUCET_SPONSOR, payerData: "0x",
    });
    history = [{
      hash, wallet: sender, action: registered ? "runTest" : "register", status: "pending", payer: "unresolved",
      feeWei: null, blockNumber: null, timestamp: null,
    }, ...history];
    await route.fulfill({ json: { hash } });
  });

  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto("/demo");
  const guide = page.getByRole("tabpanel", { name: "Guide" });
  const register = guide.getByRole("button", { name: "Sign and register" });
  const runTest = guide.getByRole("button", { name: "Sign and run test" });
  const refresh = guide.getByRole("button", { name: "Check transaction status" });
  await expect(register).toHaveCount(0);
  await expect(runTest).toHaveCount(0);
  await guide.getByRole("button", { name: "Create test wallet", exact: true }).click({ timeout: 5_000 });
  const create = page.getByRole("dialog", { name: "Create test wallet" });
  await expect(create.locator('input[type="file"]')).toHaveCount(0);
  await create.getByLabel("Backup password").fill(password);
  await create.getByLabel("Confirm password").fill(password);
  const backupReady = page.waitForEvent("download");
  await create.getByRole("button", { name: "Create wallet and download backup" }).click();
  expect((await backupReady).suggestedFilename()).toMatch(/^pharos-atlantic-.*\.json$/);
  await expect(currentStep(page)).toHaveText(/Join sponsorship/);
  await expect(guide.getByRole("region", { name: "Your wallet", exact: true })).toBeHidden();
  await expect(guide.getByLabel("Invite code")).toHaveCount(0);
  await expect(register).toHaveCount(0);
  await guide.getByRole("button", { name: "Request activation" }).click();
  await expect(guide.getByRole("heading", { name: "Finish activating your wallet" })).toBeFocused();
  await guide.getByRole("button", { name: "Sign activation transfer" }).click();
  await expect(guide.getByRole("heading", { name: "Register your wallet" })).toBeFocused();
  await expect(register).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await register.click();
  await expect(guide.getByRole("region", { name: "Confirming your registration" }).getByText("Pending", { exact: true })).toBeVisible();
  await expect(currentStep(page)).toHaveText(/Join sponsorship/);
  await expect(runTest).toHaveCount(0);

  registered = true;
  settle("confirmed");
  await refresh.click();
  await expect(runTest).toBeEnabled();
  await expect(guide.getByText("3 sponsored tests remaining")).toBeVisible();
  await expect(register).toHaveCount(0);
  wrongTarget = true;
  await runTest.click();
  await expect(page.getByRole("tabpanel", { name: "Guide" }).getByRole("alert")).toBeVisible();
  expect(history).toHaveLength(1);
  wrongTarget = false;

  await runTest.click();
  const testReceipt = guide.getByRole("region", { name: "Your test receipt" });
  await expect(testReceipt.getByText("Pending", { exact: true })).toBeVisible();
  await expect(currentStep(page)).toHaveText(/Receipt/);
  await expect(runTest).toHaveCount(0);
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  testCount = 1;
  settle("confirmed");
  await refresh.click();
  await expect(guide.getByText("2 sponsored tests remaining")).toBeVisible();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
  const receiptButton = page.getByRole("button", { name: "View test receipt" });
  await receiptButton.click();
  const receipt = page.getByRole("dialog", { name: "Transaction receipt" });
  await expect(receipt.getByText("Run contract test", { exact: true })).toBeVisible();
  await expect(receipt.getByText("FaucetSponsor", { exact: true })).toBeVisible();
  await expect(receipt.getByRole("link", { name: /Open in Atlantic Explorer/i })).toHaveAttribute("href", `${ATLANTIC_EXPLORER}/tx/${history[0].hash}`);
  await page.keyboard.press("Escape");

  await guide.getByRole("button", { name: "Sign and run another test" }).click();
  await expect(testReceipt.getByText("Pending", { exact: true })).toBeVisible();
  settle("failed");
  await refresh.click();
  await expect(testReceipt.getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  await expect(guide.getByText("2 sponsored tests remaining")).toBeVisible();
  await expect(guide.getByRole("button", { name: "Retry sponsored test" })).toBeEnabled();
  await receiptButton.click();
  await expect(receipt.getByText("Failed", { exact: true })).toBeVisible();
  await expect(receipt.getByText("FaucetSponsor", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  testCount = 3;
  await guide.getByText("Wallet activity", { exact: true }).click();
  await guide.getByRole("button", { name: "Refresh transactions" }).click();
  await expect(guide.getByText("All 3 sponsored tests used")).toBeVisible();
  await expect(guide.getByRole("button", { name: "Retry sponsored test" })).toHaveCount(0);
});

for (const { name, warmup, invite } of [
  { name: "public activation returns the grant without an invite", warmup: true, invite: undefined },
  { name: "custom activation returns the grant after an invite", warmup: false, invite: "testnet-invite" },
]) test(name, async ({ page }) => {
  const fixture = makeFixture();
  const config = warmup ? { ...fixture.config, sponsorshipMode: "faucet-warmup", sponsorshipPayer: FAUCET_SPONSOR } : fixture.config;
  const price = 1_000_000_000n;
  const funding = 10_000_000_000_000_000n;
  const sweep = { to: fixture.config.funder!, valueWei: (funding - price * 21_000n).toString(), gas: "21000", priceWei: price.toString(), nonce: 0 };
  let stage: "fresh" | "funded" | "enrolled" = "fresh";
  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...fixture.status,
    sponsorshipMode: config.sponsorshipMode,
    limit: warmup ? Number(stage === "enrolled") : fixture.status.limit,
    remaining: stage === "enrolled" ? (warmup ? 1 : fixture.status.remaining) : 0,
    active: stage !== "fresh",
    balanceWei: stage === "funded" ? funding.toString() : "0",
    eligibility: stage === "enrolled" ? "eligible" : "activation-required",
    actions: fixture.status.actions.map((action) => ({ ...action, eligible: stage === "enrolled" && action.eligible })),
    activation: stage === "funded" ? { phase: "sweep", sweep } : stage === "enrolled" ? { phase: "complete" } : undefined,
  } }));
  await mockAuth(page, fixture.address);
  await page.route("**/api/enroll", async (route) => {
    expect(route.request().postDataJSON()).toEqual(invite ? { invite } : {});
    stage = "funded";
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/activation/sweep", async (route) => {
    const { raw } = route.request().postDataJSON();
    const serializedTransaction = raw as `0x02${string}`;
    const transaction = parseTransaction(serializedTransaction);
    expect(transaction).toMatchObject({
      type: "eip1559", chainId, gas: 21_000n, value: BigInt(sweep.valueWei), maxFeePerGas: price, maxPriorityFeePerGas: price,
    });
    expect(transaction.to?.toLowerCase()).toBe(sweep.to.toLowerCase());
    expect(await recoverTransactionAddress({ serializedTransaction })).toBe(fixture.address);
    stage = "enrolled";
    await route.fulfill({ json: { ok: true } });
  });

  await connectKeyfile(page, fixture);
  const activation = page.getByRole("button", { name: "Request activation" });
  if (invite) {
    await page.getByLabel("Invite code").fill(invite);
  } else {
    await openWalletDetails(page);
    await expect(page.getByRole("region", { name: "Your wallet", exact: true })).toContainText("Available after activation");
    await expect(page.getByRole("button", { name: "Sign and register" })).toHaveCount(0);
  }
  await expect(activation).toBeEnabled({ timeout: 8_000 });
  await activation.click();
  await page.getByRole("button", { name: "Sign activation transfer" }).click();
  await expect(page.getByRole("button", { name: "Sign and register" })).toBeEnabled();
});

test("public onboarding explains when activation funding is unavailable", async ({ page }) => {
  const fixture = makeFixture();
  const reason = "The public activation grant budget is currently exhausted.";
  await page.route("**/api/config", (route) => route.fulfill({ json: {
    ...fixture.config, sponsorshipMode: "faucet-warmup", sponsorshipPayer: FAUCET_SPONSOR,
  } }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...fixture.status, sponsorshipMode: "faucet-warmup", active: false,
    eligibility: "unavailable", limit: 1, remaining: 0, actions: [
      { id: "register", eligible: false, reason },
      { id: "claimBadge", eligible: false, reason: "Badge claims require WelcomeSponsor." },
    ],
  } }));

  await connectKeyfile(page, fixture);
  await expect(page.getByRole("region", { name: "Register your wallet" }).getByText(reason, { exact: true })).toBeVisible({ timeout: 8_000 });
  await expect(page.getByRole("button", { name: "Request activation" })).toHaveCount(0);
});

test("leaving the Guide cancels a registration that is still waiting for a quote", async ({ page }) => {
  const fixture = makeFixture();
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  let releaseQuote!: () => void;
  const heldQuote = new Promise<void>((resolve) => { releaseQuote = resolve; });
  await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: fixture.status }));
  await mockAuth(page, fixture.address);
  await page.route("**/api/sponsor/prepare", async (route) => {
    await heldQuote;
    await route.fulfill({ json: {
      transaction: {
        chainId, nonce: "1", maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "175000",
        to: fixture.config.onboarding, value: "0", data, payer: fixture.config.sponsor, payerData: "0x",
      },
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    } });
  });
  await page.route("**/api/sponsor/broadcast", (route) => route.abort());

  await connectKeyfile(page, fixture);
  const requestedQuote = page.waitForRequest("**/api/sponsor/prepare");
  await page.getByRole("button", { name: "Sign and register" }).click();
  await requestedQuote;
  await page.getByRole("link", { name: "Onboarding", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pharos Welcome", exact: true })).toBeVisible();
  const attemptedBroadcast = page.waitForRequest("**/api/sponsor/broadcast", { timeout: 1_000 }).catch(() => undefined);
  releaseQuote();
  expect(await attemptedBroadcast).toBeUndefined();
});

test("a browser wallet signs the session and raw native digest, then registers", async ({ page }) => {
  const account = privateKeyToAccount(generatePrivateKey());
  const config = {
    ...makeFixture().config,
    sponsorshipMode: "faucet-warmup" as const,
    sponsorshipPayer: FAUCET_SPONSOR,
  };
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const quote = {
    chainId, nonce: "0", maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "175000",
    to: config.onboarding, value: "0", data, payer: FAUCET_SPONSOR, payerData: "0x",
  };
  const digest = nativeSigningHash(parseNativeFields(quote));
  const authSignature = await account.signMessage({ message });
  const digestSignature = await account.sign({ hash: digest });
  let broadcast: Hex | undefined;

  await page.addInitScript(({ address, targetChain, auth, digestSignature: signed }) => {
    const scope = window as Window & { __walletCalls?: { method: string; params?: unknown[] }[] };
    scope.__walletCalls = [];
    Object.defineProperty(window, "ethereum", { value: {
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        scope.__walletCalls!.push({ method, params });
        switch (method) {
          case "eth_accounts":
          case "eth_requestAccounts": return [address];
          case "eth_chainId": return targetChain;
          case "personal_sign": return auth;
          case "eth_sign": return signed;
          default: throw new Error(`Unsupported browser test method ${method}`);
        }
      },
    } });
  }, { address: account.address, targetChain: numberToHex(chainId), auth: authSignature, digestSignature });

  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...makeFixture().status, address: account.address, balanceWei: "0", active: true, registered: false,
    sponsorshipMode: config.sponsorshipMode, eligibility: "eligible", limit: 1, remaining: 1,
    actions: [{ id: "register", eligible: true }, { id: "claimBadge", eligible: false }],
  } }));
  await mockAuth(page, account.address);
  await page.route("**/api/sponsor/prepare", (route) => route.fulfill({ json: {
    transaction: quote, expiresAt: Math.floor(Date.now() / 1000) + 60,
  } }));
  await page.route("**/api/sponsor/broadcast", async (route) => {
    const decoded = await decodeSignedSponsoredTransaction(route.request().postDataJSON().raw as Hex);
    expect(decoded.sender).toBe(account.address);
    expect(decoded.fields.data).toBe(data);
    expect(decoded.fields.payer.toLowerCase()).toBe(FAUCET_SPONSOR.toLowerCase());
    broadcast = decoded.hash;
    await route.fulfill({ status: 202, json: { hash: decoded.hash } });
  });

  await page.goto("/demo", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Other wallet options" }).click();
  await page.getByRole("button", { name: /Connect browser wallet/ }).click();
  await expect(page.getByRole("heading", { name: "Register your wallet" })).toBeVisible();
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect.poll(() => Boolean(broadcast)).toBe(true);
  const calls = await page.evaluate(() => (window as Window & {
    __walletCalls?: { method: string; params?: unknown[] }[];
  }).__walletCalls ?? []);
  expect(calls.map(({ method }) => method)).toEqual(expect.arrayContaining(["personal_sign", "eth_sign"]));
  expect(calls.find(({ method }) => method === "eth_sign")?.params).toEqual([account.address, digest]);
});

test("a browser wallet raw-signs the activation sweep instead of sending a transaction", async ({ page }) => {
  const account = privateKeyToAccount(generatePrivateKey());
  const fixture = makeFixture();
  const price = 1_000_000_000n;
  const funding = 10_000_000_000_000_000n;
  const extra = 50_000_000_000_000_000n;
  const transfer: BrowserTransfer = {
    nonce: 0, to: fixture.config.funder!, value: funding - 21_000n * price,
    gas: 21_000n, maxFeePerGas: price, maxPriorityFeePerGas: price,
  };
  const sweep = {
    to: transfer.to, valueWei: transfer.value.toString(), gas: "21000", priceWei: price.toString(), nonce: 0,
  };
  const digest = browserTransferSigningHash(transfer);
  const authSignature = await account.signMessage({ message });
  const digestSignature = await account.sign({ hash: digest });
  let stage: "sweep" | "complete" = "sweep";
  let raw: Hex | undefined;

  await page.addInitScript(({ address, targetChain, auth, signed }) => {
    const scope = window as Window & { __walletCalls?: { method: string; params?: unknown[] }[] };
    scope.__walletCalls = [];
    Object.defineProperty(window, "ethereum", { value: {
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        scope.__walletCalls!.push({ method, params });
        switch (method) {
          case "eth_accounts":
          case "eth_requestAccounts": return [address];
          case "eth_chainId": return targetChain;
          case "personal_sign": return auth;
          case "eth_sign": return signed;
          case "eth_sendTransaction": throw new Error("The activation sweep must not use eth_sendTransaction");
          default: throw new Error(`Unsupported browser test method ${method}`);
        }
      },
    } });
  }, { address: account.address, targetChain: numberToHex(chainId), auth: authSignature, signed: digestSignature });

  await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...fixture.status, address: account.address, active: stage === "complete",
    balanceWei: stage === "sweep" ? (funding + extra).toString() : "0",
    eligibility: stage === "sweep" ? "activation-required" : "eligible",
    limit: 0, remaining: 0,
    activation: stage === "sweep" ? { phase: "sweep", sweep } : { phase: "complete" },
    actions: fixture.status.actions.map((action) => ({ ...action, eligible: false })),
  } }));
  await mockAuth(page, account.address);
  await page.route("**/api/activation/sweep", async (route) => {
    const body = route.request().postDataJSON() as { raw?: Hex; hash?: Hex };
    expect(body.hash).toBeUndefined();
    expect(body.raw).toMatch(/^0x02[\da-f]+$/i);
    const serializedTransaction = body.raw!;
    const transaction = parseTransaction(serializedTransaction);
    expect(transaction).toMatchObject({
      type: "eip1559", chainId, nonce: 0, gas: 21_000n, value: transfer.value,
      maxFeePerGas: price, maxPriorityFeePerGas: price,
    });
    expect(transaction.to?.toLowerCase()).toBe(transfer.to.toLowerCase());
    expect(await recoverTransactionAddress({ serializedTransaction: serializedTransaction as `0x02${string}` })).toBe(account.address);
    raw = serializedTransaction;
    stage = "complete";
    await route.fulfill({ status: 202, json: { hash: `0x${"2".repeat(64)}` } });
  });

  await page.goto("/demo", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Other wallet options" }).click();
  await page.getByRole("button", { name: /Connect browser wallet/ }).click();
  await expect(page.getByRole("heading", { name: "Finish activating your wallet" })).toBeVisible();
  await expect(page.getByText("The existing 0.05 PHRS in this wallet stays in your wallet.")).toBeVisible();
  await page.getByRole("button", { name: "Sign activation transfer" }).click();
  await expect.poll(() => Boolean(raw)).toBe(true);
  const calls = await page.evaluate(() => (window as Window & {
    __walletCalls?: { method: string; params?: unknown[] }[];
  }).__walletCalls ?? []);
  expect(calls.map(({ method }) => method)).toContain("eth_sign");
  expect(calls.map(({ method }) => method)).not.toContain("eth_sendTransaction");
  expect(calls.find(({ method }) => method === "eth_sign")?.params).toEqual([account.address, digest]);
});

test("a prefixed-only browser signature is rejected before broadcast", async ({ page }) => {
  const account = privateKeyToAccount(generatePrivateKey());
  const config = {
    ...makeFixture().config,
    sponsorshipMode: "faucet-warmup" as const,
    sponsorshipPayer: FAUCET_SPONSOR,
  };
  const data = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const quote = {
    chainId, nonce: "0", maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "175000",
    to: config.onboarding, value: "0", data, payer: FAUCET_SPONSOR, payerData: "0x",
  };
  const digest = nativeSigningHash(parseNativeFields(quote));
  const authSignature = await account.signMessage({ message });
  const prefixedSignature = await account.signMessage({ message: { raw: digest } });
  let submitted = false;

  await page.addInitScript(({ address, targetChain, auth, signed }) => {
    Object.defineProperty(window, "ethereum", { value: {
      request: async ({ method }: { method: string }) => {
        switch (method) {
          case "eth_accounts":
          case "eth_requestAccounts": return [address];
          case "eth_chainId": return targetChain;
          case "personal_sign": return auth;
          case "eth_sign": return signed;
          default: throw new Error(`Unsupported browser test method ${method}`);
        }
      },
    } });
  }, { address: account.address, targetChain: numberToHex(chainId), auth: authSignature, signed: prefixedSignature });

  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...makeFixture().status, address: account.address, balanceWei: "0", active: true, registered: false,
    sponsorshipMode: config.sponsorshipMode, eligibility: "eligible", limit: 1, remaining: 1,
    actions: [{ id: "register", eligible: true }, { id: "claimBadge", eligible: false }],
  } }));
  await mockAuth(page, account.address);
  await page.route("**/api/sponsor/prepare", (route) => route.fulfill({ json: {
    transaction: quote, expiresAt: Math.floor(Date.now() / 1000) + 60,
  } }));
  await page.route("**/api/sponsor/broadcast", async (route) => {
    submitted = true;
    await route.fulfill({ status: 202, json: { hash: `0x${"1".repeat(64)}` } });
  });

  await page.goto("/demo", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Other wallet options" }).click();
  await page.getByRole("button", { name: /Connect browser wallet/ }).click();
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.locator("p.notice-error")).toContainText("prefixed message instead of the raw Pharos digest");
  expect(submitted).toBe(false);
  await expect(page.getByRole("button", { name: "Sign and register" })).toBeEnabled();
});

test("closing the wallet menu cancels a delayed extension connection", async ({ page }) => {
  const fixture = makeFixture();
  await page.addInitScript(({ address, chain }) => {
    Object.defineProperty(window, "ethereum", { value: {
      request: ({ method }: { method: string }) => {
        if (method === "eth_requestAccounts") return new Promise((resolve) => {
          window.addEventListener("wallet-test-approved", () => resolve([address]), { once: true });
          document.documentElement.dataset.walletPrompt = "open";
        });
        if (method === "eth_chainId") return Promise.resolve(chain);
        throw new Error("Unsupported browser test method");
      },
    } });
  }, { address: fixture.address, chain: numberToHex(chainId) });
  await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: fixture.status }));

  await page.goto("/demo");
  await page.getByRole("button", { name: "Other wallet options" }).click();
  const dialog = page.getByRole("dialog", { name: "Connect your wallet" });
  await dialog.getByRole("button", { name: /Connect browser wallet/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-wallet-prompt", "open");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("wallet-test-approved"));
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page.getByRole("heading", { name: "Connect a signing wallet" })).toBeVisible({ timeout: 3_000 });
});

for (const acknowledgement of ["lost", "mismatched"] as const) {
  test(`a ${acknowledgement} submission acknowledgement reconciles to the signed hash`, async ({ page }) => {
    const fixture = makeFixture();
    let finalized = false;
    let record: TransactionRecord | undefined;
    await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
    await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
      ...fixture.status, registered: finalized,
      history: finalized && record ? [record] : [],
    } }));
    await mockAuth(page, fixture.address);
    await page.route("**/api/sponsor/prepare", (route) => route.fulfill({ json: {
      transaction: {
        chainId, nonce: "1", maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "175000",
        to: fixture.config.onboarding, value: "0", data: encodeFunctionData({ abi: onboardingAbi, functionName: "register" }),
        payer: fixture.config.sponsor, payerData: "0x",
      },
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    } }));
    await page.route("**/api/sponsor/broadcast", async (route) => {
      const { hash, sender } = await decodeSignedSponsoredTransaction(route.request().postDataJSON().raw as Hex);
      record = { hash, wallet: sender, action: "register", status: "confirmed", payer: "sponsor", feeWei: "42000000000000", blockNumber: "1", timestamp: null };
      if (acknowledgement === "lost") await route.abort("connectionreset");
      else await route.fulfill({ json: { hash: `0x${"a".repeat(64)}` } });
    });

    await connectKeyfile(page, fixture);
    await page.getByRole("button", { name: "Sign and register" }).click();
    const guide = page.getByRole("tabpanel", { name: "Guide" });
    await expect(guide.getByRole("alert")).toBeVisible({ timeout: 3_000 });
    await expect(guide.getByRole("heading", { name: "Confirming your registration" })).toBeHidden();
    finalized = true;
    await page.getByText("Wallet activity", { exact: true }).click();
    await page.getByRole("button", { name: "Refresh transactions" }).click();
    await expect(guide.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
    await expect(guide.getByRole("alert")).toBeHidden({ timeout: 3_000 });
  });
}

test("reconnecting restores a pending registration and keeps a failed receipt out of success", async ({ page }) => {
  const fixture = makeFixture();
  const registration: TransactionRecord = {
    hash: `0x${"2".repeat(64)}`, wallet: fixture.address, action: "register", status: "pending",
    payer: "unresolved", feeWei: null, blockNumber: null, timestamp: null,
  };
  const unrelated: TransactionRecord = {
    hash: `0x${"3".repeat(64)}`, wallet: fixture.address, action: "other", status: "confirmed",
    payer: "sponsor", feeWei: "42000000000000", blockNumber: "3", timestamp: 1_795_000_000,
  };
  let history = [unrelated];
  await page.route("**/api/config", (route) => route.fulfill({ json: fixture.config }));
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: { ...fixture.status, history } }));

  await connectKeyfile(page, fixture);
  await expect(currentStep(page)).toHaveText(/Join sponsorship/, { timeout: 4_000 });
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();

  history = [unrelated, registration];
  await connectKeyfile(page, fixture);
  await expect(currentStep(page)).toHaveText(/Join sponsorship/);
  await expect(page.getByRole("heading", { name: "Confirming your registration" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and register" })).toHaveCount(0);
  await page.getByRole("button", { name: "View registration receipt" }).click();
  const receipt = page.getByRole("dialog", { name: "Transaction receipt" });
  await expect(receipt.getByText(registration.hash, { exact: true })).toBeVisible();
  await expect(receipt.getByText("Awaiting fee attribution", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  history = [{ ...registration, status: "failed", payer: "sponsor", feeWei: "32000000000000", blockNumber: "4" }, unrelated];
  await page.getByRole("button", { name: "Check transaction status" }).click();
  await expect(page.getByRole("button", { name: "Sign and register" })).toBeEnabled();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "View registration receipt" }).click();
  await expect(receipt.getByText("Failed", { exact: true })).toBeVisible();
  await expect(receipt.getByText("Sponsor", { exact: true })).toBeVisible();
});
