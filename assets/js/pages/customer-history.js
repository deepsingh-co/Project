/* Customer order history — active pickups and completed/cancelled history
   backed by GET /api/orders, kept live over SSE. */

(() => {
  "use strict";

  const state = {
    orders: [],
    tab: "active",
    loaded: false,
  };

  const ICON = (name) => window.SU.icon(name);
  const liveMaps = new Map();

  function isHistory(order) {
    return ["completed", "cancelled"].includes(order.status);
  }

  function liveStats(order) {
    const pickup = window.SU.pickupCoords(order);
    const vendorPos = window.SU.vendorCoords(order);
    const estimate = pickup && vendorPos ? window.SU.routeEstimate(vendorPos, pickup) : null;
    let updated = order.locationUpdatedAt
      ? `Updated ${window.SU.formatDateTime(order.locationUpdatedAt)}`
      : "Waiting for location";
    let distance = "—";
    let eta = "—";
    let caption = "";

    if (order.status === "arrived") {
      distance = "At your door";
      eta = "Here now";
      caption = order.handoverVerified
        ? "Handover OTP verified — the vendor is settling your payout at the door."
        : "Your vendor has arrived. Share your handover OTP only when your scrap is ready.";
      if (!order.locationUpdatedAt) updated = "At your address";
    } else if (order.status === "en_route") {
      if (estimate) {
        distance = estimate.distanceLabel;
        eta = estimate.etaLabel;
        caption = "Your vendor is on the way. The marker and ETA refresh live as they travel.";
      } else if (vendorPos) {
        distance = "Near you";
        eta = "Arriving";
        caption = "Your vendor is on the way to your address.";
      } else {
        caption = "Your vendor has started navigation. The live map appears once their location connects.";
        updated = "Locating vendor…";
      }
    } else if (vendorPos) {
      if (estimate) {
        distance = estimate.distanceLabel;
        eta = estimate.etaLabel;
        caption = "Vendor accepted your pickup and is sharing their live location.";
      } else {
        distance = "Near you";
        eta = "Preparing";
        caption = "Vendor accepted your pickup. Live location connected — navigation starts soon.";
      }
    } else {
      caption = "Vendor accepted your pickup. The live map appears the moment they share location.";
      updated = "Waiting for vendor to go live";
    }

    return { distance, eta, caption, updated };
  }

  function liveBlock(order) {
    if (!order.vendorId || !["accepted", "en_route", "arrived"].includes(order.status)) return "";
    const safeId = window.SU.escapeHtml(order.id);
    const vendor = order.vendorBusinessName || order.vendorName || "Assigned vendor";
    const stats = liveStats(order);
    return `
      <div class="live-track" data-live-track="${safeId}">
        <div class="live-track-head">
          <span class="live-pill"><span class="live-dot" aria-hidden="true"></span> Live location</span>
          <span class="live-updated" data-live-updated>${window.SU.escapeHtml(stats.updated)}</span>
        </div>
        <div class="live-map" id="liveMap-${safeId}" data-live-map role="region" aria-label="Live map showing ${window.SU.escapeHtml(vendor)} and your pickup address"></div>
        <div class="live-metrics">
          <div>
            <span>Distance to you</span>
            <strong data-live-distance>${window.SU.escapeHtml(stats.distance)}</strong>
          </div>
          <div>
            <span>ETA</span>
            <strong data-live-eta>${window.SU.escapeHtml(stats.eta)}</strong>
          </div>
          <div>
            <span>Vendor</span>
            <strong>${window.SU.escapeHtml(vendor)}</strong>
          </div>
        </div>
        <p class="live-caption" data-live-caption>${window.SU.escapeHtml(stats.caption)}</p>
      </div>`;
  }

  function statusBadge(status) {
    const meta = window.SU.statusMeta(status);
    return `<span class="badge ${meta.badge}">${ICON(meta.icon)}${window.SU.escapeHtml(meta.label)}</span>`;
  }

  function paymentBadge(order) {
    const meta = window.SU.paymentMeta(order.paymentStatus);
    if (order.paymentStatus === "unpaid" && order.status !== "completed") return "";
    return `<span class="pay-state ${meta.className}">${window.SU.escapeHtml(meta.label)}</span>`;
  }

  function reviewBlock(order) {
    if (order.status !== "completed" || !order.vendorId) return "";
    const vendor = order.vendorBusinessName || order.vendorName || "your vendor";
    const safeId = window.SU.escapeHtml(order.id);

    if (order.review) {
      const review = order.review;
      const rating = Number(review.rating) || 0;
      return `
        <div class="review-done" data-review-done>
          <div class="review-done-head">
            ${window.SU.ratingMeter(rating, {
              small: true,
              label: `You rated ${vendor} ${rating} out of 5`,
            })}
            <strong>${rating}.0</strong>
            <span>You rated ${window.SU.escapeHtml(vendor)}</span>
          </div>
          ${review.comment ? `<p class="review-comment">&ldquo;${window.SU.escapeHtml(review.comment)}&rdquo;</p>` : ""}
          <span class="review-date">Reviewed ${window.SU.escapeHtml(window.SU.formatDateTime(review.createdAt))}</span>
        </div>`;
    }

    const stars = [5, 4, 3, 2, 1]
      .map(
        (value) => `
          <input type="radio" id="review-star-${safeId}-${value}" name="rating-${safeId}" value="${value}" />
          <label for="review-star-${safeId}-${value}" title="${value} star${value === 1 ? "" : "s"}">
            ${ICON("star")}
            <span class="sr-only">${value} star${value === 1 ? "" : "s"}</span>
          </label>`
      )
      .join("");

    return `
      <form class="review-form" data-review-form data-order-id="${safeId}" novalidate>
        <div class="review-head">
          <span class="review-title">${ICON("star")} Rate ${window.SU.escapeHtml(vendor)}</span>
          <span class="review-sub">How did this pickup go?</span>
        </div>
        <fieldset class="review-stars">
          <legend class="sr-only">Choose a star rating from 1 to 5</legend>
          ${stars}
        </fieldset>
        <label class="sr-only" for="review-comment-${safeId}">Review comment (optional)</label>
        <textarea id="review-comment-${safeId}" name="comment" rows="2" maxlength="400" placeholder="Add a note (optional) — punctuality, fairness, care…"></textarea>
        <div class="review-foot">
          <p class="review-msg" data-review-msg role="status" aria-live="polite"></p>
          <button class="review-submit" type="submit">${ICON("send")} Submit review</button>
        </div>
      </form>`;
  }

  function orderCard(order) {
    const history = isHistory(order);
    const itemCount = Array.isArray(order.items) ? order.items.length : 0;
    const weight = window.SU.itemsWeight(order.items);
    const summary = window.SU.itemsSummary(order.items, 2);
    const amount = Number(order.finalAmount ?? order.amount ?? 0);
    const vendor = order.vendorBusinessName || order.vendorName || "";
    const vendorRatingCount = Number(order.vendorRatingCount || 0);
    const vendorRatingHtml =
      vendor && vendorRatingCount > 0
        ? `<span class="vendor-inline-rating">${window.SU.ratingMeter(order.vendorRating, {
            small: true,
            label: `Vendor rated ${Number(order.vendorRating || 0).toFixed(1)} out of 5 from ${vendorRatingCount} review${vendorRatingCount === 1 ? "" : "s"}`,
          })} ${Number(order.vendorRating || 0).toFixed(1)} · ${vendorRatingCount} review${vendorRatingCount === 1 ? "" : "s"}</span>`
        : "";
    const canCancel = order.status === "new";

    let actions = "";
    if (history) {
      actions = `
        <div class="actions">
          <a class="ghost" href="order-confirmation.html?order=${encodeURIComponent(order.id)}">
            ${ICON("receipt")} View receipt
          </a>
        </div>`;
    } else {
      actions = `
        <div class="actions">
          <a class="accept" href="tracking.html?order=${encodeURIComponent(order.id)}">
            ${ICON("pin")} Track live
          </a>
          ${
            canCancel
              ? `<button class="reject" type="button" data-cancel-order="${window.SU.escapeHtml(order.id)}">
                   ${ICON("x")} Cancel
                 </button>`
              : ""
          }
        </div>`;
    }

    const timeline = history
      ? order.status === "completed"
        ? `<div><dt>Completed</dt><dd>${window.SU.escapeHtml(window.SU.formatDateTime(order.completedAt))}${
            order.paymentMethod ? `<span>${window.SU.escapeHtml(order.paymentMethod)}</span>` : ""
          }</dd></div>`
        : `<div><dt>Cancelled</dt><dd>${window.SU.escapeHtml(window.SU.formatDateTime(order.cancelledAt || order.updatedAt))}</dd></div>`
      : "";

    return `
      <article class="order-card${order.status === "cancelled" ? " is-cancelled" : ""}" data-order-id="${window.SU.escapeHtml(order.id)}">
        <div class="order-card-top">
          <div>
            <span class="order-kicker">${window.SU.escapeHtml(order.id)} · ${window.SU.escapeHtml(window.SU.timeAgo(order.createdAt))}</span>
            <h3>${window.SU.escapeHtml(summary || `${itemCount} scrap item${itemCount === 1 ? "" : "s"}`)}</h3>
          </div>
          <div class="order-badges">
            ${statusBadge(order.status)}
            ${paymentBadge(order)}
          </div>
        </div>
        <dl class="order-meta">
          <div>
            <dt>Pickup</dt>
            <dd>${window.SU.formatDate(order.pickupDate)}<span>${window.SU.escapeHtml(order.pickupSlot || "Slot not set")}</span></dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>${window.SU.escapeHtml(order.address || "Not provided")}${
              order.note ? `<span>Note: ${window.SU.escapeHtml(order.note)}</span>` : ""
            }</dd>
          </div>
          <div>
            <dt>Vendor</dt>
            <dd>${
              vendor
                ? `${window.SU.escapeHtml(vendor)}${
                    order.vendorPhone
                      ? `<span><a href="tel:${window.SU.escapeHtml(order.vendorPhone.replace(/[^\d+]/g, ""))}">${window.SU.escapeHtml(order.vendorPhone)}</a></span>`
                      : ""
                  }${vendorRatingHtml}`
                : "Waiting for a verified vendor"
            }</dd>
          </div>
          <div>
            <dt>Scrap</dt>
            <dd>${itemCount} item${itemCount === 1 ? "" : "s"} · ${weight} kg</dd>
          </div>
          ${timeline}
        </dl>
        ${liveBlock(order)}
        <div class="order-card-foot">
          <div class="order-amount">
            <span>${history && order.status === "completed" ? "Amount received" : "Estimated payout"}</span>
            <strong>${window.SU.money(amount)}</strong>
          </div>
          ${actions}
        </div>
        ${reviewBlock(order)}
      </article>`;
  }

  function disposeLiveMaps() {
    for (const [orderId, entry] of liveMaps) {
      if (entry.container?.isConnected) continue;
      try {
        entry.map.remove();
      } catch (error) {
        /* Map already detached. */
      }
      liveMaps.delete(orderId);
    }
  }

  function paintLiveCard(order) {
    const card = document.querySelector(`[data-live-track="${CSS.escape(order.id)}"]`);
    if (!card) return;
    const stats = liveStats(order);
    const set = (selector, value) => {
      const node = card.querySelector(selector);
      if (node) node.textContent = value;
    };
    set("[data-live-distance]", stats.distance);
    set("[data-live-eta]", stats.eta);
    set("[data-live-caption]", stats.caption);
    set("[data-live-updated]", stats.updated);
  }

  function updateLiveMap(orderId, { fit = false } = {}) {
    const order = state.orders.find((item) => item.id === orderId);
    const entry = liveMaps.get(orderId);
    if (!order || !entry || typeof L === "undefined") return;
    const pickup = window.SU.pickupCoords(order);
    const vendorPos = window.SU.vendorCoords(order);
    const points = [];

    if (pickup) {
      if (!entry.pickupMarker) {
        entry.pickupMarker = L.circleMarker([pickup.lat, pickup.lng], {
          radius: 8,
          color: "#1c1917",
          weight: 2,
          fillColor: "#32d96c",
          fillOpacity: 0.95,
        })
          .addTo(entry.map)
          .bindTooltip("Your pickup address", { direction: "top", offset: [0, -6] });
      } else {
        entry.pickupMarker.setLatLng([pickup.lat, pickup.lng]).addTo(entry.map);
      }
      points.push([pickup.lat, pickup.lng]);
    }

    if (vendorPos) {
      const label = order.vendorBusinessName || order.vendorName || "Vendor";
      if (!entry.vendorMarker) {
        const vendorIcon = L.icon({
          iconUrl: window.SU.assetUrl("images/vendor-marker.svg"),
          iconSize: [38, 38],
          iconAnchor: [19, 38],
          popupAnchor: [0, -34],
        });
        entry.vendorMarker = L.marker([vendorPos.lat, vendorPos.lng], {
          icon: vendorIcon,
          title: "Vendor live location",
          zIndexOffset: 500,
        }).addTo(entry.map);
      } else {
        entry.vendorMarker.setLatLng([vendorPos.lat, vendorPos.lng]).addTo(entry.map);
      }
      entry.vendorMarker.bindPopup(
        `<strong>${window.SU.escapeHtml(label)}</strong><br>${
          order.status === "arrived" ? "At your address" : "Live location"
        }`
      );
      points.push([vendorPos.lat, vendorPos.lng]);
    }

    if (vendorPos && pickup) entry.line.setLatLngs([[vendorPos.lat, vendorPos.lng], [pickup.lat, pickup.lng]]);
    else entry.line.setLatLngs([]);

    if (points.length) {
      const bounds = L.latLngBounds(points).pad(0.35);
      if (fit || !entry.map.getBounds().contains(bounds)) {
        entry.map.fitBounds(bounds, { maxZoom: 16, animate: false });
      }
    }
    entry.map.invalidateSize();
  }

  function setupLiveMaps() {
    if (state.tab !== "active") return;
    disposeLiveMaps();
    if (typeof L === "undefined") return;
    const active = state.orders.filter(
      (order) =>
        !isHistory(order) && order.vendorId && ["accepted", "en_route", "arrived"].includes(order.status)
    );
    for (const order of active) {
      const container = document.getElementById(`liveMap-${order.id}`);
      if (!container) continue;
      if (liveMaps.has(order.id)) {
        updateLiveMap(order.id);
        continue;
      }
      const map = L.map(container, {
        zoomControl: false,
        scrollWheelZoom: false,
        attributionControl: true,
      });
      map.attributionControl.setPrefix(false);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap",
      }).addTo(map);
      const line = L.polyline([], {
        color: "#1fc45f",
        weight: 4,
        opacity: 0.85,
        dashArray: "8 10",
        lineCap: "round",
      }).addTo(map);
      liveMaps.set(order.id, { map, line, vendorMarker: null, pickupMarker: null, container, orderId: order.id });
      updateLiveMap(order.id, { fit: true });
    }
  }

  function applyLiveLocation(orderId, lat, lng, updatedAt) {
    const order = state.orders.find((item) => item.id === orderId);
    if (!order || !["accepted", "en_route", "arrived"].includes(order.status)) return;
    const coords = window.SU.validCoords(lat, lng);
    if (!coords) return;
    order.vendorLat = coords.lat;
    order.vendorLng = coords.lng;
    order.locationUpdatedAt = updatedAt || new Date().toISOString();
    paintLiveCard(order);
    updateLiveMap(orderId);
  }

  function render() {
    const active = state.orders.filter((order) => !isHistory(order));
    const history = state.orders.filter(isHistory);

    const activeGrid = document.getElementById("activeOrdersGrid");
    const historyGrid = document.getElementById("historyOrdersGrid");
    const activeEmpty = document.getElementById("activeEmpty");
    const historyEmpty = document.getElementById("historyEmpty");

    if (activeGrid) activeGrid.innerHTML = active.map(orderCard).join("");
    if (historyGrid) historyGrid.innerHTML = history.map(orderCard).join("");
    if (activeEmpty) activeEmpty.hidden = active.length > 0;
    if (historyEmpty) historyEmpty.hidden = history.length > 0;

    const setText = (id, value) => {
      const node = document.getElementById(id);
      if (node) node.textContent = value;
    };
    const completed = history.filter((order) => order.status === "completed");
    const received = completed.reduce((sum, order) => sum + (Number(order.finalAmount ?? order.amount) || 0), 0);
    setText("statActive", String(active.length));
    setText("statCompleted", String(completed.length));
    setText("statReceived", Math.round(received).toLocaleString("en-IN"));
    setText("activeCount", String(active.length));
    setText("historyCount", String(history.length));
    setupLiveMaps();
  }

  function showTab(tabName, { updateUrl = true } = {}) {
    if (tabName !== "active" && tabName !== "history") tabName = "active";
    state.tab = tabName;
    document.querySelectorAll("[data-history-tab]").forEach((tab) => {
      const active = tab.dataset.historyTab === tabName;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    const activePanel = document.getElementById("activePanel");
    const historyPanel = document.getElementById("historyPanel");
    if (activePanel) activePanel.hidden = tabName !== "active";
    if (historyPanel) historyPanel.hidden = tabName !== "history";
    if (tabName === "active") {
      setupLiveMaps();
      window.setTimeout(() => {
        for (const entry of liveMaps.values()) {
          try {
            entry.map.invalidateSize();
          } catch (error) {
            /* Map already detached. */
          }
        }
      }, 80);
    }
    if (updateUrl) {
      try {
        history.replaceState(null, "", location.pathname);
      } catch (error) {
        /* ignore */
      }
    }
  }

  async function loadOrders({ silent = false } = {}) {
    try {
      const payload = await window.SU.api("/orders");
      state.orders = payload.orders || [];
      state.loaded = true;
      render();
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", window.SU.currentFile()));
        return;
      }
      if (!silent) window.SU.toast(error?.message || "Could not load your orders.", "error");
    }
  }

  async function submitReview(form, orderId) {
    const message = form.querySelector("[data-review-msg]");
    const setMsg = (text, kind) => {
      if (!message) return;
      message.textContent = text || "";
      message.dataset.state = kind || "";
    };
    const checked = form.querySelector('input[type="radio"]:checked');
    if (!checked) {
      setMsg("Choose a star rating first.", "error");
      form.querySelector('input[type="radio"]')?.focus();
      return;
    }
    const comment = form.querySelector('textarea[name="comment"]')?.value.trim() || "";
    const button = form.querySelector('button[type="submit"]');
    const original = button ? button.innerHTML : "";
    if (button) {
      button.disabled = true;
      button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>Submitting…`;
    }
    setMsg("Sending your review…");

    try {
      const payload = await window.SU.api(`/orders/${encodeURIComponent(orderId)}/review`, {
        method: "POST",
        body: { rating: Number(checked.value), comment },
      });
      state.orders = state.orders.map((order) => (order.id === orderId ? payload.order : order));
      render();
      window.SU.toast("Thanks — your review is in.", "success");
      window.setTimeout(() => {
        const card = document.querySelector(`[data-order-id="${CSS.escape(orderId)}"]`);
        if (!card) return;
        card.classList.add("is-highlighted");
        window.setTimeout(() => card.classList.remove("is-highlighted"), 2400);
      }, 80);
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", window.SU.currentFile()));
        return;
      }
      if (error?.status === 409) {
        await loadOrders({ silent: true });
        return;
      }
      setMsg(error?.message || "Could not save your review. Please try again.", "error");
      if (button) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  }

  async function cancelOrder(orderId, button) {
    if (!window.confirm(`Cancel pickup ${orderId}? Vendors will stop seeing this request.`)) return;
    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>Cancelling…`;
    try {
      await window.SU.api(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: "POST" });
      window.SU.toast(`Pickup ${orderId} cancelled.`, "success");
      await loadOrders();
    } catch (error) {
      if (error?.status === 401) {
        window.location.replace(window.SU.authUrl("customer", window.SU.currentFile()));
        return;
      }
      window.SU.toast(error?.message || "Could not cancel this pickup.", "error");
      button.innerHTML = original;
      button.disabled = false;
      await loadOrders({ silent: true });
    }
  }

  function highlightOrder(orderId) {
    if (!orderId) return;
    window.setTimeout(() => {
      const card = document.querySelector(`[data-order-id="${CSS.escape(orderId)}"]`);
      if (!card) return;
      card.classList.add("is-highlighted");
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 160);
  }

  async function applyDeepLink() {
    const params = new URLSearchParams(location.search);
    const orderId = params.get("order");
    if (!orderId) return;
    const target = state.orders.find((order) => order.id === orderId);
    if (target) {
      showTab(isHistory(target) ? "history" : "active", { updateUrl: false });
      highlightOrder(orderId);
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    const grid = document.getElementById("activeOrdersGrid");
    if (grid) grid.innerHTML = window.SU.skeletonCards(2, "Loading your pickups…");

    try {
      await window.SU.requireAuth("customer");
    } catch (error) {
      if (error?.status === 0) window.SU.toast(error.message, "error");
      return;
    }

    document.querySelectorAll("[data-history-tab]").forEach((tab) => {
      tab.addEventListener("click", () => showTab(tab.dataset.historyTab));
    });

    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-cancel-order]");
      if (!button) return;
      cancelOrder(button.dataset.cancelOrder, button);
    });

    document.addEventListener("submit", (event) => {
      const form = event.target.closest("[data-review-form]");
      if (!form) return;
      event.preventDefault();
      submitReview(form, form.dataset.orderId);
    });

    await loadOrders();
    await applyDeepLink();

    let timer = null;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => loadOrders({ silent: true }), 280);
    };
    window.SU.onEvent((event) => {
      if (event.type === "order:location") {
        applyLiveLocation(event.orderId, Number(event.lat), Number(event.lng), event.updatedAt);
        return;
      }
      if (event.type === "order:update") schedule();
      if (event.type === "notification" && event.notification?.type === "order_completed") schedule();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") schedule();
    });
  });
})();
