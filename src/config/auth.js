import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { getDB } from "./db.js";

let authInstance;

export function getAuth() {
  if (authInstance) return authInstance;

  const db = getDB();
  const isProd = process.env.NODE_ENV === "production";
  const serverBaseUrl =
    process.env.BETTER_AUTH_URL ||
    (isProd ? "https://pizzahub-server-six-weld.vercel.app" : "http://localhost:5000");

  const trustedOrigins = [
    process.env.CLIENT_URL,
    "https://pizzahub-client-xzfz.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]
    .map((u) => (u ? u.trim().replace(/\/+$/, "") : ""))
    .filter(Boolean);

  authInstance = betterAuth({
    database: mongodbAdapter(db),
    baseURL: serverBaseUrl,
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
      useSecureCookies: isProd,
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