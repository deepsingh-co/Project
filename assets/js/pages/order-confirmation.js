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
      if (lede) lede.textContent = `${order.vendorBusinessName || order.vendorName || "Your vendor"} accepted your pickup. Follow their live location until they arrive.`;
    } else if (order.status === "en_route") {
      if (title) title.innerHTML = "Your vendor is <em>on the way.</em>";
      if (lede) lede.textContent = `${order.vendorBusinessName || order.vendorName || "Your vendor"} is heading to your address. Watch the live route on the tracking page.`;
    } else if (order.status === "arrived") {
      if (title) title.innerHTML = "Your vendor has <em>arrived.</em>";
      if (lede) lede.textContent = "Keep your scrap ready. The vendor will weigh it and settle the payout at your door.";
    } else if (order.status === "completed") {
      const paid = window.SU.money(order.finalAmount ?? order.amount);
      if (title) title.innerHTML = "Pickup complete. <em>You've been paid.</em>";
      if (lede) lede.textContent = `${paid} was settled for this pickup. The receipt is saved in your order history.`;
    } else if (order.status === "cancelled") {
      if (title) title.innerHTML = "This pickup was <em>cancelled.</em>";
      if (lede) lede.textContent = "No vendor was assigned. You can book a new pickup any time.";
    }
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
