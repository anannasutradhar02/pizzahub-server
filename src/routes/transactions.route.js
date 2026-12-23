import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();
const PAID_STATUSES = new Set(["paid", "succeeded", "completed", "complete"]);
const PENDING_STATUSES = new Set(["pending", "processing", "unpaid", "open"]);
const EXCLUDED_REVENUE_STATUSES = new Set(["failed", "cancelled", "canceled", "refunded"]);

function toAmount(doc) {
  const candidates = [
    doc?.amount,
    doc?.totalAmount,
    doc?.totalPrice,
    doc?.total,
    doc?.price,
  ];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === "") continue;
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) return Number(num.toFixed(2));
  }
  if (typeof doc?.amount_total === "number" && Number.isFinite(doc.amount_total)) {
    return Number((doc.amount_total / 100).toFixed(2));
  }
  return 0;
}

function normalizeStatus(doc) {
  const raw = String(
    doc?.status || doc?.paymentStatus || doc?.payment_status || "pending"
  )
    .trim()
    .toLowerCase();
  if (raw === "complete") return "paid";
  return raw;
}

async function loadCombinedTransactions(db) {
  const collections = ["transactions", "payments", "billing_transactions"];
  const merged = [];
  const seen = new Set();

  for (const name of collections) {
    try {
      const docs = await db
        .collection(name)
        .find({})
        .sort({ createdAt: -1, _id: -1 })
        .toArray();

      for (const doc of docs) {
        const key = String(
          doc?.sessionId ||
            doc?.stripeSessionId ||
            doc?.paymentIntentId ||
            doc?._id ||
            `${name}-${merged.length}`
        );
        if (seen.has(key)) continue;
        seen.add(key);

        merged.push({
          ...doc,
          amount: toAmount(doc),
          status: normalizeStatus(doc),
          source: doc?.source || name,
        });
      }
    } catch {
      // Skip optional missing collections
    }
  }

  if (merged.length === 0) {
    const orders = await db
      .collection("orders")
      .find({})
      .sort({ createdAt: -1, _id: -1 })
      .toArray();

    return orders.map((order) => {
      const orderStatus = String(order?.status || "pending").trim().toLowerCase();
      const mappedStatus =
        orderStatus === "delivered" || orderStatus === "paid" ? "completed" : "pending";
      return {
        _id: order._id,
        transactionId: `ORD-${String(order._id).slice(-6).toUpperCase()}`,
        userEmail: order.customerEmail || "",
        vendorEmail: order.vendorEmail || "",
        plan: order.itemName || "Pizza Order",
        amount: toAmount(order),
        status: mappedStatus,
        source: "order",
        createdAt: order.createdAt || new Date(),
      };
    });
  }

  return merged;
}

// Admin: list vendor subscription / platform billing transactions (with orders fallback)
router.get("/", verifyJWT, requireRole("admin"), async (req, res, next) => {
  try {
    const db = getDB();
    const search = String(req.query.search || "").trim().toLowerCase();

    let transactions = await loadCombinedTransactions(db);

    if (search) {
      transactions = transactions.filter((t) =>
        [
          t.transactionId,
          t.sessionId,
          t.stripeSessionId,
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

    const totalRevenue = Number(
      transactions
        .filter((t) => !EXCLUDED_REVENUE_STATUSES.has(normalizeStatus(t)))
        .reduce((sum, t) => sum + toAmount(t), 0)
        .toFixed(2)
    );

    const completedCount = transactions.filter((t) =>
      PAID_STATUSES.has(normalizeStatus(t))
    ).length;

    const pendingCount = transactions.filter((t) =>
      PENDING_STATUSES.has(normalizeStatus(t))
    ).length;

    return res.status(200).json({
      ok: true,
      transactions,
      summary: {
        totalRevenue,
        revenue: totalRevenue,
        completedCount,
        paidTransactions: completedCount,
        pendingCount,
        pendingTransactions: pendingCount,
        totalCount: transactions.length,
        totalTransactions: transactions.length,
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
      return res
        .status(400)
        .json({ ok: false, message: "amount must be a positive number" });
    }

    const normalizedStatus = PAID_STATUSES.has(
      String(req.body?.status || "").trim().toLowerCase()
    )
      ? "completed"
      : "pending";

    const doc = {
      transactionId:
        String(req.body?.transactionId || "").trim() ||
        `TXN-${Date.now().toString().slice(-6)}`,
      userEmail: String(req.body?.userEmail || "ananna012@gmail.com")
        .trim()
        .toLowerCase(),
      plan: String(req.body?.plan || "Vendor Monthly Plan").trim(),
      amount: Number(amount.toFixed(2)),
      status: normalizedStatus,
      createdAt: new Date(),
    };

    const result = await db.collection("transactions").insertOne(doc);
    return res.status(201).json({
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

    const status = String(req.body?.status || "").trim().toLowerCase();
    if (!["pending", "completed", "paid", "failed", "cancelled"].includes(status)) {
      return res.status(400).json({ ok: false, message: "Invalid status" });
    }

    const col = getDB().collection("transactions");
    const existing = await col.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) {
      return res.status(404).json({ ok: false, message: "Transaction not found" });
    }

    await col.updateOne(
      { _id: existing._id },
      { $set: { status, updatedAt: new Date() } }
    );
    const updated = await col.findOne({ _id: existing._id });

    return res.status(200).json({ ok: true, transaction: updated });
  } catch (error) {
    next(error);
  }
});

export default router;