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

  function isHistory(order) {
    return ["completed", "cancelled"].includes(order.status);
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
      if (["order:update", "order:location"].includes(event.type)) schedule();
      if (event.type === "notification" && event.notification?.type === "order_completed") schedule();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") schedule();
    });
  });
})();
