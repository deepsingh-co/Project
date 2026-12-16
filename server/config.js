import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv(path.join(ROOT_DIR, ".env"));

function bool(value, fallback = false) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const nodeEnv = process.env.NODE_ENV || "development";

export const config = {
  nodeEnv,
  isProduction: nodeEnv === "production",
  port: int(process.env.PORT, 5500),
  host: process.env.HOST || "127.0.0.1",
  dataDir: path.resolve(ROOT_DIR, process.env.DATA_DIR || "./data"),
  cookieSecure: bool(process.env.COOKIE_SECURE, false),
  sessionDays: Math.max(1, Math.min(30, int(process.env.SESSION_DAYS, 7))),
  seedDemo: bool(process.env.SEED_DEMO, true) && nodeEnv !== "production",
  trustProxy: bool(process.env.TRUST_PROXY, false),
  razorpayKeyId: (process.env.RAZORPAY_KEY_ID || "").trim(),
  razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET || "").trim(),
  razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || "").trim(),
};

export const razorpayEnabled = Boolean(config.razorpayKeyId && config.razorpayKeySecret);

export const DEMO_ACCOUNTS = {
  customer: { email: "customer@scrapuncle.in", password: "Scrap@1234" },
  vendor: { email: "vendor@scrapuncle.in", password: "Scrap@1234" },
};

export const SERVICE_CHARGE = 10;
export const PICKUP_SLOTS = [
  "9:00 - 11:00 AM",
  "11:00 - 1:00 PM",
  "1:00 - 3:00 PM",
  "3:00 - 5:00 PM",
  "5:00 - 7:00 PM",
];
export const ORDER_STATUSES = ["new", "accepted", "en_route", "arrived", "completed", "cancelled"];
export const ACTIVE_STATUSES = ["accepted", "en_route", "arrived"];
