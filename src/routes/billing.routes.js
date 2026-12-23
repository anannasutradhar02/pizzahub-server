import express from "express";
import Stripe from "stripe";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { verifyJWT, requireRole } from "../middleware/auth.middleware.js";

const router = express.Router();
const stripeSecret = process.env.STRIPE_SECRET_KEY || "";
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;

const PLAN_PRICES = {
  premium: 19,
};

function buildUserFilters(userId, email) {
  const filters = [];
  if (userId && ObjectId.isValid(String(userId))) {
    filters.push({ _id: new ObjectId(String(userId)) });
  }
  if (userId) {
    filters.push({ id: String(userId) });
  }
  if (email) {
    filters.push({ email: String(email).trim().toLowerCase() });
  }
  return filters;
}

async function markTransactionPaid({
  db,
  sessionId,
  amount,
  currency = "usd",
  plan,
  email,
  userId,
  paymentIntentId = "",
  stripeSubscriptionId = "",
}) {
  if (!sessionId) return null;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const txCollection = db.collection("transactions");
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanPlan = String(plan || "premium").trim().toLowerCase();
  const cleanUserId = userId ? String(userId) : "";
  const vendorObjectId =
    cleanUserId && ObjectId.isValid(cleanUserId) ? new ObjectId(cleanUserId) : cleanUserId;

  const updateFields = {
    sessionId,
    stripeSessionId: sessionId,
    vendorId: vendorObjectId || undefined,
    plan: cleanPlan,
    subscriptionPlan: cleanPlan,
    type: "subscription",
    currency: String(currency || "usd").toLowerCase(),
    status: "paid",
    paymentStatus: "paid",
    paidAt: now,
    updatedAt: now,
  };

  if (paymentIntentId) {
    updateFields.paymentIntentId = paymentIntentId;
  }
  if (stripeSubscriptionId) {
    updateFields.stripeSubscriptionId = stripeSubscriptionId;
  }
  if (cleanUserId) {
    updateFields.userId = cleanUserId;
  }
  if (cleanEmail) {
    updateFields.userEmail = cleanEmail;
    updateFields.email = cleanEmail;
  }
  if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
    updateFields.amount = Number(amount.toFixed(2));
    updateFields.totalAmount = Number(amount.toFixed(2));
  }

  const txResult = await txCollection.updateOne(
    { stripeSessionId: sessionId },
    {
      $set: updateFields,
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );

  console.log("[billing] markTransactionPaid:", {
    sessionId,
    matchedCount: txResult.matchedCount,
    modifiedCount: txResult.modifiedCount,
    upsertedCount: txResult.upsertedCount,
  });

  const userFilters = buildUserFilters(cleanUserId, cleanEmail);
  if (userFilters.length > 0) {
    await db.collection("users").updateOne(
      { $or: userFilters },
      {
        $set: {
          subscriptionPlan: cleanPlan,
          subscriptionTier: cleanPlan,
          isSubscribed: true,
          subscriptionStatus: "active",
          subscriptionExpiresAt: expiresAt,
          updatedAt: now,
        },
      }
    );
  }

  return txResult;
}

router.post(
  "/create-checkout-session",
  verifyJWT,
  requireRole("vendor"),
  async (req, res) => {
    try {
      if (!stripe) {
        return res
          .status(500)
          .json({ message: "STRIPE_SECRET_KEY is not configured on the server" });
      }

      const resolvedPlan = String(req.body?.plan || "premium")
        .trim()
        .toLowerCase();
      const numericAmount = PLAN_PRICES[resolvedPlan];

      if (!numericAmount) {
        return res.status(400).json({ message: "Invalid subscription plan" });
      }

      const resolvedEmail = String(req.user?.email || "")
        .trim()
        .toLowerCase();
      const resolvedUserId = String(req.user?.id || req.user?._id || "");

      if (!resolvedUserId && !resolvedEmail) {
        return res.status(401).json({ message: "Authenticated vendor not found" });
      }

      const clientUrl = (
        process.env.CLIENT_URL || "http://localhost:3000"
      ).replace(/\/+$/, "");

      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card"],
        mode: "payment",
        customer_email: resolvedEmail || undefined,
        line_items: [
          {
            price_data: {
              currency: "usd",
              product_data: {
                name: "PizzaHub Vendor Premium Plan",
                description:
                  "Unlimited active menu items, Premium badge, and homepage featured placement.",
              },
              unit_amount: Math.round(numericAmount * 100),
            },
            quantity: 1,
          },
        ],
        metadata: {
          userId: resolvedUserId,
          vendorId: resolvedUserId,
          email: resolvedEmail,
          plan: resolvedPlan,
        },
        success_url: `${clientUrl}/dashboard/vendor/billing?payment=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${clientUrl}/dashboard/vendor/billing?payment=cancel`,
      });

      const db = getDB();
      const now = new Date();
      const vendorObjectId =
        resolvedUserId && ObjectId.isValid(resolvedUserId)
          ? new ObjectId(resolvedUserId)
          : resolvedUserId;

      const pendingResult = await db.collection("transactions").updateOne(
        { stripeSessionId: session.id },
        {
          $set: {
            sessionId: session.id,
            stripeSessionId: session.id,
            vendorId: vendorObjectId || undefined,
            userId: resolvedUserId,
            userEmail: resolvedEmail,
            email: resolvedEmail,
            plan: resolvedPlan,
            subscriptionPlan: resolvedPlan,
            type: "subscription",
            amount: Number(numericAmount.toFixed(2)),
            totalAmount: Number(numericAmount.toFixed(2)),
            currency: "usd",
            status: "pending",
            paymentStatus: "pending",
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true }
      );

      console.log("[billing] pending tx upserted:", {
        sessionId: session.id,
        upsertedCount: pendingResult.upsertedCount,
        modifiedCount: pendingResult.modifiedCount,
      });

      return res.json({ url: session.url, sessionId: session.id });
    } catch (err) {
      console.error("Stripe checkout error:", err);
      return res
        .status(500)
        .json({ message: err.message || "Failed to create checkout session" });
    }
  }
);

router.post(
  "/confirm-session",
  verifyJWT,
  requireRole("vendor"),
  async (req, res) => {
    try {
      if (!stripe) {
        return res
          .status(500)
          .json({ message: "STRIPE_SECRET_KEY is not configured on the server" });
      }

      const sessionId = String(req.body?.sessionId || "").trim();
      if (!sessionId) {
        return res.status(400).json({ message: "sessionId is required" });
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (!session) {
        return res.status(404).json({ message: "Stripe session not found" });
      }

      const currentUserId = String(req.user?.id || req.user?._id || "");
      const currentEmail = String(req.user?.email || "")
        .trim()
        .toLowerCase();
      const metaUserId = String(
        session.metadata?.userId || session.metadata?.vendorId || ""
      );
      const metaEmail = String(
        session.metadata?.email ||
          session.customer_details?.email ||
          session.customer_email ||
          ""
      )
        .trim()
        .toLowerCase();

      if (
        (metaUserId && currentUserId && metaUserId !== currentUserId) ||
        (metaEmail && currentEmail && metaEmail !== currentEmail)
      ) {
        return res
          .status(403)
          .json({ message: "You cannot confirm another vendor's payment session" });
      }

      if (session.payment_status !== "paid") {
        return res.status(400).json({
          ok: false,
          status: session.payment_status || "unpaid",
          message: "Payment is not completed yet",
        });
      }

      const db = getDB();
      const amountDollars =
        typeof session.amount_total === "number"
          ? session.amount_total / 100
          : undefined;

      await markTransactionPaid({
        db,
        sessionId: session.id,
        amount: amountDollars,
        currency: session.currency || "usd",
        plan: session.metadata?.plan || "premium",
        email: metaEmail || currentEmail,
        userId: metaUserId || currentUserId,
        paymentIntentId:
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : "",
        stripeSubscriptionId:
          typeof session.subscription === "string" ? session.subscription : "",
      });

      return res.status(200).json({
        ok: true,
        sessionId: session.id,
        status: "paid",
        plan: session.metadata?.plan || "premium",
      });
    } catch (err) {
      console.error("Stripe confirm-session error:", err);
      return res
        .status(500)
        .json({ message: err.message || "Failed to confirm session" });
    }
  }
);

export async function stripeWebhookHandler(req, res) {
  try {
    if (!stripe) {
      return res.status(200).json({ received: true });
    }

    const sig = req.headers["stripe-signature"];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || "";
    let event;

    if (webhookSecret) {
      if (!sig || !Buffer.isBuffer(req.body)) {
        return res.status(400).json({ message: "Missing Stripe webhook signature" });
      }
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } else if (Buffer.isBuffer(req.body)) {
      event = JSON.parse(req.body.toString("utf8"));
    } else {
      event = req.body;
    }

    const db = getDB();

    if (event?.type === "checkout.session.completed") {
      const session = event.data?.object || {};
      const amountDollars =
        typeof session.amount_total === "number"
          ? session.amount_total / 100
          : undefined;

      await markTransactionPaid({
        db,
        sessionId: session.id,
        amount: amountDollars,
        currency: session.currency || "usd",
        plan: session.metadata?.plan || "premium",
        email:
          session.customer_details?.email ||
          session.customer_email ||
          session.metadata?.email ||
          "",
        userId: session.metadata?.userId || session.metadata?.vendorId || "",
        paymentIntentId:
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : "",
        stripeSubscriptionId:
          typeof session.subscription === "string" ? session.subscription : "",
      });
    } else if (event?.type === "customer.subscription.deleted") {
      const subscription = event.data?.object || {};
      const subId = subscription.id;
      if (subId) {
        const tx = await db
          .collection("transactions")
          .findOne({ stripeSubscriptionId: subId });
        const userFilters = buildUserFilters(tx?.userId, tx?.userEmail || tx?.email);
        if (userFilters.length > 0) {
          await db.collection("users").updateOne(
            { $or: userFilters },
            {
              $set: {
                subscriptionPlan: "free",
                subscriptionTier: "free",
                isSubscribed: false,
                subscriptionStatus: "cancelled",
                subscriptionExpiresAt: null,
                updatedAt: new Date(),
              },
            }
          );
        }
      }
    }

    return res.status(200).json({ received: true });
  } catch (err) {
    console.error("Stripe webhook error:", err);
    return res.status(400).json({ message: err.message || "Webhook error" });
  }
}

export default router;