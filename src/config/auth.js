import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { getDB } from "./db.js";

let authInstance;

export function getAuth() {
  if (authInstance) return authInstance;

  const db = getDB();
  const isProd = process.env.NODE_ENV === "production";

  const trustedOrigins = [
    process.env.CLIENT_URL,
    "https://pizzahub-client-xzfz.vercel.app",
    "http://localhost:3000",
  ].filter(Boolean);

  authInstance = betterAuth({
    database: mongodbAdapter(db),
    baseURL: process.env.BETTER_AUTH_URL || "http://localhost:5000",
    secret: process.env.BETTER_AUTH_SECRET,
    emailAndPassword: {
      enabled: true,
    },
    socialProviders: {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID || "",
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      },
    },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
      },
    },
    user: {
      modelName: "users",
      additionalFields: {
        role: {
          type: "string",
          defaultValue: "customer",
          input: true,
        },
        subscriptionTier: {
          type: "string",
          defaultValue: "free",
          input: false,
        },
        isBlocked: {
          type: "boolean",
          defaultValue: false,
          input: false,
        },
      },
    },
    trustedOrigins,
    advanced: {
      defaultCookieAttributes: {
        sameSite: isProd ? "none" : "lax",
        secure: isProd,
        httpOnly: true,
        path: "/",
      },
    },
  });

  return authInstance;
}