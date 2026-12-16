import crypto from "node:crypto";
import { config, razorpayEnabled } from "./config.js";

const API_BASE = "https://api.razorpay.com/v1";

function authHeader() {
  return `Basic ${Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString("base64")}`;
}

async function razorpayRequest(path, { method = "GET", body } = {}) {
  if (!razorpayEnabled) {
    const error = new Error("Razorpay is not configured.");
    error.status = 503;
    throw error;
  }
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: authHeader(),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12_000),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = data?.error?.description || data?.error?.message || `Razorpay request failed (${response.status}).`;
    const error = new Error(message);
    error.status = 502;
    error.razorpayStatus = response.status;
    throw error;
  }
  return data;
}

export function isRazorpayConfigured() {
  return razorpayEnabled;
}

export function publicRazorpayConfig() {
  return {
    razorpayEnabled,
    razorpayKeyId: razorpayEnabled ? config.razorpayKeyId : null,
  };
}

export async function createRazorpayOrder({ amountRupees, receipt, notes }) {
  const amountPaise = Math.round(Number(amountRupees) * 100);
  if (!(amountPaise >= 100)) {
    const error = new Error("Payment amount must be at least ₹1.00.");
    error.status = 400;
    throw error;
  }
  return razorpayRequest("/orders", {
    method: "POST",
    body: {
      amount: amountPaise,
      currency: "INR",
      receipt: String(receipt).slice(0, 40),
      notes: notes || {},
      payment_capture: 1,
    },
  });
}

export async function fetchRazorpayPayment(paymentId) {
  return razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`);
}

export function verifyPaymentSignature({ razorpayOrderId, razorpayPaymentId, signature }) {
  if (!config.razorpayKeySecret) return false;
  const expected = crypto
    .createHmac("sha256", config.razorpayKeySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const givenBuf = Buffer.from(String(signature || ""), "utf8");
  return expectedBuf.length === givenBuf.length && crypto.timingSafeEqual(expectedBuf, givenBuf);
}

export function verifyWebhookSignature(rawBody, signature) {
  if (!config.razorpayWebhookSecret) return false;
  const expected = crypto
    .createHmac("sha256", config.razorpayWebhookSecret)
    .update(rawBody)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const givenBuf = Buffer.from(String(signature || ""), "utf8");
  return expectedBuf.length === givenBuf.length && crypto.timingSafeEqual(expectedBuf, givenBuf);
}
