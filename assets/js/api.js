/* Shared client for the Scrap Uncle backend.
   Loaded on every inner page before the page script. Exposes:
   - SU.api(path, options)   JSON fetch with same-origin session cookies
   - SU.requireAuth(role)    guards a page and redirects to the right sign-in
   - SU.getConfig()          public config (Razorpay enabled / demo accounts)
   - SU.initShell()          notification bell, live SSE feed, toasts, logout
   - formatting + escaping helpers used by every page renderer            */

(() => {
  "use strict";

  const script = document.currentScript;
  const ASSET_BASE = script ? new URL("../", script.src) : new URL("/assets/", location.origin);
  const ICON_SPRITE = new URL("images/icons.svg", ASSET_BASE).href;

  const state = {
    user: null,
    mePromise: null,
    configPromise: null,
    notifications: [],
    unread: 0,
    eventSource: null,
    listeners: new Set(),
    shellReady: false,
  };

  /* ------------------------------------------------------------------ */
  /* Errors + API fetch                                                  */
  /* ------------------------------------------------------------------ */

  class ApiError extends Error {
    constructor(message, status = 0, payload = null) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.payload = payload;
      this.retryAfter = Number(payload?.retryAfter || 0);
    }
  }

  async function api(path, { method = "GET", body, signal } = {}) {
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch(`/api${path}`, {
        method,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        signal,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new ApiError("Can't reach the Scrap Uncle server. Check your connection and try again.", 0);
    }

    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch (error) {
        payload = null;
      }
    }

    if (!response.ok) {
      const message = payload?.error || `Request failed (${response.status}). Please try again.`;
      const apiError = new ApiError(message, response.status, payload);
      const retryAfter = Number(response.headers.get("Retry-After") || payload?.retryAfter || 0);
      if (Number.isFinite(retryAfter)) apiError.retryAfter = retryAfter;
      if (response.status === 401) state.user = null;
      throw apiError;
    }
    return payload;
  }

  /* ------------------------------------------------------------------ */
  /* Formatting + escaping                                               */
  /* ------------------------------------------------------------------ */

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => {
      switch (character) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        case '"':
          return "&quot;";
        default:
          return "&#39;";
      }
    });
  }

  function money(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "₹0.00";
    return `₹${amount.toLocaleString("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  function moneyShort(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "₹0";
    return `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  }

  function formatDate(value) {
    if (!value) return "Not set";
    const raw = String(value);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    return new Intl.DateTimeFormat("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(date);
  }

  function formatDateTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat("en-IN", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }

  function timeAgo(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
    if (seconds < 45) return "just now";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} hr ago`;
    const days = Math.round(hours / 24);
    if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
    return formatDate(value);
  }

  const STATUS_META = {
    new: { label: "Awaiting vendor", badge: "badge--new", icon: "clock" },
    accepted: { label: "Vendor accepted", badge: "badge--accepted", icon: "check-circle" },
    en_route: { label: "On the way", badge: "badge--accepted", icon: "truck" },
    arrived: { label: "Arrived at pickup", badge: "badge--arrived", icon: "pin" },
    completed: { label: "Completed", badge: "badge--completed", icon: "check-circle" },
    cancelled: { label: "Cancelled", badge: "badge--rejected", icon: "x" },
    rejected: { label: "Declined", badge: "badge--rejected", icon: "x" },
  };

  function statusMeta(status) {
    return STATUS_META[status] || { label: String(status || "Unknown"), badge: "badge--ink", icon: "info" };
  }

  const PAYMENT_META = {
    unpaid: { label: "Due at pickup", className: "pay-state--due" },
    pending: { label: "Payment in progress", className: "pay-state--pending" },
    paid: { label: "Paid via Razorpay", className: "pay-state--paid" },
    "paid-demo": { label: "Paid (demo mode)", className: "pay-state--paid" },
    "paid-cash": { label: "Paid in cash", className: "pay-state--paid" },
    failed: { label: "Payment failed", className: "pay-state--failed" },
  };

  function paymentMeta(status) {
    return PAYMENT_META[status] || { label: String(status || "Unpaid"), className: "pay-state--due" };
  }

  function itemsWeight(items) {
    return (Array.isArray(items) ? items : []).reduce((sum, item) => sum + (Number(item.weight) || 0), 0);
  }

  function itemsSummary(items, max = 2) {
    const list = Array.isArray(items) ? items : [];
    const names = list.slice(0, max).map((item) => item.name).filter(Boolean);
    const extra = list.length > max ? ` +${list.length - max} more` : "";
    return names.join(", ") + extra;
  }

  function icon(name, className = "") {
    return `<svg class="icon${className ? ` ${className}` : ""}" aria-hidden="true"><use href="${ICON_SPRITE}#i-${escapeHtml(name)}"></use></svg>`;
  }

  /* Five-star meter with a fractional gold fill (nearest 5%). */
  function ratingMeter(rating, { small = false, label = "" } = {}) {
    const value = Math.max(0, Math.min(5, Number(rating) || 0));
    const percent = Math.round((value / 5) * 20) * 5;
    const stars = Array.from({ length: 5 }, () => icon("star")).join("");
    const accessible = label || `Rated ${value.toFixed(1)} out of 5`;
    return `<span class="star-meter${small ? " star-meter--sm" : ""}" role="img" aria-label="${escapeHtml(accessible)}"><span class="star-meter-base" aria-hidden="true">${stars}</span><span class="star-meter-fill rating-w-${percent}" aria-hidden="true">${stars}</span></span>`;
  }

  function pageUrl(role, file, params) {
    const folder = role === "vendor" ? "vendor/" : "customer/";
    const path = location.pathname.replace(/\\/g, "/");
    let base;
    if (path.includes(`/pages/${folder}`)) base = file;
    else if (path.includes("/pages/customer/") || path.includes("/pages/vendor/")) base = `../${folder}${file}`;
    else if (path.includes("/pages/")) base = `${folder}${file}`;
    else base = `pages/${folder}${file}`;

    const query = params ? new URLSearchParams(params).toString() : "";
    return `${base}${query ? `?${query}` : ""}`;
  }

  function assetUrl(relative) {
    return new URL(relative, ASSET_BASE).href;
  }

  function currentFile() {
    const file = location.pathname.split("/").pop() || "index.html";
    return `${file}${location.search || ""}`;
  }

  function safeNext(role) {
    const next = new URLSearchParams(location.search).get("next") || "";
    if (!/^[a-z0-9-]+\.html(\?[^#]*)?$/i.test(next)) return "";
    if (/^auth\.html/i.test(next)) return "";
    return next;
  }

  /* ------------------------------------------------------------------ */
  /* Auth helpers                                                        */
  /* ------------------------------------------------------------------ */

  async function getMe(force = false) {
    if (!force && state.user) return state.user;
    if (!force && state.mePromise) return state.mePromise;
    state.mePromise = api("/auth/me")
      .then((payload) => {
        state.user = payload?.user || null;
        return state.user;
      })
      .catch((error) => {
        if (error?.status === 401) return null;
        throw error;
      })
      .finally(() => {
        state.mePromise = null;
      });
    return state.mePromise;
  }

  function authUrl(role, next) {
    return pageUrl(role, "auth.html", next ? { next } : null);
  }

  async function requireAuth(role) {
    let user;
    try {
      user = await getMe(true);
    } catch (error) {
      throw error;
    }
    if (!user || (role && user.role !== role)) {
      const targetRole = role || "customer";
      location.replace(authUrl(targetRole, currentFile()));
      throw new ApiError("Redirecting to sign in…", 401);
    }
    return user;
  }

  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (error) {
      /* Even if the request fails, clear client state and return to sign in. */
    }
    const role = state.user?.role === "vendor" ? "vendor" : "customer";
    state.user = null;
    state.notifications = [];
    state.unread = 0;
    location.href = authUrl(role);
  }

  function getConfig() {
    if (!state.configPromise) {
      state.configPromise = api("/config").catch((error) => {
        state.configPromise = null;
        throw error;
      });
    }
    return state.configPromise;
  }

  /* ------------------------------------------------------------------ */
  /* Toasts                                                              */
  /* ------------------------------------------------------------------ */

  function toast(message, kind = "info", { title = "", timeout = 4600 } = {}) {
    if (!message) return;
    let stack = document.getElementById("suToastStack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "suToastStack";
      stack.className = "toast-stack";
      stack.setAttribute("aria-live", "polite");
      stack.setAttribute("role", "status");
      document.body.append(stack);
    }
    const iconName = kind === "success" ? "check-circle" : kind === "error" ? "alert" : "info";
    const node = document.createElement("div");
    node.className = `toast toast--${kind}`;
    const iconEl = document.createElement("span");
    iconEl.className = "toast-icon";
    iconEl.innerHTML = icon(iconName);
    const copy = document.createElement("div");
    copy.className = "toast-copy";
    if (title) {
      const strong = document.createElement("strong");
      strong.textContent = title;
      copy.append(strong);
    }
    const text = document.createElement("span");
    text.textContent = message;
    copy.append(text);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", "Dismiss notification");
    close.innerHTML = icon("x");
    close.addEventListener("click", () => dismiss());
    node.append(iconEl, copy, close);
    stack.append(node);

    let removed = false;
    const dismiss = () => {
      if (removed) return;
      removed = true;
      node.classList.add("is-leaving");
      window.setTimeout(() => node.remove(), 260);
    };
    window.requestAnimationFrame(() => node.classList.add("is-visible"));
    window.setTimeout(dismiss, timeout);
  }

  /* ------------------------------------------------------------------ */
  /* Events (SSE)                                                        */
  /* ------------------------------------------------------------------ */

  function onEvent(listener) {
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  }

  function dispatchEvent(payload) {
    for (const listener of [...state.listeners]) {
      try {
        listener(payload);
      } catch (error) {
        console.error("[event handler]", error);
      }
    }
    document.dispatchEvent(new CustomEvent("su:event", { detail: payload }));
  }

  function connectEvents() {
    if (state.eventSource || typeof EventSource === "undefined") return;
    const source = new EventSource("/api/events", { withCredentials: true });
    state.eventSource = source;
    source.onmessage = (event) => {
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch (error) {
        return;
      }
      if (!payload || typeof payload !== "object") return;
      if (payload.type === "connected") {
        state.unread = Number(payload.unread || 0);
        renderNotifications();
        return;
      }
      if (payload.type === "notification" && payload.notification) {
        state.notifications.unshift(payload.notification);
        state.notifications = state.notifications.slice(0, 40);
        state.unread += 1;
        renderNotifications();
        ringBell();
        toast(payload.notification.body, "info", { title: payload.notification.title });
      }
      dispatchEvent(payload);
    };
    source.onerror = () => {
      /* EventSource retries automatically; nothing else to do. */
    };
  }

  /* ------------------------------------------------------------------ */
  /* Notification bell                                                   */
  /* ------------------------------------------------------------------ */

  function ringBell() {
    const bell = document.querySelector("[data-notif] .notif-toggle");
    if (!bell) return;
    bell.classList.remove("is-ringing");
    void bell.offsetWidth;
    bell.classList.add("is-ringing");
    window.setTimeout(() => bell.classList.remove("is-ringing"), 900);
  }

  function notificationTarget(notification) {
    const role = state.user?.role === "vendor" ? "vendor" : "customer";
    const orderId = notification.orderId;
    if (role === "customer") {
      if (!orderId) return pageUrl("customer", "history.html");
      const trackTypes = ["order_accepted", "order_en_route", "order_arrived", "order_location", "order_otp_verified"];
      const file = trackTypes.includes(notification.type) ? "tracking.html" : "history.html";
      return pageUrl("customer", file, { order: orderId });
    }
    if (notification.type === "payment_failed" && orderId) return pageUrl("vendor", "payment.html", { order: orderId });
    if (orderId) {
      try {
        sessionStorage.setItem("su.focusOrder", orderId);
      } catch (error) {
        /* sessionStorage can be unavailable. */
      }
    }
    return `${pageUrl("vendor", "dashboard.html", orderId ? { order: orderId } : null)}#orders`;
  }

  function renderNotifications() {
    const root = document.querySelector("[data-notif]");
    if (!root) return;
    const countNode = root.querySelector("[data-notif-count]");
    const listNode = root.querySelector("[data-notif-list]");
    const emptyNode = root.querySelector("[data-notif-empty]");
    const markAll = root.querySelector("[data-notif-readall]");

    if (countNode) {
      countNode.textContent = state.unread > 9 ? "9+" : String(state.unread);
      countNode.hidden = state.unread <= 0;
    }
    if (markAll) markAll.disabled = state.unread <= 0;
    if (!listNode) return;
    listNode.replaceChildren();
    const items = state.notifications || [];
    if (emptyNode) emptyNode.hidden = items.length > 0;

    items.slice(0, 20).forEach((notification) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = `notif-item${notification.readAt ? "" : " is-unread"}`;
      button.dataset.notifId = String(notification.id);

      const dot = document.createElement("span");
      dot.className = "notif-dot";
      dot.setAttribute("aria-hidden", "true");

      const copy = document.createElement("span");
      copy.className = "notif-copy";
      const title = document.createElement("strong");
      title.textContent = notification.title;
      const body = document.createElement("span");
      body.textContent = notification.body;
      const time = document.createElement("small");
      time.textContent = timeAgo(notification.createdAt);
      copy.append(title, body, time);

      button.append(dot, copy);
      li.append(button);
      listNode.append(li);
    });
  }

  async function loadNotifications() {
    try {
      const payload = await api("/notifications");
      state.notifications = payload.notifications || [];
      state.unread = Number(payload.unread || 0);
      renderNotifications();
    } catch (error) {
      /* Leave the bell quiet if notifications are temporarily unavailable. */
    }
  }

  async function markRead(id, all = false) {
    try {
      await api("/notifications/read", { method: "POST", body: all ? { all: true } : { id: Number(id) } });
    } catch (error) {
      /* Non-blocking */
    }
    if (all) {
      state.notifications.forEach((item) => {
        if (!item.readAt) item.readAt = new Date().toISOString();
      });
      state.unread = 0;
    } else {
      const item = state.notifications.find((n) => Number(n.id) === Number(id));
      if (item && !item.readAt) {
        item.readAt = new Date().toISOString();
        state.unread = Math.max(0, state.unread - 1);
      }
    }
    renderNotifications();
  }

  function setupBell() {
    const actions = document.querySelector(".app-header-actions");
    if (!actions || actions.querySelector("[data-notif]")) return;
    const wrap = document.createElement("div");
    wrap.className = "notif";
    wrap.dataset.notif = "";
    wrap.innerHTML = `
      <button class="icon-btn notif-toggle" type="button" aria-label="Notifications" aria-haspopup="true" aria-expanded="false">
        ${icon("bell")}
        <span class="notif-count" data-notif-count hidden>0</span>
      </button>
      <div class="notif-panel" hidden>
        <div class="notif-head">
          <strong>Notifications</strong>
          <button class="notif-mark" type="button" data-notif-readall disabled>Mark all read</button>
        </div>
        <ul class="notif-list" data-notif-list></ul>
        <p class="notif-empty" data-notif-empty hidden>No notifications yet.</p>
      </div>`;
    const toggle = wrap.querySelector(".notif-toggle");
    const panel = wrap.querySelector(".notif-panel");
    const menuToggle = actions.querySelector(".app-menu-toggle");
    if (menuToggle) actions.insertBefore(wrap, menuToggle);
    else actions.append(wrap);

    const setOpen = (open) => {
      toggle.setAttribute("aria-expanded", String(open));
      panel.hidden = !open;
      wrap.classList.toggle("is-open", open);
    };

    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = toggle.getAttribute("aria-expanded") !== "true";
      setOpen(open);
      if (open && !state.notifications.length) loadNotifications();
    });

    panel.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (event.target.closest("[data-notif-readall]")) {
        await markRead(null, true);
        return;
      }
      const item = event.target.closest("[data-notif-id]");
      if (!item) return;
      const notification = state.notifications.find((n) => Number(n.id) === Number(item.dataset.notifId));
      await markRead(item.dataset.notifId);
      if (notification) location.href = notificationTarget(notification);
    });

    document.addEventListener("click", (event) => {
      if (!wrap.contains(event.target)) setOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && wrap.classList.contains("is-open")) {
        setOpen(false);
        toggle.focus();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Shell bootstrap                                                     */
  /* ------------------------------------------------------------------ */

  function injectAccountControls(user) {
    const header = document.querySelector(".app-header-inner");
    if (!header) return;

    /* Role-aware shortcut in the primary navigation. */
    const nav = header.querySelector(".app-nav");
    if (nav && !nav.querySelector("[data-account-nav]")) {
      const links =
        user.role === "vendor"
          ? [{ file: "dashboard.html", label: "Dashboard" }]
          : [
              { file: "scrap-selection.html", label: "Book pickup" },
              { file: "history.html", label: "My orders" },
            ];
      for (const link of links) {
        const anchor = document.createElement("a");
        anchor.href = pageUrl(user.role, link.file);
        anchor.textContent = link.label;
        anchor.dataset.accountNav = "";
        nav.append(anchor);
      }
    }

    /* A logout control on pages that do not already provide one. */
    const actions = header.querySelector(".app-header-actions");
    if (actions && !document.querySelector("#logoutBtn, [data-logout]")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "icon-btn";
      button.dataset.logout = "";
      button.setAttribute("aria-label", "Log out");
      button.title = "Log out";
      button.innerHTML = icon("logout");
      const menuToggle = actions.querySelector(".app-menu-toggle");
      if (menuToggle) actions.insertBefore(button, menuToggle);
      else actions.append(button);
    }
  }

  async function initShell() {
    if (state.shellReady) return state.user;
    state.shellReady = true;

    /* Delegated so buttons injected after load (and static ones) both work. */
    document.addEventListener("click", (event) => {
      const button = event.target.closest("#logoutBtn, [data-logout]");
      if (!button) return;
      event.preventDefault();
      if (button.dataset.busy === "1") return;
      button.dataset.busy = "1";
      button.disabled = true;
      logout();
    });

    let user = null;
    try {
      user = await getMe(true);
    } catch (error) {
      user = null;
    }
    if (user) {
      injectAccountControls(user);
      setupBell();
      await loadNotifications();
      connectEvents();
    }
    document.documentElement.dataset.auth = user ? user.role : "guest";
    return user;
  }

  /* ------------------------------------------------------------------ */
  /* Geo + navigation helpers                                            */
  /* ------------------------------------------------------------------ */

  function validCoords(lat, lng) {
    if (lat === null || lat === undefined || lng === null || lng === undefined) return null;
    const a = Number(lat);
    const b = Number(lng);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
    if (a === 0 && b === 0) return null;
    return { lat: a, lng: b };
  }

  function pickupCoords(order) {
    return validCoords(order?.pickupLat, order?.pickupLng);
  }

  function vendorCoords(order) {
    return validCoords(order?.vendorLat, order?.vendorLng);
  }

  function geoDistanceKm(from, to) {
    const a = validCoords(from?.lat, from?.lng);
    const b = validCoords(to?.lat, to?.lng);
    if (!a || !b) return null;
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const h =
      Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function formatDistance(km) {
    const value = Number(km);
    if (!Number.isFinite(value) || value < 0) return "—";
    if (value < 0.05) return "At the door";
    if (value < 1) return `${Math.max(50, Math.round((value * 1000) / 50) * 50)} m`;
    return `${value.toFixed(value < 10 ? 1 : 0)} km`;
  }

  function formatEta(minutes) {
    const value = Math.round(Number(minutes));
    if (!Number.isFinite(value) || value < 0) return "—";
    if (value < 1) return "Under a minute";
    if (value < 60) return `${Math.max(1, value)} min`;
    const hours = Math.floor(value / 60);
    const rest = value % 60;
    return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
  }

  /* Straight-line distance × 1.32 road factor at an urban average speed. */
  function routeEstimate(from, to) {
    const direct = geoDistanceKm(from, to);
    if (direct === null) return null;
    const km = direct * 1.32;
    const speedKmh = km < 1.5 ? 18 : km < 6 ? 22 : 26;
    const minutes = Math.max(1, Math.round((km / speedKmh) * 60));
    return { km, minutes, distanceLabel: formatDistance(km), etaLabel: formatEta(minutes) };
  }

  /* Turn-by-turn handoff: Google Maps uses the device's position when origin is omitted. */
  function navigationUrl(destination, { origin = null } = {}) {
    const dest = typeof destination === "string" ? { address: destination } : destination || {};
    const coords = validCoords(dest.lat, dest.lng);
    const from = origin ? validCoords(origin.lat, origin.lng) : null;
    const query = [];
    if (from) query.push(`origin=${from.lat.toFixed(6)},${from.lng.toFixed(6)}`);
    if (coords) query.push(`destination=${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`);
    else if (String(dest.address || "").trim()) {
      query.push(`destination=${encodeURIComponent(String(dest.address).trim())}`);
    } else return "";
    query.push("travelmode=driving", "dir_action=navigate");
    return `https://www.google.com/maps/dir/?api=1&${query.join("&")}`;
  }

  /* ------------------------------------------------------------------ */
  /* Skeleton + export                                                   */
  /* ------------------------------------------------------------------ */

  function skeletonCards(count = 3, label = "Loading…") {
    let html = `<span class="sr-only" role="status">${escapeHtml(label)}</span>`;
    for (let i = 0; i < count; i++) {
      html += `
        <div class="skeleton-card" aria-hidden="true">
          <span class="skeleton skeleton--line skeleton--sm"></span>
          <span class="skeleton skeleton--line skeleton--lg"></span>
          <span class="skeleton skeleton--line"></span>
          <span class="skeleton skeleton--line"></span>
          <span class="skeleton skeleton--line skeleton--md"></span>
        </div>`;
    }
    return html;
  }

  window.SU = {
    api,
    ApiError,
    getMe,
    requireAuth,
    logout,
    authUrl,
    getConfig,
    safeNext,
    pageUrl,
    assetUrl,
    icon,
    ratingMeter,
    escapeHtml,
    money,
    moneyShort,
    formatDate,
    formatDateTime,
    timeAgo,
    validCoords,
    pickupCoords,
    vendorCoords,
    geoDistanceKm,
    formatDistance,
    formatEta,
    routeEstimate,
    navigationUrl,
    statusMeta,
    paymentMeta,
    itemsWeight,
    itemsSummary,
    toast,
    onEvent,
    initShell,
    skeletonCards,
    loadNotifications,
    markRead,
    currentFile,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      initShell();
    });
  } else {
    initShell();
  }
})();
