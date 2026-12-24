import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();
const FREE_PLAN_ACTIVE_LIMIT = 3;

function buildVendorFilters(user) {
  const filters = [];
  const id = String(user?.id || user?._id || "").trim();
  const email = String(user?.email || "").trim().toLowerCase();

  if (id && ObjectId.isValid(id)) {
    filters.push({ _id: new ObjectId(id) });
  }
  if (id) {
    filters.push({ id });
  }
  if (email) {
    filters.push({ email });
  }
  return filters;
}

async function getVendorSubscriptionInfo(db, user) {
  const filters = buildVendorFilters(user);
  const vendor =
    filters.length > 0
      ? await db.collection("users").findOne({ $or: filters })
      : null;

  const plan = String(vendor?.subscriptionPlan || "free").toLowerCase();
  const expiresAt = vendor?.subscriptionExpiresAt
    ? new Date(vendor.subscriptionExpiresAt)
    : null;
  const notExpired = !expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt > new Date();
  const isPremium = plan === "premium" && notExpired;

  return { vendor, isPremium, plan: isPremium ? "premium" : "free" };
}

function validateMenuPayload(body, isUpdate = false) {
  const errors = [];
  const itemName = body?.itemName !== undefined ? String(body.itemName).trim() : "";
  const description = body?.description !== undefined ? String(body.description).trim() : "";
  const category = body?.category !== undefined ? String(body.category).trim().toLowerCase() : "";
  const location = body?.location !== undefined ? String(body.location).trim() : "";
  const rawImages = Array.isArray(body?.images)
    ? body.images.map((img) => String(img || "").trim()).filter(Boolean)
    : undefined;
  const imageUrl =
    body?.imageUrl !== undefined
      ? String(body.imageUrl).trim()
      : rawImages?.[0] || "";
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
      ...(rawImages !== undefined && { images: rawImages }),
      ...((body?.imageUrl !== undefined || rawImages !== undefined) && { imageUrl }),
      ...(body?.price !== undefined && { price }),
      ...(typeof body?.isActive === "boolean" && { isActive: body.isActive }),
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

    const filter = { status: "approved", isActive: { $ne: false } };
    if (req.query.category && req.query.category !== "all") {
      filter.category = String(req.query.category).trim().toLowerCase();
    }
    if (req.query.location) {
      filter.location = { $regex: String(req.query.location).trim(),$options: "i" };
    }
    if (req.query.search && String(req.query.search).trim()) {
      const escaped = String(req.query.search)
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "i");
      filter.$or = [
        { itemName: regex },
        { name: regex },
        { description: regex },
        { category: regex },
      ];
    }

    const sortKey = String(req.query.sort || "").toLowerCase();
    const sortMap = {
      price_asc: { price: 1, _id: 1 },
      price_desc: { price: -1, _id: 1 },
      newest: { createdAt: -1 },
    };
    const sort = sortMap[sortKey] || {
      isFeatured: -1,
      isVendorPremium: -1,
      createdAt: -1,
    };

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

// Vendor: own items (/my and /vendor/mine both supported)
async function getVendorMenuItems(req, res, next) {
  try {
    const userId = String(req.user?.id || req.user?._id || "");
    const userEmail = String(req.user?.email || "").toLowerCase();

    const query = userEmail
      ? { $or: [{ vendorId: userId }, { vendorEmail: userEmail }] }
      : { vendorId: userId };

    const items = await getDB()
      .collection("menuItems")
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ ok: true, items });
  } catch (error) {
    next(error);
  }
}

router.get("/my", verifyJWT, requireRole("vendor", "admin"), getVendorMenuItems);
router.get("/vendor/mine", verifyJWT, requireRole("vendor", "admin"), getVendorMenuItems);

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

// Vendor: create menu item (forced pending status + Free plan 3-item limit)
router.post("/", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const { errors, clean } = validateMenuPayload(req.body, false);
    if (errors.length) {
      return res.status(400).json({ ok: false, message: errors.join(", ") });
    }

    const db = getDB();
    const userId = String(req.user.id || req.user._id);
    const userEmail = String(req.user.email || "").toLowerCase();

    let isPremium = true;
    if (req.user.role !== "admin") {
      const subInfo = await getVendorSubscriptionInfo(db, req.user);
      isPremium = subInfo.isPremium;

      if (!isPremium) {
        const ownerFilter = userEmail
          ? { $or: [{ vendorId: userId }, { vendorEmail: userEmail }] }
          : { vendorId: userId };

        const activeCount = await db.collection("menuItems").countDocuments({
          ...ownerFilter,
          isActive: { $ne: false },
          status: { $in: ["pending", "approved"] },
        });

        if (activeCount >= FREE_PLAN_ACTIVE_LIMIT) {
          return res.status(403).json({
            ok: false,
            code: "PLAN_LIMIT_REACHED",
            message: `Free plan allows up to ${FREE_PLAN_ACTIVE_LIMIT} active menu items. Upgrade to Premium for unlimited items.`,
          });
        }
      }
    }

    const doc = {
      ...clean,
      images: clean.images || (clean.imageUrl ? [clean.imageUrl] : []),
      vendorId: userId,
      vendorEmail: userEmail,
      status: "pending",
      isActive: true,
      isFeatured: isPremium,
      isVendorPremium: isPremium,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await db.collection("menuItems").insertOne(doc);
    res.status(201).json({
      ok: true,
      id: result.insertedId,
      item: { _id: result.insertedId, ...doc },
    });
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

    const db = getDB();
    const collection = db.collection("menuItems");
    const existing = await collection.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) {
      return res.status(404).json({ ok: false, message: "Menu item not found" });
    }

    const userId = String(req.user.id || req.user._id);
    const isOwner =
      existing.vendorId === userId ||
      (req.user.email &&
        String(existing.vendorEmail || "").toLowerCase() ===
          String(req.user.email).toLowerCase());

    if (req.user.role !== "admin" && !isOwner) {
      return res.status(403).json({ ok: false, message: "Forbidden: not your menu item" });
    }

    const { errors, clean } = validateMenuPayload(req.body, true);
    if (errors.length) {
      return res.status(400).json({ ok: false, message: errors.join(", ") });
    }

    let isPremium = true;
    if (req.user.role !== "admin") {
      const subInfo = await getVendorSubscriptionInfo(db, req.user);
      isPremium = subInfo.isPremium;

      const becomingActive = existing.isActive === false && clean.isActive === true;
      if (!isPremium && becomingActive) {
        const ownerFilter = req.user.email
          ? {
              $or: [
                { vendorId: userId },
                { vendorEmail: String(req.user.email).toLowerCase() },
              ],
            }
          : { vendorId: userId };

        const activeCount = await collection.countDocuments({
          ...ownerFilter,
          _id: { $ne: existing._id },
          isActive: { $ne: false },
          status: { $in: ["pending", "approved"] },
        });

        if (activeCount >= FREE_PLAN_ACTIVE_LIMIT) {
          return res.status(403).json({
            ok: false,
            code: "PLAN_LIMIT_REACHED",
            message: `Free plan allows up to ${FREE_PLAN_ACTIVE_LIMIT} active menu items. Upgrade to Premium to activate more items.`,
          });
        }
      }
    }

    const onlyToggleActive =
      Object.keys(clean).length === 1 && typeof clean.isActive === "boolean";

    const updateDoc = {
      ...clean,
      ...(req.user.role !== "admin" && !onlyToggleActive && { status: "pending" }),
      ...(req.user.role !== "admin" && {
        isVendorPremium: isPremium,
        isFeatured: isPremium,
      }),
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

    const userId = String(req.user.id || req.user._id);
    const isOwner =
      existing.vendorId === userId ||
      (req.user.email &&
        String(existing.vendorEmail || "").toLowerCase() ===
          String(req.user.email).toLowerCase());

    if (req.user.role !== "admin" && !isOwner) {
      return res.status(403).json({ ok: false, message: "Forbidden: not your menu item" });
    }

    await collection.deleteOne({ _id: existing._id });
    res.status(200).json({ ok: true, message: "Menu item deleted" });
  } catch (error) {
    next(error);
  }
});

export default router;