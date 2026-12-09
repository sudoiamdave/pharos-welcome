import { randomUUID } from "node:crypto";
import { openDatabase } from "../src/server/db";

export function openTestDatabase(name = `pharos_test_${randomUUID().replaceAll("-", "")}`) {
  const uri = process.env.TEST_MONGODB_URI;
  if (!uri) throw new Error("Start the local replica set with npm test");
  return openDatabase(uri, name);
}
