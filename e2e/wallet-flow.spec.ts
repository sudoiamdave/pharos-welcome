import { expect, test, type Page } from "@playwright/test";
import { encryptKeystoreJson } from "ethers";
import { encodeFunctionData, numberToHex, parseTransaction, recoverMessageAddress, recoverTransactionAddress, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { onboardingAbi } from "../src/lib/contracts";
import type { AppConfig, TransactionRecord, WalletStatus } from "../src/lib/model";
import { decodeSignedSponsoredTransaction } from "../src/lib/native";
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

async function mockAuth(page: Page, address: Address) {
  await page.route("**/api/auth/challenge", async (route) => {
    expect(route.request().postDataJSON().address).toBe(address);
    await route.fulfill({ json: { message } });
  });
  await page.route("**/api/auth/session", async (route) => {
    const { signature } = route.request().postDataJSON();
    expect(await recoverMessageAddress({ message, signature })).toBe(address);
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
}

async function connectKeyfile(page: Page, fixture: ReturnType<typeof makeFixture>) {
  const json = await encryptKeystoreJson({ address: fixture.address, privateKey: fixture.privateKey }, password, {
    scrypt: { N: 1024, r: 8, p: 1 },
  });
  await page.goto("/demo");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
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
  await expect(page.getByRole("tabpanel", { name: "Guide" }).getByText("0 PHRS", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The sponsor cannot cover this action." })).toBeVisible();
  expect(record).toBeUndefined();
  allowQuote = true;
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("cell", { name: "Pending" })).toBeVisible();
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
  await page.getByRole("button", { name: "Refresh transactions" }).click();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
  await receiptButton.click();
  await expect(receipt.getByText("Sponsor", { exact: true })).toBeVisible();
  await expect(receipt.locator("time")).toHaveAttribute("datetime", "2026-12-10T03:15:00.000Z");
  await expect(receipt.getByRole("link", { name: /Open in Atlantic Explorer/i })).toHaveAttribute("href", new RegExp("/tx/0x[0-9a-f]{64}$"));
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 of 2 actions", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  await expect(page.getByText("No transactions yet", { exact: true })).toBeVisible();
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
  await expect(page.getByText("Campaign warmup", { exact: true })).toBeVisible({ timeout: 5_000 });
  await expect(page.getByText("1 of 1 registrations", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("cell", { name: "Pending" })).toBeVisible();
  finalized = true;
  await page.getByRole("button", { name: "Refresh transactions" }).click();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("0 of 1 registrations", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and claim badge" })).toBeDisabled();
  await page.getByRole("button", { name: "View registration receipt" }).click();
  await expect(page.getByRole("dialog").getByText("FaucetSponsor", { exact: true })).toBeVisible();
});

test("confirmed registration unlocks a separate FaucetSponsor-paid contract test", async ({ page }) => {
  const fixture = makeFixture();
  const playground = privateKeyToAccount(generatePrivateKey()).address;
  const config = { ...fixture.config, playground, sponsorshipMode: "faucet-warmup", sponsorshipPayer: FAUCET_SPONSOR };
  const registrationData = encodeFunctionData({ abi: onboardingAbi, functionName: "register" });
  const testData = "0x82fe1c9b";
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
  await page.route("**/api/wallet?**", (route) => route.fulfill({ json: {
    ...fixture.status, sponsorshipMode: "faucet-warmup", limit: 1, remaining: registered ? 0 : 1, used: registered ? 1 : 0,
    registered, eligibility: testCount === 3 ? "exhausted" : "eligible",
    playground: registered ? { used: testCount, limit: 3, remaining: 3 - testCount } : undefined,
    actions: [
      { id: "register", eligible: !registered },
      { id: "runTest", eligible: registered && testCount < 3 },
      { id: "claimBadge", eligible: false, reason: "Badge claims require WelcomeSponsor." },
    ],
    history,
  } }));
  await mockAuth(page, fixture.address);
  await page.route("**/api/sponsor/prepare", async (route) => {
    expect(route.request().postDataJSON().action).toBe(registered ? "runTest" : "register");
    await route.fulfill({ json: {
      transaction: {
        chainId, nonce: String(history.length), maxPriorityFeePerGas: "0", maxFeePerGas: "1000000000", gasLimit: "100000",
        to: registered && !wrongTarget ? playground : config.onboarding,
        value: "0", data: registered ? testData : registrationData, payer: FAUCET_SPONSOR, payerData: "0x",
      },
      expiresAt: Math.floor(Date.now() / 1000) + 60,
    } });
  });
  await page.route("**/api/sponsor/broadcast", async (route) => {
    const { fields, sender, hash } = await decodeSignedSponsoredTransaction(route.request().postDataJSON().raw as Hex);
    expect(sender).toBe(fixture.address);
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
  await connectKeyfile(page, fixture);
  const testStep = page.getByRole("region", { name: "Test contract" });
  const runTest = testStep.getByRole("button", { name: "Sign and run test" });
  const refresh = page.getByRole("button", { name: "Refresh transactions" });
  await expect(runTest).toBeDisabled({ timeout: 8_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "Sign and register" }).click();
  await expect(page.getByRole("cell", { name: "Pending" })).toBeVisible();
  await expect(runTest).toBeDisabled();

  registered = true;
  settle("confirmed");
  await refresh.click();
  await expect(runTest).toBeEnabled();
  await expect(testStep.getByText("0 of 3 successful tests")).toBeVisible();
  wrongTarget = true;
  await runTest.click();
  await expect(page.getByRole("tabpanel", { name: "Guide" }).getByRole("alert")).toBeVisible();
  expect(history).toHaveLength(1);
  wrongTarget = false;

  await runTest.click();
  await expect(page.getByRole("cell", { name: "Pending" })).toBeVisible();
  await expect(runTest).toBeDisabled();
  await expect(testStep.getByText("0 of 3 successful tests")).toBeVisible();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  testCount = 1;
  settle("confirmed");
  await refresh.click();
  await expect(testStep.getByText("1 of 3 successful tests")).toBeVisible();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeVisible();
  const receiptButton = page.getByRole("button", { name: "View test receipt" });
  await receiptButton.click();
  const receipt = page.getByRole("dialog", { name: "Transaction receipt" });
  await expect(receipt.getByText("Run contract test", { exact: true })).toBeVisible();
  await expect(receipt.getByText("FaucetSponsor", { exact: true })).toBeVisible();
  await expect(receipt.getByRole("link", { name: /Open in Atlantic Explorer/i })).toHaveAttribute("href", `${ATLANTIC_EXPLORER}/tx/${history[0].hash}`);
  await page.keyboard.press("Escape");

  await runTest.click();
  await expect(page.getByRole("cell", { name: "Pending" })).toBeVisible();
  settle("failed");
  await refresh.click();
  await expect(page.getByRole("cell", { name: "Failed" })).toBeVisible();
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  await expect(testStep.getByText("1 of 3 successful tests")).toBeVisible();
  await expect(runTest).toBeEnabled();
  await receiptButton.click();
  await expect(receipt.getByText("Failed", { exact: true })).toBeVisible();
  await expect(receipt.getByText("FaucetSponsor", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  testCount = 3;
  await refresh.click();
  await expect(testStep.getByText("3 of 3 successful tests")).toBeVisible();
  await expect(runTest).toBeDisabled();

  await page.goto("/#onboarding", { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Run a contract test" }).click();
  await expect(page).toHaveURL(/\/demo#guide-test$/);
  await expect(testStep.getByRole("heading")).toBeFocused();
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
  if (invite) await page.getByLabel("Invite code").fill(invite);
  await expect(activation).toBeEnabled({ timeout: 8_000 });
  if (!invite) {
    await expect(page.getByLabel("Invite code")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Connected", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Your wallet" })).toContainText("Available after activation");
    await expect(page.getByRole("button", { name: "Sign and register" })).toHaveCount(0);
    await page.getByRole("button", { name: "Continue to activation" }).click();
    await expect(page.getByRole("heading", { name: "Prepare", exact: true })).toBeFocused();
  }
  await activation.click();
  await expect(page.getByText("0.01 PHRS", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign activation transfer" }).click();
  await expect(page.getByRole("tabpanel", { name: "Guide" }).getByText("0 PHRS", { exact: true })).toBeVisible();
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
  await expect(page.getByRole("region", { name: "Prepare" }).getByText(reason, { exact: true })).toBeVisible({ timeout: 8_000 });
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

test("marks an extension connected and offers a signing wallet for public registration", async ({ page }) => {
  const fixture = makeFixture();
  const extension = privateKeyToAccount(generatePrivateKey()).address;
  const config = { ...fixture.config, sponsorshipMode: "faucet-warmup", sponsorshipPayer: FAUCET_SPONSOR };
  let walletReads = 0;

  await page.addInitScript(({ address, targetChain }) => {
    let chain = "0x1";
    Object.defineProperty(window, "ethereum", { value: {
      request: ({ method }: { method: string }) => {
        switch (method) {
          case "eth_accounts":
          case "eth_requestAccounts": return Promise.resolve([address]);
          case "eth_chainId": return Promise.resolve(chain);
          case "wallet_switchEthereumChain": chain = targetChain; return Promise.resolve(null);
          default: return Promise.reject(new Error("Unsupported browser test method"));
        }
      },
    } });
  }, { address: extension, targetChain: numberToHex(chainId) });

  await page.route("**/api/config", (route) => route.fulfill({ json: config }));
  await page.route("**/api/wallet?**", (route) => {
    walletReads++;
    const address = new URL(route.request().url()).searchParams.get("address");
    const active = address === fixture.address;
    return route.fulfill({ json: {
      ...fixture.status, address, sponsorshipMode: config.sponsorshipMode, active,
      eligibility: active ? "eligible" : "activation-required", limit: Number(active), remaining: Number(active),
      actions: [{ id: "register", eligible: active }],
    } });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Connect wallet", exact: true }).first().click();
  await page.getByRole("button", { name: /View a browser wallet/ }).click();
  await expect(page.getByText("Wrong network", { exact: true })).toBeVisible();
  expect(walletReads).toBe(0);
  await page.getByRole("button", { name: "Switch to Atlantic" }).click();
  await expect(page.getByText("0 PHRS", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.getByRole("link", { name: "Continue onboarding", exact: true }).click();
  const connection = page.getByRole("region", { name: "Connected", exact: true });
  await expect(connection).toContainText("Wallet extension · View only");
  const connectedStep = page.getByRole("navigation", { name: "Onboarding steps" }).getByRole("button", { name: /Connected/ });
  await expect(connectedStep).toHaveAttribute("data-complete", "true");
  expect(await connectedStep.evaluate(async (button) => {
    await document.fonts.ready;
    const { left, right } = button.getBoundingClientRect();
    return Array.from(button.querySelectorAll(":scope > span:not(.visually-hidden)")).every((part) => {
      const bounds = part.getBoundingClientRect();
      return bounds.left >= left && bounds.right <= right;
    });
  })).toBe(true);
  await expect(page.getByRole("region", { name: "Your wallet" })).toContainText("Available after activation");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.getByRole("button", { name: "Sign and register" })).toHaveCount(0);
  await page.getByRole("button", { name: "Use a signing wallet" }).click();
  const options = page.getByRole("dialog", { name: "Connect your wallet" });
  await expect(options.getByRole("button", { name: /Create test wallet/ })).toBeVisible();
  await expect(options.getByRole("button", { name: /View a browser wallet/ })).toHaveCount(0);
  await options.getByRole("button", { name: /Use saved test wallet/ }).click();
  const keyfile = page.getByRole("dialog", { name: "Use saved test wallet" });
  const json = await encryptKeystoreJson({ address: fixture.address, privateKey: fixture.privateKey }, password, {
    scrypt: { N: 1024, r: 8, p: 1 },
  });
  await keyfile.getByLabel("Encrypted JSON keyfile").setInputFiles({ name: "test-wallet.json", mimeType: "application/json", buffer: Buffer.from(json) });
  await keyfile.getByLabel("Keyfile password").fill(password);
  await keyfile.getByRole("button", { name: "Connect testnet wallet" }).click();
  await expect(connection).toContainText("Atlantic signing wallet");
  await expect(connection.getByRole("heading")).toBeFocused();
  await expect(page.getByRole("button", { name: "Sign and register" })).toBeEnabled();
});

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
  const currentStep = page.getByRole("tabpanel", { name: "Guide" }).locator('[aria-current="step"]');
  await expect(currentStep).toHaveText(/Register/, { timeout: 4_000 });
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();

  history = [unrelated, registration];
  await connectKeyfile(page, fixture);
  await expect(currentStep).toHaveText(/Verify/);
  await page.getByRole("button", { name: "View registration receipt" }).click();
  const receipt = page.getByRole("dialog", { name: "Transaction receipt" });
  await expect(receipt.getByText(registration.hash, { exact: true })).toBeVisible();
  await expect(receipt.getByText("Awaiting fee attribution", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  history = [{ ...registration, status: "failed", payer: "sponsor", feeWei: "32000000000000", blockNumber: "4" }, unrelated];
  await page.getByRole("button", { name: "Refresh transactions" }).click();
  await expect(currentStep).toHaveText(/Register/);
  await expect(page.getByText("Sponsored transaction confirmed", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "View registration receipt" }).click();
  await expect(receipt.getByText("Failed", { exact: true })).toBeVisible();
  await expect(receipt.getByText("Sponsor", { exact: true })).toBeVisible();
});
