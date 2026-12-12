import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

router.use(verifyJWT, requireRole("admin"));

// Platform analytics summary
router.get("/stats", async (req, res, next) => {
  try {
    const db = getDB();
    const [totalUsers, totalVendors, totalItems, pendingItems, totalOrders, revenueAgg] =
      await Promise.all([
        db.collection("users").countDocuments({}),
        db.collection("users").countDocuments({ role: "vendor" }),
        db.collection("menuItems").countDocuments({}),
        db.collection("menuItems").countDocuments({ status: "pending" }),
        db.collection("orders").countDocuments({}),
        db
          .collection("orders")
          .aggregate([
            { $match: { status: { $ne: "cancelled" } } },
            { $group: { _id: null, total: { $sum: "$totalAmount" } } },
          ])
          .toArray(),
      ]);

    res.status(200).json({
      ok: true,
      stats: {
        totalUsers,
        totalVendors,
        totalItems,
        pendingItems,
        totalOrders,
        orderVolume: revenueAgg[0]?.total || 0,
      },
    });
  } catch (error) {
    next(error);
  }
});

// List all users
router.get("/users", async (req, res, next) => {
  try {
    const users = await getDB()
      .collection("users")
      .find({}, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ ok: true, users });
  } catch (error) {
    next(error);
  }
});

// Update user role or block status
router.patch("/users/:id", async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid user ID" });
    }

    const update = { updatedAt: new Date() };
    if (req.body?.role) {
      const role = String(req.body.role).trim();
      if (!["customer", "vendor", "admin"].includes(role)) {
        return res.status(400).json({ ok: false, message: "Invalid role" });
      }
      update.role = role;
    }
    if (typeof req.body?.isBlocked === "boolean") {
      update.isBlocked = req.body.isBlocked;
    }

    const users = getDB().collection("users");
    await users.updateOne({ _id: new ObjectId(req.params.id) }, { $set: update });
    const updated = await users.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: { password: 0 } }
    );

    res.status(200).json({ ok: true, user: updated });
  } catch (error) {
    next(error);
  }
});

// List all menu items for moderation
router.get("/menu", async (req, res, next) => {
  try {
    const filter = req.query.status ? { status: String(req.query.status) } : {};
    const items = await getDB().collection("menuItems").find(filter).sort({ createdAt: -1 }).toArray();
    res.status(200).json({ ok: true, items });
  } catch (error) {
    next(error);
  }
});

// Approve, reject, or feature menu item
router.patch("/menu/:id", async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid item ID" });
    }

    const update = { updatedAt: new Date() };
    if (req.body?.status) {
      const status = String(req.body.status).trim();
      if (!["pending", "approved", "rejected"].includes(status)) {
        return res.status(400).json({ ok: false, message: "Invalid status" });
      }
      update.status = status;
    }
    if (typeof req.body?.isFeatured === "boolean") {
      update.isFeatured = req.body.isFeatured;
    }

    const menu = getDB().collection("menuItems");
    await menu.updateOne({ _id: new ObjectId(req.params.id) }, { $set: update });
    const updated = await menu.findOne({ _id: new ObjectId(req.params.id) });

    res.status(200).json({ ok: true, item: updated });
  } catch (error) {
    next(error);
  }
});

export default router;