/* Pickup scheduling — validates the date, slot, and address, then saves the
   placed order for the confirmation screen and the vendor dashboard. */

let selectedSlot = null;

function todayStamp() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function setStatus(message, state) {
  const status = document.getElementById("slotStatus");
  if (!status) return;
  status.textContent = message;
  status.dataset.state = state || "";
}

function customerNameFrom(email) {
  if (!email) return "Guest customer";
  const local = email.split("@")[0].replace(/[._-]+/g, " ").trim();
  return local.replace(/\b\w/g, (letter) => letter.toUpperCase()) || "Guest customer";
}

function readJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch (error) {
    return fallback;
  }
}

function placeOrder(pickupDate) {
  const session = readJSON("scrapuncle.user", null);
  const items = readJSON("scrapuncle.cart", []);
  const amount = Number(localStorage.getItem("scrapAmount") || 0);

  const order = {
    id: "SU-" + String(Date.now()).slice(-6),
    customer: customerNameFrom(session?.email),
    email: session?.email || "",
    date: pickupDate,
    time: selectedSlot,
    address: document.getElementById("pickupAddress").value.trim(),
    amount: Number.isFinite(amount) ? amount : 0,
    items: Array.isArray(items) ? items : [],
    status: "new",
    createdAt: new Date().toISOString(),
  };

  const orders = readJSON("scrapuncle.orders", []);
  orders.unshift(order);
  try {
    localStorage.setItem("scrapuncle.orders", JSON.stringify(orders.slice(0, 30)));
    localStorage.setItem("scrapuncle.lastOrder", JSON.stringify(order));
  } catch (error) {
    /* The confirmation screen still reads the individual pickup keys. */
  }

  return order;
}

function confirmSlot() {
  const dateField = document.getElementById("pickupDate");
  const addressField = document.getElementById("pickupAddress");
  const pickupDate = dateField.value;
  const address = addressField.value.trim();
  const amount = Number(localStorage.getItem("scrapAmount") || 0);

  if (!pickupDate) {
    setStatus("Choose a pickup date to continue.", "error");
    dateField.focus();
    return;
  }
  if (pickupDate < todayStamp()) {
    setStatus("Pickup date cannot be in the past.", "error");
    dateField.focus();
    return;
  }
  if (!selectedSlot) {
    setStatus("Choose a time slot for the pickup.", "error");
    document.querySelector(".slot-card")?.focus();
    return;
  }
  if (address.length < 8) {
    setStatus("Enter a full pickup address (at least 8 characters).", "error");
    addressField.focus();
    return;
  }
  if (!(amount > 0)) {
    setStatus("Your cart is empty. Choose scrap items first.", "error");
    window.setTimeout(() => {
      window.location.href = "scrap-selection.html";
    }, 900);
    return;
  }

  try {
    localStorage.setItem("pickupDate", pickupDate);
    localStorage.setItem("pickupTime", selectedSlot);
    localStorage.setItem("pickupAddress", address);
    localStorage.setItem("pickupNote", address);
  } catch (error) {
    /* Storage is required for the next step; surface a message instead. */
    setStatus("Your browser could not save the pickup. Check storage settings.", "error");
    return;
  }

  placeOrder(pickupDate);
  window.location.href = "order-confirmation.html";
}

document.addEventListener("DOMContentLoaded", () => {
  const amount = Number(localStorage.getItem("scrapAmount") || 0);
  const amountNode = document.getElementById("amountDisplay");
  if (amountNode) amountNode.textContent = amount.toFixed(2);

  const dateField = document.getElementById("pickupDate");
  if (dateField) {
    dateField.min = todayStamp();
    dateField.value = todayStamp();
  }

  document.querySelectorAll(".slot-card").forEach((slot) => {
    slot.addEventListener("click", () => {
      document.querySelectorAll(".slot-card").forEach((other) => {
        other.classList.remove("selected");
        other.setAttribute("aria-pressed", "false");
      });
      slot.classList.add("selected");
      slot.setAttribute("aria-pressed", "true");
      selectedSlot = (slot.querySelector("span")?.textContent || slot.textContent).trim();
      setStatus("");
    });
  });
});
