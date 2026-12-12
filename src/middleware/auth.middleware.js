import { jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is missing in environment variables");
  }
  return new TextEncoder().encode(secret);
}

export async function verifyJWT(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    const token =
      authHeader && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7)
        : req.headers["x-access-token"];

    if (!token) {
      return res.status(401).json({ ok: false, message: "Unauthorized: token missing" });
    }

    const { payload } = await jwtVerify(token, getJwtSecret());
    const userId = payload.sub || payload.userId;

    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ ok: false, message: "Invalid token payload" });
    }

    const user = await getDB()
      .collection("users")
      .findOne(
        { _id: new ObjectId(userId) },
        { projection: { email: 1, name: 1, role: 1, isBlocked: 1, subscriptionTier: 1 } }
      );

    if (!user) {
      return res.status(401).json({ ok: false, message: "User not found" });
    }

    if (user.isBlocked) {
      return res.status(403).json({ ok: false, message: "Account is blocked" });
    }

    req.user = {
      id: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role || "customer",
      subscriptionTier: user.subscriptionTier || "free",
    };

    next();
  } catch (error) {
    return res.status(401).json({ ok: false, message: "Invalid or expired token" });
  }
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ ok: false, message: "Unauthorized" });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        ok: false,
        message: "Forbidden: insufficient role permissions",
      });
    }

    next();
  };
}