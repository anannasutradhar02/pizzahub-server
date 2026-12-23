import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();
const ALLOWED_ROLES = new Set(["customer", "vendor", "admin"]);
const PAID_STATUSES = new Set(["paid", "succeeded", "completed", "complete"]);
const PENDING_STATUSES = new Set(["pending", "processing", "unpaid", "open"]);
const EXCLUDED_REVENUE_STATUSES = new Set([
  "failed",
  "cancelled",
  "canceled",
  "refunded",
]);

router.use(verifyJWT, requireRole("admin"));

function toAmount(doc) {
  const candidates = [
    doc?.amount,
    doc?.totalAmount,
    doc?.totalPrice,
    doc?.total,
    doc?.unitPrice,
    doc?.price,
  ];

  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === "") continue;
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      return Number(num.toFixed(2));
    }
  }

  if (typeof doc?.amount_total === "number" && Number.isFinite(doc.amount_total)) {
    return Number((doc.amount_total / 100).toFixed(2));
  }

  return 0;
}

function normalizeTxStatus(doc) {
  const raw = String(
    doc?.status || doc?.paymentStatus || doc?.payment_status || "paid"
  )
    .trim()
    .toLowerCase();

  if (raw === "complete") return "paid";
  return raw;
}

async function loadTransactions(db) {
  const candidates = [
    "transactions",
    "payments",
    "billing_transactions",
    "billing",
    "subscriptions",
    "stripe_payments",
  ];

  const merged = [];
  const seen = new Set();

  for (const name of candidates) {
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
          sourceCollection: name,
          amount: toAmount(doc),
          status: normalizeTxStatus(doc),
        });
      }
    } catch {
      // Skip collection if not accessible
    }
  }

  // Fallback to orders when no billing/payment records exist yet
  if (merged.length === 0) {
    try {
      const orders = await db
        .collection("orders")
        .find({})
        .sort({ createdAt: -1, _id: -1 })
        .toArray();

      for (const order of orders) {
        const orderStatus = String(order?.status || "pending")
          .trim()
          .toLowerCase();
        const mappedStatus =
          orderStatus === "delivered" || orderStatus === "paid"
            ? "completed"
            : orderStatus === "cancelled" || orderStatus === "canceled"
              ? "cancelled"
              : "pending";

        merged.push({
          ...order,
          transactionId:
            order.transactionId ||
            `ORD-${String(order._id).slice(-6).toUpperCase()}`,
          userEmail: order.customerEmail || order.userEmail || "",
          vendorEmail: order.vendorEmail || "",
          plan: order.itemName || order.plan || "Pizza Order",
          sourceCollection: "order",
          amount: toAmount(order),
          status: mappedStatus,
        });
      }
    } catch {
      // Skip orders fallback if inaccessible
    }
  }

  merged.sort((a, b) => {
    const da =
      new Date(a?.paidAt || a?.updatedAt || a?.createdAt || 0).getTime() || 0;
    const dbTime =
      new Date(b?.paidAt || b?.updatedAt || b?.createdAt || 0).getTime() || 0;
    return dbTime - da;
  });

  return merged;
}

function buildSummary(txs) {
  let revenue = 0;
  let paidCount = 0;
  let pendingCount = 0;

  for (const tx of txs) {
    const status = normalizeTxStatus(tx);
    const amount = toAmount(tx);

    if (!EXCLUDED_REVENUE_STATUSES.has(status)) {
      revenue += amount;
    }

    if (PAID_STATUSES.has(status)) {
      paidCount += 1;
    } else if (PENDING_STATUSES.has(status)) {
      pendingCount += 1;
    }
  }

  return {
    totalTransactions: txs.length,
    paidTransactions: paidCount,
    pendingTransactions: pendingCount,
    transactionVolume: Number(revenue.toFixed(2)),
    revenue: Number(revenue.toFixed(2)),
  };
}

router.get("/stats", async (req, res, next) => {
  try {
    const db = getDB();
    const [totalUsers, totalVendors, totalCustomers, totalItems, pendingItems, txs] =
      await Promise.all([
        db.collection("users").countDocuments({}),
        db.collection("users").countDocuments({ role: "vendor" }),
        db.collection("users").countDocuments({ role: "customer" }),
        db.collection("menuItems").countDocuments({}),
        db.collection("menuItems").countDocuments({ status: "pending" }),
        loadTransactions(db),
      ]);

    const txSummary = buildSummary(txs);

    return res.status(200).json({
      ok: true,
      stats: {
        totalUsers,
        totalVendors,
        totalCustomers,
        totalItems,
        pendingItems,
        ...txSummary,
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
      { projection: { _id: 1 } }
    );
    if (!existing) {
      return res.status(404).json({ ok: false, message: "User not found" });
    }

    const update = { updatedAt: new Date() };
    if (req.body?.role !== undefined) {
      const nextRole = String(req.body.role).trim().toLowerCase();
      if (!ALLOWED_ROLES.has(nextRole)) {
        return res.status(400).json({ ok: false, message: "Invalid role" });
      }
      update.role = nextRole;
    }
    if (typeof req.body?.isBlocked === "boolean") {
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

router.get("/transactions", async (req, res, next) => {
  try {
    const search = String(req.query.search || "").trim().toLowerCase();
    let transactions = await loadTransactions(getDB());

    if (search) {
      transactions = transactions.filter((t) =>
        [
          t.transactionId,
          t.sessionId,
          t.stripeSessionId,
          String(t._id || ""),
          t.userEmail,
          t.email,
          t.vendorEmail,
          t.plan,
          t.status,
        ]
          .filter(Boolean)
          .some((val) => String(val).toLowerCase().includes(search))
      );
    }

    const summary = buildSummary(transactions);
    return res.status(200).json({ ok: true, transactions, summary });
  } catch (error) {
    next(error);
  }
});

export default router;