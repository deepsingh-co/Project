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
  assert.equal(customerView.data.order.vendorPhone, "+91 98111 22222");
  assert.equal(customerView.data.order.vendorLat, null);

  const vendorView = await client.call("GET", `/api/orders/${order.id}`, { cookie: vendor2.cookie });
  assert.equal(vendorView.data.order.address, SAMPLE_ADDRESS);
  assert.equal(vendorView.data.order.note, "Ring the bell twice");
  assert.equal(vendorView.data.order.customerName, "Meera Sharma");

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
