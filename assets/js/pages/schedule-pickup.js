/* Pickup scheduling — validates the date, slot, address and cart, then
   creates the order on the server so it appears instantly on vendor boards. */

(() => {
  "use strict";

  const SERVICE_CHARGE = 10;
  const CART_KEY = "scrapuncle.cart";
  let selectedSlot = null;
  let submitting = false;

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

  function readCart() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function cartTotal(items) {
    const subtotal = items.reduce((sum, item) => sum + (Number(item.cost) || 0), 0);
    return subtotal > 0 ? subtotal + SERVICE_CHARGE : 0;
  }

  function optionalCoords() {
    if (!navigator.geolocation) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(null), 2500);
      navigator.geolocation.getCurrentPosition(
        (position) => {
          window.clearTimeout(timer);
          resolve({
            lat: Number(position.coords.latitude.toFixed(6)),
            lng: Number(position.coords.longitude.toFixed(6)),
          });
        },
        () => {
          window.clearTimeout(timer);
          resolve(null);
        },
        { enableHighAccuracy: true, maximumAge: 60000, timeout: 2200 }
      );
    });
  }

  function setBusy(button, busy) {
    if (!button) return;
    const label = button.querySelector(".btn-label");
    if (busy) {
      button.dataset.original = label ? label.textContent : "";
      button.disabled = true;
      if (label) label.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>Booking pickup…`;
    } else {
      button.disabled = false;
      if (label && button.dataset.original) label.textContent = button.dataset.original;
    }
  }

  async function confirmSlot() {
    if (submitting) return;
    const button = document.querySelector("[data-confirm-slot]");
    const dateField = document.getElementById("pickupDate");
    const addressField = document.getElementById("pickupAddress");
    const noteField = document.getElementById("pickupNote");
    const pickupDate = dateField.value;
    const address = addressField.value.trim();
    const note = noteField ? noteField.value.trim() : "";
    const items = readCart();
    const amount = cartTotal(items);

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
    if (!(amount > 0) || !items.length) {
      setStatus("Your cart is empty. Choose scrap items first.", "error");
      window.setTimeout(() => {
        window.location.href = "scrap-selection.html";
      }, 900);
      return;
    }

    submitting = true;
    setBusy(button, true);
    setStatus("Finding the nearest verified vendors…", "");

    try {
      const coords = await optionalCoords();
      const payload = await window.SU.api("/orders", {
        method: "POST",
        body: {
          pickupDate,
          pickupSlot: selectedSlot,
          address,
          note,
          items: items.map((item) => ({
            name: String(item.name || "").slice(0, 70),
            weight: Number(item.weight),
            rate: Number(item.rate),
          })),
          ...(coords ? { pickupLat: coords.lat, pickupLng: coords.lng } : {}),
        },
      });

      const orderId = payload?.order?.id;
      try {
        localStorage.removeItem(CART_KEY);
        localStorage.removeItem("scrapAmount");
        localStorage.removeItem("pickupDate");
        localStorage.removeItem("pickupTime");
        localStorage.removeItem("pickupAddress");
        localStorage.removeItem("pickupNote");
        if (orderId) localStorage.setItem("scrapuncle.lastOrderId", orderId);
      } catch (error) {
        /* The order is already saved server-side. */
      }

      setStatus("Pickup requested. Vendors have been notified.", "success");
      window.location.href = `order-confirmation.html${orderId ? `?order=${encodeURIComponent(orderId)}` : ""}`;
    } catch (error) {
      submitting = false;
      setBusy(button, false);
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", "schedule-pickup.html"));
        return;
      }
      if (error?.status === 429 && error.retryAfter) {
        setStatus(`${error.message} Try again in about ${error.retryAfter} seconds.`, "error");
        return;
      }
      setStatus(error?.message || "Could not place the pickup. Please try again.", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    try {
      await window.SU.requireAuth("customer");
    } catch (error) {
      if (error?.status === 0) setStatus(error.message, "error");
      return;
    }

    const amount = cartTotal(readCart());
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

    document.querySelector("[data-confirm-slot]")?.addEventListener("click", confirmSlot);
  });
})();
