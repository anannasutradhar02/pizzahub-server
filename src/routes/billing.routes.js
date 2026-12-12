import { Router } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { getDB } from "../config/db.js";
import { requireRole, verifyJWT } from "../middleware/auth.middleware.js";

const router = Router();

function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is missing");
  return new Stripe(key);
}

// Vendor: create Stripe Checkout session for Premium tier
router.post("/create-checkout-session", verifyJWT, requireRole("vendor"), async (req, res, next) => {
  try {
    const stripe = getStripe();
    const priceId = process.env.STRIPE_PREMIUM_PRICE_ID;
    const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      payment_method_types: ["card"],
      customer_email: req.user.email,
      line_items: priceId
        ? [{ price: priceId, quantity: 1 }]
        : [
            {
              price_data: {
                currency: "usd",
                product_data: { name: "PizzaHub Vendor Premium" },
                unit_amount: 1999,
                recurring: { interval: "month" },
              },
              quantity: 1,
            },
          ],
      metadata: { vendorId: req.user.id, vendorEmail: req.user.email },
      success_url: `${clientUrl}/dashboard/vendor/billing?status=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/dashboard/vendor/billing?status=cancelled`,
    });

    res.status(200).json({ ok: true, url: session.url, sessionId: session.id });
  } catch (error) {
    next(error);
  }
});

// Vendor or Admin: transaction history
router.get("/transactions", verifyJWT, requireRole("vendor", "admin"), async (req, res, next) => {
  try {
    const filter = req.user.role === "admin" ? {} : { vendorId: req.user.id };
    const transactions = await getDB()
      .collection("transactions")
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({ ok: true, transactions });
  } catch (error) {
    next(error);
  }
});

// Stripe Webhook (mounted with express.raw in index.js)
export async function stripeWebhookHandler(req, res, next) {
  try {
    const stripe = getStripe();
    const sig = req.headers["stripe-signature"];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    const event = webhookSecret
      ? stripe.webhooks.constructEvent(req.body, sig, webhookSecret)
      : JSON.parse(req.body.toString());

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const vendorId = session.metadata?.vendorId;

      if (vendorId && ObjectId.isValid(vendorId)) {
        const db = getDB();
        await db.collection("users").updateOne(
          { _id: new ObjectId(vendorId) },
          { $set: { subscriptionTier: "premium", updatedAt: new Date() } }
        );

        await db.collection("transactions").updateOne(
          { stripeSessionId: session.id },
          {
            $setOnInsert: {
              vendorId,
              vendorEmail: session.customer_email || session.metadata?.vendorEmail || "",
              stripeSessionId: session.id,
              amount: (session.amount_total || 1999) / 100,
              currency: session.currency || "usd",
              plan: "premium",
              status: "paid",
              createdAt: new Date(),
            },
          },
          { upsert: true }
        );
      }
    }

    res.status(200).json({ received: true });
  } catch (error) {
    next(error);
  }
}

export default router;