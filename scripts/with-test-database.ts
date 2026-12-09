import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";

const [program, ...args] = process.argv.slice(2);
if (!program) throw new Error("Specify a test command");

const cache = join(homedir(), ".cache", "pharos-welcome");
await mkdir(cache, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(cache, "mongo-test-"));
let replica: MongoMemoryReplSet | undefined;

try {
  replica = await MongoMemoryReplSet.create({
    binary: { version: "8.0.12" },
    instanceOpts: [{ dbPath: directory, args: ["--oplogSize", "64"] }],
    replSet: { count: 1, ip: "127.0.0.1", storageEngine: "wiredTiger" },
  });
  const uri = replica.getUri();
  const child = spawn(program, args, {
    stdio: "inherit",
    env: {
      ...process.env,
      TEST_MONGODB_URI: uri, MONGODB_URI: uri, MONGODB_DB: "pharos_test_browser",
      ATLANTIC_RPC_URL: "", WELCOME_SPONSOR_ADDRESS: "", WELCOME_ONBOARDING_ADDRESS: "",
      VOUCHER_ISSUER_PRIVATE_KEY: "", DEMO_OPERATOR_PRIVATE_KEY: "", DEMO_INVITES: "",
      VERCEL: "",
    },
  });
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    process.exitCode = await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
} finally {
  await replica?.stop();
  await rm(directory, { recursive: true, force: true });
}
