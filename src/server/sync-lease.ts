import { randomUUID } from "node:crypto";
import type { ClientSession, ObjectId } from "mongodb";
import { isDuplicateKey, type Database } from "./db";

const leaseMs = 30_000;
const epoch = new Date(0);
type Positions = { pending_after: ObjectId | null; enrollment_after: ObjectId | null; unresolved_after: number };
type Job = Positions & { _id: string; holder: string | null; expires: Date; next_run: Date; fence_version?: number };

export type SyncLease = {
  signal: AbortSignal;
  positions: Positions;
  write: <T>(db: Database, operation: (session: ClientSession) => Promise<T>) => Promise<T>;
  advance: <K extends keyof Positions>(position: K, offset: Positions[K]) => Promise<void>;
  release: () => Promise<void>;
};

export async function claimSyncLease(
  db: Database, network: string, signal: AbortSignal, minIntervalMs: number,
): Promise<SyncLease | null> {
  signal.throwIfAborted();
  const jobs = db.collection<Job>("sync_jobs");
  const holder = randomUUID();
  const due = (field: string) => ({ $lte: [{ $ifNull: [field, epoch] }, "$$NOW"] });
  const claimable = { $and: [due("$expires"), due("$next_run")] };
  const job = await jobs.findOneAndUpdate({ _id: network }, [{ $set: {
    holder: { $cond: [claimable, holder, "$holder"] },
    expires: { $cond: [claimable, { $add: ["$$NOW", leaseMs] }, "$expires"] },
    next_run: { $cond: [claimable, { $add: ["$$NOW", minIntervalMs] }, "$next_run"] },
    pending_after: { $ifNull: ["$pending_after", null] },
    enrollment_after: { $ifNull: ["$enrollment_after", null] },
    unresolved_after: { $ifNull: ["$unresolved_after", -1] },
  } }], { upsert: true, returnDocument: "after" }).catch((error: unknown) => {
    if (!isDuplicateKey(error)) throw error;
    return null;
  });
  if (job?.holder !== holder) return null;

  const owner = { _id: network, holder };
  const owned = { ...owner, $expr: { $gt: ["$expires", "$$NOW"] } };
  const { pending_after, enrollment_after, unresolved_after } = job;
  const checkOwnership = (matched: number) => {
    if (!matched) throw new Error("Atlantic sync lease lost");
  };
  return {
    signal, positions: { pending_after, enrollment_after, unresolved_after },
    write: (database, operation) => database.transaction(null, async (session) => {
      signal.throwIfAborted();
      // Taking the lease document's write lock prevents a takeover from committing first.
      const { matchedCount } = await database.collection<Job>("sync_jobs").updateOne(
        owned, { $inc: { fence_version: 1 } }, { session },
      );
      checkOwnership(matchedCount);
      const result = await operation(session);
      signal.throwIfAborted();
      return result;
    }),
    async advance(position, offset) {
      // Checkpoint attempted work even when it exhausted the local deadline.
      const { matchedCount } = await jobs.updateOne(owned, { $set: { [position]: offset } });
      checkOwnership(matchedCount);
    },
    async release() {
      await jobs.updateOne(owner, { $set: { holder: null, expires: epoch } });
    },
  };
}
