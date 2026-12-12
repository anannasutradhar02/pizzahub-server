import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

const ALLOWED_TRANSITIONS = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["preparing", "cancelled"],
  preparing: ["out_for_delivery", "cancelled"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: [],
};

// Customer: place order (server computes price, forces pending status)
router.post("/", verifyJWT, requireRole("customer"), async (req, res, next) => {
  try {
    const { itemId, quantity, deliveryDate, deliveryAddress, notes } = req.body || {};

    if (!itemId || !ObjectId.isValid(itemId)) {
      return res.status(400).json({ ok: false, message: "Valid itemId is required" });
    }

    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return res.status(400).json({ ok: false, message: "quantity must be an integer between 1 and 50" });
    }

    if (!deliveryDate || !deliveryAddress || !String(deliveryAddress).trim()) {
      return res.status(400).json({
        ok: false,
        message: "deliveryDate and deliveryAddress are required",
      });
    }

    const db = getDB();
    const item = await db.collection("menuItems").findOne({ _id: new ObjectId(itemId) });

    if (!item || item.status !== "approved") {
      return res.status(404).json({ ok: false, message: "Menu item is not available for ordering" });
    }

    const normalizedDate = String(deliveryDate).trim();
    const existingOrder = await db.collection("orders").findOne({
      customerId: req.user.id,
      itemId: item._id.toString(),
      deliveryDate: normalizedDate,
      status: { $nin: ["cancelled"] },
    });

    if (existingOrder) {
      return res.status(409).json({
        ok: false,
        message: "You already have an active order for this item on this delivery date",
      });
    }

    const unitPrice = Number(item.price);
    const totalAmount = unitPrice * qty;

    const doc = {
      customerId: req.user.id,
      customerEmail: req.user.email,
      vendorId: item.vendorId ?? null,
      itemId: item._id.toString(),
      itemName: item.name ?? item.itemName ?? null,
      unitPrice,
      quantity: qty,
      totalAmount,
      deliveryDate: normalizedDate,
      deliveryAddress: String(deliveryAddress).trim(),
      notes: notes ? String(notes).trim() : "",
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await db.collection("orders").insertOne(doc);
    res.status(201).json({
      ok: true,
      id: result.insertedId,
      order: { _id: result.insertedId, ...doc },
    });
  } catch (error) {
    next(error);
  }
});

// Customer: own orders
router.get("/mine", verifyJWT, requireRole("customer"), async (req, res, next) => {
  try {
    const orders = await getDB()
      .collection("orders")
      .find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ ok: true, orders });
  } catch (error) {
    next(error);
  }
});

// Vendor: orders for own menu items
router.get("/vendor", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const filter = req.user.role === "admin" ? {} : { vendorId: req.user.id };
    const orders = await getDB()
      .collection("orders")
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ ok: true, orders });
  } catch (error) {
    next(error);
  }
});

// Customer (cancel own pending) or Vendor/Admin (advance status)
router.patch("/:id/status", verifyJWT, async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid order ID" });
    }

    const nextStatus = String(req.body?.status || "").trim();
    if (!nextStatus) {
      return res.status(400).json({ ok: false, message: "status is required" });
    }

    const ordersCol = getDB().collection("orders");
    const order = await ordersCol.findOne({ _id: new ObjectId(req.params.id) });
    if (!order) {
      return res.status(404).json({ ok: false, message: "Order not found" });
    }

    const isOwnerCustomer = req.user.role === "customer" && order.customerId === req.user.id;
    const isOwnerVendor = req.user.role === "vendor" && order.vendorId === req.user.id;
    const isAdmin = req.user.role === "admin";

    if (!isOwnerCustomer && !isOwnerVendor && !isAdmin) {
      return res.status(403).json({ ok: false, message: "Forbidden: cannot update this order" });
    }

    if (isOwnerCustomer && nextStatus !== "cancelled") {
      return res.status(403).json({ ok: false, message: "Customers can only cancel orders" });
    }

    const allowed = ALLOWED_TRANSITIONS[order.status] || [];
    if (!allowed.includes(nextStatus)) {
      return res.status(400).json({
        ok: false,
        message: `Invalid status transition from ${order.status} to ${nextStatus}`,
      });
    }

    await ordersCol.updateOne(
      { _id: order._id },
      { $set: { status: nextStatus, updatedAt: new Date() } }
    );

    const updated = await ordersCol.findOne({ _id: order._id });
    res.status(200).json({ ok: true, order: updated });
  } catch (error) {
    next(error);
  }
});

export default router;