import "dotenv/config";
import { toNodeHandler } from "better-auth/node";
import cors from "cors";
import express from "express";
import { getAuth } from "./config/auth.js";
import { connectDB } from "./config/db.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import adminRoutes from "./routes/admin.routes.js";
import authRoutes from "./routes/auth.routes.js";
import billingRoutes, { stripeWebhookHandler } from "./routes/billing.routes.js";
import healthRoutes from "./routes/health.routes.js";
import menuRoutes from "./routes/menu.routes.js";
import ordersRoutes from "./routes/orders.routes.js";
import transactionRoutes from "./routes/transactions.route.js";
import vendorRoutes from "./routes/vendor.routes.js";

const app = express();
const PORT = process.env.PORT || 5000;

app.set("trust proxy", 1);

const normalizeOrigin = (url) => url.trim().replace(/\/+$/, "");

const allowedOrigins = new Set(
  [
    process.env.CLIENT_URL,
    "https://pizzahub-client-xzfz.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]
    .filter(Boolean)
    .map(normalizeOrigin)
);

const corsOptions = {
  origin(origin, callback) {
    const normalizedOrigin = origin ? normalizeOrigin(origin) : "";
    if (!normalizedOrigin || allowedOrigins.has(normalizedOrigin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "x-access-token"],
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));

// Stripe webhook must receive raw body before express.json()
app.post(
  "/api/billing/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhookHandler
);

// Better Auth handler for all /api/auth/* routes
app.use("/api/auth", (req, res, next) => {
  const customPaths = ["/register", "/login", "/session-token", "/me"];
  if (customPaths.includes(req.path)) {
    return next();
  }

  try {
    const auth = getAuth();
    const handler = toNodeHandler(auth);
    return handler(req, res);
  } catch (error) {
    next(error);
  }
});

app.use(express.json({ limit: "1mb" }));

// Custom JWT + session routes
app.use("/api/auth", authRoutes);

app.use("/api/health", healthRoutes);
app.use("/api/menu", menuRoutes);
app.use("/api/orders", ordersRoutes);
app.use("/api/vendor", vendorRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/payments", billingRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/transactions", transactionRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

connectDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`PizzaHub server running on http://localhost:${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Failed to start server:", error);
    process.exit(1);
  });