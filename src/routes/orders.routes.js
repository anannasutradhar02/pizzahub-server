import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

const ALLOWED_TRANSITIONS = {
  pending: ["accepted", "confirmed", "rejected", "cancelled"],
  accepted: ["preparing", "out_for_delivery", "delivered"],
  confirmed: ["preparing", "out_for_delivery", "delivered"],
  preparing: ["out_for_delivery", "delivered"],
  out_for_delivery: ["delivered"],
  delivered: [],
  rejected: [],
  cancelled: [],
};

const SIZE_MULTIPLIERS = {
  small: 0.85,
  medium: 1,
  large: 1.3,
};

function normalizeSize(rawSize) {
  const normalized = String(rawSize || "medium").trim().toLowerCase();
  return SIZE_MULTIPLIERS[normalized] ? normalized : "medium";
}

function resolveItemPriceBySize(item, rawSize) {
  const size = normalizeSize(rawSize);
  const basePrice = Number(item?.price);
  if (!Number.isFinite(basePrice) || basePrice <= 0) {
    return { size, unitPrice: NaN };
  }

  const customMap = item?.sizePrices || item?.sizes || {};
  const rawCustom = customMap?.[size];
  const customPrice = Number(rawCustom);

  if (Number.isFinite(customPrice) && customPrice > 0) {
    return { size, unitPrice: Number(customPrice.toFixed(2)) };
  }

  return {
    size,
    unitPrice: Number((basePrice * SIZE_MULTIPLIERS[size]).toFixed(2)),
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

router.post("/", verifyJWT, requireRole("customer", "admin"), async (req, res, next) => {
  try {
    const body = req.body || {};
    const rawItemId = body.itemId || body.menuItemId || body.pizzaId || body.id;
    const { quantity, deliveryDate, deliveryAddress, address, notes, size: rawSize } = body;

    if (!rawItemId || !ObjectId.isValid(String(rawItemId))) {
      return res.status(400).json({ ok: false, message: "Valid itemId is required" });
    }

    const qty = Number(quantity ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return res.status(400).json({
        ok: false,
        message: "quantity must be an integer between 1 and 50",
      });
    }

    const resolvedAddress = String(deliveryAddress ?? address ?? "").trim();
    const resolvedDate = String(deliveryDate || "").trim();

    if (!resolvedDate || !resolvedAddress) {
      return res.status(400).json({
        ok: false,
        message: "deliveryDate and deliveryAddress are required",
      });
    }

    const db = getDB();
    const item = await db
      .collection("menuItems")
      .findOne({ _id: new ObjectId(String(rawItemId)) });

    if (!item) {
      return res.status(404).json({ ok: false, message: "Menu item not found" });
    }

    if (item.status && String(item.status).toLowerCase() !== "approved") {
      return res.status(400).json({
        ok: false,
        message: `Menu item is not available for ordering (status: ${item.status})`,
      });
    }

    if (item.isActive === false) {
      return res.status(400).json({
        ok: false,
        message: "Menu item is currently inactive",
      });
    }

    const { size, unitPrice } = resolveItemPriceBySize(item, rawSize);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      return res.status(400).json({ ok: false, message: "Invalid item price on server" });
    }

    const userId = String(req.user?.id || req.user?._id || "");
    const userEmail = String(req.user?.email || "").trim().toLowerCase();

    const totalAmount = Number((unitPrice * qty).toFixed(2));
    const rawVendorId =
      item.vendorId || item.vendor_id || item.ownerId || item.createdBy || null;
    const rawVendorEmail =
      item.vendorEmail || item.vendor_email || item.email || null;
    const vendorEmail = rawVendorEmail
      ? String(rawVendorEmail).trim().toLowerCase()
      : null;

    const doc = {
      customerId: userId,
      customerEmail: userEmail,
      vendorId: rawVendorId ? String(rawVendorId) : null,
      vendorEmail,
      itemId: item._id.toString(),
      itemName: item.name ?? item.itemName ?? null,
      size,
      unitPrice,
      quantity: qty,
      totalAmount,
      deliveryDate: resolvedDate,
      deliveryAddress: resolvedAddress,
      notes: notes ? String(notes).trim() : "",
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await db.collection("orders").insertOne(doc);
    return res.status(201).json({
      ok: true,
      id: result.insertedId,
      order: { _id: result.insertedId, ...doc },
    });
  } catch (error) {
    next(error);
  }
});

async function getCustomerOrders(req, res, next) {
  try {
    const userId = String(req.user?.id || req.user?._id || "");
    const userEmail = String(req.user?.email || "").trim().toLowerCase();

    const emailRegex = userEmail
      ? new RegExp(`^${escapeRegex(userEmail)}$`, "i")
      : null;
    const filter = emailRegex
      ? { $or: [{ customerId: userId }, { customerEmail: emailRegex }] }
      : { customerId: userId };

    const orders = await getDB()
      .collection("orders")
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ ok: true, orders });
  } catch (error) {
    next(error);
  }
}

router.get("/my", verifyJWT, requireRole("customer", "admin"), getCustomerOrders);
router.get("/mine", verifyJWT, requireRole("customer", "admin"), getCustomerOrders);

router.get("/vendor", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const db = getDB();
    const userId = String(req.user?.id || req.user?._id || "");
    const userEmail = String(req.user?.email || "").trim().toLowerCase();

    if (String(req.user.role || "").toLowerCase() === "admin") {
      const orders = await db
        .collection("orders")
        .find({})
        .sort({ createdAt: -1 })
        .toArray();
      return res.status(200).json({ ok: true, orders });
    }

    const emailRegex = userEmail
      ? new RegExp(`^${escapeRegex(userEmail)}$`, "i")
      : null;
    const menuFilters = [
      { vendorId: userId },
      { vendor_id: userId },
      { ownerId: userId },
    ];
    if (emailRegex) {
      menuFilters.push(
        { vendorEmail: emailRegex },
        { vendor_email: emailRegex },
        { email: emailRegex }
      );
    }

    const myMenu = await db
      .collection("menuItems")
      .find({ $or: menuFilters })
      .project({ _id: 1 })
      .toArray();

    const myItemIds = myMenu.map((m) => m._id.toString());

    const orderFilters = [
      { vendorId: userId },
      { vendor_id: userId },
      ...(emailRegex
        ? [{ vendorEmail: emailRegex }, { vendor_email: emailRegex }]
        : []),
      ...(myItemIds.length ? [{ itemId: { $in: myItemIds } }] : []),
    ];

    const orders = await db
      .collection("orders")
      .find({ $or: orderFilters })
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ ok: true, orders });
  } catch (error) {
    next(error);
  }
});

async function updateOrderStatus(req, res, next) {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ ok: false, message: "Invalid order ID" });
    }

    const nextStatus = String(req.body?.status || "").trim().toLowerCase();
    if (!nextStatus) {
      return res.status(400).json({ ok: false, message: "status is required" });
    }

    const ordersCol = getDB().collection("orders");
    const order = await ordersCol.findOne({ _id: new ObjectId(req.params.id) });
    if (!order) {
      return res.status(404).json({ ok: false, message: "Order not found" });
    }

    const userId = String(req.user?.id || req.user?._id || "");
    const userEmail = String(req.user?.email || "").trim().toLowerCase();
    const role = String(req.user?.role || "").toLowerCase();

    const orderCustomerEmail = String(order.customerEmail || "").trim().toLowerCase();
    const orderVendorEmail = String(order.vendorEmail || order.vendor_email || "")
      .trim()
      .toLowerCase();
    const orderVendorId = String(order.vendorId || order.vendor_id || "");

    const isOwnerCustomer =
      role === "customer" &&
      (String(order.customerId) === userId ||
        (userEmail && orderCustomerEmail === userEmail));
    const isOwnerVendor =
      role === "vendor" &&
      (orderVendorId === userId || (userEmail && orderVendorEmail === userEmail));
    const isAdmin = role === "admin";

    if (!isOwnerCustomer && !isOwnerVendor && !isAdmin) {
      return res
        .status(403)
        .json({ ok: false, message: "Forbidden: cannot update this order" });
    }

    if (isOwnerCustomer) {
      if (order.status !== "pending" || nextStatus !== "cancelled") {
        return res.status(403).json({
          ok: false,
          message: "Customers can only cancel pending orders",
        });
      }
    }

    if (
      isOwnerVendor &&
      order.status !== "pending" &&
      ["accepted", "confirmed", "rejected"].includes(nextStatus)
    ) {
      return res.status(400).json({
        ok: false,
        message: "Order decision has already been recorded",
      });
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
    return res.status(200).json({ ok: true, order: updated });
  } catch (error) {
    next(error);
  }
}

router.patch("/:id", verifyJWT, updateOrderStatus);
router.patch("/:id/status", verifyJWT, updateOrderStatus);

export default router;