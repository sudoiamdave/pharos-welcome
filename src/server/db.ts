import {
  MongoClient, MongoServerError,
  type ClientSession, type Collection, type Db, type Document, type IndexDescription,
} from "mongodb";

export const defaultDatabaseName = "pharos_welcome";

const indexes: Record<string, IndexDescription[]> = {
  challenges: [
    { key: { digest: 1 }, unique: true },
    { key: { wallet: 1, expiry: 1 } },
    { key: { expiry: 1 }, expireAfterSeconds: 0 },
  ],
  sessions: [
    { key: { digest: 1 }, unique: true },
    { key: { expiry: 1 }, expireAfterSeconds: 0 },
  ],
  requests: [
    { key: { scope: 1, subject: 1, window: 1 }, unique: true },
    { key: { expiry: 1 }, expireAfterSeconds: 0 },
  ],
  enrollment: [
    { key: { network: 1, wallet: 1 }, unique: true },
    { key: { network: 1, invite: 1 }, unique: true },
    { key: { network: 1, completed: 1, _id: 1 } },
  ],
  operator_operations: [
    { key: { network: 1, wallet: 1, purpose: 1 }, unique: true },
    { key: { network: 1, sender: 1, nonce: 1 }, unique: true },
  ],
  quotes: [
    { key: { network: 1, digest: 1 }, unique: true },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
  ],
  operations: [
    { key: { network: 1, hash: 1 }, unique: true },
    { key: { network: 1, wallet: 1, updated: -1 } },
    { key: { network: 1, updated: -1 } },
    { key: { network: 1, status: 1, _id: 1 } },
    { key: { network: 1, wallet: 1, nonce: 1 }, unique: true, partialFilterExpression: { status: "pending" } },
  ],
  receipts: [
    { key: { network: 1, hash: 1 }, unique: true },
    { key: { network: 1, wallet: 1, block: -1 } },
    { key: { network: 1, block: -1 } },
    { key: { network: 1, canonical_approval: 1, "record.payer": 1, block: 1 } },
  ],
  registrations: [{ key: { network: 1, wallet: 1 }, unique: true }],
  rule_keys: [{ key: { network: 1, target: 1, selector: 1 }, unique: true }],
  cursors: [{ key: { network: 1 }, unique: true }],
  sync_jobs: [{ key: { next_run: 1 } }],
  write_locks: [{ key: { revision: 1 } }],
};

export function isDuplicateKey(error: unknown) {
  return error instanceof MongoServerError && error.code === 11000;
}

export function validDatabaseName(name: string) {
  return /^[A-Za-z0-9_-]{1,63}$/.test(name) && !["admin", "config", "local"].includes(name.toLowerCase());
}

export class Database {
  constructor(private readonly client: MongoClient, private readonly db: Db) {}

  get name() {
    return this.db.databaseName;
  }

  collection<T extends Document = Document>(name: string): Collection<T> {
    return this.db.collection<T>(name);
  }

  async transaction<T>(lockKey: string | null, operation: (session: ClientSession) => Promise<T>): Promise<T> {
    const guards = this.collection<{ _id: string; revision: number }>("write_locks");
    if (lockKey !== null) {
      try {
        await guards.updateOne({ _id: lockKey }, { $setOnInsert: { revision: 0 } }, { upsert: true });
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    }
    return this.client.withSession((session) => session.withTransaction(async () => {
      if (lockKey !== null) await guards.updateOne({ _id: lockKey }, { $inc: { revision: 1 } }, { session });
      return operation(session);
    }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, maxCommitTimeMS: 8_000 }));
  }

  close() {
    return this.client.close();
  }
}

export async function openDatabase(uri: string, name = defaultDatabaseName): Promise<Database> {
  if (!validDatabaseName(name)) throw new Error("Invalid MongoDB database name");
  const client = new MongoClient(uri, {
    appName: "pharos-welcome", serverSelectionTimeoutMS: 6_000, maxPoolSize: 8,
    maxIdleTimeMS: 30_000, connectTimeoutMS: 6_000, socketTimeoutMS: 8_000, waitQueueTimeoutMS: 6_000,
    readPreference: "primary",
  });
  try {
    await client.connect();
    const db = client.db(name);
    const topology = await db.command({ hello: 1 });
    if (typeof topology.setName !== "string" && topology.msg !== "isdbgrid") {
      throw new Error("MongoDB requires a replica set or sharded cluster");
    }
    await Promise.all(Object.entries(indexes).map(([collection, definitions]) =>
      db.collection(collection).createIndexes(definitions)));
    return new Database(client, db);
  } catch (error) {
    await client.close();
    throw error;
  }
}

const globalCache = globalThis as typeof globalThis & {
  welcomeDatabase?: { uri: string; name: string; db: Promise<Database> };
};

export function database(uri: string, name: string): Promise<Database> {
  const cached = globalCache.welcomeDatabase;
  if (cached?.uri === uri && cached.name === name) return cached.db;
  const db = openDatabase(uri, name);
  globalCache.welcomeDatabase = { uri, name, db };
  void db.catch(() => {
    if (globalCache.welcomeDatabase?.db === db) delete globalCache.welcomeDatabase;
  });
  return db;
}

export async function closeDatabase() {
  const cached = globalCache.welcomeDatabase;
  delete globalCache.welcomeDatabase;
  if (cached) await (await cached.db.catch(() => undefined))?.close();
}
