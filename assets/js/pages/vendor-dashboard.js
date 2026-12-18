/* Vendor dashboard — live order board backed by the Scrap Uncle API.
   Handles accept/reject, navigation status, live location sharing with the
   customer until pickup, order history, and editable business profile. */

(() => {
  "use strict";

  const ICON = (name) => window.SU.icon(name);
  const state = {
    user: null,
    newOrders: [],
    activeOrders: [],
    historyOrders: [],
    otpDrafts: {},
    loaded: false,
  };

  let vendorMap = null;
  let mapReady = false;
  let vendorMarker = null;
  let pickupLayer = null;
  let routeLine = null;
  let navTargetId = "";
  const geoState = {
    watchId: null,
    denied: false,
    lastPos: null,
    lastSentAt: 0,
    lastSentKey: "",
    sending: false,
  };
  let reloadTimer = null;

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  function statusBadge(status) {
    const meta = window.SU.statusMeta(status);
    return `<span class="badge ${meta.badge}">${ICON(meta.icon)}${window.SU.escapeHtml(meta.label)}</span>`;
  }

  function paymentBadge(status) {
    if (!status || status === "unpaid") return "";
    const meta = window.SU.paymentMeta(status);
    return `<span class="pay-state ${meta.className}">${window.SU.escapeHtml(meta.label)}</span>`;
  }

  function latestVendorPos(order) {
    return geoState.lastPos || window.SU.vendorCoords(order) || null;
  }

  function navStatsFor(order) {
    if (order.status === "arrived") return "At pickup address";
    const dest = window.SU.pickupCoords(order);
    if (!dest) return "Pickup location unavailable";
    const from = latestVendorPos(order);
    if (!from) return order.status === "accepted" ? "Route starts when you go live" : "Locating you…";
    const estimate = window.SU.routeEstimate(from, dest);
    return estimate ? `${estimate.distanceLabel} · ${estimate.etaLabel}` : "Locating you…";
  }

  function navHrefFor(order) {
    const dest = window.SU.pickupCoords(order);
    return window.SU.navigationUrl(
      { lat: dest?.lat, lng: dest?.lng, address: order.address || "" },
      { origin: latestVendorPos(order) }
    );
  }

  function orderCard(order, mode) {
    const itemCount = Array.isArray(order.items) ? order.items.length : 0;
    const weight = window.SU.itemsWeight(order.items);
    const summary = window.SU.itemsSummary(order.items, 2);
    const customer = order.customerName || "Customer";
    const address = order.address || order.addressPreview || "Address shared after accepting";
    const phone = order.customerPhone || "";
    const amount = Number(order.finalAmount ?? order.amount ?? 0);
    const isAssigned = mode !== "new";

    let actions = "";
    if (mode === "new") {
      actions = `
        <div class="actions">
          <button class="accept" type="button" data-action="accept">
            ${ICON("check")} Accept
          </button>
          <button class="reject" type="button" data-action="reject">
            ${ICON("x")} Reject
          </button>
        </div>`;
    } else if (mode === "active") {
      if (order.status === "accepted") {
        actions = `
          <div class="actions">
            <button class="accept" type="button" data-action="en_route">
              ${ICON("navigation")} Start navigation
            </button>
            <button class="ghost" type="button" data-action="arrived">
              ${ICON("pin")} Arrived
            </button>
          </div>`;
      } else if (order.status === "en_route") {
        actions = `
          <div class="actions">
            <button class="accept" type="button" data-action="arrived">
              ${ICON("pin")} Mark arrived
            </button>
          </div>`;
      } else if (order.status === "arrived") {
        actions = order.handoverVerified
          ? `
          <div class="actions">
            <a class="accept" href="payment.html?order=${encodeURIComponent(order.id)}">
              ${ICON("rupee")} Collect payment
            </a>
          </div>`
          : `
          <div class="actions">
            <a class="accept is-locked" aria-disabled="true" title="Verify the customer's handover OTP first">
              ${ICON("lock")} Collect payment
            </a>
          </div>`;
      }
    }

    let handover = "";
    if (mode === "active" && order.status === "arrived") {
      if (order.handoverVerified) {
        handover = `
          <div class="otp-verified-row">
            <span class="otp-verified-icon" aria-hidden="true">${ICON("check-circle")}</span>
            <div>
              <strong>Handover OTP verified</strong>
              <span>Payment desk unlocked${
                order.handoverVerifiedAt ? ` · ${window.SU.escapeHtml(window.SU.formatDateTime(order.handoverVerifiedAt))}` : ""
              }</span>
            </div>
          </div>`;
      } else {
        const inputId = `otpInput-${window.SU.escapeHtml(order.id)}`;
        const draft = window.SU.escapeHtml(state.otpDrafts[order.id] || "");
        handover = `
          <form class="otp-verify" data-otp-form novalidate>
            <div class="otp-verify-head">
              <span class="otp-verify-icon" aria-hidden="true">${ICON("key")}</span>
              <div>
                <strong>Verify handover OTP</strong>
                <span>Ask the customer for the 6-digit code shown on their tracking page.</span>
              </div>
            </div>
            <div class="otp-verify-row">
              <label class="sr-only" for="${inputId}">Customer's 6-digit handover OTP</label>
              <input class="otp-input" id="${inputId}" data-otp-input name="otp" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" placeholder="&#8226;&#8226;&#8226;&#8226;&#8226;&#8226;" value="${draft}" aria-describedby="${inputId}-msg" />
              <button class="accept otp-submit" type="submit">${ICON("shield")} Verify OTP</button>
            </div>
            <p class="otp-msg" id="${inputId}-msg" data-otp-msg role="status" aria-live="polite"></p>
          </form>`;
      }
    }

    let navStrip = "";
    if (mode === "active" && ["accepted", "en_route", "arrived"].includes(order.status)) {
      const navHref = navHrefFor(order);
      const navKicker =
        order.status === "arrived" ? "At pickup" : order.status === "en_route" ? "On the way" : "Live route";
      navStrip = `
        <div class="nav-strip" data-nav-strip="${window.SU.escapeHtml(order.id)}">
          <div class="nav-strip-copy">
            <span class="nav-strip-kicker"><span class="live-dot" aria-hidden="true"></span>${navKicker}</span>
            <strong data-nav-stats>${window.SU.escapeHtml(navStatsFor(order))}</strong>
          </div>
          ${
            navHref
              ? `<a class="nav-strip-go" data-nav-link href="${window.SU.escapeHtml(navHref)}" target="_blank" rel="noopener noreferrer">${ICON("navigation")} Navigate</a>`
              : ""
          }
        </div>`;
    }

    let reviewHtml = "";
    if (mode === "history" && order.review) {
      const review = order.review;
      reviewHtml = `
        <div class="vendor-review">
          <div class="vendor-review-head">
            ${window.SU.ratingMeter(review.rating, { small: true, label: `Customer rated ${Number(review.rating)} out of 5` })}
            <strong>${Number(review.rating)}.0</strong>
            <span>Customer review</span>
          </div>
          ${review.comment ? `<p class="vendor-review-comment">&ldquo;${window.SU.escapeHtml(review.comment)}&rdquo;</p>` : ""}
        </div>`;
    }

    const vendorPayoutLabel =
      mode === "history" && order.status === "completed" ? "Paid out" : "Payout due";

    return `
      <article class="order-card${order.status === "rejected" ? " is-rejected" : ""}" data-order-id="${window.SU.escapeHtml(order.id)}">
        <div class="order-card-top">
          <div>
            <span class="order-kicker">${window.SU.escapeHtml(order.id)} · ${window.SU.escapeHtml(window.SU.timeAgo(order.createdAt))}</span>
            <h3>${window.SU.escapeHtml(customer)}</h3>
          </div>
          <div class="order-badges">
            ${statusBadge(order.status)}
            ${paymentBadge(order.paymentStatus)}
          </div>
        </div>
        <dl class="order-meta">
          <div>
            <dt>Pickup</dt>
            <dd>${window.SU.formatDate(order.pickupDate)}<span>${window.SU.escapeHtml(order.pickupSlot || "Slot not set")}</span></dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>${window.SU.escapeHtml(address)}${
              order.note ? `<span>Note: ${window.SU.escapeHtml(order.note)}</span>` : ""
            }</dd>
          </div>
          <div>
            <dt>Scrap</dt>
            <dd>${itemCount} item${itemCount === 1 ? "" : "s"} · ${weight} kg${
              summary ? `<span>${window.SU.escapeHtml(summary)}</span>` : ""
            }</dd>
          </div>
          ${
            isAssigned && phone
              ? `<div><dt>Phone</dt><dd><a href="tel:${window.SU.escapeHtml(phone.replace(/[^\d+]/g, ""))}">${window.SU.escapeHtml(phone)}</a></dd></div>`
              : ""
          }
          ${
            order.status === "completed" && order.completedAt
              ? `<div><dt>Completed</dt><dd>${window.SU.escapeHtml(window.SU.formatDateTime(order.completedAt))}${
                  order.paymentMethod ? `<span>${window.SU.escapeHtml(order.paymentMethod)}</span>` : ""
                }</dd></div>`
              : ""
          }
        </dl>
        ${navStrip}
        ${handover}
        ${reviewHtml}
        <div class="order-card-foot">
          <div class="order-amount">
            <span>${vendorPayoutLabel}</span>
            <strong>${window.SU.money(amount)}</strong>
          </div>
          ${actions}
        </div>
      </article>`;
  }

  function renderOrders() {
    const newGrid = document.getElementById("newOrdersGrid");
    const activeGrid = document.getElementById("activeOrdersGrid");
    const historyGrid = document.getElementById("historyGrid");
    const newEmpty = document.getElementById("newOrdersEmpty");
    const activeEmpty = document.getElementById("activeOrdersEmpty");
    const historyEmpty = document.getElementById("historyEmpty");

    const focusedOtp = document.activeElement?.matches?.("[data-otp-input]") ? document.activeElement : null;
    const focusOrderId = focusedOtp?.closest("[data-order-id]")?.dataset.orderId || "";

    if (newGrid) newGrid.innerHTML = state.newOrders.map((order) => orderCard(order, "new")).join("");
    if (activeGrid) activeGrid.innerHTML = state.activeOrders.map((order) => orderCard(order, "active")).join("");
    if (historyGrid) historyGrid.innerHTML = state.historyOrders.map((order) => orderCard(order, "history")).join("");

    if (focusOrderId) {
      const input = document.querySelector(`[data-order-id="${CSS.escape(focusOrderId)}"] [data-otp-input]`);
      if (input) {
        input.focus({ preventScroll: true });
        const length = input.value.length;
        try {
          input.setSelectionRange(length, length);
        } catch (error) {
          /* Some input types do not support selection ranges. */
        }
      }
    }

    if (newEmpty) newEmpty.hidden = state.newOrders.length > 0;
    if (activeEmpty) activeEmpty.hidden = state.activeOrders.length > 0;
    if (historyEmpty) historyEmpty.hidden = state.historyOrders.length > 0;

    const statNew = document.getElementById("statNew");
    const statAccepted = document.getElementById("statAccepted");
    const statPayout = document.getElementById("statPayout");
    const newCountBadge = document.getElementById("newCountBadge");
    const activeCountBadge = document.getElementById("activeCountBadge");

    const scheduled = state.activeOrders.reduce((sum, order) => sum + (Number(order.finalAmount ?? order.amount) || 0), 0);
    if (statNew) statNew.textContent = String(state.newOrders.length);
    if (statAccepted) statAccepted.textContent = String(state.activeOrders.length);
    if (statPayout) statPayout.textContent = Math.round(scheduled).toLocaleString("en-IN");
    if (newCountBadge) newCountBadge.textContent = `${state.newOrders.length} waiting`;
    if (activeCountBadge) activeCountBadge.textContent = `${state.activeOrders.length} active`;

    renderMapPickups();
    refreshNavigation();
  }

  /* ------------------------------------------------------------------ */
  /* Data loading                                                        */
  /* ------------------------------------------------------------------ */

  async function loadOrders() {
    try {
      const payload = await window.SU.api("/vendor/orders");
      state.newOrders = payload.newOrders || [];
      state.activeOrders = payload.activeOrders || [];
      state.historyOrders = payload.historyOrders || [];
      state.loaded = true;
      renderOrders();
      syncLocationSharing();
      return true;
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return false;
      }
      if (error?.status === 403) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return false;
      }
      window.SU.toast(error?.message || "Could not refresh orders.", "error");
      return false;
    }
  }

  function scheduleReload() {
    window.clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(loadOrders, 260);
  }

  /* ------------------------------------------------------------------ */
  /* Order actions                                                       */
  /* ------------------------------------------------------------------ */

  const ACTION_CONFIG = {
    accept: {
      path: (id) => `/orders/${encodeURIComponent(id)}/accept`,
      body: undefined,
      success: "Pickup accepted. The customer has been notified.",
    },
    reject: {
      path: (id) => `/orders/${encodeURIComponent(id)}/reject`,
      body: { reason: "" },
      success: "Request declined and removed from your board.",
    },
    en_route: {
      path: (id) => `/orders/${encodeURIComponent(id)}/status`,
      body: { status: "en_route" },
      success: "Navigation started — the customer can now follow your live location.",
    },
    arrived: {
      path: (id) => `/orders/${encodeURIComponent(id)}/status`,
      body: { status: "arrived" },
      success: "Marked as arrived. Ask the customer for their 6-digit handover OTP to unlock payment.",
    },
  };

  async function verifyHandoverOtp(form, orderId) {
    const input = form.querySelector("[data-otp-input]");
    const button = form.querySelector('button[type="submit"]');
    const message = form.querySelector("[data-otp-msg]");
    const setMsg = (text, kind) => {
      if (!message) return;
      message.textContent = text || "";
      message.dataset.state = kind || "";
    };
    const code = String(input?.value || "").replace(/\D/g, "").slice(0, 6);
    if (input) input.value = code;
    if (!/^\d{6}$/.test(code)) {
      setMsg("Enter the 6-digit code shown on the customer's tracking page.", "error");
      input?.classList.add("is-invalid", "is-shake");
      input?.focus();
      return;
    }

    const original = button ? button.innerHTML : "";
    if (button) {
      button.disabled = true;
      button.classList.add("is-busy");
      button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>Verifying…`;
    }
    setMsg("Checking the code with the customer's order…");

    try {
      await window.SU.api(`/orders/${encodeURIComponent(orderId)}/verify-otp`, {
        method: "POST",
        body: { otp: code },
      });
      delete state.otpDrafts[orderId];
      window.SU.toast("Handover OTP verified. The payment desk is unlocked.", "success");
      await loadOrders();
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return;
      }
      let text = error?.message || "That code could not be verified.";
      if (error?.status === 429 && error.retryAfter) {
        const minutes = Math.max(1, Math.ceil(Number(error.retryAfter) / 60));
        text = `${text} Try again in about ${minutes} min.`;
      }
      setMsg(text, "error");
      if (input) {
        input.classList.add("is-invalid");
        input.classList.remove("is-shake");
        void input.offsetWidth;
        input.classList.add("is-shake");
      }
      if (error?.status === 429) {
        if (input) input.disabled = true;
        if (button) {
          button.disabled = true;
          button.classList.remove("is-busy");
          button.innerHTML = original;
        }
        return;
      }
      if ([404, 409].includes(error?.status)) {
        await loadOrders();
        return;
      }
      if (button) {
        button.disabled = false;
        button.classList.remove("is-busy");
        button.innerHTML = original;
      }
      input?.focus();
      input?.select?.();
    }
  }

  async function runAction(orderId, action, button) {
    const config = ACTION_CONFIG[action];
    if (!config) return;
    const original = button.innerHTML;
    button.disabled = true;
    button.classList.add("is-busy");
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>Working…`;

    try {
      await window.SU.api(config.path(orderId), {
        method: "POST",
        body: config.body,
      });
      window.SU.toast(config.success, "success");
      await loadOrders();
      if (action === "accept" || action === "en_route") {
        ensureGeolocation();
      }
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return;
      }
      window.SU.toast(error?.message || "That action could not be completed.", "error");
      button.innerHTML = original;
      button.disabled = false;
      button.classList.remove("is-busy");
      await loadOrders();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Sections                                                            */
  /* ------------------------------------------------------------------ */

  const SECTIONS = ["orders", "history", "tracking", "profile"];

  function highlightOrder(orderId) {
    if (!orderId) return;
    const card = document.querySelector(`[data-order-id="${CSS.escape(orderId)}"]`);
    if (!card) return;
    card.classList.add("is-highlighted");
    window.setTimeout(() => card.scrollIntoView({ behavior: "smooth", block: "center" }), 140);
  }

  function showSection(sectionId, { updateHash = true } = {}) {
    if (!SECTIONS.includes(sectionId)) sectionId = "orders";
    document.querySelectorAll(".page-section").forEach((section) => {
      section.classList.toggle("active", section.id === sectionId);
    });
    document.querySelectorAll(".nav-link").forEach((button) => {
      const active = button.dataset.section === sectionId;
      button.classList.toggle("active", active);
      button.setAttribute("aria-current", active ? "page" : "false");
    });
    if (sectionId === "tracking") {
      initVendorMap();
      window.setTimeout(() => {
        vendorMap?.invalidateSize();
        refreshNavigation({ fit: true });
      }, 140);
    }
    if (updateHash) {
      try {
        history.replaceState(null, "", `${location.pathname}${location.search}#${sectionId}`);
      } catch (error) {
        /* Fine if the browser blocks history updates. */
      }
    }
  }

  function applyDeepLink() {
    const params = new URLSearchParams(location.search);
    const orderId = params.get("order");
    const hash = location.hash.replace("#", "");
    let targetSection = SECTIONS.includes(hash) ? hash : "orders";

    if (orderId) {
      if (state.activeOrders.some((order) => order.id === orderId)) targetSection = "orders";
      else if (state.historyOrders.some((order) => order.id === orderId)) targetSection = "history";
      else if (state.newOrders.some((order) => order.id === orderId)) targetSection = "orders";
    }
    showSection(targetSection, { updateHash: false });
    if (orderId) window.setTimeout(() => highlightOrder(orderId), 120);
  }

  /* ------------------------------------------------------------------ */
  /* Profile                                                             */
  /* ------------------------------------------------------------------ */

  const profileFields = {
    name: "profileOwnerName",
    businessName: "profileBusinessName",
    phone: "profilePhoneInput",
    availability: "profileAvailabilityInput",
    serviceArea: "profileServiceArea",
    address: "profileAddressInput",
  };

  function renderProfile() {
    const user = state.user;
    if (!user) return;
    const displayName = user.businessName || user.name || "Vendor";
    const setText = (id, value) => {
      const node = document.getElementById(id);
      if (node) node.textContent = value;
    };
    setText("profileName", displayName);
    setText("profileSummary", user.serviceArea ? `${user.serviceArea} · Doorstep pickups` : "Doorstep pickups");
    setText("profileOwner", user.name || "—");
    setText("profilePhone", user.phone || "Not added");
    setText("profileCoverage", user.serviceArea || "Not set");
    setText("profileAvailability", user.availability || "Not set");
    setText("profileAddress", user.address || "Not set");
    setText("profileEmail", user.email || "—");

    const rating = Number(user.rating || 0);
    const ratingCount = Number(user.ratingCount || 0);
    const starsNode = document.getElementById("profileStars");
    if (starsNode) {
      starsNode.innerHTML = window.SU.ratingMeter(
        rating,
        ratingCount > 0
          ? { label: `Rated ${rating.toFixed(1)} out of 5 from ${ratingCount} customer review${ratingCount === 1 ? "" : "s"}` }
          : { label: "No customer reviews yet" }
      );
    }
    setText("profileRatingValue", ratingCount > 0 ? rating.toFixed(1) : "New");
    setText(
      "profileRatingCount",
      ratingCount > 0 ? `${ratingCount} customer review${ratingCount === 1 ? "" : "s"}` : "No reviews yet"
    );
    setText(
      "vendorRatingChipText",
      ratingCount > 0 ? `${rating.toFixed(1)} · ${ratingCount} review${ratingCount === 1 ? "" : "s"}` : "New vendor"
    );

    const initial = document.getElementById("profileInitial");
    if (initial) {
      initial.textContent = displayName.trim().charAt(0).toUpperCase() || "V";
      initial.setAttribute("aria-hidden", "true");
    }

    Object.entries(profileFields).forEach(([key, id]) => {
      const input = document.getElementById(id);
      if (input && document.activeElement !== input) input.value = user[key] || "";
    });
  }

  function setupProfileForm() {
    const form = document.getElementById("profileForm");
    const status = document.getElementById("profileStatus");
    if (!form) return;

    const announce = (message, kind) => {
      if (!status) return;
      status.textContent = message;
      status.dataset.state = kind || "";
    };

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const label = button?.querySelector(".btn-label");
      const payload = {};
      Object.entries(profileFields).forEach(([key, id]) => {
        const input = document.getElementById(id);
        if (input) payload[key] = input.value.trim();
      });

      if ((payload.name || "").length < 2) {
        announce("Enter the owner's name (at least 2 characters).", "error");
        document.getElementById("profileOwnerName")?.focus();
        return;
      }

      if (button) button.disabled = true;
      if (label) label.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>Saving…`;
      announce("Saving your profile…");

      try {
        const result = await window.SU.api("/me", { method: "PATCH", body: payload });
        state.user = result.user;
        renderProfile();
        announce("Profile saved. Customers now see these details.", "success");
        window.SU.toast("Profile updated.", "success");
      } catch (error) {
        if (error?.status === 401) {
          window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
          return;
        }
        announce(error?.message || "Could not save your profile.", "error");
      } finally {
        if (button) button.disabled = false;
        if (label) label.textContent = "Save profile";
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Live location sharing                                               */
  /* ------------------------------------------------------------------ */

  function setMapStatus(message, kind) {
    const statusNode = document.getElementById("mapStatus");
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.state = kind || "";
  }

  function activeLocationKey() {
    return state.activeOrders
      .map((order) => order.id)
      .sort()
      .join(",");
  }

  function syncLocationSharing() {
    const key = activeLocationKey();
    if (key !== geoState.lastSentKey) {
      geoState.lastSentKey = key;
      geoState.lastSentAt = 0;
    }
    if (state.activeOrders.length && !geoState.denied) ensureGeolocation();
    if (!state.activeOrders.length && geoState.watchId !== null) {
      navigator.geolocation.clearWatch(geoState.watchId);
      geoState.watchId = null;
    }
    refreshMapStatus();
  }

  function ensureGeolocation() {
    if (geoState.watchId !== null || geoState.denied) {
      refreshMapStatus();
      return;
    }
    if (!navigator.geolocation) {
      geoState.denied = true;
      refreshMapStatus("This browser does not support location sharing.");
      return;
    }
    refreshMapStatus();
    geoState.watchId = navigator.geolocation.watchPosition(
      handlePosition,
      handleGeoError,
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
  }

  function refreshMapStatus(message, kind) {
    if (message) {
      setMapStatus(message, kind);
      return;
    }
    const active = state.activeOrders.length > 0;
    if (!active) {
      setMapStatus(
        geoState.lastPos
          ? "No active pickups. Location sharing is paused until you accept one."
          : "Location sharing starts automatically when you accept a pickup."
      );
      return;
    }
    if (geoState.denied) {
      setMapStatus("Location permission unavailable — customers cannot see your live location until you allow it.", "error");
      return;
    }
    if (geoState.lastPos) {
      setMapStatus("Live location connected — customers can follow your route until pickup completes.", "success");
      return;
    }
    setMapStatus("Waiting for location permission to start sharing your live location…");
    refreshNavigation();
  }

  function handleGeoError(error) {
    if (error?.code === 1) {
      geoState.denied = true;
      if (geoState.watchId !== null) {
        try {
          navigator.geolocation.clearWatch(geoState.watchId);
        } catch (clearError) {
          /* ignore */
        }
        geoState.watchId = null;
      }
      refreshMapStatus("Location permission was blocked. Allow location access to share your route with customers.", "error");
      refreshNavigation();
      return;
    }
    setMapStatus("Live location is temporarily unavailable. We'll retry automatically.", "");
  }

  async function handlePosition(position) {
    const lat = Number(position.coords.latitude.toFixed(6));
    const lng = Number(position.coords.longitude.toFixed(6));
    geoState.lastPos = { lat, lng };
    updateMapVendorMarker();
    refreshNavigation();

    if (!state.activeOrders.length) {
      refreshMapStatus();
      return;
    }

    const now = Date.now();
    const moved =
      !geoState.lastSentPos ||
      Math.abs(lat - geoState.lastSentPos.lat) > 0.0002 ||
      Math.abs(lng - geoState.lastSentPos.lng) > 0.0002;
    const elapsed = now - geoState.lastSentAt;
    const due = geoState.lastSentAt === 0 || elapsed >= 8000 || (moved && elapsed >= 3000);
    if (!due || geoState.sending) {
      refreshMapStatus();
      return;
    }

    geoState.sending = true;
    try {
      await window.SU.api("/vendor/location", { method: "POST", body: { lat, lng } });
      geoState.lastSentAt = Date.now();
      geoState.lastSentPos = { lat, lng };
      refreshMapStatus(
        "Live location connected — customers can follow your route until pickup completes.",
        "success"
      );
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("vendor", window.SU.currentFile()));
        return;
      }
      if (error?.status === 429) {
        setMapStatus("Location updates are being sent too quickly. Retrying shortly…");
      } else {
        setMapStatus("Could not share your location right now. Retrying automatically…", "error");
      }
    } finally {
      geoState.sending = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Vendor map                                                          */
  /* ------------------------------------------------------------------ */

  function initVendorMap() {
    if (mapReady) return;
    const mapNode = document.getElementById("map");
    if (!mapNode || typeof L === "undefined") {
      setMapStatus("The map library could not load. Check your connection and refresh.", "error");
      return;
    }

    mapReady = true;
    const start = geoState.lastPos || { lat: 28.6139, lng: 77.209 };
    vendorMap = L.map("map", { zoomControl: true }).setView([start.lat, start.lng], 12);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap contributors",
    }).addTo(vendorMap);

    const vendorIcon = L.icon({
      iconUrl: window.SU.assetUrl("images/vendor-marker.svg"),
      iconSize: [42, 42],
      iconAnchor: [21, 42],
      popupAnchor: [0, -40],
    });

    vendorMarker = L.marker([start.lat, start.lng], {
      icon: vendorIcon,
      title: "Your location",
      zIndexOffset: 400,
    })
      .addTo(vendorMap)
      .bindPopup(geoState.lastPos ? "Your live location" : "Vendor base — set when location sharing starts");
    pickupLayer = L.layerGroup().addTo(vendorMap);
    routeLine = L.polyline([], {
      color: "#1fc45f",
      weight: 5,
      opacity: 0.9,
      dashArray: "10 10",
      lineCap: "round",
    }).addTo(vendorMap);

    renderMapPickups();
    refreshMapStatus();
    refreshNavigation({ fit: true });
    window.setTimeout(() => vendorMap?.invalidateSize(), 120);
  }

  function updateMapVendorMarker() {
    if (!vendorMap || !vendorMarker || !geoState.lastPos) return;
    const position = [geoState.lastPos.lat, geoState.lastPos.lng];
    vendorMarker.setLatLng(position);
    vendorMarker.setPopupContent("Your live location");
    if (!vendorMap.getBounds().pad(-0.25).contains(position)) {
      vendorMap.panTo(position, { animate: true });
    }
  }

  function renderMapPickups() {
    if (!vendorMap || !pickupLayer) return;
    pickupLayer.clearLayers();
    const bounds = [];
    state.activeOrders.forEach((order) => {
      const lat = Number(order.pickupLat);
      const lng = Number(order.pickupLng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      bounds.push([lat, lng]);
      L.circleMarker([lat, lng], {
        radius: 9,
        color: "#1c1917",
        weight: 2,
        fillColor: "#32d96c",
        fillOpacity: 0.9,
      })
        .addTo(pickupLayer)
        .bindPopup(
          `<strong>${window.SU.escapeHtml(order.customerName || "Pickup")}</strong><br>${window.SU.escapeHtml(
            order.address || ""
          )}<br>${window.SU.escapeHtml(order.pickupSlot || "")}`
        );
    });
    if (bounds.length && !geoState.lastPos) {
      const vendorBounds = L.latLngBounds(bounds).pad(0.25);
      vendorMap.fitBounds(vendorBounds, { maxZoom: 14 });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Live route navigation                                               */
  /* ------------------------------------------------------------------ */

  function pickNavigationTarget() {
    if (!state.activeOrders.length) return null;
    const priority = { en_route: 0, accepted: 1, arrived: 2 };
    const from = geoState.lastPos;
    return [...state.activeOrders]
      .map((order) => {
        const dest = window.SU.pickupCoords(order);
        const km = from && dest ? window.SU.geoDistanceKm(from, dest) : null;
        return {
          order,
          rank: priority[order.status] ?? 3,
          km: km === null ? Number.POSITIVE_INFINITY : km,
        };
      })
      .sort((a, b) => a.rank - b.rank || a.km - b.km)[0].order;
  }

  function updateNavStrips() {
    document.querySelectorAll("[data-nav-strip]").forEach((node) => {
      const order = state.activeOrders.find((item) => item.id === node.dataset.navStrip);
      if (!order) return;
      const stats = node.querySelector("[data-nav-stats]");
      if (stats) stats.textContent = navStatsFor(order);
      const link = node.querySelector("[data-nav-link]");
      if (link) {
        const href = navHrefFor(order);
        if (href) link.href = href;
        else link.hidden = true;
      }
    });
  }

  function refreshNavigation({ fit = false } = {}) {
    const target = pickNavigationTarget();
    const targetId = target?.id || "";
    const targetChanged = targetId !== navTargetId;
    navTargetId = targetId;

    const title = document.getElementById("navDestination");
    const sub = document.getElementById("navDestinationSub");
    const distance = document.getElementById("navDistance");
    const eta = document.getElementById("navEta");
    const sharing = document.getElementById("navSharing");
    const openLink = document.getElementById("navOpenLink");

    const from = target ? latestVendorPos(target) : geoState.lastPos || null;
    const dest = target ? window.SU.pickupCoords(target) : null;
    const estimate = from && dest ? window.SU.routeEstimate(from, dest) : null;
    const arrived = target?.status === "arrived";

    if (target) {
      const customer = target.customerName || "Customer";
      if (title) title.textContent = arrived ? `At ${customer}'s pickup address` : `Navigate to ${customer}`;
      if (sub) {
        sub.textContent = `${target.address || "Address shared after accepting"} · ${
          target.pickupSlot || "Slot not set"
        }`;
      }
      if (distance) distance.textContent = arrived ? "At pickup" : estimate ? estimate.distanceLabel : "—";
      if (eta) eta.textContent = arrived ? "Here now" : estimate ? estimate.etaLabel : "—";
      if (openLink) {
        const href = navHrefFor(target);
        openLink.hidden = !href;
        if (href) openLink.href = href;
      }
    } else {
      if (title) title.textContent = "No active pickup to navigate to";
      if (sub) {
        sub.textContent =
          "Accept a pickup and start navigation — your live route to the customer's address appears here.";
      }
      if (distance) distance.textContent = "—";
      if (eta) eta.textContent = "—";
      if (openLink) openLink.hidden = true;
    }

    if (sharing) {
      if (!state.activeOrders.length) {
        sharing.textContent = "Idle";
        sharing.dataset.state = "";
      } else if (geoState.denied) {
        sharing.textContent = "Blocked";
        sharing.dataset.state = "error";
      } else if (geoState.lastPos) {
        sharing.textContent = "Live";
        sharing.dataset.state = "live";
      } else {
        sharing.textContent = "Locating…";
        sharing.dataset.state = "";
      }
    }

    if (routeLine) {
      if (target && dest && from) routeLine.setLatLngs([[from.lat, from.lng], [dest.lat, dest.lng]]);
      else routeLine.setLatLngs([]);
    }

    if (vendorMap && target && dest) {
      const points = from ? [[from.lat, from.lng], [dest.lat, dest.lng]] : [[dest.lat, dest.lng]];
      const bounds = L.latLngBounds(points).pad(0.35);
      if (fit || targetChanged || !vendorMap.getBounds().contains(bounds)) {
        vendorMap.fitBounds(bounds, {
          maxZoom: 16,
          animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        });
      }
    }

    updateNavStrips();
  }

  /* ------------------------------------------------------------------ */
  /* Bootstrap                                                           */
  /* ------------------------------------------------------------------ */

  document.addEventListener("DOMContentLoaded", async () => {
    const newGrid = document.getElementById("newOrdersGrid");
    if (newGrid) newGrid.innerHTML = window.SU.skeletonCards(2, "Loading incoming pickups…");

    let user;
    try {
      user = await window.SU.requireAuth("vendor");
    } catch (error) {
      if (error?.status === 0) {
        window.SU.toast(error.message, "error");
      }
      return;
    }
    state.user = user;
    renderProfile();
    setupProfileForm();

    document.querySelectorAll(".nav-link").forEach((button) => {
      button.addEventListener("click", () => showSection(button.dataset.section));
    });

    document.addEventListener("click", (event) => {
      const actionButton = event.target.closest("[data-action]");
      if (!actionButton) return;
      const card = actionButton.closest("[data-order-id]");
      if (!card) return;
      runAction(card.dataset.orderId, actionButton.dataset.action, actionButton);
    });

    document.addEventListener("input", (event) => {
      const input = event.target.closest?.("[data-otp-input]");
      if (!input) return;
      const cleaned = input.value.replace(/\D/g, "").slice(0, 6);
      if (input.value !== cleaned) input.value = cleaned;
      const card = input.closest("[data-order-id]");
      if (card) state.otpDrafts[card.dataset.orderId] = cleaned;
      input.classList.remove("is-invalid");
      const msg = input.closest("form")?.querySelector("[data-otp-msg]");
      if (msg) {
        msg.textContent = "";
        msg.dataset.state = "";
      }
    });

    document.addEventListener("submit", (event) => {
      const form = event.target.closest("[data-otp-form]");
      if (!form) return;
      event.preventDefault();
      const card = form.closest("[data-order-id]");
      if (!card) return;
      verifyHandoverOtp(form, card.dataset.orderId);
    });

    const loaded = await loadOrders();
    if (!loaded) return;
    applyDeepLink();

    window.SU.onEvent((event) => {
      if (["order:new", "order:removed", "order:update"].includes(event.type)) {
        scheduleReload();
      }
      if (event.type === "notification" && event.notification?.type === "review_received") {
        window.SU.getMe(true)
          .then((user) => {
            if (!user) return;
            state.user = user;
            renderProfile();
          })
          .catch(() => {});
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") scheduleReload();
    });
  });
})();
