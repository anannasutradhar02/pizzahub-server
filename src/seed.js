import "dotenv/config";
import { connectDB, getDB } from "./config/db.js";

const COLLECTION_NAME = process.env.MENU_COLLECTION || "menuItems";

const sampleMenuItems = [
  {
    name: "Margherita Classic",
    description: "San Marzano tomato sauce, fresh mozzarella, basil, and extra-virgin olive oil.",
    category: "classic",
    status: "approved",
    location: "Dhaka",
    price: 12.99,
    currency: "USD",
    available: true,
    prepTimeMinutes: 15,
    imageUrl: "https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=800",
    tags: ["vegetarian", "bestseller"],
  },
  {
    name: "Pepperoni Feast",
    description: "Crispy pepperoni cups, melted mozzarella, oregano, and house pizza sauce.",
    category: "meat",
    status: "approved",
    location: "Dhaka",
    price: 15.49,
    currency: "USD",
    available: true,
    prepTimeMinutes: 18,
    imageUrl: "https://images.unsplash.com/photo-1628840042765-356cda07504e?w=800",
    tags: ["spicy-option", "popular"],
  },
  {
    name: "BBQ Chicken Supreme",
    description: "Smoky BBQ sauce, grilled chicken, red onions, cilantro, and smoked gouda.",
    category: "specialty",
    status: "approved",
    location: "Dhaka",
    price: 16.99,
    currency: "USD",
    available: true,
    prepTimeMinutes: 20,
    imageUrl: "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800",
    tags: ["chef-special"],
  },
  {
    name: "Garden Veggie Truffle",
    description: "Roasted bell peppers, mushrooms, black olives, spinach, and light truffle drizzle.",
    category: "vegetarian",
    status: "approved",
    location: "Dhaka",
    price: 14.29,
    currency: "USD",
    available: true,
    prepTimeMinutes: 16,
    imageUrl: "https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800",
    tags: ["vegetarian", "healthy"],
  },
];

async function seed() {
  await connectDB();
  const db = getDB();
  const collection = db.collection(COLLECTION_NAME);

  let updated = 0;
  for (const item of sampleMenuItems) {
    const { status, location, ...insertFields } = item;
    const res = await collection.updateOne(
      { name: item.name },
      {
        $set: {
          status,
          location,
          updatedAt: new Date(),
        },
        $setOnInsert: {
          ...insertFields,
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
    if (res.modifiedCount > 0 || res.upsertedCount > 0) {
      updated += 1;
    }
  }

  const total = await collection.countDocuments({ status: "approved" });
  console.log(`Seed complete on "${COLLECTION_NAME}". Updated/Inserted: ${updated}, Approved items: ${total}`);
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});