/* Order confirmation — loads the placed order from the server (by ?order=
   or the most recent pickup) and keeps the status badge live. */

(() => {
  "use strict";

  let currentOrderId = null;

  function setText(id, value) {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  }

  function setStatus(message, state) {
    const node = document.getElementById("confirmStatus");
    if (!node) return;
    node.textContent = message;
    node.dataset.state = state || "";
  }

  function renderBadge(order) {
    const badge = document.getElementById("orderStatusBadge");
    if (!badge) return;
    const meta = window.SU.statusMeta(order.status);
    badge.className = `badge ${meta.badge}`;
    badge.textContent = order.status === "new" ? "Confirmed · awaiting vendor" : meta.label;
  }

  function renderCopy(order) {
    const title = document.getElementById("confirmTitle");
    const lede = document.getElementById("confirmLede");
    if (order.status === "new") {
      if (title) title.innerHTML = "Your pickup is <em>locked in.</em>";
      if (lede) lede.textContent = "A verified vendor will arrive in your chosen window and pay you on the spot. We've alerted nearby vendors.";
    } else if (order.status === "accepted") {
      if (title) title.innerHTML = "A vendor is <em>on the job.</em>";
      if (lede) lede.textContent = `${order.vendorBusinessName || order.vendorName || "Your vendor"} accepted your pickup. Follow their live location until they arrive — your handover OTP is ready below.`;
    } else if (order.status === "en_route") {
      if (title) title.innerHTML = "Your vendor is <em>on the way.</em>";
      if (lede) lede.textContent = `${order.vendorBusinessName || order.vendorName || "Your vendor"} is heading to your address. Watch the live route on the tracking page, and keep your handover OTP ready below.`;
    } else if (order.status === "arrived") {
      if (title) title.innerHTML = "Your vendor has <em>arrived.</em>";
      if (lede) {
        lede.textContent = order.handoverVerified
          ? "Your handover OTP is verified. The vendor will weigh your scrap and settle the payout at your door."
          : "Keep your scrap ready and share the handover OTP below. The vendor will weigh it and settle the payout at your door.";
      }
    } else if (order.status === "completed") {
      const paid = window.SU.money(order.finalAmount ?? order.amount);
      if (title) title.innerHTML = "Pickup complete. <em>You've been paid.</em>";
      if (lede) lede.textContent = `${paid} was settled for this pickup. The receipt is saved in your order history.`;
    } else if (order.status === "cancelled") {
      if (title) title.innerHTML = "This pickup was <em>cancelled.</em>";
      if (lede) lede.textContent = "No vendor was assigned. You can book a new pickup any time.";
    }
  }

  function renderHandover(order) {
    const wrap = document.getElementById("confirmHandover");
    const body = document.getElementById("confirmHandoverBody");
    const pill = document.getElementById("confirmHandoverPill");
    const kicker = document.getElementById("confirmHandoverKicker");
    const title = document.getElementById("confirmHandoverTitle");
    if (!wrap || !body) return;
    const SU = window.SU;
    const display = order.vendorBusinessName || order.vendorName || "";
    const hasVendor = Boolean(order.vendorId && display);
    const cancelled = order.status === "cancelled";
    wrap.hidden = false;

    if (order.handoverVerified) {
      wrap.dataset.state = "verified";
      if (pill) pill.textContent = "Verified";
      if (kicker) kicker.textContent = "Handover verified";
      if (title) title.textContent = "Your partner & handover code";
      body.innerHTML = `
        <div class="confirm-handover-row">
          <span class="confirm-handover-badge is-verified" aria-hidden="true">${SU.icon("check-circle")}</span>
          <div>
            <strong>Payment unlocked${hasVendor ? ` with ${SU.escapeHtml(display)}` : ""}</strong>
            <p>Your handover OTP was verified at the door. ${order.status === "completed" ? "This pickup is complete — your receipt is saved in My orders." : "The payout settles at your door."}</p>
          </div>
        </div>`;
      return;
    }

    const otp = typeof order.handoverOtp === "string" ? order.handoverOtp : "";
    const active = hasVendor && /^\d{6}$/.test(otp) && ["accepted", "en_route", "arrived"].includes(order.status);
    if (active) {
      wrap.dataset.state = "active";
      if (pill) pill.textContent = "Ready";
      if (kicker) kicker.textContent = "Handover OTP";
      if (title) title.textContent = "Your partner & handover code";
      const rating = Number(order.vendorRating || 0);
      const count = Number(order.vendorRatingCount || 0);
      const ratingText =
        count > 0
          ? `${SU.ratingMeter(rating, {
              small: true,
              label: `Rated ${rating.toFixed(1)} out of 5 from ${count} review${count === 1 ? "" : "s"}`,
            })}<span>${rating.toFixed(1)} · ${count} review${count === 1 ? "" : "s"}</span>`
          : `${SU.ratingMeter(0, { small: true, label: "No reviews yet" })}<span>New partner</span>`;
      const phone = String(order.vendorPhone || "");
      const contact = phone
        ? `<a class="confirm-partner-call" href="tel:${SU.escapeHtml(phone.replace(/[^\d+]/g, ""))}">${SU.icon("phone")} ${SU.escapeHtml(phone)}</a>`
        : "";
      const digits = otp.split("");
      const digitSpans = (list) => list.map((digit) => `<span class="confirm-otp-digit" aria-hidden="true">${digit}</span>`).join("");
      body.innerHTML = `
        <div class="confirm-partner">
          <div class="confirm-partner-main">
            <strong>${SU.escapeHtml(display)}</strong>
            <span class="confirm-partner-rating">${ratingText}</span>
          </div>
          ${contact}
        </div>
        <div class="confirm-otp-wrap">
          <span class="sr-only">Your handover OTP is ${digits.join(" ")}.</span>
          <div class="confirm-otp-digits" aria-hidden="true">
            <span class="confirm-otp-group">${digitSpans(digits.slice(0, 3))}</span>
            <span class="confirm-otp-sep"></span>
            <span class="confirm-otp-group">${digitSpans(digits.slice(3))}</span>
          </div>
          <p class="confirm-otp-hint">Share this code with your vendor only when your scrap is ready for handover — it unlocks their payment desk.</p>
        </div>`;
      return;
    }

    wrap.dataset.state = cancelled ? "cancelled" : "locked";
    if (pill) pill.textContent = cancelled ? "Not needed" : "Locked";
    if (kicker) kicker.textContent = "Handover OTP";
    if (title) title.textContent = "Your partner & handover code";
    body.innerHTML = `
      <div class="confirm-handover-row">
        <span class="confirm-handover-badge" aria-hidden="true">${SU.icon(cancelled ? "info" : "lock")}</span>
        <div>
          <strong>${cancelled ? "No handover code needed" : "Unlocks when a vendor accepts"}</strong>
          <p>${
            cancelled
              ? "This pickup was cancelled before handover."
              : "Your 6-digit handover OTP and your pickup partner's name, phone and rating appear here the moment a verified vendor accepts."
          }</p>
        </div>
      </div>`;
  }

  function renderOrder(order) {
    currentOrderId = order.id;
    setText("orderIdDisplay", order.id);
    setText("pickupDateDisplay", window.SU.formatDate(order.pickupDate));
    setText("pickupTimeDisplay", order.pickupSlot || "—");
    setText(
      "pickupNoteDisplay",
      order.address ? `${order.address}${order.note ? ` · ${order.note}` : ""}` : order.note || "Not provided"
    );
    const amountNode = document.getElementById("scrapAmountDisplay");
    if (amountNode) amountNode.textContent = Number(order.finalAmount ?? order.amount ?? 0).toFixed(2);
    renderBadge(order);
    renderCopy(order);
    renderHandover(order);

    const trackLink = document.getElementById("trackOrderLink");
    if (trackLink) {
      trackLink.href = `tracking.html?order=${encodeURIComponent(order.id)}`;
      if (order.status === "completed" || order.status === "cancelled") {
        trackLink.innerHTML = `View order status ${window.SU.icon("arrow")}`;
      }
    }
  }

  async function loadOrder() {
    const params = new URLSearchParams(location.search);
    let orderId = params.get("order") || "";
    if (!orderId) {
      try {
        orderId = localStorage.getItem("scrapuncle.lastOrderId") || "";
      } catch (error) {
        orderId = "";
      }
    }

    try {
      if (!orderId) {
        const list = await window.SU.api("/orders");
        const orders = list.orders || [];
        orderId = orders[0]?.id || "";
      }
      if (!orderId) {
        setStatus("No pickup found yet. Book your first pickup to see it here.", "error");
        return;
      }
      const payload = await window.SU.api(`/orders/${encodeURIComponent(orderId)}`);
      renderOrder(payload.order);
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", window.SU.currentFile()));
        return;
      }
      setStatus(error?.message || "Could not load this pickup.", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    try {
      await window.SU.requireAuth("customer");
    } catch (error) {
      if (error?.status === 0) setStatus(error.message, "error");
      return;
    }

    await loadOrder();

    window.SU.onEvent((event) => {
      if (!currentOrderId) return;
      if (event.type === "order:update" && event.order?.id === currentOrderId) {
        renderOrder(event.order);
      } else if (event.type === "notification" && event.notification?.orderId === currentOrderId) {
        const badge = document.getElementById("orderStatusBadge");
        badge?.classList.remove("is-bumping");
        void badge?.offsetWidth;
        badge?.classList.add("is-bumping");
      }
    });
  });
})();
