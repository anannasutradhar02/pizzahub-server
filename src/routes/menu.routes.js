import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

function validateMenuPayload(body, isUpdate = false) {
  const errors = [];
  const itemName = body?.itemName !== undefined ? String(body.itemName).trim() : "";
  const description = body?.description !== undefined ? String(body.description).trim() : "";
  const category = body?.category !== undefined ? String(body.category).trim().toLowerCase() : "";
  const location = body?.location !== undefined ? String(body.location).trim() : "";
  const imageUrl = body?.imageUrl !== undefined ? String(body.imageUrl).trim() : "";
  const price = Number(body?.price);

  if (!isUpdate || body?.itemName !== undefined) {
    if (!itemName) errors.push("itemName is required");
  }
  if (!isUpdate || body?.description !== undefined) {
    if (!description) errors.push("description is required");
  }
  if (!isUpdate || body?.category !== undefined) {
    if (!category) errors.push("category is required");
  }
  if (!isUpdate || body?.price !== undefined) {
    if (!Number.isFinite(price) || price <= 0) errors.push("price must be a positive number");
  }

  return {
    errors,
    clean: {
      ...(body?.itemName !== undefined && { itemName }),
      ...(body?.description !== undefined && { description }),
      ...(body?.category !== undefined && { category }),
      ...(body?.location !== undefined && { location }),
      ...(body?.imageUrl !== undefined && { imageUrl }),
      ...(body?.price !== undefined && { price }),
    },
  };
}

// Public: list approved menu items with search, filter, sort, pagination
router.get("/", async (req, res, next) => {
  try {
    const db = getDB();
    const page = Math.max(1, Number.parseInt(req.query.page || "1", 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit || "12", 10) || 12));
    const skip = (page - 1) * limit;

    const filter = { status: "approved" };
    if (req.query.category && req.query.category !== "all") {
      filter.category = String(req.query.category).trim().toLowerCase();
    }
    if (req.query.location) {
      filter.location = { $regex: String(req.query.location).trim(), $options: "i" };
    }
    if (req.query.search) {
      filter.$text = { $search: String(req.query.search).trim() };
    }

    const sortMap = {
      price_asc: { price: 1 },
      price_desc: { price: -1 },
      newest: { createdAt: -1 },
    };
    const sort = sortMap[req.query.sort] || { isFeatured: -1, createdAt: -1 };

    const collection = db.collection("menuItems");
    const [items, total] = await Promise.all([
      collection.find(filter).sort(sort).skip(skip).limit(limit).toArray(),
      collection.countDocuments(filter),
    ]);

    res.status(200).json({
      ok: true,
      items,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
});

// Vendor: own items
router.get("/vendor/mine", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const items = await getDB()
      .collection("menuItems")
      .find({ vendorId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ ok: true, items });
  } catch (error) {
    next(error);
  }
});

// Public: single item
router.get("/:id", async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid item ID" });
    }

    const item = await getDB()
      .collection("menuItems")
      .findOne({ _id: new ObjectId(req.params.id) });

    if (!item) {
      return res.status(404).json({ ok: false, message: "Menu item not found" });
    }

    res.status(200).json({ ok: true, item });
  } catch (error) {
    next(error);
  }
});

// Vendor: create menu item (forced pending status)
router.post("/", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const { errors, clean } = validateMenuPayload(req.body, false);
    if (errors.length) {
      return res.status(400).json({ ok: false, message: errors.join(", ") });
    }

    const doc = {
      ...clean,
      vendorId: req.user.id,
      vendorEmail: req.user.email,
      status: "pending",
      isFeatured: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await getDB().collection("menuItems").insertOne(doc);
    res.status(201).json({ ok: true, id: result.insertedId, item: { _id: result.insertedId, ...doc } });
  } catch (error) {
    next(error);
  }
});

// Vendor (owner) or Admin: update item
router.patch("/:id", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid item ID" });
    }

    const collection = getDB().collection("menuItems");
    const existing = await collection.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) {
      return res.status(404).json({ ok: false, message: "Menu item not found" });
    }

    if (req.user.role !== "admin" && existing.vendorId !== req.user.id) {
      return res.status(403).json({ ok: false, message: "Forbidden: not your menu item" });
    }

    const { errors, clean } = validateMenuPayload(req.body, true);
    if (errors.length) {
      return res.status(400).json({ ok: false, message: errors.join(", ") });
    }

    const updateDoc = {
      ...clean,
      ...(req.user.role !== "admin" && { status: "pending" }),
      updatedAt: new Date(),
    };

    await collection.updateOne({ _id: existing._id }, { $set: updateDoc });
    const updated = await collection.findOne({ _id: existing._id });

    res.status(200).json({ ok: true, item: updated });
  } catch (error) {
    next(error);
  }
});

// Vendor (owner) or Admin: delete item
router.delete("/:id", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid item ID" });
    }

    const collection = getDB().collection("menuItems");
    const existing = await collection.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) {
      return res.status(404).json({ ok: false, message: "Menu item not found" });
    }

    if (req.user.role !== "admin" && existing.vendorId !== req.user.id) {
      return res.status(403).json({ ok: false, message: "Forbidden: not your menu item" });
    }

    await collection.deleteOne({ _id: existing._id });
    res.status(200).json({ ok: true, message: "Menu item deleted" });
  } catch (error) {
    next(error);
  }
});

export default router;