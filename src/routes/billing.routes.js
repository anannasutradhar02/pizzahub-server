import express from "express";
import Stripe from "stripe";

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "");

router.post("/create-checkout-session", async (req, res) => {
  try {
    const { plan = "premium", amount = 19, email, userId } = req.body;
    const numericAmount = Number(amount);

    if (Number.isNaN(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ message: "Invalid payment amount" });
    }

    const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      mode: "payment",
      customer_email: email || undefined,
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name:
                plan === "premium"
                  ? "PizzaHub Vendor Premium Plan"
                  : "PizzaHub Payment",
            },
            unit_amount: Math.round(numericAmount * 100),
          },
          quantity: 1,
        },
      ],
      metadata: {
        userId: String(userId || ""),
        plan: String(plan || ""),
      },
      success_url: `${clientUrl}/dashboard/vendor/billing?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/dashboard/vendor/billing?payment=cancel`,
    });

    res.json({ url: session.url, sessionId: session.id });
  } catch (err) {
    console.error("Stripe checkout error:", err);
    res
      .status(500)
      .json({ message: err.message || "Failed to create checkout session" });
  }
});

export function stripeWebhookHandler(req, res) {
  res.status(200).json({ received: true });
}

export default router;