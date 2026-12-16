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
          ? "Vendor accepted and live location is connected."
          : "Vendor accepted your pickup. Live location will appear when they start moving.",
        order.vendorLat != null ? "success" : ""
      );
    } else if (order.status === "en_route") {
      setStatus(
        order.vendorLat != null
          ? "Live location connected — your vendor is on the way."
          : "Your vendor started navigation. Waiting for their live location…",
        order.vendorLat != null ? "success" : ""
      );
    } else if (order.status === "arrived") {
      setStatus("Your vendor has arrived at the pickup address. Keep your scrap ready for weighing.", "success");
    } else if (order.status === "completed") {
      setStatus(
        `Pickup completed — ${window.SU.money(order.finalAmount ?? order.amount)} settled. Receipt saved in My orders.`,
        "success"
      );
    } else if (order.status === "cancelled") {
      setStatus("This pickup was cancelled.", "error");
    }
  }

  function renderOrder(nextOrder) {
    if (!nextOrder) return;
    order = nextOrder;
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
