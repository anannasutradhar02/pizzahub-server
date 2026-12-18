import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

// Admin: list vendor subscription / platform billing transactions (with orders fallback)
router.get("/", verifyJWT, requireRole("admin"), async (req, res, next) => {
  try {
    const db = getDB();
    const search = String(req.query.search || "").trim().toLowerCase();

    let transactions = await db
      .collection("transactions")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    // If transactions collection is empty, build billing records from existing orders
    if (transactions.length === 0) {
      const orders = await db
        .collection("orders")
        .find({})
        .sort({ createdAt: -1 })
        .toArray();

      transactions = orders.map((order) => ({
        _id: order._id,
        transactionId: `ORD-${String(order._id).slice(-6).toUpperCase()}`,
        userEmail: order.customerEmail || "",
        vendorEmail: order.vendorEmail || "",
        plan: order.itemName || "Pizza Order",
        amount: Number(order.totalAmount ?? order.unitPrice ?? 0),
        status: order.status === "delivered" ? "completed" : "pending",
        source: "order",
        createdAt: order.createdAt || new Date(),
      }));
    }

    if (search) {
      transactions = transactions.filter((t) =>
        [
          t.transactionId,
          String(t._id || ""),
          t.userEmail,
          t.vendorEmail,
          t.plan,
          t.status,
        ]
          .filter(Boolean)
          .some((val) => String(val).toLowerCase().includes(search))
      );
    }

    const totalRevenue = transactions
      .filter((t) => t.status !== "failed" && t.status !== "cancelled")
      .reduce((sum, t) => sum + Number(t.amount || 0), 0);

    const completedCount = transactions.filter(
      (t) => t.status === "completed" || t.status === "paid"
    ).length;

    const pendingCount = transactions.filter((t) => t.status === "pending").length;

    res.status(200).json({
      ok: true,
      transactions,
      summary: {
        totalRevenue,
        completedCount,
        pendingCount,
        totalCount: transactions.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Admin: create a transaction record (for testing / manual billing)
router.post("/", verifyJWT, requireRole("admin"), async (req, res, next) => {
  try {
    const db = getDB();
    const amount = Number(req.body?.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ ok: false, message: "amount must be a positive number" });
    }

    const doc = {
      transactionId:
        String(req.body?.transactionId || "").trim() ||
        `TXN-${Date.now().toString().slice(-6)}`,
      userEmail: String(req.body?.userEmail || "ananna012@gmail.com").trim().toLowerCase(),
      plan: String(req.body?.plan || "Vendor Monthly Plan").trim(),
      amount,
      status: req.body?.status === "completed" ? "completed" : "pending",
      createdAt: new Date(),
    };

    const result = await db.collection("transactions").insertOne(doc);
    res.status(201).json({
      ok: true,
      id: result.insertedId,
      transaction: { _id: result.insertedId, ...doc },
    });
  } catch (error) {
    next(error);
  }
});

// Admin: update transaction status
router.patch("/:id", verifyJWT, requireRole("admin"), async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid transaction ID" });
    }

    const status = String(req.body?.status || "").trim();
    if (!["pending", "completed", "paid", "failed", "cancelled"].includes(status)) {
      return res.status(400).json({ ok: false, message: "Invalid status" });
    }

    const col = getDB().collection("transactions");
    const existing = await col.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) {
      return res.status(404).json({ ok: false, message: "Transaction not found" });
    }

    await col.updateOne({ _id: existing._id }, { $set: { status, updatedAt: new Date() } });
    const updated = await col.findOne({ _id: existing._id });

    res.status(200).json({ ok: true, transaction: updated });
  } catch (error) {
    next(error);
  }
});

export default router;