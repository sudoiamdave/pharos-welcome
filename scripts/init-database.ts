import { existsSync } from "node:fs";
import { defaultDatabaseName, openDatabase } from "../src/server/db";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error("Set MONGODB_URI to initialize MongoDB.");
  process.exitCode = 1;
} else {
  try {
    const db = await openDatabase(uri, process.env.MONGODB_DB || defaultDatabaseName);
    try {
      const index = await db.collection("operations").listIndexes().toArray();
      console.log(`MongoDB database ${db.name} is ready with ${index.length} operation indexes.`);
    } finally {
      await db.close();
    }
  } catch {
    console.error("MongoDB initialization failed. Check the database name, credentials, network access, and replica-set or sharded-cluster configuration.");
    process.exitCode = 1;
  }
}
