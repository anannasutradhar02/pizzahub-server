import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";

const TOKEN_COOKIE_NAMES = [
  "pizzahub_token",
  "token",
  "better-auth.session_token",
  "__Secure-better-auth.session_token",
];

function cleanToken(raw) {
  if (!raw || typeof raw !== "string") return null;
  let value = raw.trim();
  if (/^bearer\s+/i.test(value)) {
    value = value.replace(/^bearer\s+/i, "").trim();
  }
  value = value.replace(/^["']+|["']+$/g, "").trim();
  if (!value || value === "undefined" || value === "null") return null;
  return value;
}

function parseCookies(cookieHeader = "") {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function extractToken(req) {
  const headerToken = cleanToken(req.headers?.authorization);
  if (headerToken) return headerToken;

  const cookieMap = {
    ...parseCookies(req.headers?.cookie || ""),
    ...(req.cookies || {}),
  };

  for (const name of TOKEN_COOKIE_NAMES) {
    const val = cleanToken(cookieMap[name]);
    if (val) return val;
  }

  return null;
}

function getJwtSecrets() {
  const list = [
    process.env.JWT_SECRET,
    process.env.BETTER_AUTH_SECRET,
    process.env.AUTH_SECRET,
  ]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter(Boolean);

  return [...new Set(list)];
}

function verifyJwtWithFallback(token) {
  const secrets = getJwtSecrets();
  for (const secret of secrets) {
    try {
      return jwt.verify(token, secret);
    } catch {
      // Try next configured secret
    }
  }
  return null;
}

async function findBetterAuthSessionUser(db, token) {
  const candidates = [
    db.collection("session"),
    db.collection("sessions"),
  ];

  for (const col of candidates) {
    try {
      const sessionDoc = await col.findOne({
        $or: [{ token }, { sessionToken: token }],
      });
      if (!sessionDoc) continue;

      if (sessionDoc.expiresAt && new Date(sessionDoc.expiresAt) <= new Date()) {
        return null;
      }

      const userId = String(sessionDoc.userId || "");
      if (!userId) continue;

      const filters = [{ id: userId }];
      if (ObjectId.isValid(userId)) filters.push({ _id: new ObjectId(userId) });

      const userDoc = await db
        .collection("users")
        .findOne({ $or: filters }, { projection: { password: 0 } });
      if (userDoc) return userDoc;
    } catch {
      // Collection may not exist in all setups
    }
  }

  return null;
}

async function resolveUserFromDb(db, decoded) {
  const userId = String(decoded?.id || decoded?._id || decoded?.sub || "");
  const email = String(decoded?.email || "").trim().toLowerCase();

  const filters = [];
  if (ObjectId.isValid(userId)) filters.push({ _id: new ObjectId(userId) });
  if (userId) filters.push({ id: userId });
  if (email) filters.push({ email });

  if (!filters.length) return null;

  return db
    .collection("users")
    .findOne({ $or: filters }, { projection: { password: 0 } });
}

export async function verifyJWT(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({
        ok: false,
        message: "Unauthorized: token missing",
      });
    }

    const db = getDB();
    let decoded = verifyJwtWithFallback(token);
    let dbUser = null;

    if (decoded) {
      dbUser = await resolveUserFromDb(db, decoded);
    } else {
      dbUser = await findBetterAuthSessionUser(db, token);
      if (dbUser) {
        decoded = {
          id: String(dbUser._id || dbUser.id || ""),
          email: dbUser.email,
          role: dbUser.role,
        };
      }
    }

    if (!dbUser) {
      return res.status(401).json({
        ok: false,
        message: "Invalid or expired token",
      });
    }

    if (dbUser.isBlocked === true) {
      return res.status(403).json({
        ok: false,
        message: "Your account has been blocked. Contact support.",
      });
    }

    req.user = {
      id: String(dbUser._id || dbUser.id || decoded?.id || ""),
      email: String(dbUser.email || decoded?.email || "").toLowerCase(),
      name: dbUser.name || decoded?.name || "",
      role: String(dbUser.role || decoded?.role || "customer").toLowerCase(),
      subscriptionPlan: String(dbUser.subscriptionPlan || "free").toLowerCase(),
      isBlocked: false,
    };

    return next();
  } catch {
    return res.status(401).json({
      ok: false,
      message: "Invalid or expired token",
    });
  }
}

export function requireRole(...allowedRoles) {
  const normalized = allowedRoles.map((r) => String(r).toLowerCase());
  return (req, res, next) => {
    const role = String(req.user?.role || "").toLowerCase();
    if (!role) {
      return res.status(401).json({ ok: false, message: "Unauthorized" });
    }
    if (!normalized.includes(role)) {
      return res.status(403).json({ ok: false, message: "Forbidden: insufficient role" });
    }
    return next();
  };
}