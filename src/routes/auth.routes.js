import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();
const ALLOWED_ROLES = new Set(["customer", "vendor", "admin"]);

router.use(verifyJWT, requireRole("admin"));

router.get("/stats", async (req, res, next) => {
  try {
    const db = getDB();
    const [
      totalUsers,
      totalVendors,
      totalCustomers,
      totalItems,
      pendingItems,
      totalTransactions,
      revenueAgg,
    ] = await Promise.all([
      db.collection("users").countDocuments({}),
      db.collection("users").countDocuments({ role: "vendor" }),
      db.collection("users").countDocuments({ role: "customer" }),
      db.collection("menuItems").countDocuments({}),
      db.collection("menuItems").countDocuments({ status: "pending" }),
      db.collection("transactions").countDocuments({}),
      db
        .collection("transactions")
        .aggregate([
          { $match: { status: { $in: ["paid", "succeeded", "completed"] } } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ])
        .toArray(),
    ]);

    return res.status(200).json({
      ok: true,
      stats: {
        totalUsers,
        totalVendors,
        totalCustomers,
        totalItems,
        pendingItems,
        totalTransactions,
        transactionVolume: revenueAgg[0]?.total || 0,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/users", async (req, res, next) => {
  try {
    const users = await getDB()
      .collection("users")
      .find({}, { projection: { password: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ ok: true, users });
  } catch (error) {
    next(error);
  }
});

async function updateUserHandler(req, res, next) {
  try {
    const { id } = req.params;
    const filters = [];
    if (ObjectId.isValid(id)) filters.push({ _id: new ObjectId(id) });
    filters.push({ id });

    const users = getDB().collection("users");
    const existing = await users.findOne(
      { $or: filters },
      { projection: { _id: 1, id: 1, email: 1 } }
    );
    if (!existing) {
      return res.status(404).json({ ok: false, message: "User not found" });
    }

    const adminId = String(req.user?.id || req.user?._id || "");
    const adminEmail = String(req.user?.email || "").toLowerCase();
    const isSelf =
      (adminId &&
        (String(existing._id) === adminId || String(existing.id || "") === adminId)) ||
      (adminEmail && String(existing.email || "").toLowerCase() === adminEmail);

    const update = { updatedAt: new Date() };

    if (req.body?.role !== undefined) {
      const nextRole = String(req.body.role).trim().toLowerCase();
      if (!ALLOWED_ROLES.has(nextRole)) {
        return res.status(400).json({ ok: false, message: "Invalid role" });
      }
      if (isSelf && nextRole !== "admin") {
        return res
          .status(400)
          .json({ ok: false, message: "Admins cannot demote their own role" });
      }
      update.role = nextRole;
    }

    if (typeof req.body?.isBlocked === "boolean") {
      if (isSelf && req.body.isBlocked) {
        return res
          .status(400)
          .json({ ok: false, message: "Admins cannot block their own account" });
      }
      update.isBlocked = req.body.isBlocked;
    }

    await users.updateOne({ _id: existing._id }, { $set: update });
    const updated = await users.findOne(
      { _id: existing._id },
      { projection: { password: 0 } }
    );

    return res.status(200).json({ ok: true, user: updated });
  } catch (error) {
    next(error);
  }
}

router.patch("/users/:id", updateUserHandler);
router.patch("/users/:id/role", updateUserHandler);

router.get("/menu", async (req, res, next) => {
  try {
    const filter = req.query.status
      ? { status: String(req.query.status).toLowerCase() }
      : {};
    const items = await getDB()
      .collection("menuItems")
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();
    return res.status(200).json({ ok: true, items });
  } catch (error) {
    next(error);
  }
});

router.patch("/menu/:id", async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid item ID" });
    }

    const update = { updatedAt: new Date() };
    if (req.body?.status !== undefined) {
      const status = String(req.body.status).trim().toLowerCase();
      if (!["pending", "approved", "rejected", "inactive"].includes(status)) {
        return res.status(400).json({ ok: false, message: "Invalid status" });
      }
      update.status = status;
      if (status === "inactive") {
        update.isActive = false;
      } else if (status === "approved") {
        update.isActive = true;
      }
    }

    const menu = getDB().collection("menuItems");
    const _id = new ObjectId(req.params.id);
    const existing = await menu.findOne({ _id });
    if (!existing) {
      return res.status(404).json({ ok: false, message: "Menu item not found" });
    }

    await menu.updateOne({ _id }, { $set: update });
    const updated = await menu.findOne({ _id });

    return res.status(200).json({ ok: true, item: updated });
  } catch (error) {
    next(error);
  }
});

// Read-only transactions endpoint (admins cannot mutate payment records)
router.get("/transactions", async (req, res, next) => {
  try {
    const transactions = await getDB()
      .collection("transactions")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ ok: true, transactions });
  } catch (error) {
    next(error);
  }
});

export default router;