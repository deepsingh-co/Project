/* Vendor payment demo — uses Razorpay when a real key is configured, and
   otherwise records a clearly labelled demo payment so the flow still works. */

const RAZORPAY_KEY = "YOUR_KEY_HERE";
let payableAmount = 500;

function readJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch (error) {
    return fallback;
  }
}

function setStatus(message, state) {
  const status = document.getElementById("payStatus");
  if (!status) return;
  status.textContent = message;
  status.dataset.state = state || "";
}

function currentOrder() {
  const last = readJSON("scrapuncle.lastOrder", null);
  if (last) return last;
  const orders = readJSON("scrapuncle.orders", []);
  return Array.isArray(orders) && orders.length ? orders[0] : null;
}

function openTab(tabId) {
  const tabs = document.querySelectorAll(".tab");
  const contents = document.querySelectorAll(".tab-content");

  tabs.forEach((tab) => {
    const active = tab.getAttribute("onclick")?.includes(`'${tabId}'`) || false;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  contents.forEach((content) => content.classList.toggle("active", content.id === tabId));
  setStatus("");
}

function markOrderPaid(method) {
  const order = currentOrder();
  if (!order) return;
  order.payment = { method, status: "paid-demo", at: new Date().toISOString() };
  try {
    localStorage.setItem("scrapuncle.lastOrder", JSON.stringify(order));
    const orders = readJSON("scrapuncle.orders", []);
    const match = orders.find((item) => item.id === order.id);
    if (match) {
      match.payment = order.payment;
      localStorage.setItem("scrapuncle.orders", JSON.stringify(orders));
    }
  } catch (error) {
    /* Demo payment still reports success in the UI. */
  }
}

function recordDemoPayment(label) {
  markOrderPaid(label);
  setStatus(
    `Demo payment of ₹${payableAmount.toFixed(2)} recorded via ${label}. Add a Razorpay key for live checkout.`,
    "success"
  );
}

function payWithRazorpay(type) {
  const keyConfigured = RAZORPAY_KEY && !RAZORPAY_KEY.startsWith("YOUR_");

  if (!keyConfigured || typeof Razorpay !== "function") {
    recordDemoPayment(type);
    return;
  }

  const checkout = new Razorpay({
    key: RAZORPAY_KEY,
    amount: Math.round(payableAmount * 100),
    currency: "INR",
    name: "Scrap Uncle",
    description: type,
    handler(response) {
      markOrderPaid(type);
      setStatus(`${type} successful. Payment ID: ${response.razorpay_payment_id}`, "success");
    },
    theme: { color: "#1fc45f" },
  });

  checkout.on("payment.failed", (response) => {
    setStatus(`Payment failed: ${response.error.description}`, "error");
  });

  checkout.open();
}

document.addEventListener("DOMContentLoaded", () => {
  const order = currentOrder();
  const stored = Number(localStorage.getItem("scrapAmount") || 0);
  payableAmount = Number(order?.amount) || stored || 500;

  const amountNode = document.getElementById("amountDisplay");
  if (amountNode) amountNode.textContent = `₹${payableAmount.toFixed(2)}`;

  const note = document.getElementById("amountNote");
  if (note) {
    note.textContent = order
      ? `Order ${order.id} · ${order.customer || "Customer"}`
      : "No live order found — showing the demo amount";
  }

  document.getElementById("upiPayBtn").addEventListener("click", () => {
    const upi = document.getElementById("upiId").value.trim();
    if (!/^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(upi)) {
      setStatus("Enter a valid UPI ID, for example name@upi.", "error");
      document.getElementById("upiId").focus();
      return;
    }
    payWithRazorpay("UPI Payment");
  });

  document.getElementById("cardPayBtn").addEventListener("click", () => {
    const number = document.getElementById("cardNumber").value.replace(/\s+/g, "");
    const expiry = document.getElementById("cardExpiry").value.trim();
    const cvv = document.getElementById("cardCvv").value.trim();

    if (!/^\d{13,19}$/.test(number)) {
      setStatus("Enter a valid card number (13–19 digits).", "error");
      document.getElementById("cardNumber").focus();
      return;
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) {
      setStatus("Enter the expiry date as MM/YY.", "error");
      document.getElementById("cardExpiry").focus();
      return;
    }
    if (!/^\d{3,4}$/.test(cvv)) {
      setStatus("Enter a 3 or 4 digit CVV.", "error");
      document.getElementById("cardCvv").focus();
      return;
    }
    payWithRazorpay("Card Payment");
  });

  document.getElementById("walletPayBtn").addEventListener("click", () => {
    const wallet = document.getElementById("walletProvider").value;
    if (!wallet) {
      setStatus("Choose a wallet to continue.", "error");
      document.getElementById("walletProvider").focus();
      return;
    }
    payWithRazorpay(`${wallet} Payment`);
  });
});

function cashOnDelivery() {
  markOrderPaid("Cash on Delivery");
  setStatus("COD confirmed — the vendor will pay the customer in cash at pickup.", "success");
}
