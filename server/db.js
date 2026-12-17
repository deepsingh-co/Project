import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config, DEMO_ACCOUNTS } from "./config.js";
import { hashPasswordSync } from "./security.js";

fs.mkdirSync(config.dataDir, { recursive: true });
export const DB_FILE = path.join(config.dataDir, "scrapuncle.db");

export const db = new DatabaseSync(DB_FILE);

db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL CHECK (role IN ('customer', 'vendor')),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    business_name TEXT NOT NULL DEFAULT '',
    service_area TEXT NOT NULL DEFAULT '',
    availability TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    rating_avg REAL NOT NULL DEFAULT 0,
    rating_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    vendor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'en_route', 'arrived', 'completed', 'cancelled')),
    pickup_date TEXT NOT NULL,
    pickup_slot TEXT NOT NULL,
    address TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL,
    final_amount REAL,
    items TEXT NOT NULL,
    payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'pending', 'paid', 'paid-demo', 'paid-cash', 'failed')),
    payment_method TEXT NOT NULL DEFAULT '',
    payment_id TEXT NOT NULL DEFAULT '',
    razorpay_order_id TEXT NOT NULL DEFAULT '',
    razorpay_payment_id TEXT NOT NULL DEFAULT '',
    pickup_lat REAL,
    pickup_lng REAL,
    vendor_lat REAL,
    vendor_lng REAL,
    location_updated_at TEXT,
    handover_otp TEXT NOT NULL DEFAULT '',
    handover_otp_created_at TEXT,
    handover_otp_verified_at TEXT,
    handover_otp_attempts INTEGER NOT NULL DEFAULT 0,
    handover_otp_locked_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    accepted_at TEXT,
    en_route_at TEXT,
    arrived_at TEXT,
    completed_at TEXT,
    cancelled_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
  CREATE INDEX IF NOT EXISTS idx_orders_vendor ON orders(vendor_id);
  CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

  CREATE TABLE IF NOT EXISTS order_rejections (
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    vendor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (order_id, vendor_id)
  );

  CREATE TABLE IF NOT EXISTS vendor_locations (
    vendor_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    order_id TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

  CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vendor_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
    vendor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reviews_vendor ON vendor_reviews(vendor_id);
`);

/* Additive migrations for databases created before OTP handover and reviews. */
function ensureColumn(table, column, definition) {
  const columns = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((entry) => entry.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

ensureColumn("users", "rating_avg", "REAL NOT NULL DEFAULT 0");
ensureColumn("users", "rating_count", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("orders", "handover_otp", "TEXT NOT NULL DEFAULT ''");
ensureColumn("orders", "handover_otp_created_at", "TEXT");
ensureColumn("orders", "handover_otp_verified_at", "TEXT");
ensureColumn("orders", "handover_otp_attempts", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("orders", "handover_otp_locked_until", "TEXT");

/* Give any already-accepted orders (created before OTP handover existed) a code. */
{
  const legacyActive = db
    .prepare("SELECT id, accepted_at FROM orders WHERE vendor_id IS NOT NULL AND handover_otp = '' AND status IN ('accepted', 'en_route', 'arrived')")
    .all();
  const stampOtp = db.prepare("UPDATE orders SET handover_otp = ?, handover_otp_created_at = ? WHERE id = ?");
  for (const order of legacyActive) {
    stampOtp.run(String(crypto.randomInt(100000, 1000000)), order.accepted_at || new Date().toISOString(), order.id);
  }
}

export const nowIso = () => new Date().toISOString();

export const DEMO_VENDOR_RATING = { average: 4.8, count: 42 };

export function seedDemoAccounts() {
  if (!config.seedDemo) return;
  const count = db.prepare("SELECT COUNT(*) AS total FROM users").get().total;
  if (count > 0) {
    /* Backfill the baseline rating for the seeded demo vendor on older databases. */
    db.prepare(
      "UPDATE users SET rating_avg = ?, rating_count = ? WHERE role = 'vendor' AND email = ? AND rating_count = 0 AND rating_avg = 0"
    ).run(DEMO_VENDOR_RATING.average, DEMO_VENDOR_RATING.count, DEMO_ACCOUNTS.vendor.email);
    return;
  }

  const now = nowIso();
  const insert = db.prepare(
    "INSERT INTO users (role, email, password_hash, name, business_name, service_area, availability, phone, address, rating_avg, rating_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );

  insert.run(
    "customer",
    DEMO_ACCOUNTS.customer.email,
    hashPasswordSync(DEMO_ACCOUNTS.customer.password),
    "Anurudh Singh",
    "",
    "",
    "",
    "+91 98765 43210",
    "221B Baker Street, Connaught Place, New Delhi 110001",
    0,
    0,
    now,
    now
  );

  insert.run(
    "vendor",
    DEMO_ACCOUNTS.vendor.email,
    hashPasswordSync(DEMO_ACCOUNTS.vendor.password),
    "Swayam Rathore",
    "Scrap Uncle Verified Pickups",
    "New Delhi — Central & South",
    "9 AM – 7 PM, Mon–Sat",
    "+91 98765 43210",
    "Connaught Place, New Delhi",
    DEMO_VENDOR_RATING.average,
    DEMO_VENDOR_RATING.count,
    now,
    now
  );
}
