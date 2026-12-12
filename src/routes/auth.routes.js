import { Router } from "express";
import { SignJWT } from "jose";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { getDB } from "../config/db.js";
import { verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is missing in environment variables");
  }
  return new TextEncoder().encode(secret);
}

async function issueJwt(userDoc) {
  return new SignJWT({
    sub: userDoc._id.toString(),
    email: userDoc.email,
    role: userDoc.role || "customer",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(getJwtSecret());
}

router.post("/register", async (req, res, next) => {
  try {
    const { name, email, password } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({ ok: false, message: "name, email, and password are required" });
    }

    const auth = getAuth();
    const created = await auth.api.signUpEmail({
      body: { name: String(name).trim(), email: String(email).trim().toLowerCase(), password },
    });

    const users = getDB().collection("users");
    const emailLower = String(email).trim().toLowerCase();

    await users.updateOne(
      { email: emailLower },
      {
        $setOnInsert: {
          role: "customer",
          subscriptionTier: "free",
          isBlocked: false,
          createdAt: new Date(),
        },
      },
      { upsert: false }
    );

    const user = await users.findOne({ email: emailLower });
    const token = await issueJwt(user);

    res.status(201).json({
      ok: true,
      token,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role || "customer",
        subscriptionTier: user.subscriptionTier || "free",
      },
      session: created?.session || null,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ ok: false, message: "email and password are required" });
    }

    const auth = getAuth();
    await auth.api.signInEmail({
      body: { email: String(email).trim().toLowerCase(), password },
    });

    const user = await getDB()
      .collection("users")
      .findOne({ email: String(email).trim().toLowerCase() });

    if (!user) {
      return res.status(401).json({ ok: false, message: "Invalid credentials" });
    }

    if (user.isBlocked) {
      return res.status(403).json({ ok: false, message: "Account is blocked" });
    }

    const token = await issueJwt(user);

    res.status(200).json({
      ok: true,
      token,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role || "customer",
        subscriptionTier: user.subscriptionTier || "free",
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/session-token", async (req, res, next) => {
  try {
    const auth = getAuth();
    const session = await auth.api.getSession({ headers: req.headers });

    if (!session?.user?.email) {
      return res.status(401).json({ ok: false, message: "No active Better Auth session" });
    }

    const users = getDB().collection("users");
    const emailLower = session.user.email.toLowerCase();

    let user = await users.findOne({ email: emailLower });
    if (!user) {
      const insertResult = await users.insertOne({
        name: session.user.name || "PizzaHub User",
        email: emailLower,
        role: "customer",
        subscriptionTier: "free",
        isBlocked: false,
        createdAt: new Date(),
      });
      user = await users.findOne({ _id: insertResult.insertedId });
    }

    if (user.isBlocked) {
      return res.status(403).json({ ok: false, message: "Account is blocked" });
    }

    const token = await issueJwt(user);

    res.status(200).json({
      ok: true,
      token,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role || "customer",
        subscriptionTier: user.subscriptionTier || "free",
      },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/me", verifyJWT, async (req, res, next) => {
  try {
    const user = await getDB()
      .collection("users")
      .findOne(
        { _id: new ObjectId(req.user.id) },
        { projection: { name: 1, email: 1, role: 1, subscriptionTier: 1, createdAt: 1 } }
      );

    res.status(200).json({
      ok: true,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role || "customer",
        subscriptionTier: user.subscriptionTier || "free",
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;