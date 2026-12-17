import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  config,
  ROOT_DIR,
  DEMO_ACCOUNTS,
  SERVICE_CHARGE,
  PICKUP_SLOTS,
  razorpayEnabled,
} from "./config.js";
import { db, nowIso, seedDemoAccounts } from "./db.js";
import {
  RateLimiter,
  SESSION_COOKIE,
  applySecurityHeaders,
  buildSessionCookie,
  cleanText,
  clearSessionCookie,
  clientIp,
  hashPassword,
  hashPasswordSync,
  hashToken,
  isValidEmail,
  LIMITS,
  newSessionToken,
  normalizeEmail,
  parseCookies,
  passwordProblem,
  randomOrderId,
  readBody,
  readJson,
  sameOrigin,
  verifyPassword,
} from "./security.js";
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  publicRazorpayConfig,
  verifyPaymentSignature,
  verifyWebhookSignature,
} from "./razorpay.js";
import { buildChatReply, CHAT_MAX_MESSAGE } from "./chat.js";

seedDemoAccounts();

/* Verified against when an email is unknown, so response timing does not
   reveal whether an account exists. */
const DUMMY_PASSWORD_HASH = hashPasswordSync("scrap-uncle-timing-equalizer");

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/* ------------------------------------------------------------------ */
/* Rate limiters                                                       */
/* ------------------------------------------------------------------ */

const limiters = {
  api: new RateLimiter({ windowMs: 60_000, max: 300, name: "api" }),
  signup: new RateLimiter({ windowMs: 10 * 60_000, max: 8, name: "signup" }),
  loginIp: new RateLimiter({ windowMs: 5 * 60_000, max: 25, name: "login-ip" }),
  loginEmail: new RateLimiter({ windowMs: 15 * 60_000, max: 8, name: "login-email" }),
  orderCreate: new RateLimiter({ windowMs: 60_000, max: 10, name: "order-create" }),
  orderAction: new RateLimiter({ windowMs: 60_000, max: 60, name: "order-action" }),
  location: new RateLimiter({ windowMs: 60_000, max: 120, name: "location" }),
  payment: new RateLimiter({ windowMs: 60_000, max: 20, name: "payment" }),
  otp: new RateLimiter({ windowMs: 60_000, max: 15, name: "otp" }),
  review: new RateLimiter({ windowMs: 60_000, max: 10, name: "review" }),
  contact: new RateLimiter({ windowMs: 10 * 60_000, max: 5, name: "contact" }),
  chat: new RateLimiter({ windowMs: 60_000, max: 30, name: "chat" }),
};

const HANDOVER_OTP_MAX_ATTEMPTS = 5;
const HANDOVER_OTP_LOCK_MS = 5 * 60 * 1000;

function generateHandoverOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function otpMatches(expected, provided) {
  const a = Buffer.from(String(expected || ""), "utf8");
  const b = Buffer.from(String(provided || ""), "utf8");
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hitLimiter(limiter, key, message) {
  const state = limiter.hit(key);
  if (!state.allowed) {
    throw new HttpError(429, message || "Too many requests. Please wait a moment and try again.", {
      retryAfter: state.retryAfterSeconds,
    });
  }
}

/* ------------------------------------------------------------------ */
/* SSE hub                                                             */
/* ------------------------------------------------------------------ */

const sseClients = new Set();

function sseSend(client, payload) {
  try {
    client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch {
    sseClients.delete(client);
  }
}

function sendEventToUser(userId, payload) {
  for (const client of sseClients) {
    if (client.userId === Number(userId)) sseSend(client, payload);
  }
}

function sendEventToVendors(payload, excludeUserId = null) {
  for (const client of sseClients) {
    if (client.role === "vendor" && client.userId !== Number(excludeUserId)) sseSend(client, payload);
  }
}

const heartbeat = setInterval(() => {
  for (const client of sseClients) {
    try {
      client.res.write(": heartbeat\n\n");
    } catch {
      sseClients.delete(client);
    }
  }
}, 25_000);
if (typeof heartbeat.unref === "function") heartbeat.unref();

/* ------------------------------------------------------------------ */
/* Row serializers                                                     */
/* ------------------------------------------------------------------ */

const ORDER_SELECT = `
  SELECT o.*,
         c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
         v.name AS vendor_name, v.business_name AS vendor_business_name, v.phone AS vendor_phone,
         v.rating_avg AS vendor_rating_avg, v.rating_count AS vendor_rating_count,
         rv.rating AS review_rating, rv.comment AS review_comment, rv.created_at AS review_created_at
  FROM orders o
  JOIN users c ON c.id = o.customer_id
  LEFT JOIN users v ON v.id = o.vendor_id
  LEFT JOIN vendor_reviews rv ON rv.order_id = o.id
`;

function parseItems(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function maskAddress(address) {
  const text = String(address || "").trim();
  if (!text) return "Address shared after accepting";
  const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) return parts.slice(-2).join(", ");
  return text.length > 30 ? `${text.slice(0, 30)}…` : text;
}

function serialiseOrder(row, viewer) {
  if (!row) return null;
  const viewerId = Number(viewer?.id || 0);
  const role = viewer?.role || "";
  const isOwner = role === "customer" && viewerId === Number(row.customer_id);
  const isAssigned = role === "vendor" && viewerId === Number(row.vendor_id);
  const canSeeVendor =
    isAssigned || (isOwner && Boolean(row.vendor_id) && ["accepted", "en_route", "arrived", "completed"].includes(row.status));

  const locationVisible = ["accepted", "en_route", "arrived"].includes(row.status);
  const handoverVerified = Boolean(row.handover_otp_verified_at);
  const canSeeOtp =
    isOwner &&
    Boolean(row.vendor_id) &&
    Boolean(row.handover_otp) &&
    !handoverVerified &&
    ["accepted", "en_route", "arrived"].includes(row.status);
  const review =
    (isOwner || isAssigned) && row.review_rating
      ? { rating: Number(row.review_rating), comment: row.review_comment || "", createdAt: row.review_created_at }
      : null;

  const base = {
    id: row.id,
    status: row.status,
    pickupDate: row.pickup_date,
    pickupSlot: row.pickup_slot,
    amount: Number(row.amount),
    finalAmount: row.final_amount === null || row.final_amount === undefined ? null : Number(row.final_amount),
    items: parseItems(row.items),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    acceptedAt: row.accepted_at || null,
    enRouteAt: row.en_route_at || null,
    arrivedAt: row.arrived_at || null,
    completedAt: row.completed_at || null,
    cancelledAt: row.cancelled_at || null,
    paymentStatus: row.payment_status,
    paymentMethod: row.payment_method || "",
    paymentId: row.payment_id || "",
    vendorId: row.vendor_id || null,
    customerId: row.customer_id,
    handoverVerified,
    handoverVerifiedAt: row.handover_otp_verified_at || null,
    review,
  };

  if (isOwner) {
    return {
      ...base,
      customerName: row.customer_name,
      customerEmail: row.customer_email,
      address: row.address,
      note: row.note || "",
      pickupLat: row.pickup_lat,
      pickupLng: row.pickup_lng,
      vendorName: canSeeVendor ? row.vendor_name : null,
      vendorBusinessName: canSeeVendor ? row.vendor_business_name || "" : null,
      vendorPhone: canSeeVendor ? row.vendor_phone || "" : null,
      vendorRating: canSeeVendor ? Number(row.vendor_rating_avg || 0) : null,
      vendorRatingCount: canSeeVendor ? Number(row.vendor_rating_count || 0) : null,
      handoverOtp: canSeeOtp ? row.handover_otp : null,
      vendorLat: canSeeVendor && locationVisible ? row.vendor_lat : null,
      vendorLng: canSeeVendor && locationVisible ? row.vendor_lng : null,
      locationUpdatedAt: canSeeVendor && locationVisible ? row.location_updated_at : null,
    };
  }

  if (isAssigned) {
    return {
      ...base,
      customerName: row.customer_name,
      customerEmail: row.customer_email,
      customerPhone: row.customer_phone || "",
      address: row.address,
      note: row.note || "",
      pickupLat: row.pickup_lat,
      pickupLng: row.pickup_lng,
      vendorName: row.vendor_name,
      vendorBusinessName: row.vendor_business_name || "",
      vendorPhone: row.vendor_phone || "",
      vendorLat: row.vendor_lat,
      vendorLng: row.vendor_lng,
      locationUpdatedAt: row.location_updated_at || null,
    };
  }

  // Unassigned vendor preview: no contact details or exact address.
  const firstName = String(row.customer_name || "Customer").split(/\s+/)[0];
  return {
    ...base,
    customerName: firstName,
    addressPreview: maskAddress(row.address),
    pickupLat: null,
    pickupLng: null,
  };
}

function serialiseUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    role: row.role,
    email: row.email,
    name: row.name,
    phone: row.phone || "",
    businessName: row.business_name || "",
    serviceArea: row.service_area || "",
    availability: row.availability || "",
    address: row.address || "",
    rating: Number(row.rating_avg || 0),
    ratingCount: Number(row.rating_count || 0),
    createdAt: row.created_at,
  };
}

function serialiseNotification(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    orderId: row.order_id || null,
    readAt: row.read_at || null,
    createdAt: row.created_at,
  };
}

/* ------------------------------------------------------------------ */
/* Data helpers                                                        */
/* ------------------------------------------------------------------ */

function getUserById(id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(Number(id));
}

function getOrderRow(id) {
  return db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(String(id));
}

function getUnreadCount(userId) {
  return db.prepare("SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND read_at IS NULL").get(Number(userId)).total;
}

function addNotification(userId, { type, title, body, orderId = null }) {
  const now = nowIso();
  const info = db
    .prepare("INSERT INTO notifications (user_id, type, title, body, order_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(Number(userId), String(type).slice(0, 40), String(title).slice(0, 120), String(body).slice(0, 400), orderId, now);
  const row = db.prepare("SELECT * FROM notifications WHERE id = ?").get(Number(info.lastInsertRowid));
  sendEventToUser(userId, { type: "notification", notification: serialiseNotification(row) });
  return row;
}

function pushOrderUpdate(orderId) {
  const row = getOrderRow(orderId);
  if (!row) return;
  const customer = getUserById(row.customer_id);
  if (customer) {
    sendEventToUser(customer.id, { type: "order:update", order: serialiseOrder(row, customer) });
  }
  if (row.vendor_id) {
    const vendor = getUserById(row.vendor_id);
    if (vendor) {
      sendEventToUser(vendor.id, { type: "order:update", order: serialiseOrder(row, vendor) });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Auth helpers                                                        */
/* ------------------------------------------------------------------ */

function createSession(user, req, res) {
  const token = newSessionToken();
  const createdAt = nowIso();
  const expires = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
  db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)").run(
    hashToken(token),
    user.id,
    createdAt,
    expires.toISOString(),
    String(req.headers["user-agent"] || "").slice(0, 200)
  );
  res.setHeader(
    "Set-Cookie",
    buildSessionCookie(token, {
      secure: config.cookieSecure,
      maxAgeSeconds: config.sessionDays * 24 * 60 * 60,
    })
  );
}

function getSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const session = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.*
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(hashToken(token));
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(session.token_hash);
    return null;
  }
  return session;
}

function requireUser(req) {
  if (!req.user) throw new HttpError(401, "Please sign in to continue.");
  return req.user;
}

function requireRole(req, role) {
  const user = requireUser(req);
  if (user.role !== role) throw new HttpError(403, "You do not have access to this action.");
  return user;
}

/* ------------------------------------------------------------------ */
/* Validation helpers                                                  */
/* ------------------------------------------------------------------ */

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function localDateStamp(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function validDateString(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function fuzzyPickupCoords(address) {
  let hash = 0;
  for (let i = 0; i < address.length; i++) hash = (hash * 31 + address.charCodeAt(i)) >>> 0;
  const lat = 28.56 + (hash % 1400) / 10000;
  const lng = 77.08 + ((hash >> 7) % 2200) / 10000;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function validateItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length < 1) throw new HttpError(400, "Add at least one scrap item before booking.");
  if (rawItems.length > 20) throw new HttpError(400, "You can add up to 20 items per pickup.");
  const items = [];
  let subtotal = 0;
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") throw new HttpError(400, "One of the scrap items is invalid.");
    const nameResult = cleanText(raw.name, LIMITS.itemName, { min: 1, label: "Item name" });
    if (nameResult.error) throw new HttpError(400, nameResult.error);
    const weight = Number(raw.weight);
    const rate = Number(raw.rate);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 100000) throw new HttpError(400, `Enter a valid weight for ${nameResult.value}.`);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1000000) throw new HttpError(400, `Enter a valid rate for ${nameResult.value}.`);
    const cost = round2(weight * rate);
    subtotal += cost;
    items.push({ name: nameResult.value, weight, rate, cost });
  }
  const amount = round2(subtotal + SERVICE_CHARGE);
  if (!(amount > 0) || amount > 10000000) throw new HttpError(400, "Order amount is out of range.");
  return { items, amount };
}

/* ------------------------------------------------------------------ */
/* Response helpers                                                    */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, error) {
  const status = error.status || 500;
  const payload = { error: status === 500 ? "Something went wrong on our side. Please try again." : error.message };
  if (error.extra) Object.assign(payload, error.extra);
  if (status === 429 && payload.retryAfter) res.setHeader("Retry-After", String(payload.retryAfter));
  if (status >= 500) console.error("[error]", error);
  sendJson(res, status, payload);
}

/* ------------------------------------------------------------------ */
/* Route handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleSignup(req, res, ip) {
  hitLimiter(limiters.signup, ip, "Too many sign-up attempts. Please try again later.");
  const body = await readJson(req);
  const role = body.role === "vendor" ? "vendor" : body.role === "customer" ? "customer" : "";
  if (!role) throw new HttpError(400, "Choose whether you are a customer or a vendor.");
  const email = normalizeEmail(body.email);
  if (!isValidEmail(email)) throw new HttpError(400, "Enter a valid email address.");
  const problem = passwordProblem(body.password);
  if (problem) throw new HttpError(400, problem);

  let name = "";
  if (body.name !== undefined && String(body.name).trim() !== "") {
    const result = cleanText(body.name, LIMITS.name, { min: 2, label: "Name" });
    if (result.error) throw new HttpError(400, result.error);
    name = result.value;
  } else {
    const local = email.split("@")[0].replace(/[._-]+/g, " ").trim();
    name = local.replace(/\b\w/g, (letter) => letter.toUpperCase()).slice(0, LIMITS.name) || (role === "vendor" ? "Vendor" : "Customer");
  }

  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) throw new HttpError(409, "An account with this email already exists. Try signing in instead.");

  const passwordHash = await hashPassword(body.password);
  const now = nowIso();
  let info;
  try {
    info = db
      .prepare("INSERT INTO users (role, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(role, email, passwordHash, name, now, now);
  } catch (error) {
    if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "An account with this email already exists.");
    throw error;
  }
  const user = getUserById(Number(info.lastInsertRowid));
  createSession(user, req, res);
  sendJson(res, 201, { user: serialiseUser(user) });
}

async function handleLogin(req, res, ip) {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  const requestedRole = body.role === "vendor" ? "vendor" : body.role === "customer" ? "customer" : "";
  if (!isValidEmail(email) || !password) throw new HttpError(400, "Enter your email and password.");

  hitLimiter(limiters.loginIp, ip, "Too many sign-in attempts. Please wait a few minutes and try again.");
  const emailKey = `${email}`;
  hitLimiter(limiters.loginEmail, emailKey, "Too many failed sign-in attempts for this account. Try again in a few minutes.");

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  const valid = await verifyPassword(password, user ? user.password_hash : DUMMY_PASSWORD_HASH);
  if (!user || !valid || (requestedRole && user.role !== requestedRole)) {
    throw new HttpError(401, "Invalid email or password for this sign-in.");
  }
  limiters.loginEmail.reset(emailKey);
  // Rotate any existing session cookie.
  const existing = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (existing) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(existing));
  createSession(user, req, res);
  sendJson(res, 200, { user: serialiseUser(user) });
}

async function handleLogout(req, res) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  res.setHeader("Set-Cookie", clearSessionCookie({ secure: config.cookieSecure }));
  sendJson(res, 200, { ok: true });
}

async function handleUpdateProfile(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const updates = {};
  const fields = [
    ["name", "name", LIMITS.name, 2],
    ["phone", "phone", LIMITS.phone, 0],
    ["address", "address", LIMITS.address, 0],
  ];
  if (user.role === "vendor") {
    fields.push(
      ["businessName", "business_name", LIMITS.businessName, 0],
      ["serviceArea", "service_area", LIMITS.serviceArea, 0],
      ["availability", "availability", LIMITS.availability, 0]
    );
  }
  for (const [key, column, max, min] of fields) {
    if (body[key] === undefined) continue;
    const result = cleanText(body[key], max, { min, label: key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()) });
    if (result.error) throw new HttpError(400, result.error);
    updates[column] = result.value;
  }
  const columns = Object.keys(updates);
  if (!columns.length) throw new HttpError(400, "Nothing to update.");
  const now = nowIso();
  const setSql = columns.map((column) => `${column} = ?`).join(", ");
  db.prepare(`UPDATE users SET ${setSql}, updated_at = ? WHERE id = ?`).run(...columns.map((c) => updates[c]), now, user.id);
  sendJson(res, 200, { user: serialiseUser(getUserById(user.id)) });
}

async function handleCreateOrder(req, res, ip) {
  const user = requireRole(req, "customer");
  hitLimiter(limiters.orderCreate, `user:${user.id}`, "You are booking pickups too quickly. Please wait a moment.");
  const body = await readJson(req);

  const pickupDate = String(body.pickupDate || "");
  if (!validDateString(pickupDate)) throw new HttpError(400, "Choose a valid pickup date.");
  if (pickupDate < localDateStamp()) throw new HttpError(400, "Pickup date cannot be in the past.");
  const pickupSlot = String(body.pickupSlot || "");
  if (!PICKUP_SLOTS.includes(pickupSlot)) throw new HttpError(400, "Choose one of the available pickup time slots.");

  const addressResult = cleanText(body.address, LIMITS.address, { min: 8, label: "Pickup address" });
  if (addressResult.error) throw new HttpError(400, addressResult.error);
  const noteResult = cleanText(body.note, LIMITS.note, { label: "Pickup note" });
  if (noteResult.error) throw new HttpError(400, noteResult.error);

  const { items, amount } = validateItems(body.items);

  let pickupLat = Number(body.pickupLat);
  let pickupLng = Number(body.pickupLng);
  if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng) || Math.abs(pickupLat) > 90 || Math.abs(pickupLng) > 180) {
    const fallback = fuzzyPickupCoords(addressResult.value);
    pickupLat = fallback.lat;
    pickupLng = fallback.lng;
  }

  let orderId = randomOrderId();
  for (let attempt = 0; attempt < 5 && db.prepare("SELECT 1 FROM orders WHERE id = ?").get(orderId); attempt++) {
    orderId = randomOrderId();
  }

  const now = nowIso();
  db.prepare(
    `INSERT INTO orders (id, customer_id, status, pickup_date, pickup_slot, address, note, amount, items, pickup_lat, pickup_lng, created_at, updated_at)
     VALUES (?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(orderId, user.id, pickupDate, pickupSlot, addressResult.value, noteResult.value || "", amount, JSON.stringify(items), pickupLat, pickupLng, now, now);

  const row = getOrderRow(orderId);
  const preview = serialiseOrder(row, { id: 0, role: "vendor" });

  // Notify every vendor (persisted for offline vendors + SSE for live dashboards).
  const vendors = db.prepare("SELECT id FROM users WHERE role = 'vendor'").all();
  for (const vendor of vendors) {
    addNotification(vendor.id, {
      type: "order_new",
      title: "New pickup request",
      body: `${row.customer_name} requested a pickup on ${pickupDate} (${pickupSlot}).`,
      orderId,
    });
  }
  sendEventToVendors({ type: "order:new", order: preview });

  sendJson(res, 201, { order: serialiseOrder(row, user) });
}

function handleListCustomerOrders(req, res) {
  const user = requireRole(req, "customer");
  const rows = db.prepare(`${ORDER_SELECT} WHERE o.customer_id = ? ORDER BY o.created_at DESC`).all(user.id);
  sendJson(res, 200, { orders: rows.map((row) => serialiseOrder(row, user)) });
}

function handleGetOrder(req, res, orderId) {
  const user = requireUser(req);
  const row = getOrderRow(orderId);
  if (!row) throw new HttpError(404, "Order not found.");
  const isOwner = user.role === "customer" && row.customer_id === user.id;
  const isAssigned = user.role === "vendor" && row.vendor_id === user.id;
  const isOpenForVendor = user.role === "vendor" && row.status === "new";
  if (!isOwner && !isAssigned && !isOpenForVendor) throw new HttpError(404, "Order not found.");
  sendJson(res, 200, { order: serialiseOrder(row, user) });
}

async function handleCancelOrder(req, res, orderId) {
  const user = requireRole(req, "customer");
  const row = getOrderRow(orderId);
  if (!row || row.customer_id !== user.id) throw new HttpError(404, "Order not found.");
  if (row.status !== "new") throw new HttpError(409, "This pickup is already in progress. Contact support to cancel it.");
  const now = nowIso();
  const result = db
    .prepare("UPDATE orders SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ? AND customer_id = ? AND status = 'new'")
    .run(now, now, orderId, user.id);
  if (!result.changes) throw new HttpError(409, "This pickup is already in progress.");
  const updated = getOrderRow(orderId);
  sendEventToVendors({ type: "order:removed", orderId });
  pushOrderUpdate(orderId);
  sendJson(res, 200, { order: serialiseOrder(updated, user) });
}

function handleVendorOrders(req, res) {
  const user = requireRole(req, "vendor");
  const newRows = db
    .prepare(
      `${ORDER_SELECT}
       WHERE o.status = 'new'
         AND NOT EXISTS (SELECT 1 FROM order_rejections r WHERE r.order_id = o.id AND r.vendor_id = ?)
       ORDER BY o.created_at DESC`
    )
    .all(user.id);
  const activeRows = db
    .prepare(`${ORDER_SELECT} WHERE o.vendor_id = ? AND o.status IN ('accepted', 'en_route', 'arrived') ORDER BY o.created_at DESC`)
    .all(user.id);
  const historyRows = db
    .prepare(
      `${ORDER_SELECT} WHERE o.vendor_id = ? AND o.status IN ('completed', 'cancelled')
       ORDER BY COALESCE(o.completed_at, o.cancelled_at, o.updated_at) DESC`
    )
    .all(user.id);
  const rejectedRows = db
    .prepare(
      `${ORDER_SELECT}
       JOIN order_rejections rr ON rr.order_id = o.id AND rr.vendor_id = ?
       WHERE (o.vendor_id IS NULL OR o.vendor_id != rr.vendor_id)
       ORDER BY rr.created_at DESC`
    )
    .all(user.id);

  const history = [
    ...historyRows.map((row) => serialiseOrder(row, user)),
    ...rejectedRows.map((row) => ({ ...serialiseOrder(row, user), status: "rejected" })),
  ].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));

  sendJson(res, 200, {
    newOrders: newRows.map((row) => serialiseOrder(row, user)),
    activeOrders: activeRows.map((row) => serialiseOrder(row, user)),
    historyOrders: history,
  });
}

function handleAcceptOrder(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.orderAction, `user:${user.id}`, "Too many order actions. Please slow down.");
  const row = getOrderRow(orderId);
  if (!row) throw new HttpError(404, "Order not found.");
  const declined = db.prepare("SELECT 1 FROM order_rejections WHERE order_id = ? AND vendor_id = ?").get(orderId, user.id);
  if (declined) throw new HttpError(409, "You declined this request earlier, so it can no longer be accepted from this account.");
  const now = nowIso();
  const handoverOtp = generateHandoverOtp();
  const result = db
    .prepare(
      `UPDATE orders
       SET vendor_id = ?, status = 'accepted', accepted_at = ?, handover_otp = ?, handover_otp_created_at = ?,
           handover_otp_verified_at = NULL, handover_otp_attempts = 0, handover_otp_locked_until = NULL, updated_at = ?
       WHERE id = ? AND status = 'new'`
    )
    .run(user.id, now, handoverOtp, now, now, orderId);
  if (!result.changes) throw new HttpError(409, "This pickup has already been accepted or cancelled.");

  const updated = getOrderRow(orderId);
  addNotification(row.customer_id, {
    type: "order_accepted",
    title: "Vendor accepted your pickup",
    body: `${user.name || "Your vendor"} accepted pickup ${orderId}${user.business_name ? ` from ${user.business_name}` : ""}. Open tracking for their contact details, rating and your handover OTP.`,
    orderId,
  });
  sendEventToVendors({ type: "order:removed", orderId }, user.id);
  pushOrderUpdate(orderId);
  sendJson(res, 200, { order: serialiseOrder(updated, user) });
}

async function handleRejectOrder(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.orderAction, `user:${user.id}`, "Too many order actions. Please slow down.");
  const row = getOrderRow(orderId);
  if (!row) throw new HttpError(404, "Order not found.");
  if (row.status !== "new") throw new HttpError(409, "Only new requests can be declined.");
  let reason = "";
  if (typeof req.body?.reason === "string") {
    const result = cleanText(req.body.reason, 200, { label: "Reason" });
    if (result.error) throw new HttpError(400, result.error);
    reason = result.value || "";
  }
  db.prepare("INSERT OR IGNORE INTO order_rejections (order_id, vendor_id, reason, created_at) VALUES (?, ?, ?, ?)").run(orderId, user.id, reason, nowIso());
  sendJson(res, 200, { ok: true });
}

async function handleOrderStatus(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.orderAction, `user:${user.id}`, "Too many order actions. Please slow down.");
  const body = await readJson(req);
  const target = body.status === "en_route" ? "en_route" : body.status === "arrived" ? "arrived" : "";
  if (!target) throw new HttpError(400, "Unsupported order status.");
  const row = getOrderRow(orderId);
  if (!row || row.vendor_id !== user.id) throw new HttpError(404, "Order not found.");
  if (row.status === target) {
    sendJson(res, 200, { order: serialiseOrder(row, user) });
    return;
  }
  if (target === "en_route" && row.status !== "accepted") throw new HttpError(409, "Start navigation only after accepting the order.");
  if (target === "arrived" && !["accepted", "en_route"].includes(row.status)) throw new HttpError(409, "This pickup cannot be marked as arrived right now.");

  const now = nowIso();
  const column = target === "en_route" ? "en_route_at" : "arrived_at";
  const result = db
    .prepare(`UPDATE orders SET status = ?, ${column} = ?, updated_at = ? WHERE id = ? AND vendor_id = ? AND status = ?`)
    .run(target, now, now, orderId, user.id, row.status);
  if (!result.changes) throw new HttpError(409, "The order changed in the meantime. Refresh and try again.");

  const vendorName = user.business_name || user.name || "Your pickup partner";
  if (target === "en_route") {
    addNotification(row.customer_id, {
      type: "order_en_route",
      title: "Your vendor is on the way",
      body: `${vendorName} started navigation for pickup ${orderId}. Follow their live location on the tracking page.`,
      orderId,
    });
  } else {
    addNotification(row.customer_id, {
      type: "order_arrived",
      title: "Vendor has arrived",
      body: `${vendorName} is at your pickup address for order ${orderId}. Keep your scrap ready — share your handover OTP when you're set, and payment is settled at the door.`,
      orderId,
    });
  }
  pushOrderUpdate(orderId);
  sendJson(res, 200, { order: serialiseOrder(getOrderRow(orderId), user) });
}

async function handleVerifyHandoverOtp(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.otp, `user:${user.id}`, "Too many OTP attempts. Please wait a moment and try again.");
  const row = getOrderRow(orderId);
  if (!row || row.vendor_id !== user.id) throw new HttpError(404, "Order not found.");
  if (row.handover_otp_verified_at) {
    sendJson(res, 200, { order: serialiseOrder(row, user) });
    return;
  }
  if (row.status !== "arrived") throw new HttpError(409, "Mark the pickup as arrived before verifying the handover OTP.");
  if (!row.handover_otp) throw new HttpError(409, "This pickup has no handover OTP. Please contact support.");

  const nowMs = Date.now();
  const lockedUntilMs = row.handover_otp_locked_until ? new Date(row.handover_otp_locked_until).getTime() : 0;
  if (lockedUntilMs > nowMs) {
    const retryAfter = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
    throw new HttpError(429, "Too many incorrect OTP attempts. Please try again in a few minutes.", { retryAfter });
  }

  const body = await readJson(req);
  const otp = String(body.otp ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(otp)) throw new HttpError(400, "Enter the 6-digit handover OTP shown in the customer's app.");

  if (!otpMatches(row.handover_otp, otp)) {
    const attempts = Number(row.handover_otp_attempts || 0) + 1;
    if (attempts >= HANDOVER_OTP_MAX_ATTEMPTS) {
      const lockedUntil = new Date(nowMs + HANDOVER_OTP_LOCK_MS).toISOString();
      db.prepare("UPDATE orders SET handover_otp_attempts = 0, handover_otp_locked_until = ? WHERE id = ?").run(lockedUntil, orderId);
      throw new HttpError(429, "Too many incorrect OTP attempts. Please try again in 5 minutes.", {
        retryAfter: Math.ceil(HANDOVER_OTP_LOCK_MS / 1000),
      });
    }
    db.prepare("UPDATE orders SET handover_otp_attempts = ? WHERE id = ?").run(attempts, orderId);
    const remaining = HANDOVER_OTP_MAX_ATTEMPTS - attempts;
    throw new HttpError(400, `Incorrect OTP. ${remaining} attempt${remaining === 1 ? "" : "s"} left before a temporary lock.`, {
      attemptsRemaining: remaining,
    });
  }

  const verifiedAt = nowIso();
  const result = db
    .prepare(
      `UPDATE orders
       SET handover_otp_verified_at = ?, handover_otp_attempts = 0, handover_otp_locked_until = NULL, updated_at = ?
       WHERE id = ? AND vendor_id = ? AND status = 'arrived' AND handover_otp_verified_at IS NULL`
    )
    .run(verifiedAt, verifiedAt, orderId, user.id);
  if (!result.changes) {
    const latest = getOrderRow(orderId);
    if (latest?.handover_otp_verified_at) {
      sendJson(res, 200, { order: serialiseOrder(latest, user) });
      return;
    }
    throw new HttpError(409, "The order changed in the meantime. Refresh and try again.");
  }

  const vendorName = user.business_name || user.name || "Your vendor";
  addNotification(row.customer_id, {
    type: "order_otp_verified",
    title: "Handover OTP verified",
    body: `${vendorName} verified the handover OTP for order ${orderId}. The payment desk is unlocked so they can settle your payout.`,
    orderId,
  });
  pushOrderUpdate(orderId);
  sendJson(res, 200, { order: serialiseOrder(getOrderRow(orderId), user) });
}

async function handleReviewOrder(req, res, orderId) {
  const user = requireRole(req, "customer");
  hitLimiter(limiters.review, `user:${user.id}`, "Too many review attempts. Please wait a moment and try again.");
  const row = getOrderRow(orderId);
  if (!row || row.customer_id !== user.id) throw new HttpError(404, "Order not found.");
  if (row.status !== "completed") throw new HttpError(409, "You can review a vendor once the pickup is complete.");
  if (!row.vendor_id) throw new HttpError(409, "This pickup had no assigned vendor to review.");
  if (row.review_rating) throw new HttpError(409, "You've already reviewed this pickup.");

  const body = await readJson(req);
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "Choose a star rating from 1 to 5.");
  let comment = "";
  if (body.comment !== undefined && body.comment !== null && String(body.comment).trim() !== "") {
    const commentResult = cleanText(body.comment, LIMITS.reviewComment, { label: "Review comment" });
    if (commentResult.error) throw new HttpError(400, commentResult.error);
    comment = commentResult.value;
  }

  const now = nowIso();
  try {
    db.prepare("INSERT INTO vendor_reviews (order_id, vendor_id, customer_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      orderId,
      row.vendor_id,
      user.id,
      rating,
      comment,
      now
    );
  } catch (error) {
    if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "You've already reviewed this pickup.");
    throw error;
  }

  const vendor = getUserById(row.vendor_id);
  if (vendor) {
    const prevCount = Number(vendor.rating_count) || 0;
    const prevAvg = Number(vendor.rating_avg) || 0;
    const nextCount = prevCount + 1;
    const nextAvg = round2((prevAvg * prevCount + rating) / nextCount);
    db.prepare("UPDATE users SET rating_avg = ?, rating_count = ?, updated_at = ? WHERE id = ?").run(nextAvg, nextCount, now, vendor.id);
    addNotification(vendor.id, {
      type: "review_received",
      title: "New customer review",
      body: `${row.customer_name} rated your pickup ${rating}★${comment ? ` — "${comment.slice(0, 120)}"` : ""}.`,
      orderId,
    });
  }
  pushOrderUpdate(orderId);
  sendJson(res, 201, { order: serialiseOrder(getOrderRow(orderId), user) });
}

async function handleVendorLocation(req, res) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.location, `user:${user.id}`, "Location updates are too frequent.");
  const body = await readJson(req);
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new HttpError(400, "Invalid coordinates.");
  }
  const now = nowIso();
  db.prepare(
    `INSERT INTO vendor_locations (vendor_id, lat, lng, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(vendor_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, updated_at = excluded.updated_at`
  ).run(user.id, lat, lng, now);
  db.prepare(
    "UPDATE orders SET vendor_lat = ?, vendor_lng = ?, location_updated_at = ?, updated_at = ? WHERE vendor_id = ? AND status IN ('accepted', 'en_route', 'arrived')"
  ).run(lat, lng, now, now, user.id);

  const active = db.prepare("SELECT id, customer_id FROM orders WHERE vendor_id = ? AND status IN ('accepted', 'en_route', 'arrived')").all(user.id);
  for (const order of active) {
    sendEventToUser(order.customer_id, { type: "order:location", orderId: order.id, lat, lng, updatedAt: now });
  }
  sendJson(res, 200, { ok: true, updatedAt: now });
}

async function handleCreatePaymentOrder(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.payment, `user:${user.id}`, "Too many payment attempts. Please wait a moment.");
  const row = getOrderRow(orderId);
  if (!row || row.vendor_id !== user.id) throw new HttpError(404, "Order not found.");
  if (["paid", "paid-demo", "paid-cash"].includes(row.payment_status)) throw new HttpError(409, "This pickup has already been paid.");
  if (row.status !== "arrived") throw new HttpError(409, "Mark the pickup as arrived before collecting payment.");
  if (!row.handover_otp_verified_at) throw new HttpError(409, "Verify the customer's handover OTP before collecting payment.");

  const amount = round2(row.final_amount ?? row.amount);
  if (!razorpayEnabled) {
    sendJson(res, 200, { mode: "demo", amount, currency: "INR", order: serialiseOrder(row, user) });
    return;
  }

  let rzOrder;
  try {
    rzOrder = await createRazorpayOrder({
      amountRupees: amount,
      receipt: `${orderId}-${Date.now().toString(36)}`,
      notes: { orderId, vendorId: String(user.id), customerId: String(row.customer_id) },
    });
  } catch (error) {
    console.error("[razorpay] order creation failed:", error.message);
    throw new HttpError(502, "Razorpay could not start the payment. Please try again in a moment.");
  }
  const now = nowIso();
  db.prepare("UPDATE orders SET razorpay_order_id = ?, payment_status = 'pending', payment_method = '', updated_at = ? WHERE id = ?").run(rzOrder.id, now, orderId);
  sendJson(res, 200, {
    mode: "razorpay",
    keyId: config.razorpayKeyId,
    razorpayOrderId: rzOrder.id,
    amount,
    currency: "INR",
    order: serialiseOrder(getOrderRow(orderId), user),
  });
}

function completeOrderPayment({ orderId, paymentStatus, paymentMethod, paymentId, razorpayPaymentId = "" }) {
  const row = getOrderRow(orderId);
  if (!row) return null;
  if (["paid", "paid-demo", "paid-cash"].includes(row.payment_status)) return row;
  /* Handover must be verified and the vendor must be on site before an order can close. */
  if (!row.handover_otp_verified_at || row.status !== "arrived") return row;
  const now = nowIso();
  const amount = round2(row.final_amount ?? row.amount);
  db.prepare(
    `UPDATE orders
     SET status = 'completed', payment_status = ?, payment_method = ?, payment_id = ?,
         razorpay_payment_id = ?, completed_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(paymentStatus, paymentMethod, paymentId, razorpayPaymentId, now, now, orderId);

  const updated = getOrderRow(orderId);
  const vendor = row.vendor_id ? getUserById(row.vendor_id) : null;
  const vendorName = vendor?.business_name || vendor?.name || "Your vendor";
  if (updated) {
    addNotification(row.customer_id, {
      type: "order_completed",
      title: "Pickup complete — payment settled",
      body: `${vendorName} paid ₹${amount.toFixed(2)} for order ${orderId}. The receipt is saved in your order history.`,
      orderId,
    });
    if (row.vendor_id) {
      addNotification(row.vendor_id, {
        type: "payment_recorded",
        title: "Payout recorded",
        body: `₹${amount.toFixed(2)} paid to ${row.customer_name} for order ${orderId}. The order is now complete.`,
        orderId,
      });
    }
  }
  pushOrderUpdate(orderId);
  return updated;
}

async function handleVerifyPayment(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.payment, `user:${user.id}`, "Too many payment attempts. Please wait a moment.");
  if (!razorpayEnabled) throw new HttpError(503, "Razorpay is not configured on this server.");
  const body = await readJson(req);
  const razorpayOrderId = String(body.razorpay_order_id || "");
  const razorpayPaymentId = String(body.razorpay_payment_id || "");
  const signature = String(body.razorpay_signature || "");
  if (!razorpayOrderId || !razorpayPaymentId || !signature) throw new HttpError(400, "Incomplete payment confirmation.");
  const row = getOrderRow(orderId);
  if (!row || row.vendor_id !== user.id) throw new HttpError(404, "Order not found.");
  if (!row.handover_otp_verified_at) throw new HttpError(409, "Verify the customer's handover OTP before collecting payment.");
  if (!row.razorpay_order_id || row.razorpay_order_id !== razorpayOrderId) {
    throw new HttpError(400, "This payment does not belong to this order.");
  }
  if (!verifyPaymentSignature({ razorpayOrderId, razorpayPaymentId, signature })) {
    throw new HttpError(400, "Payment signature verification failed.");
  }

  let method = "Razorpay";
  try {
    const payment = await fetchRazorpayPayment(razorpayPaymentId);
    if (!payment || payment.order_id !== razorpayOrderId) throw new HttpError(400, "Payment order mismatch.");
    const expectedPaise = Math.round(round2(row.final_amount ?? row.amount) * 100);
    if (Number(payment.amount) !== expectedPaise) throw new HttpError(400, "Payment amount mismatch.");
    if (payment.status !== "captured") {
      throw new HttpError(409, "Payment is not captured yet. If money was debited, the order will update automatically once Razorpay confirms it.");
    }
    if (payment.method) method = `Razorpay (${String(payment.method).toUpperCase()})`;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // Signature is already verified; Razorpay's API being briefly unreachable should not block a confirmed payment.
    console.warn("[razorpay] payment lookup skipped:", error.message);
  }

  completeOrderPayment({
    orderId,
    paymentStatus: "paid",
    paymentMethod: method,
    paymentId: razorpayPaymentId,
    razorpayPaymentId,
  });
  sendJson(res, 200, { order: serialiseOrder(getOrderRow(orderId), user) });
}

async function handleDemoPayment(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.payment, `user:${user.id}`, "Too many payment attempts. Please wait a moment.");
  if (razorpayEnabled) throw new HttpError(403, "Razorpay is configured. Use the secure Razorpay checkout instead.");
  const row = getOrderRow(orderId);
  if (!row || row.vendor_id !== user.id) throw new HttpError(404, "Order not found.");
  if (row.status !== "arrived") throw new HttpError(409, "Mark the pickup as arrived before collecting payment.");
  if (!row.handover_otp_verified_at) throw new HttpError(409, "Verify the customer's handover OTP before collecting payment.");
  if (["paid", "paid-demo", "paid-cash"].includes(row.payment_status)) throw new HttpError(409, "This pickup has already been paid.");
  const body = await readJson(req).catch(() => ({}));
  const requested = String(body.method || "UPI").slice(0, 24).replace(/[^A-Za-z0-9 ()-]/g, "");
  const method = `Razorpay demo (${requested || "UPI"})`;
  completeOrderPayment({
    orderId,
    paymentStatus: "paid-demo",
    paymentMethod: method,
    paymentId: `demo_${randomOrderId().slice(3)}`,
  });
  sendJson(res, 200, { order: serialiseOrder(getOrderRow(orderId), user) });
}

async function handleCashPayment(req, res, orderId) {
  const user = requireRole(req, "vendor");
  hitLimiter(limiters.payment, `user:${user.id}`, "Too many payment attempts. Please wait a moment.");
  const row = getOrderRow(orderId);
  if (!row || row.vendor_id !== user.id) throw new HttpError(404, "Order not found.");
  if (row.status !== "arrived") throw new HttpError(409, "Mark the pickup as arrived before recording payment.");
  if (!row.handover_otp_verified_at) throw new HttpError(409, "Verify the customer's handover OTP before collecting payment.");
  if (["paid", "paid-demo", "paid-cash"].includes(row.payment_status)) throw new HttpError(409, "This pickup has already been paid.");
  completeOrderPayment({
    orderId,
    paymentStatus: "paid-cash",
    paymentMethod: "Cash at pickup",
    paymentId: `cash_${randomOrderId().slice(3)}`,
  });
  sendJson(res, 200, { order: serialiseOrder(getOrderRow(orderId), user) });
}

async function handleRazorpayWebhook(req, res) {
  const raw = await readBody(req, 1024 * 1024);
  const signature = req.headers["x-razorpay-signature"];
  if (!config.razorpayWebhookSecret) throw new HttpError(503, "Webhook secret is not configured.");
  if (!verifyWebhookSignature(raw, signature)) throw new HttpError(400, "Invalid webhook signature.");
  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new HttpError(400, "Malformed webhook payload.");
  }
  const eventName = String(event?.event || "");
  const paymentEntity = event?.payload?.payment?.entity;
  const orderEntity = event?.payload?.order?.entity;
  const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id || "";
  const orderId =
    paymentEntity?.notes?.orderId ||
    orderEntity?.receipt?.split("-").slice(0, 2).join("-") ||
    (razorpayOrderId
      ? db.prepare("SELECT id FROM orders WHERE razorpay_order_id = ?").get(razorpayOrderId)?.id
      : null);

  if ((eventName === "payment.captured" || eventName === "order.paid") && orderId) {
    const row = getOrderRow(orderId);
    if (row && (!row.razorpay_order_id || !razorpayOrderId || row.razorpay_order_id === razorpayOrderId)) {
      if (eventName === "order.paid" || paymentEntity?.status === "captured") {
        const expectedPaise = Math.round(round2(row.final_amount ?? row.amount) * 100);
        if (paymentEntity?.amount && Number(paymentEntity.amount) === expectedPaise) {
          completeOrderPayment({
            orderId: row.id,
            paymentStatus: "paid",
            paymentMethod: `Razorpay${paymentEntity?.method ? ` (${String(paymentEntity.method).toUpperCase()})` : " webhook"}`,
            paymentId: paymentEntity?.id || row.payment_id || `webhook_${Date.now()}`,
            razorpayPaymentId: paymentEntity?.id || "",
          });
        }
      }
    }
  } else if (eventName === "payment.failed" && razorpayOrderId) {
    const row = db.prepare("SELECT id, vendor_id, payment_status FROM orders WHERE razorpay_order_id = ?").get(razorpayOrderId);
    if (row && row.payment_status === "pending") {
      db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), row.id);
      if (row.vendor_id) {
        addNotification(row.vendor_id, {
          type: "payment_failed",
          title: "Payment failed",
          body: `The Razorpay payment for order ${row.id} did not go through. You can retry from the payment desk.`,
          orderId: row.id,
        });
      }
    }
  }
  sendJson(res, 200, { received: true });
}

function handleListNotifications(req, res) {
  const user = requireUser(req);
  const rows = db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 40").all(user.id);
  sendJson(res, 200, {
    notifications: rows.map(serialiseNotification),
    unread: getUnreadCount(user.id),
  });
}

async function handleReadNotifications(req, res) {
  const user = requireUser(req);
  const body = await readJson(req);
  const now = nowIso();
  if (body.all === true) {
    db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(now, user.id);
  } else {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Notification id is required.");
    db.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL").run(now, id, user.id);
  }
  sendJson(res, 200, { unread: getUnreadCount(user.id) });
}

async function handleContact(req, res, ip) {
  hitLimiter(limiters.contact, ip, "Too many messages sent. Please try again a little later.");
  const body = await readJson(req);
  const nameResult = cleanText(body.name, LIMITS.name, { min: 2, label: "Name" });
  if (nameResult.error) throw new HttpError(400, nameResult.error);
  const email = normalizeEmail(body.email);
  if (!isValidEmail(email)) throw new HttpError(400, "Enter a valid email address.");
  const messageResult = cleanText(body.message, LIMITS.message, { min: 10, label: "Message" });
  if (messageResult.error) throw new HttpError(400, messageResult.error);
  db.prepare("INSERT INTO contact_messages (name, email, message, created_at) VALUES (?, ?, ?, ?)").run(
    nameResult.value,
    email,
    messageResult.value,
    nowIso()
  );
  sendJson(res, 201, { ok: true });
}

async function handleChat(req, res, ip) {
  const user = req.user || null;
  hitLimiter(limiters.chat, user ? `user:${user.id}` : `ip:${ip}`, "Whoa, that's a lot of questions! Give me a few seconds and try again.");
  const body = await readJson(req);
  const messageResult = cleanText(body?.message, CHAT_MAX_MESSAGE, { min: 1, label: "Message" });
  if (messageResult.error) throw new HttpError(400, messageResult.error);
  const message = messageResult.value;

  const context = {
    user: user ? serialiseUser(user) : null,
    orders: [],
    vendor: null,
    orderLookup: null,
  };

  if (user?.role === "customer") {
    const rows = db
      .prepare(`${ORDER_SELECT} WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT 6`)
      .all(user.id);
    context.orders = rows.map((row) => serialiseOrder(row, user));
  } else if (user?.role === "vendor") {
    const activeRows = db
      .prepare(
        `${ORDER_SELECT}
         WHERE o.vendor_id = ? AND o.status IN ('accepted', 'en_route', 'arrived')
         ORDER BY o.created_at DESC LIMIT 5`
      )
      .all(user.id);
    const newCount = db
      .prepare(
        `SELECT COUNT(*) AS total FROM orders o
         WHERE o.status = 'new'
           AND NOT EXISTS (SELECT 1 FROM order_rejections r WHERE r.order_id = o.id AND r.vendor_id = ?)`
      )
      .get(user.id).total;
    const completedCount = db
      .prepare("SELECT COUNT(*) AS total FROM orders WHERE vendor_id = ? AND status IN ('completed', 'cancelled')")
      .get(user.id).total;
    context.vendor = {
      newCount: Number(newCount) || 0,
      activeOrders: activeRows.map((row) => serialiseOrder(row, user)),
      completedCount: Number(completedCount) || 0,
    };
  }

  /* A specific order ID is only resolved when this account may see it. */
  const idMatch = message.toUpperCase().match(/\bSU-[A-Z0-9]{8}\b/);
  if (idMatch && user) {
    const row = getOrderRow(idMatch[0]);
    if (row) {
      const isOwner = user.role === "customer" && row.customer_id === user.id;
      const isAssigned = user.role === "vendor" && row.vendor_id === user.id;
      const isOpenForVendor = user.role === "vendor" && row.status === "new";
      if (isOwner || isAssigned || isOpenForVendor) context.orderLookup = serialiseOrder(row, user);
    }
  }

  sendJson(res, 200, buildChatReply({ message, context, razorpayEnabled }));
}

function handleEvents(req, res) {
  const user = req.user;
  if (!user) {
    sendJson(res, 401, { error: "Please sign in to continue." });
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n\n");
  const client = { res, userId: user.id, role: user.role };
  sseClients.add(client);
  sseSend(client, { type: "connected", unread: getUnreadCount(user.id) });
  req.on("close", () => {
    sseClients.delete(client);
  });
}

async function handleApi(req, res, url, ip) {
  const method = req.method || "GET";
  const pathname = url.pathname;
  let match;

  // CSRF / origin checks for state-changing requests (webhook is signature-verified).
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method) && pathname !== "/api/webhooks/razorpay") {
    if (!sameOrigin(req)) throw new HttpError(403, "Cross-origin request blocked.");
  }

  if (method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, { ok: true, time: nowIso(), razorpayEnabled });
    return;
  }
  if (method === "GET" && pathname === "/api/config") {
    sendJson(res, 200, {
      ...publicRazorpayConfig(),
      demoAccountsEnabled: config.seedDemo,
      demoAccounts: config.seedDemo ? DEMO_ACCOUNTS : null,
    });
    return;
  }
  if (method === "POST" && pathname === "/api/auth/signup") return handleSignup(req, res, ip);
  if (method === "POST" && pathname === "/api/auth/login") return handleLogin(req, res, ip);
  if (method === "POST" && pathname === "/api/auth/logout") return handleLogout(req, res);
  if (method === "GET" && pathname === "/api/auth/me") {
    const user = requireUser(req);
    sendJson(res, 200, { user: serialiseUser(user) });
    return;
  }
  if (method === "PATCH" && pathname === "/api/me") return handleUpdateProfile(req, res);

  if (method === "GET" && pathname === "/api/orders") return handleListCustomerOrders(req, res);
  if (method === "POST" && pathname === "/api/orders") return handleCreateOrder(req, res, ip);
  if (method === "GET" && pathname === "/api/vendor/orders") return handleVendorOrders(req, res);
  if (method === "POST" && pathname === "/api/vendor/location") return handleVendorLocation(req, res);

  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})$/)) && method === "GET") {
    return handleGetOrder(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/cancel$/)) && method === "POST") {
    return handleCancelOrder(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/accept$/)) && method === "POST") {
    return handleAcceptOrder(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/reject$/)) && method === "POST") {
    req.body = await readJson(req).catch(() => ({}));
    return handleRejectOrder(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/status$/)) && method === "POST") {
    return handleOrderStatus(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/verify-otp$/)) && method === "POST") {
    return handleVerifyHandoverOtp(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/review$/)) && method === "POST") {
    return handleReviewOrder(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/payment\/order$/)) && method === "POST") {
    return handleCreatePaymentOrder(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/payment\/verify$/)) && method === "POST") {
    return handleVerifyPayment(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/payment\/demo$/)) && method === "POST") {
    return handleDemoPayment(req, res, match[1]);
  }
  if ((match = pathname.match(/^\/api\/orders\/([A-Za-z0-9-]{4,40})\/payment\/cash$/)) && method === "POST") {
    return handleCashPayment(req, res, match[1]);
  }

  if (method === "POST" && pathname === "/api/webhooks/razorpay") return handleRazorpayWebhook(req, res);
  if (method === "GET" && pathname === "/api/notifications") return handleListNotifications(req, res);
  if (method === "POST" && pathname === "/api/notifications/read") return handleReadNotifications(req, res);
  if (method === "GET" && pathname === "/api/events") return handleEvents(req, res);
  if (method === "POST" && pathname === "/api/contact") return handleContact(req, res, ip);
  if (method === "POST" && pathname === "/api/chat") return handleChat(req, res, ip);

  throw new HttpError(404, "API route not found.");
}

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed." });
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: "Invalid path." });
    return;
  }
  if (decoded === "/") decoded = "/index.html";
  const allowed = decoded === "/index.html" || decoded === "/robots.txt" || decoded.startsWith("/assets/") || decoded.startsWith("/pages/");
  if (!allowed || decoded.split("/").some((segment) => segment.startsWith("."))) {
    sendJson(res, 404, { error: "Not found." });
    return;
  }
  const filePath = path.resolve(ROOT_DIR, `.${decoded}`);
  if (!filePath.startsWith(ROOT_DIR + path.sep)) {
    sendJson(res, 404, { error: "Not found." });
    return;
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendJson(res, 404, { error: "Not found." });
    return;
  }
  if (!stat.isFile()) {
    sendJson(res, 404, { error: "Not found." });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) sendJson(res, 500, { error: "Could not read file." });
    else res.destroy();
  });
  stream.pipe(res);
}

/* ------------------------------------------------------------------ */
/* HTTP server                                                         */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(res, { isProduction: config.isProduction });
  const ip = clientIp(req, config.trustProxy);
  let url;
  try {
    url = new URL(req.url || "/", "http://localhost");
  } catch {
    sendJson(res, 400, { error: "Bad request." });
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, { Allow: "GET, POST, PATCH, HEAD, OPTIONS" });
    res.end();
    return;
  }

  if (!url.pathname.startsWith("/api/")) {
    serveStatic(req, res, url.pathname);
    return;
  }

  try {
    const limit = limiters.api.hit(ip);
    if (!limit.allowed) {
      res.setHeader("Retry-After", String(limit.retryAfterSeconds));
      throw new HttpError(429, "Too many requests. Please slow down and try again shortly.", { retryAfter: limit.retryAfterSeconds });
    }
    req.user = getSession(req);
    await handleApi(req, res, url, ip);
  } catch (error) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    sendError(res, error);
  }
});

/* Periodic cleanup of expired sessions */
const sessionCleanup = setInterval(() => {
  try {
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso());
  } catch (error) {
    console.error("[session cleanup]", error.message);
  }
}, 60 * 60 * 1000);
if (typeof sessionCleanup.unref === "function") sessionCleanup.unref();

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

export { server };

if (isMain) {
  server.listen(config.port, config.host, () => {
    console.log(`\n  Scrap Uncle server running at http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`);
    console.log(`  Environment: ${config.nodeEnv} | Razorpay: ${razorpayEnabled ? "live/test checkout enabled" : "demo mode (no API keys)"}`);
    if (config.seedDemo) {
      console.log(`  Demo customer: ${DEMO_ACCOUNTS.customer.email} / ${DEMO_ACCOUNTS.customer.password}`);
      console.log(`  Demo vendor:   ${DEMO_ACCOUNTS.vendor.email} / ${DEMO_ACCOUNTS.vendor.password}`);
    }
    console.log("");
  });
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Port ${config.port} is already in use. Stop the other server or set PORT in .env.`);
      process.exit(1);
    }
    console.error(error);
    process.exit(1);
  });
}

function shutdown() {
  try {
    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {
        /* ignore */
      }
    }
    server.close(() => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  } catch {
    process.exit(0);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
