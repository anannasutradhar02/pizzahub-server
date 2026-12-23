import { Router } from "express";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";
import ordersRoutes from "./orders.routes.js";

const router = Router();

// Forward /api/vendor/orders -> /api/orders/vendor
router.get("/orders", verifyJWT, requireRole("vendor", "admin"), (req, res, next) => {
  req.url = "/vendor";
  return ordersRoutes(req, res, next);
});

// Vendor: own menu items
router.get("/menu", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const db = getDB();
    const userId = String(req.user?.id || req.user?._id || "");
    const userEmail = String(req.user?.email || "").toLowerCase();
    const role = String(req.user?.role || "").toLowerCase();

    const filter =
      role === "admin"
        ? {}
        : {
            $or: [
              { vendorId: userId },
              ...(userEmail ? [{ vendorEmail: userEmail }] : []),
            ],
          };

    const items = await db
      .collection("menuItems")
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({ ok: true, items });
  } catch (error) {
    next(error);
  }
});

// Vendor: create menu item (aligned with routes/menu.routes.js)
router.post("/menu", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const body = req.body || {};
    const itemName = String(body.itemName || body.name || "").trim();
    const description = String(body.description || "").trim();
    const category = String(body.category || "classic pizza").trim().toLowerCase();
    const location = String(body.location || "").trim();
    const price = Number(body.price);

    const rawImages = Array.isArray(body.images)
      ? body.images.map((img) => String(img || "").trim()).filter(Boolean)
      : [];
    const fallbackUrl = String(body.imageUrl || body.image || "").trim();
    const images = rawImages.length > 0 ? rawImages : fallbackUrl ? [fallbackUrl] : [];
    const imageUrl = images[0] || "";

    if (!itemName || !description || !category || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({
        ok: false,
        message: "itemName, description, category, and a positive price are required",
      });
    }

    const doc = {
      itemName,
      description,
      category,
      location,
      price,
      images,
      imageUrl,
      vendorId: String(req.user.id || req.user._id),
      vendorEmail: String(req.user.email || "").toLowerCase(),
      vendorName: req.user?.name || "Pizza Kitchen",
      status: "pending",
      isActive: true,
      isFeatured: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await getDB().collection("menuItems").insertOne(doc);
    return res.status(201).json({
      ok: true,
      id: result.insertedId,
      item: { _id: result.insertedId, ...doc },
    });
  } catch (error) {
    next(error);
  }
});

export default router;