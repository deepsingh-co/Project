import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/* ------------------------------------------------------------------ */
/* Test harness                                                        */
/* ------------------------------------------------------------------ */

let ipCounter = 0;
function nextIp() {
  ipCounter += 1;
  return `10.${Math.floor(ipCounter / 65025) % 255}.${Math.floor(ipCounter / 255) % 255}.${(ipCounter % 254) + 1}`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function extractCookie(headers) {
  const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie") || ""];
  for (const entry of list) {
    const first = String(entry || "").split(";")[0];
    if (first.startsWith("su_session=")) return first;
  }
  return "";
}

async function startServer(envOverrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "su-test-"));
  const port = await freePort();
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    SEED_DEMO: "1",
    NODE_ENV: "test",
    TRUST_PROXY: "1",
    COOKIE_SECURE: "0",
    RAZORPAY_KEY_ID: "",
    RAZORPAY_KEY_SECRET: "",
    RAZORPAY_WEBHOOK_SECRET: "",
    ...envOverrides,
  };
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/server.js"], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (chunk) => (logs += chunk));
  child.stderr.on("data", (chunk) => (logs += chunk));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) {
    child.kill();
    throw new Error(`Server did not start:\n${logs}`);
  }

  return {
    base,
    child,
    dataDir,
    dbFile: path.join(dataDir, "scrapuncle.db"),
    logs: () => logs,
    async stop() {
      child.kill();
      await new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", resolve);
        setTimeout(resolve, 2500);
      });
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* Windows may hold the SQLite handle for a moment; temp dir is disposable. */
      }
    },
  };
}

function makeClient(base) {
  async function call(method, route, { cookie, body, headers = {}, rawBody, ip } = {}) {
    const requestHeaders = { ...headers, "X-Forwarded-For": ip || nextIp() };
    if (cookie) requestHeaders.Cookie = cookie;
    let payload;
    if (rawBody !== undefined) payload = rawBody;
    else if (body !== undefined) {
      requestHeaders["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${base}${route}`, {
      method,
      headers: requestHeaders,
      body: payload,
      redirect: "manual",
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: response.status, data, text, headers: response.headers, cookie: extractCookie(response.headers) };
  }

  async function signup(role, email, name, password = "TestPass123") {
    const result = await call("POST", "/api/auth/signup", {
      body: { role, email, name, password },
    });
    assert.equal(result.status, 201, `signup failed: ${result.text}`);
    assert.ok(result.cookie, "signup should set a session cookie");
    return { cookie: result.cookie, user: result.data.user, email, password };
  }

  async function login(role, email, password = "TestPass123", options = {}) {
    return call("POST", "/api/auth/login", {
      body: { role, email, password },
      ...options,
    });
  }

  return { call, signup, login };
}

async function openSse(base, cookie) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: { Cookie: cookie, Accept: "text/event-stream", "X-Forwarded-For": nextIp() },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const events = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const dataLine = block.split(/\r?\n/).find((line) => line.startsWith("data:"));
          if (!dataLine) continue;
          try {
            events.push(JSON.parse(dataLine.slice(5).trim()));
          } catch {
            /* ignore malformed test frames */
          }
        }
      }
    } catch {
      /* aborted */
    }
  })();

  async function waitFor(predicate, timeout = 5000, label = "SSE event") {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const match = events.find(predicate);
      if (match) return match;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out waiting for ${label}. Seen: ${JSON.stringify(events.map((event) => event.type))}`);
  }

  return {
    events,
    waitFor,
    close() {
      controller.abort();
    },
  };
}

function futureDate(daysAhead = 2) {
  const date = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function pastDate() {
  return futureDate(-2);
}

const SAMPLE_ADDRESS = "Flat 4B, Green Park Extension, New Delhi 110016";
const SAMPLE_ITEMS = [
  { name: "Newspaper", weight: 5, rate: 12 },
  { name: "Cardboard", weight: 2, rate: 8 },
];
const SAMPLE_AMOUNT = 5 * 12 + 2 * 8 + 10;

function orderPayload(overrides = {}) {
  return {
    pickupDate: futureDate(2),
    pickupSlot: "9:00 - 11:00 AM",
    address: SAMPLE_ADDRESS,
    note: "Ring the bell twice",
    items: SAMPLE_ITEMS,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Main (demo mode) server tests                                       */
/* ------------------------------------------------------------------ */

const main = await startServer();
const client = makeClient(main.base);

test.after(async () => {
  await main.stop();
});

test("health, static files, headers and path safety", async () => {
  const health = await client.call("GET", "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.razorpayEnabled, false);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  const csp = health.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.equal(health.headers.get("referrer-policy"), "strict-origin-when-cross-origin");

  const config = await client.call("GET", "/api/config");
  assert.equal(config.status, 200);
  assert.equal(config.data.razorpayEnabled, false);
  assert.equal(config.data.demoAccountsEnabled, true);
  assert.equal(config.data.demoAccounts.customer.email, "customer@scrapuncle.in");

  for (const route of ["/", "/index.html", "/pages/customer/history.html", "/pages/vendor/payment.html", "/assets/js/api.js", "/assets/images/icons.svg"]) {
    const page = await client.call("GET", route);
    assert.equal(page.status, 200, `${route} should be served`);
  }
  const head = await client.call("HEAD", "/assets/css/app.css");
  assert.equal(head.status, 200);

  for (const blocked of ["/.env", "/server/server.js", "/package.json", "/data/scrapuncle.db", "/assets/..%2fserver%2fserver.js", "/pages/%2e%2e/server/server.js", "/assets/"]) {
    const response = await client.call("GET", blocked);
    assert.equal(response.status, 404, `${blocked} must not be served`);
  }

  const missing = await client.call("GET", "/api/does-not-exist");
  assert.equal(missing.status, 404);
  assert.match(missing.data.error, /not found/i);

  const post = await client.call("POST", "/assets/css/app.css", { body: {} });
  assert.equal(post.status, 405);
});

test("auth: signup, validation, login, sessions, logout, CSRF and role guards", async () => {
  const badRole = await client.call("POST", "/api/auth/signup", { body: { role: "admin", email: "x@y.in", password: "TestPass123" } });
  assert.equal(badRole.status, 400);

  const badEmail = await client.call("POST", "/api/auth/signup", { body: { role: "customer", email: "not-an-email", password: "TestPass123" } });
  assert.equal(badEmail.status, 400);

  const weak = await client.call("POST", "/api/auth/signup", { body: { role: "customer", email: "weak@example.com", password: "short" } });
  assert.equal(weak.status, 400);
  assert.match(weak.data.error, /at least 8/i);

  const signup = await client.call("POST", "/api/auth/signup", {
    body: { role: "customer", email: "Auth.User@Example.com", name: "Auth User", password: "TestPass123" },
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.data.user.email, "auth.user@example.com");
  assert.equal(signup.data.user.role, "customer");
  assert.equal(signup.data.user.password_hash, undefined);
  assert.ok(!signup.text.includes("scrypt$"));
  const setCookie = signup.headers.getSetCookie().join(";");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.ok(signup.cookie);

  const me = await client.call("GET", "/api/auth/me", { cookie: signup.cookie });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.name, "Auth User");

  const duplicate = await client.call("POST", "/api/auth/signup", {
    body: { role: "customer", email: "auth.user@example.com", password: "TestPass123" },
  });
  assert.equal(duplicate.status, 409);

  const logout = await client.call("POST", "/api/auth/logout", { cookie: signup.cookie });
  assert.equal(logout.status, 200);
  const afterLogout = await client.call("GET", "/api/auth/me", { cookie: signup.cookie });
  assert.equal(afterLogout.status, 401);

  const wrongPassword = await client.login("customer", "auth.user@example.com", "WrongPass999");
  assert.equal(wrongPassword.status, 401);
  assert.match(wrongPassword.data.error, /invalid email or password/i);

  const wrongRole = await client.login("vendor", "auth.user@example.com", "TestPass123");
  assert.equal(wrongRole.status, 401);

  const good = await client.login("customer", "auth.user@example.com", "TestPass123");
  assert.equal(good.status, 200);
  assert.ok(good.cookie);
  assert.notEqual(good.cookie, signup.cookie, "a fresh session token should be issued");

  const meAgain = await client.call("GET", "/api/auth/me", { cookie: good.cookie });
  assert.equal(meAgain.status, 200);

  const csrf = await client.call("POST", "/api/auth/login", {
    body: { role: "customer", email: "auth.user@example.com", password: "TestPass123" },
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(csrf.status, 403);

  const anonymousOrders = await client.call("GET", "/api/orders");
  assert.equal(anonymousOrders.status, 401);
  const anonymousVendor = await client.call("GET", "/api/vendor/orders");
  assert.equal(anonymousVendor.status, 401);
  const vendorAsCustomer = await client.call("GET", "/api/vendor/orders", { cookie: good.cookie });
  assert.equal(vendorAsCustomer.status, 403);
  const mePatch = await client.call("PATCH", "/api/me", { cookie: good.cookie, body: { name: "Auth User Updated" } });
  assert.equal(mePatch.status, 200);
  assert.equal(mePatch.data.user.name, "Auth User Updated");

  const emptyPatch = await client.call("PATCH", "/api/me", { cookie: good.cookie, body: {} });
  assert.equal(emptyPatch.status, 400);
  const shortName = await client.call("PATCH", "/api/me", { cookie: good.cookie, body: { name: "A" } });
  assert.equal(shortName.status, 400);

  const malformed = await client.call("POST", "/api/auth/login", {
    headers: { "Content-Type": "application/json" },
    rawBody: "{oops",
  });
  assert.equal(malformed.status, 400);
});

test("vendor profile editing and role-scoped fields", async () => {
  const vendor = await client.signup("vendor", "profile.vendor@example.com", "Profile Vendor");
  const customer = await client.signup("customer", "profile.customer@example.com", "Profile Customer");

  const customerOnly = await client.call("PATCH", "/api/me", {
    cookie: customer.cookie,
    body: { businessName: "Should Be Ignored" },
  });
  assert.equal(customerOnly.status, 400, "customers cannot have vendor business fields");

  const update = await client.call("PATCH", "/api/me", {
    cookie: vendor.cookie,
    body: {
      name: "Profile Vendor",
      businessName: "Green Loop Scrap",
      serviceArea: "South Delhi",
      availability: "Mon–Sat, 9 AM – 7 PM",
      phone: "+91 90000 11111",
      address: "Yard 7, Okhla",
    },
  });
  assert.equal(update.status, 200);
  assert.equal(update.data.user.businessName, "Green Loop Scrap");
  assert.equal(update.data.user.serviceArea, "South Delhi");
  assert.equal(update.data.user.phone, "+91 90000 11111");

  const tooLong = await client.call("PATCH", "/api/me", {
    cookie: vendor.cookie,
    body: { businessName: "x".repeat(101) },
  });
  assert.equal(tooLong.status, 400);
});

test("full order lifecycle: vendor visibility, live location, payment and history", async () => {
  const customer = await client.signup("customer", "meera@example.com", "Meera Sharma");
  const vendor1 = await client.signup("vendor", "ravi@example.com", "Ravi Kumar");
  let vendor2 = await client.signup("vendor", "neha@example.com", "Neha Verma");

  const setBusiness = await client.call("PATCH", "/api/me", {
    cookie: vendor2.cookie,
    body: { businessName: "Neha Eco Scrap", phone: "+91 98111 22222" },
  });
  assert.equal(setBusiness.status, 200);

  /* --- Order validation --- */
  const invalidCases = [
    orderPayload({ pickupDate: pastDate() }),
    orderPayload({ pickupSlot: "Midnight" }),
    orderPayload({ address: "short" }),
    orderPayload({ items: [] }),
    orderPayload({ items: [{ name: "Metal", weight: -3, rate: 100 }] }),
    orderPayload({ items: [{ name: "Metal", weight: 3, rate: 0 }] }),
  ];
  for (const payload of invalidCases) {
    const response = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: payload });
    assert.equal(response.status, 400, `expected validation error for ${JSON.stringify(payload)}`);
  }

  /* --- Create order --- */
  const created = await client.call("POST", "/api/orders", {
    cookie: customer.cookie,
    body: orderPayload({ pickupLat: 28.5632, pickupLng: 77.2015 }),
  });
  assert.equal(created.status, 201, created.text);
  const order = created.data.order;
  assert.match(order.id, /^SU-[A-Z0-9]{8}$/);
  assert.equal(order.status, "new");
  assert.equal(order.amount, SAMPLE_AMOUNT);
  assert.equal(order.items.length, 2);
  assert.equal(order.items[0].cost, 60);
  assert.equal(order.pickupLat, 28.5632);
  assert.equal(order.address, SAMPLE_ADDRESS);
  assert.equal(order.vendorId, null);

  /* --- Vendor board: preview privacy --- */
  const board1 = await client.call("GET", "/api/vendor/orders", { cookie: vendor1.cookie });
  assert.equal(board1.status, 200);
  const preview = board1.data.newOrders.find((item) => item.id === order.id);
  assert.ok(preview, "new order must appear on every vendor board");
  assert.equal(preview.customerName, "Meera", "unassigned vendors only see the first name");
  assert.equal(preview.address, undefined, "exact address must stay hidden before acceptance");
  assert.equal(preview.customerPhone, undefined);
  assert.equal(preview.pickupLat, null);
  assert.ok(preview.addressPreview.includes("New Delhi"));
  assert.ok(!preview.addressPreview.includes("Flat 4B"));

  const previewGet = await client.call("GET", `/api/orders/${order.id}`, { cookie: vendor1.cookie });
  assert.equal(previewGet.status, 200);
  assert.equal(previewGet.data.order.address, undefined);
  const strangerCustomer = await client.signup("customer", "stranger@example.com", "Stranger Person");
  const strangerGet = await client.call("GET", `/api/orders/${order.id}`, { cookie: strangerCustomer.cookie });
  assert.equal(strangerGet.status, 404);

  /* --- Reject flow --- */
  const reject = await client.call("POST", `/api/orders/${order.id}/reject`, {
    cookie: vendor1.cookie,
    body: { reason: "Outside my route" },
  });
  assert.equal(reject.status, 200);
  const boardAfterReject = await client.call("GET", "/api/vendor/orders", { cookie: vendor1.cookie });
  assert.ok(!boardAfterReject.data.newOrders.some((item) => item.id === order.id));
  assert.ok(boardAfterReject.data.historyOrders.some((item) => item.id === order.id && item.status === "rejected"));

  const acceptAfterReject = await client.call("POST", `/api/orders/${order.id}/accept`, { cookie: vendor1.cookie });
  assert.equal(acceptAfterReject.status, 409);
  assert.match(acceptAfterReject.data.error, /declined/i);

  const customerAccepts = await client.call("POST", `/api/orders/${order.id}/accept`, { cookie: customer.cookie });
  assert.equal(customerAccepts.status, 403);

  /* --- Accept + realtime notifications --- */
  const customerSse = await openSse(main.base, customer.cookie);
  await customerSse.waitFor((event) => event.type === "connected", 4000, "connected event");

  const accept = await client.call("POST", `/api/orders/${order.id}/accept`, { cookie: vendor2.cookie });
  assert.equal(accept.status, 200, accept.text);
  assert.equal(accept.data.order.status, "accepted");
  assert.equal(accept.data.order.vendorId, vendor2.user.id);

  const acceptEvent = await customerSse.waitFor(
    (event) => event.type === "order:update" && event.order?.id === order.id && event.order.status === "accepted",
    5000,
    "order accepted update"
  );
  assert.equal(acceptEvent.order.vendorBusinessName, "Neha Eco Scrap");

  await customerSse.waitFor(
    (event) => event.type === "notification" && event.notification?.type === "order_accepted" && event.notification.orderId === order.id,
    5000,
    "acceptance notification"
  );

  const board1AfterAccept = await client.call("GET", "/api/vendor/orders", { cookie: vendor1.cookie });
  assert.ok(!board1AfterAccept.data.newOrders.some((item) => item.id === order.id));
  const vendor1GetAccepted = await client.call("GET", `/api/orders/${order.id}`, { cookie: vendor1.cookie });
  assert.equal(vendor1GetAccepted.status, 404, "vendors cannot view orders assigned to someone else");

  const secondAccept = await client.call("POST", `/api/orders/${order.id}/accept`, { cookie: vendor1.cookie });
  assert.equal(secondAccept.status, 409);

  const customerView = await client.call("GET", `/api/orders/${order.id}`, { cookie: customer.cookie });
  assert.equal(customerView.data.order.status, "accepted");
  assert.equal(customerView.data.order.vendorBusinessName, "Neha Eco Scrap");
  assert.equal(customerView.data.order.vendorName, "Neha Verma");
  assert.equal(customerView.data.order.vendorPhone, "+91 98111 22222");
  assert.equal(customerView.data.order.vendorRating, 0);
  assert.equal(customerView.data.order.vendorRatingCount, 0);
  assert.match(customerView.data.order.handoverOtp, /^\d{6}$/, "customer should receive a 6-digit handover OTP after acceptance");
  assert.equal(customerView.data.order.handoverVerified, false);
  const handoverOtp = customerView.data.order.handoverOtp;
  assert.equal(accept.data.order.handoverOtp, undefined, "the accepting vendor response must not echo the OTP");
  assert.ok(!accept.text.includes(handoverOtp));

  const previewAfterAccept = await client.call("GET", `/api/vendor/orders`, { cookie: vendor1.cookie });
  assert.ok(
    !previewAfterAccept.data.newOrders.some((item) => item.id === order.id),
    "assigned orders disappear from other vendors' open boards"
  );
  const rejectedHistory = previewAfterAccept.data.historyOrders.find((item) => item.id === order.id);
  assert.ok(rejectedHistory, "the earlier rejection stays in this vendor's own history");
  assert.equal(rejectedHistory.status, "rejected");
  assert.ok(!previewAfterAccept.text.includes(handoverOtp), "board payloads never carry the handover OTP");

  const vendorView = await client.call("GET", `/api/orders/${order.id}`, { cookie: vendor2.cookie });
  assert.equal(vendorView.data.order.address, SAMPLE_ADDRESS);
  assert.equal(vendorView.data.order.note, "Ring the bell twice");
  assert.equal(vendorView.data.order.customerName, "Meera Sharma");
  assert.equal(vendorView.data.order.handoverOtp, undefined, "OTP must never be returned to the vendor");
  assert.ok(!vendorView.text.includes(handoverOtp));
  assert.equal(vendorView.data.order.handoverVerified, false);

  /* --- Live location --- */
  const badLocation = await client.call("POST", "/api/vendor/location", { cookie: vendor2.cookie, body: { lat: 999, lng: 77 } });
  assert.equal(badLocation.status, 400);

  const location = await client.call("POST", "/api/vendor/location", {
    cookie: vendor2.cookie,
    body: { lat: 28.5678, lng: 77.2055 },
  });
  assert.equal(location.status, 200);

  const locationEvent = await customerSse.waitFor(
    (event) => event.type === "order:location" && event.orderId === order.id,
    5000,
    "order location event"
  );
  assert.equal(locationEvent.lat, 28.5678);
  assert.equal(locationEvent.lng, 77.2055);

  const customerAfterLocation = await client.call("GET", `/api/orders/${order.id}`, { cookie: customer.cookie });
  assert.equal(customerAfterLocation.data.order.vendorLat, 28.5678);
  assert.equal(customerAfterLocation.data.order.vendorLng, 77.2055);
  assert.ok(customerAfterLocation.data.order.locationUpdatedAt);

  /* --- Status progression + guards --- */
  const wrongVendorStatus = await client.call("POST", `/api/orders/${order.id}/status`, {
    cookie: vendor1.cookie,
    body: { status: "en_route" },
  });
  assert.equal(wrongVendorStatus.status, 404);

  const skipToArrived = await client.call("POST", `/api/orders/${order.id}/status`, {
    cookie: vendor2.cookie,
    body: { status: "arrived" },
  });
  assert.equal(skipToArrived.status, 200, "arriving directly after accepting should be allowed");

  const enRouteFromArrived = await client.call("POST", `/api/orders/${order.id}/status`, {
    cookie: vendor2.cookie,
    body: { status: "en_route" },
  });
  assert.equal(enRouteFromArrived.status, 409);

  const arriveEvent = await customerSse.waitFor(
    (event) => event.type === "order:update" && event.order?.id === order.id && event.order.status === "arrived",
    5000,
    "arrived update"
  );
  assert.equal(arriveEvent.order.vendorLat, 28.5678);

  await customerSse.waitFor(
    (event) => event.type === "notification" && event.notification?.type === "order_arrived",
    5000,
    "arrived notification"
  );

  /* --- Handover OTP: payment is locked until the vendor verifies it --- */
  const payBeforeOtp = await client.call("POST", `/api/orders/${order.id}/payment/order`, { cookie: vendor2.cookie });
  assert.equal(payBeforeOtp.status, 409);
  assert.match(payBeforeOtp.data.error, /handover OTP/i);
  const cashBeforeOtp = await client.call("POST", `/api/orders/${order.id}/payment/cash`, { cookie: vendor2.cookie });
  assert.equal(cashBeforeOtp.status, 409);
  const demoBeforeOtp = await client.call("POST", `/api/orders/${order.id}/payment/demo`, {
    cookie: vendor2.cookie,
    body: { method: "UPI" },
  });
  assert.equal(demoBeforeOtp.status, 409);

  const wrongOtp = await client.call("POST", `/api/orders/${order.id}/verify-otp`, {
    cookie: vendor2.cookie,
    body: { otp: "000000" === handoverOtp ? "111111" : "000000" },
  });
  assert.equal(wrongOtp.status, 400);
  assert.equal(wrongOtp.data.attemptsRemaining, 4);

  const verifyOtp = await client.call("POST", `/api/orders/${order.id}/verify-otp`, {
    cookie: vendor2.cookie,
    body: { otp: handoverOtp },
  });
  assert.equal(verifyOtp.status, 200, verifyOtp.text);
  assert.equal(verifyOtp.data.order.handoverVerified, true);
  assert.ok(verifyOtp.data.order.handoverVerifiedAt);
  assert.equal(verifyOtp.data.order.handoverOtp, undefined);

  const verifyEvent = await customerSse.waitFor(
    (event) => event.type === "order:update" && event.order?.id === order.id && event.order.handoverVerified === true,
    5000,
    "handover verification update"
  );
  assert.equal(verifyEvent.order.handoverOtp, null, "OTP should disappear from the customer view once verified");
  await customerSse.waitFor(
    (event) => event.type === "notification" && event.notification?.type === "order_otp_verified",
    5000,
    "handover verified notification"
  );
  const customerAfterOtp = await client.call("GET", `/api/orders/${order.id}`, { cookie: customer.cookie });
  assert.equal(customerAfterOtp.data.order.handoverOtp, null);
  assert.equal(customerAfterOtp.data.order.handoverVerified, true);

  const verifyAgain = await client.call("POST", `/api/orders/${order.id}/verify-otp`, {
    cookie: vendor2.cookie,
    body: { otp: handoverOtp },
  });
  assert.equal(verifyAgain.status, 200, "re-verifying is idempotent");

  /* --- Payment (demo mode) --- */
  const demoMode = await client.call("POST", `/api/orders/${order.id}/payment/order`, { cookie: vendor2.cookie });
  assert.equal(demoMode.status, 200);
  assert.equal(demoMode.data.mode, "demo");
  assert.equal(demoMode.data.amount, SAMPLE_AMOUNT);

  const otherVendorPayment = await client.call("POST", `/api/orders/${order.id}/payment/cash`, { cookie: vendor1.cookie });
  assert.equal(otherVendorPayment.status, 404);

  const demoPay = await client.call("POST", `/api/orders/${order.id}/payment/demo`, {
    cookie: vendor2.cookie,
    body: { method: "UPI" },
  });
  assert.equal(demoPay.status, 200, demoPay.text);
  assert.equal(demoPay.data.order.status, "completed");
  assert.equal(demoPay.data.order.paymentStatus, "paid-demo");
  assert.equal(demoPay.data.order.paymentMethod, "Razorpay demo (UPI)");
  assert.match(demoPay.data.order.paymentId, /^demo_/);
  assert.ok(demoPay.data.order.completedAt);

  const completeEvent = await customerSse.waitFor(
    (event) => event.type === "order:update" && event.order?.id === order.id && event.order.status === "completed",
    5000,
    "completed update"
  );
  assert.equal(completeEvent.order.paymentStatus, "paid-demo");
  await customerSse.waitFor(
    (event) => event.type === "notification" && event.notification?.type === "order_completed",
    5000,
    "completion notification"
  );
  customerSse.close();

  /* --- No double payment, no post-completion changes --- */
  const verifyUnconfigured = await client.call("POST", `/api/orders/${order.id}/payment/verify`, {
    cookie: vendor2.cookie,
    body: { razorpay_order_id: "x", razorpay_payment_id: "y", razorpay_signature: "z" },
  });
  assert.equal(verifyUnconfigured.status, 503);
  const payAgain = await client.call("POST", `/api/orders/${order.id}/payment/demo`, { cookie: vendor2.cookie, body: { method: "UPI" } });
  assert.equal(payAgain.status, 409);
  const cashAgain = await client.call("POST", `/api/orders/${order.id}/payment/cash`, { cookie: vendor2.cookie });
  assert.equal(cashAgain.status, 409);
  const orderAfterPaid = await client.call("POST", `/api/orders/${order.id}/payment/order`, { cookie: vendor2.cookie });
  assert.equal(orderAfterPaid.status, 409);
  const cancelCompleted = await client.call("POST", `/api/orders/${order.id}/cancel`, { cookie: customer.cookie });
  assert.equal(cancelCompleted.status, 409);

  /* --- History and receipts on both sides --- */
  const customerOrders = await client.call("GET", "/api/orders", { cookie: customer.cookie });
  assert.equal(customerOrders.status, 200);
  const historyOrder = customerOrders.data.orders.find((item) => item.id === order.id);
  assert.equal(historyOrder.status, "completed");
  assert.equal(historyOrder.paymentStatus, "paid-demo");
  assert.equal(historyOrder.vendorBusinessName, "Neha Eco Scrap");
  assert.equal(historyOrder.amount, SAMPLE_AMOUNT);

  const vendorBoard = await client.call("GET", "/api/vendor/orders", { cookie: vendor2.cookie });
  assert.equal(vendorBoard.data.activeOrders.length, 0);
  const vendorHistory = vendorBoard.data.historyOrders.find((item) => item.id === order.id);
  assert.ok(vendorHistory);
  assert.equal(vendorHistory.status, "completed");
  assert.equal(vendorHistory.paymentStatus, "paid-demo");
  assert.equal(vendorHistory.customerPhone, "");

  /* --- Profile edits flow through to customers --- */
  const rename = await client.call("PATCH", "/api/me", {
    cookie: vendor2.cookie,
    body: { businessName: "Neha Recyclers" },
  });
  assert.equal(rename.status, 200);
  const receiptAfterRename = await client.call("GET", `/api/orders/${order.id}`, { cookie: customer.cookie });
  assert.equal(receiptAfterRename.data.order.vendorBusinessName, "Neha Recyclers");

  /* --- Notifications list + mark read --- */
  const notifications = await client.call("GET", "/api/notifications", { cookie: vendor2.cookie });
  assert.equal(notifications.status, 200);
  assert.ok(notifications.data.notifications.some((item) => item.type === "payment_recorded" && item.orderId === order.id));
  assert.ok(notifications.data.unread >= 1);

  const readOne = await client.call("POST", "/api/notifications/read", {
    cookie: vendor2.cookie,
    body: { id: notifications.data.notifications[0].id },
  });
  assert.equal(readOne.status, 200);
  const readAll = await client.call("POST", "/api/notifications/read", { cookie: vendor2.cookie, body: { all: true } });
  assert.equal(readAll.status, 200);
  assert.equal(readAll.data.unread, 0);
  const readInvalid = await client.call("POST", "/api/notifications/read", { cookie: vendor2.cookie, body: { id: "nope" } });
  assert.equal(readInvalid.status, 400);

  /* --- Vendor rejects/accepts after cancellation --- */
  const cancellable = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  assert.equal(cancellable.status, 201);
  const cancel = await client.call("POST", `/api/orders/${cancellable.data.order.id}/cancel`, { cookie: customer.cookie });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.data.order.status, "cancelled");
  const cancelAgain = await client.call("POST", `/api/orders/${cancellable.data.order.id}/cancel`, { cookie: customer.cookie });
  assert.equal(cancelAgain.status, 409);
  const acceptCancelled = await client.call("POST", `/api/orders/${cancellable.data.order.id}/accept`, { cookie: vendor2.cookie });
  assert.equal(acceptCancelled.status, 409);
  const boardAfterCancel = await client.call("GET", "/api/vendor/orders", { cookie: vendor2.cookie });
  assert.ok(!boardAfterCancel.data.newOrders.some((item) => item.id === cancellable.data.order.id));
});

test("cash payment, nav flow, acceptance guards and cancellation history", async () => {
  const customer = await client.signup("customer", "cash.customer@example.com", "Cash Customer");
  const vendor = await client.signup("vendor", "cash.vendor@example.com", "Cash Vendor");

  const created = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  const orderId = created.data.order.id;

  const payBeforeAccept = await client.call("POST", `/api/orders/${orderId}/payment/cash`, { cookie: vendor.cookie });
  assert.equal(payBeforeAccept.status, 404);

  const accept = await client.call("POST", `/api/orders/${orderId}/accept`, { cookie: vendor.cookie });
  assert.equal(accept.status, 200);

  const cancelAccepted = await client.call("POST", `/api/orders/${orderId}/cancel`, { cookie: customer.cookie });
  assert.equal(cancelAccepted.status, 409);
  assert.match(cancelAccepted.data.error, /already in progress/i);

  const payBeforeArrived = await client.call("POST", `/api/orders/${orderId}/payment/order`, { cookie: vendor.cookie });
  assert.equal(payBeforeArrived.status, 409);
  const cashBeforeArrived = await client.call("POST", `/api/orders/${orderId}/payment/cash`, { cookie: vendor.cookie });
  assert.equal(cashBeforeArrived.status, 409);

  const enRoute = await client.call("POST", `/api/orders/${orderId}/status`, { cookie: vendor.cookie, body: { status: "en_route" } });
  assert.equal(enRoute.status, 200);
  assert.equal(enRoute.data.order.status, "en_route");
  const enRouteAgain = await client.call("POST", `/api/orders/${orderId}/status`, { cookie: vendor.cookie, body: { status: "en_route" } });
  assert.equal(enRouteAgain.status, 200, "repeating the same status is idempotent");
  const badStatus = await client.call("POST", `/api/orders/${orderId}/status`, { cookie: vendor.cookie, body: { status: "completed" } });
  assert.equal(badStatus.status, 400);

  const arrived = await client.call("POST", `/api/orders/${orderId}/status`, { cookie: vendor.cookie, body: { status: "arrived" } });
  assert.equal(arrived.status, 200);

  const customerHandover = await client.call("GET", `/api/orders/${orderId}`, { cookie: customer.cookie });
  const cashHandoverOtp = customerHandover.data.order.handoverOtp;
  assert.match(cashHandoverOtp, /^\d{6}$/);
  const verifyCashOtp = await client.call("POST", `/api/orders/${orderId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: cashHandoverOtp },
  });
  assert.equal(verifyCashOtp.status, 200, verifyCashOtp.text);

  const cash = await client.call("POST", `/api/orders/${orderId}/payment/cash`, { cookie: vendor.cookie });
  assert.equal(cash.status, 200);
  assert.equal(cash.data.order.status, "completed");
  assert.equal(cash.data.order.paymentStatus, "paid-cash");
  assert.match(cash.data.order.paymentId, /^cash_/);
  assert.equal(cash.data.order.paymentMethod, "Cash at pickup");

  const customerOrders = await client.call("GET", "/api/orders", { cookie: customer.cookie });
  assert.equal(customerOrders.data.orders.find((item) => item.id === orderId).status, "completed");

  const vendorBoard = await client.call("GET", "/api/vendor/orders", { cookie: vendor.cookie });
  assert.ok(vendorBoard.data.historyOrders.some((item) => item.id === orderId && item.paymentStatus === "paid-cash"));

  /* A newly created order cancelled before acceptance should show in customer history. */
  const second = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  const secondId = second.data.order.id;
  const cancelled = await client.call("POST", `/api/orders/${secondId}/cancel`, { cookie: customer.cookie });
  assert.equal(cancelled.status, 200);
  const afterCancel = await client.call("GET", "/api/orders", { cookie: customer.cookie });
  assert.equal(afterCancel.data.orders.find((item) => item.id === secondId).status, "cancelled");
});

test("handover OTP lockout, payment gating and vendor reviews", async () => {
  const customer = await client.signup("customer", "otp.customer@example.com", "Otp Customer");
  const vendor = await client.signup("vendor", "otp.vendor@example.com", "Otp Vendor");
  const otherVendor = await client.signup("vendor", "otp.other@example.com", "Other Vendor");
  const stranger = await client.signup("customer", "otp.stranger@example.com", "Stranger Customer");

  const profile = await client.call("PATCH", "/api/me", {
    cookie: vendor.cookie,
    body: { businessName: "OTP Recyclers", phone: "+91 90000 55555" },
  });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.user.rating, 0);
  assert.equal(profile.data.user.ratingCount, 0);

  /* --- Lockout order --- */
  const first = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  assert.equal(first.status, 201);
  const firstId = first.data.order.id;
  assert.equal(first.data.order.handoverOtp, null, "no OTP before a vendor accepts");
  assert.equal(first.data.order.vendorRating, null);

  const wrongActor = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
    cookie: otherVendor.cookie,
    body: { otp: "123456" },
  });
  assert.equal(wrongActor.status, 404);
  const customerVerify = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
    cookie: customer.cookie,
    body: { otp: "123456" },
  });
  assert.equal(customerVerify.status, 403);

  assert.equal((await client.call("POST", `/api/orders/${firstId}/accept`, { cookie: vendor.cookie })).status, 200);
  const acceptedView = await client.call("GET", `/api/orders/${firstId}`, { cookie: customer.cookie });
  assert.match(acceptedView.data.order.handoverOtp, /^\d{6}$/);
  assert.equal(acceptedView.data.order.vendorName, "Otp Vendor");
  assert.equal(acceptedView.data.order.vendorBusinessName, "OTP Recyclers");
  assert.equal(acceptedView.data.order.vendorPhone, "+91 90000 55555");
  assert.equal(acceptedView.data.order.vendorRating, 0);
  assert.equal(acceptedView.data.order.vendorRatingCount, 0);
  const firstOtp = acceptedView.data.order.handoverOtp;

  const vendorDetail = await client.call("GET", `/api/orders/${firstId}`, { cookie: vendor.cookie });
  assert.ok(!("handoverOtp" in vendorDetail.data.order));
  assert.ok(!vendorDetail.text.includes(firstOtp));
  const strangerDetail = await client.call("GET", `/api/orders/${firstId}`, { cookie: stranger.cookie });
  assert.equal(strangerDetail.status, 404);
  const otherVendorDetail = await client.call("GET", `/api/orders/${firstId}`, { cookie: otherVendor.cookie });
  assert.equal(otherVendorDetail.status, 404);

  const verifyTooEarly = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: firstOtp },
  });
  assert.equal(verifyTooEarly.status, 409);
  assert.match(verifyTooEarly.data.error, /arrived/i);

  assert.equal(
    (await client.call("POST", `/api/orders/${firstId}/status`, { cookie: vendor.cookie, body: { status: "arrived" } })).status,
    200
  );

  const malformed = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: "12ab" },
  });
  assert.equal(malformed.status, 400);
  const wrongValue = firstOtp === "000000" ? "111111" : "000000";
  for (let attempt = 1; attempt <= 4; attempt++) {
    const wrong = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
      cookie: vendor.cookie,
      body: { otp: wrongValue },
    });
    assert.equal(wrong.status, 400, `wrong attempt ${attempt}`);
    assert.equal(wrong.data.attemptsRemaining, 5 - attempt);
  }
  const lockout = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: wrongValue },
  });
  assert.equal(lockout.status, 429);
  assert.ok(lockout.data.retryAfter > 0);
  assert.ok(lockout.headers.get("retry-after"));
  const correctWhileLocked = await client.call("POST", `/api/orders/${firstId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: firstOtp },
  });
  assert.equal(correctWhileLocked.status, 429, "lockout blocks even the correct OTP");
  const lockedCash = await client.call("POST", `/api/orders/${firstId}/payment/cash`, { cookie: vendor.cookie });
  assert.equal(lockedCash.status, 409);

  /* --- Success + review order --- */
  const second = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  const secondId = second.data.order.id;
  assert.equal((await client.call("POST", `/api/orders/${secondId}/accept`, { cookie: vendor.cookie })).status, 200);
  assert.equal(
    (await client.call("POST", `/api/orders/${secondId}/status`, { cookie: vendor.cookie, body: { status: "arrived" } })).status,
    200
  );
  const secondView = await client.call("GET", `/api/orders/${secondId}`, { cookie: customer.cookie });
  const secondOtp = secondView.data.order.handoverOtp;
  const secondSse = await openSse(main.base, customer.cookie);
  await secondSse.waitFor((event) => event.type === "connected", 4000, "connected event");

  const secondWrong = await client.call("POST", `/api/orders/${secondId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: wrongValue },
  });
  assert.equal(secondWrong.status, 400);
  assert.equal(secondWrong.data.attemptsRemaining, 4);
  const secondVerify = await client.call("POST", `/api/orders/${secondId}/verify-otp`, {
    cookie: vendor.cookie,
    body: { otp: secondOtp },
  });
  assert.equal(secondVerify.status, 200, secondVerify.text);
  assert.equal(secondVerify.data.order.handoverVerified, true);
  await secondSse.waitFor(
    (event) => event.type === "order:update" && event.order?.id === secondId && event.order.handoverVerified,
    5000,
    "handover update"
  );
  await secondSse.waitFor(
    (event) =>
      event.type === "notification" && event.notification?.type === "order_otp_verified" && event.notification.orderId === secondId,
    5000,
    "otp notification"
  );
  secondSse.close();

  const pay = await client.call("POST", `/api/orders/${secondId}/payment/demo`, {
    cookie: vendor.cookie,
    body: { method: "UPI" },
  });
  assert.equal(pay.status, 200, pay.text);
  assert.equal(pay.data.order.status, "completed");

  /* --- Reviews --- */
  const reviewBeforeComplete = await client.call("POST", `/api/orders/${firstId}/review`, {
    cookie: customer.cookie,
    body: { rating: 5 },
  });
  assert.equal(reviewBeforeComplete.status, 409);

  const strangerReview = await client.call("POST", `/api/orders/${secondId}/review`, {
    cookie: stranger.cookie,
    body: { rating: 5 },
  });
  assert.equal(strangerReview.status, 404);
  const vendorReview = await client.call("POST", `/api/orders/${secondId}/review`, {
    cookie: vendor.cookie,
    body: { rating: 5 },
  });
  assert.equal(vendorReview.status, 403);
  for (const rating of [0, 6, 3.5, null, "five"]) {
    const badRating = await client.call("POST", `/api/orders/${secondId}/review`, {
      cookie: customer.cookie,
      body: { rating },
    });
    assert.equal(badRating.status, 400, `rating ${rating} should be rejected`);
  }
  const longComment = await client.call("POST", `/api/orders/${secondId}/review`, {
    cookie: customer.cookie,
    body: { rating: 5, comment: "x".repeat(401) },
  });
  assert.equal(longComment.status, 400);

  const review = await client.call("POST", `/api/orders/${secondId}/review`, {
    cookie: customer.cookie,
    body: { rating: 5, comment: "  Punctual and paid fairly.  " },
  });
  assert.equal(review.status, 201, review.text);
  assert.equal(review.data.order.review.rating, 5);
  assert.equal(review.data.order.review.comment, "Punctual and paid fairly.");
  const duplicateReview = await client.call("POST", `/api/orders/${secondId}/review`, {
    cookie: customer.cookie,
    body: { rating: 4 },
  });
  assert.equal(duplicateReview.status, 409);

  const vendorMe = await client.call("GET", "/api/auth/me", { cookie: vendor.cookie });
  assert.equal(vendorMe.data.user.rating, 5);
  assert.equal(vendorMe.data.user.ratingCount, 1);
  const vendorNotes = await client.call("GET", "/api/notifications", { cookie: vendor.cookie });
  assert.ok(vendorNotes.data.notifications.some((item) => item.type === "review_received" && item.orderId === secondId));
  const vendorOrderAfterReview = await client.call("GET", `/api/orders/${secondId}`, { cookie: vendor.cookie });
  assert.equal(vendorOrderAfterReview.data.order.review.rating, 5);

  /* Second completed pickup with a 4-star review averages to 4.5. */
  const third = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  const thirdId = third.data.order.id;
  assert.equal((await client.call("POST", `/api/orders/${thirdId}/accept`, { cookie: vendor.cookie })).status, 200);
  assert.equal(
    (await client.call("POST", `/api/orders/${thirdId}/status`, { cookie: vendor.cookie, body: { status: "arrived" } })).status,
    200
  );
  const thirdView = await client.call("GET", `/api/orders/${thirdId}`, { cookie: customer.cookie });
  assert.equal(
    (
      await client.call("POST", `/api/orders/${thirdId}/verify-otp`, {
        cookie: vendor.cookie,
        body: { otp: thirdView.data.order.handoverOtp },
      })
    ).status,
    200
  );
  assert.equal((await client.call("POST", `/api/orders/${thirdId}/payment/cash`, { cookie: vendor.cookie })).status, 200);
  const secondReview = await client.call("POST", `/api/orders/${thirdId}/review`, {
    cookie: customer.cookie,
    body: { rating: 4 },
  });
  assert.equal(secondReview.status, 201, secondReview.text);
  assert.equal(secondReview.data.order.review.rating, 4);
  assert.equal(secondReview.data.order.review.comment, "");

  const vendorMe2 = await client.call("GET", "/api/auth/me", { cookie: vendor.cookie });
  assert.equal(vendorMe2.data.user.rating, 4.5);
  assert.equal(vendorMe2.data.user.ratingCount, 2);

  const customerList = await client.call("GET", "/api/orders", { cookie: customer.cookie });
  const secondListed = customerList.data.orders.find((item) => item.id === secondId);
  assert.equal(secondListed.vendorRating, 4.5);
  assert.equal(secondListed.vendorRatingCount, 2);
  assert.equal(secondListed.review.rating, 5);
  assert.equal(secondListed.handoverOtp, null);

  /* Unrelated vendors never receive the order, OTP or review. */
  const otherVendorBoard = await client.call("GET", "/api/vendor/orders", { cookie: otherVendor.cookie });
  assert.ok(!otherVendorBoard.text.includes(secondId));

  /* --- Per-vendor OTP rate limit (15 attempts/min) --- */
  const limitVendor = await client.signup("vendor", "otp.limit@example.com", "Limit Vendor");
  const limitOrder = await client.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
  const limitId = limitOrder.data.order.id;
  assert.equal((await client.call("POST", `/api/orders/${limitId}/accept`, { cookie: limitVendor.cookie })).status, 200);
  assert.equal(
    (await client.call("POST", `/api/orders/${limitId}/status`, { cookie: limitVendor.cookie, body: { status: "arrived" } })).status,
    200
  );
  for (let attempt = 1; attempt <= 15; attempt++) {
    const malformedOtp = await client.call("POST", `/api/orders/${limitId}/verify-otp`, {
      cookie: limitVendor.cookie,
      body: { otp: "abc" },
    });
    assert.equal(malformedOtp.status, 400, `attempt ${attempt} should pass the limiter`);
  }
  const throttledOtp = await client.call("POST", `/api/orders/${limitId}/verify-otp`, {
    cookie: limitVendor.cookie,
    body: { otp: "abc" },
  });
  assert.equal(throttledOtp.status, 429);
  assert.ok(throttledOtp.data.retryAfter > 0);
});

test("contact form, rate limits and input hardening", async () => {
  const contactIp = "203.0.113.10";
  const shortMessage = await client.call("POST", "/api/contact", {
    ip: contactIp,
    body: { name: "Test Person", email: "test@example.com", message: "short" },
  });
  assert.equal(shortMessage.status, 400);

  const badEmail = await client.call("POST", "/api/contact", {
    ip: "203.0.113.11",
    body: { name: "Test Person", email: "nope", message: "This is a long enough message." },
  });
  assert.equal(badEmail.status, 400);

  const contactLimitIp = "203.0.113.20";
  for (let index = 0; index < 5; index++) {
    const ok = await client.call("POST", "/api/contact", {
      ip: contactLimitIp,
      body: { name: "Test Person", email: "test@example.com", message: "This is a long enough message for contact." },
    });
    assert.equal(ok.status, 201, `contact message ${index + 1} should succeed`);
    assert.equal(ok.data.ok, true);
  }
  const limitedContact = await client.call("POST", "/api/contact", {
    ip: contactLimitIp,
    body: { name: "Test Person", email: "test@example.com", message: "This is a long enough message for contact." },
  });
  assert.equal(limitedContact.status, 429);
  assert.ok(limitedContact.data.retryAfter > 0);
  assert.ok(limitedContact.headers.get("retry-after"));

  /* Login throttling: 8 failures per email, then even the right password is blocked. */
  await client.signup("customer", "locked@example.com", "Locked User");
  const loginIp = "203.0.113.30";
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = await client.login("customer", "locked@example.com", "WrongPass1", { ip: loginIp });
    assert.equal(result.status, 401, `attempt ${attempt + 1} should be rejected`);
  }
  const blocked = await client.login("customer", "locked@example.com", "TestPass123", { ip: loginIp });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.data.retryAfter > 0);

  /* Order creation throttling per customer (10 per minute). */
  const throttleUser = await client.signup("customer", "throttle@example.com", "Throttle User");
  for (let attempt = 0; attempt < 10; attempt++) {
    const invalid = await client.call("POST", "/api/orders", { cookie: throttleUser.cookie, body: {} });
    assert.equal(invalid.status, 400);
  }
  const throttledOrder = await client.call("POST", "/api/orders", { cookie: throttleUser.cookie, body: orderPayload() });
  assert.equal(throttledOrder.status, 429);

  /* Oversized / wrong content type bodies. */
  const wrongType = await client.call("POST", "/api/contact", {
    ip: "203.0.113.40",
    headers: { "Content-Type": "text/plain" },
    rawBody: "hello",
  });
  assert.equal(wrongType.status, 415);

  let huge;
  try {
    huge = await client.call("POST", "/api/contact", {
      ip: "203.0.113.41",
      body: { name: "Test Person", email: "test@example.com", message: "x".repeat(70 * 1024) },
    });
    assert.ok([413, 400].includes(huge.status));
  } catch (error) {
    /* The server may reset the socket after rejecting an oversized body. */
    assert.match(String(error?.message || error), /fetch failed|socket|aborted|reset/i);
  }
});

/* ------------------------------------------------------------------ */
/* Configured Razorpay server (fake keys) — signature + webhook paths  */
/* ------------------------------------------------------------------ */

test("chat assistant: validation, intents, estimates, order context and rate limits", async () => {
  const chat = (message, { cookie, ip = nextIp(), headers = {} } = {}) =>
    client.call("POST", "/api/chat", { cookie, ip, headers, body: { message } });

  /* --- Assets and page wiring --- */
  for (const route of ["/assets/js/chat.js", "/assets/css/chat.css"]) {
    const asset = await client.call("GET", route);
    assert.equal(asset.status, 200, `${route} should be served`);
  }
  for (const pagePath of ["/", "/pages/about.html", "/pages/contact.html", "/pages/customer/history.html", "/pages/vendor/dashboard.html"]) {
    const page = await client.call("GET", pagePath);
    assert.equal(page.status, 200);
    assert.match(page.text, /assets\/css\/chat\.css/, `${pagePath} should load chat.css`);
    assert.match(page.text, /assets\/js\/chat\.js/, `${pagePath} should load chat.js`);
  }

  /* --- Input validation --- */
  const missing = await client.call("POST", "/api/chat", { ip: "198.51.100.1", body: {} });
  assert.equal(missing.status, 400);
  const blank = await chat("   ", { ip: "198.51.100.1" });
  assert.equal(blank.status, 400);
  const notText = await client.call("POST", "/api/chat", { ip: "198.51.100.1", body: { message: 42 } });
  assert.equal(notText.status, 400);
  const tooLong = await chat("x".repeat(501), { ip: "198.51.100.1" });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.data.error, /at most 500/i);
  const maxLen = await chat("x".repeat(500), { ip: "198.51.100.1" });
  assert.equal(maxLen.status, 200);
  assert.equal(typeof maxLen.data.reply, "string");
  const wrongType = await client.call("POST", "/api/chat", {
    ip: "198.51.100.1",
    headers: { "Content-Type": "text/plain" },
    rawBody: "hello",
  });
  assert.equal(wrongType.status, 415);
  const csrf = await client.call("POST", "/api/chat", {
    ip: "198.51.100.1",
    headers: { Origin: "https://evil.example" },
    body: { message: "hi" },
  });
  assert.equal(csrf.status, 403);

  /* --- Guest intents: greeting, prices, slots, areas, booking, payouts --- */
  const guestIp = "198.51.100.2";
  const greeting = await chat("Hi there!", { ip: guestIp });
  assert.equal(greeting.status, 200);
  assert.equal(greeting.data.intent, "greeting");
  assert.match(greeting.data.reply, /Scrap Uncle assistant/i);
  assert.ok(greeting.data.quickReplies.length >= 3);
  assert.ok(
    greeting.data.quickReplies.every(
      (item) => typeof item.label === "string" && (typeof item.send === "string" || typeof item.href === "string")
    )
  );

  const prices = await chat("What are your scrap prices?", { ip: guestIp });
  assert.equal(prices.data.intent, "prices");
  assert.equal(prices.data.card.type, "prices");
  assert.deepEqual(
    prices.data.card.rows.map((row) => [row.key, row.rate]),
    [["paper", 10], ["plastic", 15], ["metal", 20]]
  );
  assert.equal(prices.data.card.serviceCharge, 10);

  const metalRate = await chat("What is the rate for metal?", { ip: guestIp });
  assert.equal(metalRate.data.intent, "prices");
  assert.match(metalRate.data.reply, /Metal is ₹20\/kg/);
  assert.equal(metalRate.data.card.type, "prices");
  assert.ok(metalRate.data.quickReplies.some((item) => item.send === "8 kg metal"));

  const slots = await chat("What time slots are available?", { ip: guestIp });
  assert.equal(slots.data.intent, "slots");
  for (const slot of ["9:00 - 11:00 AM", "11:00 - 1:00 PM", "1:00 - 3:00 PM", "3:00 - 5:00 PM", "5:00 - 7:00 PM"]) {
    assert.ok(slots.data.reply.includes(slot), `slot reply should include ${slot}`);
  }

  const area = await chat("Do you serve Noida?", { ip: guestIp });
  assert.equal(area.data.intent, "area");
  assert.match(area.data.reply, /Delhi NCR/);

  const howItWorks = await chat("How does it work?", { ip: guestIp });
  assert.equal(howItWorks.data.intent, "how-it-works");
  assert.match(howItWorks.data.reply, /₹10\/kg/);
  assert.match(howItWorks.data.reply, /vendor accepts/i);

  const bookGuest = await chat("Book a pickup", { ip: guestIp });
  assert.equal(bookGuest.data.intent, "book");
  assert.ok(bookGuest.data.quickReplies.some((item) => item.href === "pages/customer/scrap-selection.html"));

  const payGuest = await chat("How do I get paid?", { ip: guestIp });
  assert.equal(payGuest.data.intent, "payment");
  assert.match(payGuest.data.reply, /vendor pays you/i);
  assert.match(payGuest.data.reply, /₹10/);

  /* --- Guest estimates --- */
  const estimate = await chat("8 kg paper and 3 kg plastic", { ip: guestIp });
  assert.equal(estimate.data.intent, "estimate");
  assert.match(estimate.data.reply, /^Here's your estimate/);
  assert.match(estimate.data.reply, /₹135/);
  assert.equal(estimate.data.card.type, "estimate");
  assert.equal(estimate.data.card.subtotal, 125);
  assert.equal(estimate.data.card.serviceCharge, 10);
  assert.equal(estimate.data.card.total, 135);
  assert.deepEqual(
    estimate.data.card.items.map((item) => [item.key, item.weight, item.rate, item.cost]),
    [["paper", 8, 10, 80], ["plastic", 3, 15, 45]]
  );
  const bookAction = estimate.data.card.actions.find((action) => action.label === "Book this pickup");
  assert.ok(bookAction, "estimate should offer a booking action");
  assert.equal(bookAction.href, "pages/customer/scrap-selection.html");
  assert.equal(bookAction.primary, true);
  assert.deepEqual(bookAction.prefillItems, [
    { name: "Paper Scrap", weight: 8, rate: 10, cost: 80 },
    { name: "Plastic Scrap", weight: 3, rate: 15, cost: 45 },
  ]);

  const estimateIp = "198.51.100.3";
  for (const [text, total] of [
    ["paper 8 kg plastic 3 kg", 135],
    ["I have 5 kg and 3 kg paper", 90],
    ["2.5 kg metal", 60],
    ["Paper 4kg and cardboards 2 kg", 70],
  ]) {
    const result = await chat(text, { ip: estimateIp });
    assert.equal(result.data.intent, "estimate", text);
    assert.equal(result.data.card.total, total, text);
  }
  const partialScrap = await chat("12 kg paper, 4 kg plastic and 3 kg e-waste", { ip: estimateIp });
  assert.equal(partialScrap.data.intent, "estimate");
  assert.equal(partialScrap.data.card.total, 190);
  assert.equal(partialScrap.data.card.items.length, 2);
  assert.match(partialScrap.data.reply, /16 kg/);
  assert.ok(partialScrap.data.reply.includes("couldn't price 3 kg"), "unmatched weight should be called out");
  assert.ok(
    partialScrap.data.card.actions[0].prefillItems.every((item) => item.name === "Paper Scrap" || item.name === "Plastic Scrap")
  );

  const noMaterial = await chat("I have 5 kg of scrap", { ip: estimateIp });
  assert.equal(noMaterial.data.intent, "estimate");
  assert.equal(noMaterial.data.card, undefined);
  assert.match(noMaterial.data.reply, /which material/i);
  assert.ok(noMaterial.data.quickReplies.some((item) => item.send === "5 kg paper"));
  assert.ok(noMaterial.data.quickReplies.some((item) => item.href === "pages/customer/scrap-selection.html"));

  /* --- Guest support, tracking, cancel, small talk and fallback --- */
  const supportIp = "198.51.100.4";
  const trackGuest = await chat("Where is my pickup?", { ip: supportIp });
  assert.equal(trackGuest.data.intent, "track");
  assert.match(trackGuest.data.reply, /sign in/i);
  const trackLinks = trackGuest.data.quickReplies.map((item) => item.href).filter(Boolean);
  assert.ok(trackLinks.includes("pages/customer/auth.html"));
  assert.ok(trackLinks.includes("pages/vendor/auth.html"));

  const guestOrder = await chat("status SU-UNKNOWN1", { ip: supportIp });
  assert.equal(guestOrder.data.intent, "track");
  assert.match(guestOrder.data.reply, /SU-UNKNOWN1/);
  assert.equal(guestOrder.data.card, undefined);

  const human = await chat("I want to talk to a human", { ip: supportIp });
  assert.equal(human.data.intent, "support");
  assert.ok(human.data.quickReplies.some((item) => item.href === "pages/contact.html"));

  const cancelGuest = await chat("cancel my pickup", { ip: supportIp });
  assert.equal(cancelGuest.data.intent, "cancel");
  assert.ok(cancelGuest.data.quickReplies.some((item) => item.href === "pages/customer/auth.html"));

  const vendorInfo = await chat("How do I become a vendor?", { ip: supportIp });
  assert.equal(vendorInfo.data.intent, "vendor");
  assert.ok(vendorInfo.data.quickReplies.some((item) => item.href === "pages/vendor/auth.html"));

  const help = await chat("What can you do?", { ip: supportIp });
  assert.equal(help.data.intent, "help");
  assert.match(help.data.reply, /price calculator/i);

  const thanks = await chat("thanks", { ip: supportIp });
  assert.equal(thanks.data.intent, "thanks");
  assert.match(thanks.data.reply, /welcome/i);

  const bye = await chat("bye", { ip: supportIp });
  assert.equal(bye.data.intent, "goodbye");
  assert.match(bye.data.reply, /See you soon/i);

  const smallTalk = await chat("how are you?", { ip: supportIp });
  assert.equal(smallTalk.data.intent, "smalltalk");

  const fallback = await chat("blargle flargle", { ip: supportIp });
  assert.equal(fallback.data.intent, "fallback");
  assert.ok(fallback.data.quickReplies.length >= 3);

  /* --- Signed-in customer context --- */
  const chatCustomer = await client.signup("customer", "chat.customer@example.com", "Chat Customer");
  const chatVendor = await client.signup("vendor", "chat.vendor@example.com", "Chat Vendor");
  const setBusiness = await client.call("PATCH", "/api/me", {
    cookie: chatVendor.cookie,
    body: { businessName: "Chatterjee Recycling", phone: "+91 98111 33333" },
  });
  assert.equal(setBusiness.status, 200);

  const created = await client.call("POST", "/api/orders", { cookie: chatCustomer.cookie, body: orderPayload() });
  assert.equal(created.status, 201, created.text);
  const orderId = created.data.order.id;

  const askCustomer = (message) =>
    client.call("POST", "/api/chat", { cookie: chatCustomer.cookie, ip: nextIp(), body: { message } });
  const askVendor = (message, cookie = chatVendor.cookie) =>
    client.call("POST", "/api/chat", { cookie, ip: nextIp(), body: { message } });

  const customerHello = await askCustomer("hi");
  assert.equal(customerHello.status, 200);
  assert.match(customerHello.data.reply, /^Hi Chat!/);
  assert.match(customerHello.data.reply, /1 active pickup/);

  const trackOwn = await askCustomer("Track my pickup");
  assert.equal(trackOwn.data.intent, "track");
  assert.equal(trackOwn.data.card.type, "order");
  assert.equal(trackOwn.data.card.id, orderId);
  assert.equal(trackOwn.data.card.status, "new");
  assert.equal(trackOwn.data.card.amount, SAMPLE_AMOUNT);
  assert.equal(trackOwn.data.card.paymentStatus, "unpaid");
  assert.ok(trackOwn.data.reply.includes(orderId));
  assert.equal(
    trackOwn.data.card.actions.find((action) => action.primary).href,
    `pages/customer/order-confirmation.html?order=${orderId}`
  );

  const cancelOwn = await askCustomer("cancel my pickup");
  assert.equal(cancelOwn.data.intent, "cancel");
  assert.ok(cancelOwn.data.reply.includes(orderId));
  assert.ok(cancelOwn.data.quickReplies.some((item) => item.href === "pages/customer/history.html"));

  const stranger = await client.signup("customer", "chat.stranger@example.com", "Chat Stranger");
  const strangerAsk = await client.call("POST", "/api/chat", {
    cookie: stranger.cookie,
    ip: nextIp(),
    body: { message: `status ${orderId}` },
  });
  assert.equal(strangerAsk.data.intent, "track");
  assert.equal(strangerAsk.data.card, undefined, "another customer must not see the order card");
  assert.match(strangerAsk.data.reply, /couldn't find/i);

  const accept = await client.call("POST", `/api/orders/${orderId}/accept`, { cookie: chatVendor.cookie });
  assert.equal(accept.status, 200, accept.text);

  const trackAccepted = await askCustomer(`status ${orderId}`);
  assert.equal(trackAccepted.data.intent, "track");
  assert.equal(trackAccepted.data.card.status, "accepted");
  assert.equal(trackAccepted.data.card.vendorName, "Chatterjee Recycling");
  assert.match(trackAccepted.data.reply, /Chatterjee Recycling accepted/);
  assert.equal(
    trackAccepted.data.card.actions.find((action) => action.primary).href,
    `pages/customer/tracking.html?order=${orderId}`
  );

  /* --- Signed-in vendor context --- */
  const vendorHello = await askVendor("hi");
  assert.match(vendorHello.data.reply, /Hi Chatterjee Recycling!/);
  assert.match(vendorHello.data.reply, /board/i);

  const board = await askVendor("Show my board");
  assert.equal(board.data.intent, "vendor");
  assert.equal(board.data.card.type, "vendor");
  assert.equal(board.data.card.stats.length, 4);
  assert.ok(board.data.card.activeOrders.some((order) => order.id === orderId && order.status === "accepted"));
  assert.ok(board.data.quickReplies.length >= 2);

  const vendorBook = await askVendor("Book a pickup");
  assert.equal(vendorBook.data.intent, "book");
  assert.match(vendorBook.data.reply, /Vendors don't book pickups/i);

  const vendorPay = await askVendor("How does payout work?");
  assert.equal(vendorPay.data.intent, "payment");
  assert.match(vendorPay.data.reply, /you pay the customer/i);
  assert.match(vendorPay.data.reply, /demo mode/i, "demo mode should be clearly labelled when Razorpay keys are absent");
  assert.ok(vendorPay.data.quickReplies.some((item) => item.href === "pages/vendor/dashboard.html"));
  assert.ok(
    !vendorPay.data.quickReplies.some((item) => String(item.href || "").includes("payment.html")),
    "no payment desk link before arrival"
  );

  const enRoute = await client.call("POST", `/api/orders/${orderId}/status`, {
    cookie: chatVendor.cookie,
    body: { status: "en_route" },
  });
  assert.equal(enRoute.status, 200, enRoute.text);
  const arrived = await client.call("POST", `/api/orders/${orderId}/status`, {
    cookie: chatVendor.cookie,
    body: { status: "arrived" },
  });
  assert.equal(arrived.status, 200, arrived.text);

  const trackArrived = await askCustomer(`status ${orderId}`);
  assert.equal(trackArrived.data.card.status, "arrived");
  assert.equal(trackArrived.data.card.handoverVerified, false);
  assert.match(trackArrived.data.reply, /arrived for/i);
  assert.match(trackArrived.data.reply, /handover OTP/i);

  const vendorPayArrived = await askVendor("How does payout work?");
  assert.ok(
    !vendorPayArrived.data.quickReplies.some((item) => String(item.href || "").includes("payment.html")),
    "payment desk stays locked until the handover OTP is verified"
  );
  assert.ok(vendorPayArrived.data.quickReplies.some((item) => item.href === "pages/vendor/dashboard.html"));
  assert.ok(vendorPayArrived.data.reply.includes(orderId));
  assert.match(vendorPayArrived.data.reply, /handover OTP/i);

  const vendorTrack = await askVendor(`status ${orderId}`);
  assert.equal(vendorTrack.data.intent, "track");
  assert.equal(vendorTrack.data.card.id, orderId);
  assert.equal(vendorTrack.data.card.status, "arrived");
  assert.equal(vendorTrack.data.card.handoverVerified, false);
  assert.equal(
    vendorTrack.data.card.actions.find((action) => action.primary).href,
    "pages/vendor/dashboard.html",
    "vendor is sent to the board to verify the OTP first"
  );

  const chatCustomerView = await client.call("GET", `/api/orders/${orderId}`, { cookie: chatCustomer.cookie });
  const chatOtp = chatCustomerView.data.order.handoverOtp;
  assert.match(chatOtp, /^\d{6}$/);
  const chatVerify = await client.call("POST", `/api/orders/${orderId}/verify-otp`, {
    cookie: chatVendor.cookie,
    body: { otp: chatOtp },
  });
  assert.equal(chatVerify.status, 200, chatVerify.text);

  const trackVerified = await askCustomer(`status ${orderId}`);
  assert.equal(trackVerified.data.card.handoverVerified, true);
  assert.match(trackVerified.data.reply, /OTP is verified/i);

  const vendorPayVerified = await askVendor("How does payout work?");
  assert.ok(
    vendorPayVerified.data.quickReplies.some((item) => item.href === `pages/vendor/payment.html?order=${orderId}`),
    "verified orders link straight to the payment desk"
  );
  const vendorTrackVerified = await askVendor(`status ${orderId}`);
  assert.equal(vendorTrackVerified.data.card.handoverVerified, true);
  assert.equal(
    vendorTrackVerified.data.card.actions.find((action) => action.primary).href,
    `pages/vendor/payment.html?order=${orderId}`
  );

  /* A different vendor must not resolve the assigned order. */
  const otherVendor = await client.login("vendor", "vendor@scrapuncle.in", "Scrap@1234");
  assert.equal(otherVendor.status, 200);
  const otherVendorTrack = await client.call("POST", "/api/chat", {
    cookie: otherVendor.cookie,
    ip: nextIp(),
    body: { message: `status ${orderId}` },
  });
  assert.equal(otherVendorTrack.data.intent, "track");
  assert.equal(otherVendorTrack.data.card, undefined);
  assert.match(otherVendorTrack.data.reply, /couldn't find/i);

  /* Unassigned preview: the first name and masked area only, never the full address. */
  const secondOrder = await client.call("POST", "/api/orders", {
    cookie: chatCustomer.cookie,
    body: orderPayload({ pickupSlot: "11:00 - 1:00 PM" }),
  });
  assert.equal(secondOrder.status, 201, secondOrder.text);
  const preview = await askVendor(`status ${secondOrder.data.order.id}`);
  assert.equal(preview.data.intent, "track");
  assert.equal(preview.data.card.type, "order");
  assert.equal(preview.data.card.customerName, "Chat");
  const previewJson = JSON.stringify(preview.data.card);
  assert.ok(!previewJson.includes(SAMPLE_ADDRESS), "chat card must not leak the full pickup address");
  assert.ok(!previewJson.includes("Flat 4B"));
  assert.ok(!previewJson.includes("chat.customer@example.com"));
  assert.equal(preview.data.card.actions.find((action) => action.primary).href, "pages/vendor/dashboard.html");

  /* --- Chat rate limits: per IP for guests, per user when signed in --- */
  const limitIp = "198.51.100.50";
  for (let index = 0; index < 30; index++) {
    const allowed = await chat("hi", { ip: limitIp });
    assert.equal(allowed.status, 200, `guest chat request ${index + 1} should succeed`);
  }
  const blockedGuest = await chat("hi", { ip: limitIp });
  assert.equal(blockedGuest.status, 429);
  assert.ok(blockedGuest.data.retryAfter > 0);
  assert.ok(blockedGuest.headers.get("retry-after"));

  const limitUser = await client.signup("customer", "chat.limit@example.com", "Chat Limit");
  for (let index = 0; index < 30; index++) {
    const allowed = await client.call("POST", "/api/chat", {
      cookie: limitUser.cookie,
      ip: nextIp(),
      body: { message: "hi" },
    });
    assert.equal(allowed.status, 200, `signed-in chat request ${index + 1} should succeed`);
  }
  const blockedUser = await client.call("POST", "/api/chat", {
    cookie: limitUser.cookie,
    ip: nextIp(),
    body: { message: "hi" },
  });
  assert.equal(blockedUser.status, 429);
  assert.ok(blockedUser.data.retryAfter > 0);
  const guestStillAllowed = await chat("hi", { ip: "198.51.100.51" });
  assert.equal(guestStillAllowed.status, 200, "authenticated rate limits must not block guests");
});

test("Razorpay-configured server: demo blocked, signature checks and webhook completion", async () => {
  const webhookSecret = "test_webhook_secret_123";
  const keySecret = "test_key_secret_456";
  const configured = await startServer({
    NODE_ENV: "test",
    RAZORPAY_KEY_ID: "rzp_test_fakeKeyId",
    RAZORPAY_KEY_SECRET: keySecret,
    RAZORPAY_WEBHOOK_SECRET: webhookSecret,
  });
  const api = makeClient(configured.base);

  try {
    const health = await api.call("GET", "/api/health");
    assert.equal(health.data.razorpayEnabled, true);
    const config = await api.call("GET", "/api/config");
    assert.equal(config.data.razorpayEnabled, true);
    assert.equal(config.data.razorpayKeyId, "rzp_test_fakeKeyId");
    assert.ok(!JSON.stringify(config.data).includes(keySecret), "secret key must never reach the client");

    const customer = await api.signup("customer", "rzp.customer@example.com", "Rzp Customer");
    const vendor = await api.signup("vendor", "rzp.vendor@example.com", "Rzp Vendor");

    async function arrivedOrder() {
      const created = await api.call("POST", "/api/orders", { cookie: customer.cookie, body: orderPayload() });
      assert.equal(created.status, 201, created.text);
      const id = created.data.order.id;
      assert.equal((await api.call("POST", `/api/orders/${id}/accept`, { cookie: vendor.cookie })).status, 200);
      assert.equal((await api.call("POST", `/api/orders/${id}/status`, { cookie: vendor.cookie, body: { status: "arrived" } })).status, 200);
      const detail = await api.call("GET", `/api/orders/${id}`, { cookie: customer.cookie });
      const otp = detail.data.order.handoverOtp;
      assert.match(otp, /^\d{6}$/);
      const verify = await api.call("POST", `/api/orders/${id}/verify-otp`, { cookie: vendor.cookie, body: { otp } });
      assert.equal(verify.status, 200, verify.text);
      assert.equal(verify.data.order.handoverVerified, true);
      return { id, amount: created.data.order.amount };
    }

    const first = await arrivedOrder();

    const demoBlocked = await api.call("POST", `/api/orders/${first.id}/payment/demo`, {
      cookie: vendor.cookie,
      body: { method: "UPI" },
    });
    assert.equal(demoBlocked.status, 403);
    assert.match(demoBlocked.data.error, /Razorpay is configured/i);

    /* Attach a Razorpay order id as the create-order handler would. */
    const db = new DatabaseSync(configured.dbFile);
    db.exec("PRAGMA busy_timeout = 5000;");
    db.prepare("UPDATE orders SET razorpay_order_id = ?, payment_status = 'pending' WHERE id = ?").run("order_FAKEWEBHOOK1", first.id);
    const expectedPaise = Math.round(first.amount * 100);

    const badSignature = await api.call("POST", `/api/orders/${first.id}/payment/verify`, {
      cookie: vendor.cookie,
      body: { razorpay_order_id: "order_FAKEWEBHOOK1", razorpay_payment_id: "pay_FAKE1", razorpay_signature: "deadbeef" },
    });
    assert.equal(badSignature.status, 400);
    assert.match(badSignature.data.error, /signature/i);

    const mismatchOrder = await api.call("POST", `/api/orders/${first.id}/payment/verify`, {
      cookie: vendor.cookie,
      body: { razorpay_order_id: "order_OTHER", razorpay_payment_id: "pay_FAKE1", razorpay_signature: "deadbeef" },
    });
    assert.equal(mismatchOrder.status, 400);

    /* Webhook: missing / invalid signatures are rejected. */
    const payload = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_FAKE1",
            order_id: "order_FAKEWEBHOOK1",
            amount: expectedPaise,
            status: "captured",
            method: "upi",
            notes: { orderId: first.id },
          },
        },
      },
    });
    const noSig = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json" },
      rawBody: payload,
    });
    assert.equal(noSig.status, 400);

    const wrongSig = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": "bad" },
      rawBody: payload,
    });
    assert.equal(wrongSig.status, 400);

    /* Webhook for a different Razorpay order must not settle this order. */
    const mismatchPayload = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_FAKE2",
            order_id: "order_OTHER_ORDER",
            amount: expectedPaise,
            status: "captured",
            method: "upi",
            notes: { orderId: first.id },
          },
        },
      },
    });
    const mismatchSig = crypto.createHmac("sha256", webhookSecret).update(mismatchPayload).digest("hex");
    const mismatchWebhook = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": mismatchSig },
      rawBody: mismatchPayload,
    });
    assert.equal(mismatchWebhook.status, 200);
    const stillPending = await api.call("GET", `/api/orders/${first.id}`, { cookie: customer.cookie });
    assert.equal(stillPending.data.order.status, "arrived");
    assert.notEqual(stillPending.data.order.paymentStatus, "paid");

    /* Wrong amount must not settle the order. */
    const shortPayload = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_FAKE3",
            order_id: "order_FAKEWEBHOOK1",
            amount: expectedPaise - 100,
            status: "captured",
            method: "upi",
            notes: { orderId: first.id },
          },
        },
      },
    });
    const shortSig = crypto.createHmac("sha256", webhookSecret).update(shortPayload).digest("hex");
    const shortWebhook = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": shortSig },
      rawBody: shortPayload,
    });
    assert.equal(shortWebhook.status, 200);
    const stillNotPaid = await api.call("GET", `/api/orders/${first.id}`, { cookie: customer.cookie });
    assert.notEqual(stillNotPaid.data.order.paymentStatus, "paid");

    /* Valid signed webhook completes the order. */
    const goodSig = crypto.createHmac("sha256", webhookSecret).update(payload).digest("hex");
    const goodHook = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": goodSig },
      rawBody: payload,
    });
    assert.equal(goodHook.status, 200);
    assert.equal(goodHook.data.received, true);

    const completed = await api.call("GET", `/api/orders/${first.id}`, { cookie: customer.cookie });
    assert.equal(completed.data.order.status, "completed");
    assert.equal(completed.data.order.paymentStatus, "paid");
    assert.equal(completed.data.order.paymentId, "pay_FAKE1");
    assert.match(completed.data.order.paymentMethod, /RAZORPAY|Razorpay/i);
    assert.ok(completed.data.order.completedAt);

    /* Duplicate webhook is idempotent. */
    const duplicate = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": goodSig },
      rawBody: payload,
    });
    assert.equal(duplicate.status, 200);
    const afterDuplicate = await api.call("GET", `/api/orders/${first.id}`, { cookie: customer.cookie });
    assert.equal(afterDuplicate.data.order.paymentId, "pay_FAKE1");
    assert.equal(afterDuplicate.data.order.completedAt, completed.data.order.completedAt);

    /* payment.failed marks a pending payment as failed and notifies the vendor. */
    const second = await arrivedOrder();
    db.prepare("UPDATE orders SET razorpay_order_id = ?, payment_status = 'pending' WHERE id = ?").run("order_FAKEWEBHOOK2", second.id);
    db.close();
    const failedPayload = JSON.stringify({
      event: "payment.failed",
      payload: {
        payment: {
          entity: {
            id: "pay_FAIL1",
            order_id: "order_FAKEWEBHOOK2",
            amount: Math.round(second.amount * 100),
            status: "failed",
            notes: { orderId: second.id },
          },
        },
      },
    });
    const failedSig = crypto.createHmac("sha256", webhookSecret).update(failedPayload).digest("hex");
    const failedHook = await api.call("POST", "/api/webhooks/razorpay", {
      headers: { "Content-Type": "application/json", "X-Razorpay-Signature": failedSig },
      rawBody: failedPayload,
    });
    assert.equal(failedHook.status, 200);
    const failedOrder = await api.call("GET", `/api/orders/${second.id}`, { cookie: customer.cookie });
    assert.equal(failedOrder.data.order.paymentStatus, "failed");
    assert.equal(failedOrder.data.order.status, "arrived");
    const vendorNotes = await api.call("GET", "/api/notifications", { cookie: vendor.cookie });
    assert.ok(vendorNotes.data.notifications.some((item) => item.type === "payment_failed" && item.orderId === second.id));

    /* With Razorpay enabled, cash remains a real fallback on an arrived order. */
    const cash = await api.call("POST", `/api/orders/${second.id}/payment/cash`, { cookie: vendor.cookie });
    assert.equal(cash.status, 200);
    assert.equal(cash.data.order.paymentStatus, "paid-cash");
    assert.equal(cash.data.order.status, "completed");
  } finally {
    await configured.stop();
  }
});
