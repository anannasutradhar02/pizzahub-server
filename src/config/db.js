import { MongoClient } from "mongodb";

let client;
let db;

export async function connectDB() {
  if (db) return db;

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.DB_NAME || "pizzahub";

  if (!uri) {
    throw new Error("MONGODB_URI is missing in environment variables");
  }

  client = new MongoClient(uri);
  await client.connect();
  db = client.db(dbName);

  await ensureIndexes(db);
  console.log(`MongoDB connected: ${dbName}`);
  return db;
}

async function createIndexesSafely(collection, indexSpecs) {
  try {
    await collection.createIndexes(indexSpecs);
  } catch (err) {
    if (err?.code === 86 || err?.codeName === "IndexKeySpecsConflict") {
      console.warn(
        `Index spec conflict skipped for "${collection.collectionName}": ${err.message}`
      );
      return;
    }
    throw err;
  }
}

async function ensureIndexes(database) {
  await createIndexesSafely(database.collection("menuItems"), [
    { key: { vendorId: 1, status: 1 } },
    { key: { status: 1, category: 1, location: 1, price: 1 } },
    { key: { itemName: "text", description: "text" } },
  ]);

  await createIndexesSafely(database.collection("orders"), [
    { key: { customerId: 1, createdAt: -1 } },
    { key: { vendorId: 1, status: 1 } },
    { key: { itemId: 1, deliveryDate: 1 } },
  ]);

  await createIndexesSafely(database.collection("transactions"), [
    { key: { vendorId: 1, createdAt: -1 } },
    { key: { stripeSessionId: 1 }, unique: true, sparse: true },
    { key: { sessionId: 1 }, sparse: true },
  ]);
}

export function getDB() {
  if (!db) {
    throw new Error("Database not initialized. Call connectDB() first.");
  }
  return db;
}