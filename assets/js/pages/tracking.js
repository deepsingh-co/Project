/* Customer live tracking — the vendor's phone streams its location to the
   server; this page follows the assigned order over SSE and plots the
   vendor against the pickup address on a keyless OpenStreetMap map. */

(() => {
  "use strict";

  const mapNode = document.getElementById("map");
  const statusNode = document.getElementById("trackingStatus");

  const setStatus = (message, state) => {
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.state = state || "";
  };

  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  };

  let map = null;
  let pickupMarker = null;
  let vendorMarker = null;
  let routeLine = null;
  let pickupLatLng = null;
  let vendorLatLng = null;
  let order = null;
  let copyResetTimer = null;

  const vendorIcon =
    typeof L !== "undefined"
      ? L.icon({
          iconUrl: window.SU.assetUrl("images/vendor-marker.svg"),
          iconSize: [42, 42],
          iconAnchor: [21, 42],
          popupAnchor: [0, -40],
        })
      : null;

  function pickupIcon() {
    return L.divIcon({
      className: "pickup-pin",
      html: '<span class="pickup-pin-dot"></span>',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      popupAnchor: [0, -12],
    });
  }

  function initMap() {
    if (!mapNode || typeof L === "undefined") {
      setStatus("The map library could not load. Check your connection and refresh.", "error");
      return;
    }
    map = L.map("map", { zoomControl: true }).setView([28.7041, 77.1025], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap contributors",
    }).addTo(map);
  }

  function drawRoute() {
    if (!map || !pickupLatLng || !vendorLatLng) return;
    const points = [vendorLatLng, pickupLatLng];
    if (routeLine) routeLine.setLatLngs(points);
    else {
      routeLine = L.polyline(points, {
        color: "#1fc45f",
        weight: 4,
        opacity: 0.75,
        dashArray: "8 10",
        lineCap: "round",
      }).addTo(map);
    }
  }

  function placePickup(lat, lng, address) {
    if (!map) return;
    pickupLatLng = [lat, lng];
    if (!pickupMarker) {
      pickupMarker = L.marker(pickupLatLng, { icon: pickupIcon(), title: "Pickup address" }).addTo(map);
    } else {
      pickupMarker.setLatLng(pickupLatLng);
    }
    pickupMarker.bindPopup(`<strong>Pickup address</strong><br>${window.SU.escapeHtml(address || "")}`);
    if (!vendorLatLng) map.setView(pickupLatLng, 13);
    drawRoute();
  }

  function placeVendor(lat, lng, { focus = false, live = true } = {}) {
    if (!map) return;
    vendorLatLng = [lat, lng];
    const label = order?.vendorBusinessName || order?.vendorName || "Pickup partner";
    if (!vendorMarker) {
      vendorMarker = L.marker(vendorLatLng, { icon: vendorIcon, title: "Pickup partner", zIndexOffset: 500 })
        .addTo(map)
        .bindPopup(`<strong>${window.SU.escapeHtml(label)}</strong><br>${live ? "Live location" : "Last known location"}`);
    } else {
      vendorMarker.setLatLng(vendorLatLng);
      vendorMarker.setPopupContent(
        `<strong>${window.SU.escapeHtml(label)}</strong><br>${live ? "Live location" : "Last known location"}`
      );
    }
    drawRoute();
    if (pickupLatLng) {
      const bounds = L.latLngBounds([vendorLatLng, pickupLatLng]).pad(0.35);
      map.fitBounds(bounds, { maxZoom: 15, animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches });
    } else if (focus) {
      map.setView(vendorLatLng, 14);
    }
  }

  function renderSteps(status) {
    const steps = document.querySelectorAll("#trackSteps li");
    const stage = {
      new: 0,
      accepted: 1,
      en_route: 2,
      arrived: 3,
      completed: 4,
      cancelled: -1,
    }[status];
    if (stage === undefined) return;
    steps.forEach((step, index) => {
      const stepName = step.dataset.step;
      let done = false;
      let active = false;
      if (status === "cancelled") {
        done = stepName === "placed";
        active = false;
      } else if (status === "completed") {
        done = true;
      } else {
        const threshold = { placed: 0, accepted: 1, en_route: 2, completed: 3 }[stepName];
        done = stage > threshold;
        active = stage === threshold;
        /* The final step ("Weigh & pay") turns active when the vendor arrives. */
        if (stepName === "completed" && status === "arrived") {
          done = false;
          active = true;
        }
      }
      step.classList.toggle("is-done", done);
      step.classList.toggle("is-active", active);
    });
  }

  function renderStatus() {
    if (!order) return;
    const badge = document.getElementById("trackingStateBadge");
    const label = document.getElementById("trackingStateLabel");
    const meta = window.SU.statusMeta(order.status);
    if (badge) {
      badge.className = `badge ${meta.badge}`;
      const hasLiveDot = ["accepted", "en_route", "arrived"].includes(order.status);
      badge.innerHTML = `${hasLiveDot ? '<span class="live-dot" aria-hidden="true"></span>' : ""}<span id="trackingStateLabel">${window.SU.escapeHtml(meta.label)}</span>`;
    } else if (label) {
      label.textContent = meta.label;
    }

    const vendorLabel = order.vendorBusinessName || order.vendorName || (order.vendorId ? "Assigned vendor" : "");
    const vendorNode = document.getElementById("trackingVendor");
    if (vendorNode) {
      if (!vendorLabel) vendorNode.textContent = "Waiting for a vendor";
      else {
        vendorNode.replaceChildren();
        const name = document.createElement("span");
        name.textContent = vendorLabel;
        vendorNode.append(name);
        if (order.vendorPhone) {
          const phone = document.createElement("span");
          const link = document.createElement("a");
          link.href = `tel:${order.vendorPhone.replace(/[^\d+]/g, "")}`;
          link.textContent = order.vendorPhone;
          phone.append(link);
          vendorNode.append(phone);
        }
      }
    }

    const paymentMeta = window.SU.paymentMeta(order.paymentStatus);
    setText("trackingPayment", paymentMeta.label);

    if (order.status === "new") {
      setStatus("Waiting for a verified vendor to accept your pickup. You'll be notified the moment they do.");
    } else if (order.status === "accepted") {
      setStatus(
        order.vendorLat != null
          ? "Vendor accepted and live location is connected. Your handover OTP is ready below."
          : "Vendor accepted your pickup. Live location will appear when they start moving — your handover OTP is ready below.",
        order.vendorLat != null ? "success" : ""
      );
    } else if (order.status === "en_route") {
      setStatus(
        order.vendorLat != null
          ? "Live location connected — your vendor is on the way. Your handover OTP is ready below."
          : "Your vendor started navigation. Waiting for their live location — your handover OTP is ready below.",
        order.vendorLat != null ? "success" : ""
      );
    } else if (order.status === "arrived") {
      if (order.handoverVerified) {
        setStatus("Handover verified — payment is unlocked and your vendor is settling the payout.", "success");
      } else {
        setStatus("Your vendor has arrived. Share your handover OTP below once your scrap is ready.", "success");
      }
    } else if (order.status === "completed") {
      setStatus(
        `Pickup completed — ${window.SU.money(order.finalAmount ?? order.amount)} settled. Receipt saved in My orders.`,
        "success"
      );
    } else if (order.status === "cancelled") {
      setStatus("This pickup was cancelled.", "error");
    }
  }

  function renderTrust(current) {
    const card = document.getElementById("trustCard");
    const body = document.getElementById("trustBody");
    if (!card || !body) return;
    const SU = window.SU;
    const business = current.vendorBusinessName || "";
    const owner = current.vendorName || "";
    const display = business || owner;
    if (!current.vendorId || !display) {
      card.dataset.state = "locked";
      body.innerHTML = `
        <div class="trust-locked">
          <span class="trust-lock-icon" aria-hidden="true">${SU.icon("user")}</span>
          <div>
            <strong>Waiting for a vendor</strong>
            <p>Their name, phone number and rating appear here as soon as someone accepts.</p>
          </div>
        </div>`;
      return;
    }

    card.dataset.state = "ready";
    const rating = Number(current.vendorRating || 0);
    const count = Number(current.vendorRatingCount || 0);
    const ratingHtml =
      count > 0
        ? `${SU.ratingMeter(rating, { label: `Rated ${rating.toFixed(1)} out of 5 from ${count} review${count === 1 ? "" : "s"}` })}<strong>${rating.toFixed(1)}</strong><span>${count} review${count === 1 ? "" : "s"}</span>`
        : `${SU.ratingMeter(0, { label: "No reviews yet" })}<strong>New</strong><span>No reviews yet</span>`;
    const phone = String(current.vendorPhone || "");
    const phoneHtml = phone
      ? `<a class="trust-call" href="tel:${SU.escapeHtml(phone.replace(/[^\d+]/g, ""))}" aria-label="Call ${SU.escapeHtml(display)} at ${SU.escapeHtml(phone)}">${SU.icon("phone")}<span><small>Call vendor</small>${SU.escapeHtml(phone)}</span></a>`
      : `<span class="trust-phone-missing">${SU.icon("phone")}<span>Phone number will be shared by the vendor soon.</span></span>`;

    body.innerHTML = `
      <div class="trust-profile">
        <span class="trust-avatar" aria-hidden="true">${SU.escapeHtml(display.trim().charAt(0).toUpperCase() || "V")}</span>
        <div class="trust-identity">
          <strong>${SU.escapeHtml(display)}</strong>
          ${business && owner && business !== owner ? `<span class="trust-owner">Owner: ${SU.escapeHtml(owner)}</span>` : ""}
          <span class="trust-verified">${SU.icon("shield")} Verified Scrap Uncle partner</span>
        </div>
      </div>
      <div class="trust-rating">${ratingHtml}</div>
      ${phoneHtml}`;
  }

  function renderOtp(current) {
    const card = document.getElementById("otpCard");
    const body = document.getElementById("otpBody");
    const pill = document.getElementById("otpStatePill");
    const hint = document.getElementById("otpHint");
    const copyBtn = document.getElementById("otpCopyBtn");
    if (!card || !body) return;
    const SU = window.SU;
    const setHint = (text) => {
      if (!hint) return;
      hint.textContent = text || "";
      hint.hidden = !text;
    };

    const otp = typeof current.handoverOtp === "string" ? current.handoverOtp : "";
    const verified = Boolean(current.handoverVerified);
    const active =
      Boolean(current.vendorId) &&
      /^\d{6}$/.test(otp) &&
      !verified &&
      ["accepted", "en_route", "arrived"].includes(current.status);

    if (copyBtn) copyBtn.hidden = !active;

    if (verified) {
      card.dataset.state = "verified";
      if (pill) pill.textContent = "Verified";
      const when = current.handoverVerifiedAt ? SU.formatDateTime(current.handoverVerifiedAt) : "";
      body.innerHTML = `
        <div class="otp-verified">
          <span class="otp-verified-icon" aria-hidden="true">${SU.icon("check-circle")}</span>
          <div>
            <strong>Handover verified</strong>
            <p>${when ? `Verified ${SU.escapeHtml(when)}. ` : ""}Payment is unlocked and your payout settles at the door.</p>
          </div>
        </div>`;
      setHint(
        current.status === "completed"
          ? "Pickup complete. Your receipt is saved in My orders."
          : "The vendor verified your code. No further action is needed."
      );
      return;
    }

    if (active) {
      card.dataset.state = "active";
      if (pill) pill.textContent = "Ready";
      const digits = otp.split("");
      const digitSpan = (digit) => `<span class="otp-digit" aria-hidden="true">${digit}</span>`;
      body.innerHTML = `
        <span class="sr-only">Your handover OTP is ${digits.join(" ")}.</span>
        <div class="otp-digits" aria-hidden="true">
          <span class="otp-group">${digits.slice(0, 3).map(digitSpan).join("")}</span>
          <span class="otp-sep"></span>
          <span class="otp-group">${digits.slice(3).map(digitSpan).join("")}</span>
        </div>`;
      setHint(
        current.status === "arrived"
          ? "Your vendor is at your door — share this code only when your scrap is ready for handover."
          : "Keep this code private until handover. It unlocks your vendor's payment desk when they verify it."
      );
      return;
    }

    card.dataset.state = "locked";
    if (pill) pill.textContent = current.status === "cancelled" ? "Not needed" : "Locked";
    if (current.status === "cancelled") {
      body.innerHTML = `
        <div class="otp-locked">
          <span class="otp-lock-icon" aria-hidden="true">${SU.icon("info")}</span>
          <div>
            <strong>No OTP needed</strong>
            <p>This pickup was cancelled, so no handover code was issued.</p>
          </div>
        </div>`;
      setHint("");
      return;
    }
    body.innerHTML = `
      <div class="otp-locked">
        <span class="otp-lock-icon" aria-hidden="true">${SU.icon("lock")}</span>
        <div>
          <strong>OTP locked</strong>
          <p>A 6-digit code is generated the moment a verified vendor accepts your pickup.</p>
        </div>
      </div>`;
    setHint("You'll be notified the instant your code is ready.");
  }

  function resetCopyLabel() {
    window.clearTimeout(copyResetTimer);
    const copyBtn = document.getElementById("otpCopyBtn");
    const label = document.getElementById("otpCopyLabel");
    if (copyBtn) copyBtn.classList.remove("is-copied");
    if (label) label.textContent = "Copy code";
  }

  function legacyCopy(text) {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.className = "sr-only";
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch (error) {
      return false;
    }
  }

  async function copyOtp() {
    const code = order?.handoverOtp;
    if (!code) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        copied = true;
      }
    } catch (error) {
      copied = false;
    }
    if (!copied) copied = legacyCopy(code);
    const copyBtn = document.getElementById("otpCopyBtn");
    const label = document.getElementById("otpCopyLabel");
    if (!copied) {
      window.SU.toast("Couldn't copy automatically — read the code aloud to your vendor.", "info");
      return;
    }
    window.clearTimeout(copyResetTimer);
    if (copyBtn) copyBtn.classList.add("is-copied");
    if (label) label.textContent = "Copied!";
    window.SU.toast("Handover OTP copied.", "success", { timeout: 2200 });
    copyResetTimer = window.setTimeout(() => {
      if (copyBtn) copyBtn.classList.remove("is-copied");
      if (label) label.textContent = "Copy code";
    }, 1800);
  }

  function renderOrder(nextOrder) {
    if (!nextOrder) return;
    order = nextOrder;
    const otpKey = `${nextOrder.id}:${nextOrder.handoverOtp || ""}`;
    if (otpKey !== renderOrder.lastOtpKey) {
      renderOrder.lastOtpKey = otpKey;
      resetCopyLabel();
    }
    setText("trackingOrderId", order.id);
    setText("trackingSlot", `${window.SU.formatDate(order.pickupDate)} · ${order.pickupSlot || "—"}`);
    setText("trackingAddress", order.address || "Not provided");
    const amount = Number(order.finalAmount ?? order.amount ?? 0);
    setText("trackingAmount", amount > 0 ? window.SU.money(amount) : "—");

    const backLink = document.getElementById("trackBackLink");
    if (backLink) backLink.href = `order-confirmation.html?order=${encodeURIComponent(order.id)}`;

    const lat = Number(order.pickupLat);
    const lng = Number(order.pickupLng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
      placePickup(lat, lng, order.address);
    }

    const vLat = Number(order.vendorLat);
    const vLng = Number(order.vendorLng);
    const live = ["accepted", "en_route", "arrived"].includes(order.status);
    if (live && order.vendorLat != null && order.vendorLng != null && Number.isFinite(vLat) && Number.isFinite(vLng)) {
      placeVendor(vLat, vLng, { live: true });
    } else if (vendorMarker) {
      map?.removeLayer(vendorMarker);
      vendorMarker = null;
      vendorLatLng = null;
      if (routeLine) {
        map?.removeLayer(routeLine);
        routeLine = null;
      }
    }

    renderTrust(order);
    renderOtp(order);
    renderStatus();
    renderSteps(order.status);
    window.setTimeout(() => map?.invalidateSize(), 80);
  }

  async function findOrderId() {
    const params = new URLSearchParams(location.search);
    let orderId = params.get("order") || "";
    if (!orderId) {
      try {
        orderId = localStorage.getItem("scrapuncle.lastOrderId") || "";
      } catch (error) {
        orderId = "";
      }
    }
    if (orderId) return orderId;

    const payload = await window.SU.api("/orders");
    const orders = payload.orders || [];
    const active = orders.find((item) => ["accepted", "en_route", "arrived"].includes(item.status));
    const upcoming = orders.find((item) => item.status === "new");
    return (active || upcoming || orders[0])?.id || "";
  }

  async function loadOrder(orderId) {
    try {
      const payload = await window.SU.api(`/orders/${encodeURIComponent(orderId)}`);
      renderOrder(payload.order);
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", window.SU.currentFile()));
        return;
      }
      if (error?.status === 404) {
        setStatus("We couldn't find that pickup. Pick one from My orders.", "error");
        return;
      }
      setStatus(error?.message || "Could not load this pickup.", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    initMap();
    if (!map) return;

    try {
      await window.SU.requireAuth("customer");
    } catch (error) {
      if (error?.status === 0) setStatus(error.message, "error");
      return;
    }

    document.getElementById("otpCopyBtn")?.addEventListener("click", copyOtp);

    let activeId = "";
    try {
      activeId = await findOrderId();
      if (!activeId) {
        setStatus("No pickup to track yet. Book a pickup and a vendor's live location will show up here.", "error");
        return;
      }
      await loadOrder(activeId);
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", window.SU.currentFile()));
        return;
      }
      setStatus(error?.message || "Could not load your pickups.", "error");
      return;
    }

    window.SU.onEvent((event) => {
      if (!activeId) return;
      if (event.type === "order:update" && event.order?.id === activeId) {
        renderOrder(event.order);
        return;
      }
      if (event.type === "order:location" && event.orderId === activeId && order) {
        const lat = Number(event.lat);
        const lng = Number(event.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        order.vendorLat = lat;
        order.vendorLng = lng;
        order.locationUpdatedAt = event.updatedAt || new Date().toISOString();
        placeVendor(lat, lng, { live: true });
        renderStatus();
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && activeId) loadOrder(activeId);
    });
  });
})();
