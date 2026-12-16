/* Scrap Assistant — floating chat widget loaded on every page.
   Standalone (works with or without window.SU), talks to POST /api/chat,
   renders rich price / estimate / order / vendor cards, quick replies,
   typing indicator and a session-persistent transcript. */

(() => {
  "use strict";

  if (window.__scrapUncleChatLoaded) return;
  window.__scrapUncleChatLoaded = true;

  const script = document.currentScript;
  const ASSET_BASE = script ? new URL("../", script.src) : new URL("/assets/", location.origin);
  const ICON_SPRITE =
    (window.SU && typeof window.SU.assetUrl === "function" && window.SU.assetUrl("images/icons.svg")) ||
    new URL("images/icons.svg", ASSET_BASE).href;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const API_URL = "/api/chat";
  const MAX_LEN = 500;
  const MAX_STORED = 28;
  const SEEN_KEY = "scrapuncle.chat.seen";
  const SERVICE_CHARGE = 10;

  const ICONS = new Set([
    "activity",
    "alert",
    "arrow",
    "box",
    "calendar",
    "chat",
    "check",
    "check-circle",
    "clock",
    "inbox",
    "info",
    "leaf",
    "minus",
    "pin",
    "receipt",
    "recycle",
    "refresh",
    "rupee",
    "scale",
    "send",
    "shield",
    "sparkles",
    "star",
    "truck",
    "wallet",
    "x",
  ]);

  const TONES = new Set(["new", "accepted", "arrived", "completed", "rejected", "due", "pending", "paid", "failed"]);

  const MATERIAL_ICONS = { paper: "inbox", plastic: "recycle", metal: "scale" };

  const state = {
    open: false,
    sending: false,
    user: null,
    owner: "guest",
    messages: [],
    greetingPromise: null,
    readyPromise: null,
    generation: 0,
  };

  let ui = null;
  let teaserTimer = null;
  let typingNode = null;
  let uidCounter = 0;

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                        */
  /* ------------------------------------------------------------------ */

  function h(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(className) {
    const node = h("button", className);
    node.type = "button";
    return node;
  }

  function iconEl(name, className = "") {
    const safeName = ICONS.has(name) ? name : "info";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", `icon${className ? ` ${className}` : ""}`);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", `${ICON_SPRITE}#i-${safeName}`);
    svg.append(use);
    return svg;
  }

  function uid() {
    uidCounter += 1;
    return `m${Date.now().toString(36)}${uidCounter}`;
  }

  function round2(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  function inr(value) {
    const amount = Number(value) || 0;
    const fractionDigits = Number.isInteger(amount) ? 0 : 2;
    return `\u20b9${amount.toLocaleString("en-IN", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: 2,
    })}`;
  }

  function formatWeight(value) {
    const weight = Number(value) || 0;
    return Number.isInteger(weight) ? String(weight) : String(round2(weight));
  }

  function formatDate(value) {
    const raw = String(value || "");
    if (!raw) return "Date to confirm";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    return new Intl.DateTimeFormat("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(date);
  }

  function safeTone(value, fallback = "new") {
    const tone = String(value || "");
    return TONES.has(tone) ? tone : fallback;
  }

  function resolveHref(href) {
    const raw = String(href || "").trim();
    if (!raw || /[\u0000-\u001f]/.test(raw)) return "";
    try {
      const url = new URL(raw, `${location.origin}/`);
      if (url.origin !== location.origin) return "";
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return url.pathname + url.search + url.hash;
    } catch (error) {
      return "";
    }
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function delay(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  /* ------------------------------------------------------------------ */
  /* Transcript persistence                                               */
  /* ------------------------------------------------------------------ */

  function storageKey() {
    return `scrapuncle.chat.v1.${state.owner}`;
  }

  function readStoredMessages() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(storageKey()) || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((entry) => entry && (entry.role === "user" || entry.role === "bot") && typeof entry.text === "string")
        .slice(-MAX_STORED)
        .map((entry) => ({
          id: typeof entry.id === "string" && /^[a-z0-9]{1,40}$/i.test(entry.id) ? entry.id : uid(),
          role: entry.role,
          text: entry.text.slice(0, 1400),
          quickReplies: Array.isArray(entry.quickReplies) ? entry.quickReplies.slice(0, 6) : [],
          card: entry.card && typeof entry.card === "object" ? entry.card : null,
        }));
    } catch (error) {
      return [];
    }
  }

  function saveMessages() {
    try {
      if (!state.messages.length) sessionStorage.removeItem(storageKey());
      else sessionStorage.setItem(storageKey(), JSON.stringify(state.messages.slice(-MAX_STORED)));
    } catch (error) {
      /* Storage is optional. */
    }
  }

  function hasSeenTeaser() {
    try {
      return sessionStorage.getItem(SEEN_KEY) === "1";
    } catch (error) {
      return false;
    }
  }

  function markSeen() {
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch (error) {
      /* Storage is optional. */
    }
  }

  /* ------------------------------------------------------------------ */
  /* Cards                                                                */
  /* ------------------------------------------------------------------ */

  function cardHead(iconName, title) {
    const head = h("div", "su-chat-card-head");
    const heading = h("span", "su-chat-card-title");
    heading.append(iconEl(iconName), document.createTextNode(String(title)));
    head.append(heading);
    return head;
  }

  function renderActions(actions) {
    const list = Array.isArray(actions) ? actions.slice(0, 4) : [];
    const wrap = h("div", "su-chat-actions");
    for (const action of list) {
      const label = String(action?.label || "").trim().slice(0, 48);
      if (!label) continue;
      const className = `su-chat-action${action.primary ? " su-chat-action--primary" : ""}`;
      if (Array.isArray(action.prefillItems) && action.prefillItems.length) {
        const btn = button(className);
        btn.textContent = label;
        btn.addEventListener("click", () => {
          prefillCart(action.prefillItems);
          const href = resolveHref(action.href || "pages/customer/scrap-selection.html");
          if (href) location.href = href;
        });
        wrap.append(btn);
      } else if (action.href) {
        const href = resolveHref(action.href);
        if (!href) continue;
        const anchor = h("a", className, label);
        anchor.href = href;
        wrap.append(anchor);
      } else if (action.send) {
        const btn = button(className);
        btn.textContent = label;
        btn.addEventListener("click", () => sendMessage(String(action.send)));
        wrap.append(btn);
      }
    }
    return wrap.childElementCount ? wrap : null;
  }

  function prefillCart(items) {
    const clean = [];
    for (const item of (Array.isArray(items) ? items : []).slice(0, 20)) {
      const name = String(item?.name || "").trim().slice(0, 70);
      const weight = Number(item?.weight);
      const rate = Number(item?.rate);
      const cost = Number(item?.cost);
      if (!name || !(weight > 0) || !(rate > 0) || !(cost > 0)) continue;
      clean.push({ name, weight: round2(weight), rate, cost: round2(cost) });
    }
    if (!clean.length) return;
    try {
      localStorage.setItem("scrapuncle.cart", JSON.stringify(clean));
      const subtotal = clean.reduce((sum, item) => sum + item.cost, 0);
      localStorage.setItem("scrapAmount", (subtotal + SERVICE_CHARGE).toFixed(2));
    } catch (error) {
      /* Storage is optional; the selection page will just open without a prefill. */
    }
  }

  function renderPricesCard(card) {
    const root = h("div", "su-chat-card");
    root.append(cardHead("rupee", "Today's rates"));
    const body = h("div", "su-chat-card-body");
    const rows = Array.isArray(card.rows) ? card.rows.slice(0, 8) : [];
    for (const row of rows) {
      const line = h("div", "su-chat-line-item");
      const main = h("div", "su-chat-line-main");
      const tile = h("span", "su-chat-tile");
      tile.append(iconEl(MATERIAL_ICONS[row?.key] || (typeof row?.icon === "string" ? row.icon : "box")));
      const copy = h("div", "su-chat-line-copy");
      copy.append(
        h("strong", "", String(row?.name || "Scrap")),
        h("small", "", String(row?.note || ""))
      );
      main.append(tile, copy);
      line.append(main, h("span", "su-chat-line-amount", `${inr(row?.rate)}/kg`));
      body.append(line);
    }
    const service = Number.isFinite(Number(card.serviceCharge)) ? Number(card.serviceCharge) : SERVICE_CHARGE;
    const firstMini = h("div", "su-chat-mini-row su-chat-mini-row--lead");
    firstMini.append(h("span", "", "Flat service charge"), h("span", "", inr(service)));
    body.append(firstMini);
    body.append(
      h("p", "su-chat-est-note", "Custom scrap is welcome too — add it at your own expected rate when you book.")
    );
    root.append(body);
    return root;
  }

  function renderEstimateCard(card) {
    const root = h("div", "su-chat-card");
    root.append(cardHead("rupee", "Pickup estimate"));
    const body = h("div", "su-chat-card-body");
    const items = Array.isArray(card.items) ? card.items.slice(0, 12) : [];
    for (const item of items) {
      const line = h("div", "su-chat-line-item");
      const main = h("div", "su-chat-line-main");
      const tile = h("span", "su-chat-tile");
      tile.append(iconEl(MATERIAL_ICONS[item?.key] || "box"));
      const copy = h("div", "su-chat-line-copy");
      copy.append(
        h("strong", "", String(item?.scrapName || item?.name || "Scrap")),
        h("small", "", `${formatWeight(item?.weight)} kg \u00d7 ${inr(item?.rate)}/kg`)
      );
      main.append(tile, copy);
      line.append(main, h("span", "su-chat-line-amount", inr(item?.cost)));
      body.append(line);
    }
    const subtotalRow = h("div", "su-chat-mini-row su-chat-mini-row--lead");
    subtotalRow.append(h("span", "", "Scrap value"), h("span", "", inr(card.subtotal)));
    const serviceRow = h("div", "su-chat-mini-row");
    serviceRow.append(
      h("span", "", "Service charge"),
      h("span", "", inr(Number.isFinite(Number(card.serviceCharge)) ? Number(card.serviceCharge) : SERVICE_CHARGE))
    );
    const totalRow = h("div", "su-chat-total");
    totalRow.append(h("span", "", "Estimated total"), h("strong", "", inr(card.total)));
    body.append(
      subtotalRow,
      serviceRow,
      totalRow,
      h("p", "su-chat-est-note", "Paid to you by the vendor at pickup. The final amount is confirmed after weighing.")
    );
    root.append(body);
    const actions = renderActions(card.actions);
    if (actions) root.append(actions);
    return root;
  }

  function renderOrderCard(card) {
    const root = h("div", "su-chat-card");
    const head = cardHead("receipt", `Order ${card.id || ""}`.trim());
    const tone = safeTone(card.statusTone, "new");
    const pill = h("span", `su-chat-pill su-chat-pill--${tone}`);
    pill.append(iconEl(card.statusIcon, ""), document.createTextNode(String(card.statusLabel || card.status || "Status")));
    head.append(pill);
    root.append(head);

    const body = h("div", "su-chat-card-body");
    const summary = h("div", "su-chat-order-summary");
    const weight = Number(card.weight) || 0;
    const count = Number(card.itemCount) || 0;
    summary.append(
      h("strong", "", String(card.itemsSummary || "Scrap pickup")),
      h("span", "", `${formatWeight(weight)} kg \u00b7 ${count} item${count === 1 ? "" : "s"}`)
    );
    body.append(summary);

    const meta = h("dl", "su-chat-order-meta");
    const addMeta = (label, value, className = "") => {
      const text = String(value || "").trim();
      if (!text) return;
      const cell = h("div");
      cell.append(h("dt", "", label), h("dd", className, text));
      meta.append(cell);
    };
    addMeta("Pickup", [formatDate(card.pickupDate), card.pickupSlot].filter(Boolean).join(" \u00b7 "));
    const paidTone = safeTone(card.paymentTone, "due");
    addMeta("Amount", inr(card.amount), `su-chat-tone--${paidTone}`);
    if (card.vendorName) addMeta("Vendor", card.vendorName);
    if (card.customerName) addMeta("Customer", card.customerName);
    if (card.addressPreview) addMeta("Area", card.addressPreview);
    addMeta("Payment", card.paymentLabel || "Due at pickup", `su-chat-tone--${paidTone}`);
    body.append(meta);
    root.append(body);

    const actions = renderActions(card.actions);
    if (actions) root.append(actions);
    return root;
  }

  function renderVendorCard(card) {
    const root = h("div", "su-chat-card");
    root.append(cardHead("activity", "Your board"));
    const body = h("div", "su-chat-card-body");
    const stats = h("div", "su-chat-stats");
    for (const stat of (Array.isArray(card.stats) ? card.stats : []).slice(0, 4)) {
      const tone = safeTone(stat?.tone, "new");
      const cell = h("div", `su-chat-stat su-chat-stat--${tone}`);
      cell.append(h("strong", "", String(Number(stat?.value) || 0)), h("span", "", String(stat?.label || "")));
      stats.append(cell);
    }
    body.append(stats);
    for (const order of (Array.isArray(card.activeOrders) ? card.activeOrders : []).slice(0, 3)) {
      const row = h("div", "su-chat-vendor-order");
      const copy = h("div", "su-chat-order-summary");
      copy.append(
        h("strong", "", String(order?.id || "Order")),
        h("span", "", `${order?.customerName || "Customer"} \u00b7 ${order?.statusLabel || order?.status || ""}`)
      );
      const amount = h("span", "su-chat-line-amount", inr(order?.amount));
      row.append(copy, amount);
      body.append(row);
    }
    root.append(body);
    const actions = renderActions(card.actions);
    if (actions) root.append(actions);
    return root;
  }

  function renderCard(card) {
    if (!card || typeof card !== "object") return null;
    switch (card.type) {
      case "prices":
        return renderPricesCard(card);
      case "estimate":
        return renderEstimateCard(card);
      case "order":
        return renderOrderCard(card);
      case "vendor":
        return renderVendorCard(card);
      default:
        return null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Messages                                                             */
  /* ------------------------------------------------------------------ */

  function botAvatar() {
    const avatar = h("span", "su-chat-row-avatar");
    avatar.setAttribute("aria-hidden", "true");
    avatar.append(iconEl("sparkles"));
    return avatar;
  }

  function buildQuickReplies(message) {
    if (!Array.isArray(message.quickReplies) || !message.quickReplies.length) return null;
    const wrap = h("div", "su-chat-quick");
    for (const reply of message.quickReplies.slice(0, 6)) {
      const label = String(reply?.label || "").trim().slice(0, 48);
      if (!label) continue;
      if (reply.href) {
        const href = resolveHref(reply.href);
        if (!href) continue;
        const anchor = h("a", "su-chat-chip su-chat-chip--link", label);
        anchor.href = href;
        wrap.append(anchor);
      } else {
        const chip = button("su-chat-chip");
        chip.textContent = label;
        chip.addEventListener("click", () => sendMessage(String(reply.send || label)));
        wrap.append(chip);
      }
    }
    return wrap.childElementCount ? wrap : null;
  }

  function appendMessageNode(message, { instant = false } = {}) {
    if (!ui) return;
    const row = h("div", `su-chat-row${message.role === "user" ? " su-chat-row--user" : ""}${instant ? " su-chat-instant" : ""}`);
    row.dataset.msgId = message.id;

    if (message.role === "user") {
      row.append(h("div", "su-chat-bubble", message.text));
    } else {
      const content = h("div", "su-chat-content");
      content.append(h("div", "su-chat-bubble", message.text));
      const card = renderCard(message.card);
      if (card) content.append(card);
      const quick = buildQuickReplies(message);
      if (quick) content.append(quick);
      row.append(botAvatar(), content);
    }

    ui.messagesEl.append(row);
    updateQuickReplyVisibility();
    scrollToBottom();
  }

  function renderAll() {
    if (!ui) return;
    ui.messagesEl.replaceChildren();
    for (const message of state.messages) appendMessageNode(message, { instant: true });
    updateQuickReplyVisibility();
    scrollToBottom();
  }

  function updateQuickReplyVisibility() {
    if (!ui) return;
    const lastId = state.messages.length ? state.messages[state.messages.length - 1].id : "";
    for (const row of ui.messagesEl.querySelectorAll("[data-msg-id]")) {
      const quick = row.querySelector(".su-chat-quick");
      if (!quick) continue;
      quick.hidden = state.sending || row.dataset.msgId !== lastId;
    }
  }

  function scrollToBottom() {
    if (!ui) return;
    ui.messagesEl.scrollTop = ui.messagesEl.scrollHeight;
  }

  function showTyping() {
    if (!ui || typingNode) return;
    typingNode = h("div", "su-chat-row su-chat-typing");
    typingNode.setAttribute("role", "status");
    typingNode.setAttribute("aria-label", "Scrap Assistant is typing");
    const bubble = h("div", "su-chat-bubble");
    for (let index = 0; index < 3; index++) {
      const dot = h("span", "su-chat-typing-dot");
      dot.setAttribute("aria-hidden", "true");
      bubble.append(dot);
    }
    typingNode.append(botAvatar(), bubble);
    ui.messagesEl.append(typingNode);
    scrollToBottom();
  }

  function clearTyping() {
    if (typingNode) {
      typingNode.remove();
      typingNode = null;
    }
  }

  function updateComposer() {
    if (!ui) return;
    ui.sendBtn.disabled = state.sending;
    ui.form.setAttribute("aria-busy", state.sending ? "true" : "false");
    updateQuickReplyVisibility();
  }

  /* ------------------------------------------------------------------ */
  /* Server communication                                                 */
  /* ------------------------------------------------------------------ */

  async function postChat(message, signal) {
    const response = await fetch(API_URL, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ message }),
      signal,
    });
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      const messageText =
        response.status === 429
          ? data?.error || "Whoa, that's a lot of questions! Give me a few seconds and try again."
          : data?.error || "I couldn't reach Scrap Uncle just now. Please try again in a moment.";
      const error = new Error(messageText);
      error.status = response.status;
      throw error;
    }
    if (!data || typeof data.reply !== "string") {
      throw new Error("I didn't catch that. Could you try asking again?");
    }
    return data;
  }

  function offlineGreeting() {
    return {
      reply:
        "Hi! I'm the Scrap Uncle assistant. I can share today's scrap rates, estimate your pickup value, help you book and explain payouts. What would you like to do?",
      quickReplies: [
        { label: "Estimate my scrap" },
        { label: "Scrap prices" },
        { label: "Book a pickup" },
        { label: "How do I get paid?" },
      ],
    };
  }

  function ensureGreeting(force = false) {
    if (!force && (state.messages.length || state.greetingPromise)) return state.greetingPromise || Promise.resolve();
    const generation = state.generation;

    state.greetingPromise = (async () => {
      await state.readyPromise;
      if (generation !== state.generation) return;
      if (!force && state.messages.length) return;

      showTyping();
      const started = performance.now();
      let payload;
      try {
        payload = await postChat("hi");
      } catch (error) {
        payload = offlineGreeting();
      }
      const minDelay = prefersReducedMotion() ? 120 : 420;
      const elapsed = performance.now() - started;
      if (elapsed < minDelay) await delay(minDelay - elapsed);
      clearTyping();
      if (generation !== state.generation) return;
      if (!force && state.messages.length) return;

      const message = {
        id: uid(),
        role: "bot",
        text: payload.reply,
        quickReplies: Array.isArray(payload.quickReplies) ? payload.quickReplies : [],
        card: payload.card || null,
      };
      state.messages.push(message);
      state.messages = state.messages.slice(-MAX_STORED);
      appendMessageNode(message);
      saveMessages();
      updateQuickReplyVisibility();
      scrollToBottom();
    })()
      .catch(() => {
        /* Fallback greeting already handled above. */
      })
      .finally(() => {
        state.greetingPromise = null;
      });

    return state.greetingPromise;
  }

  async function sendMessage(rawText) {
    const text = String(rawText || "").replace(/\s+/g, " ").trim().slice(0, MAX_LEN);
    if (!text || state.sending || !ui) return;
    if (state.greetingPromise) {
      try {
        await state.greetingPromise;
      } catch (error) {
        /* ignore */
      }
    }
    if (state.sending) return;

    const generation = state.generation;
    state.sending = true;
    updateComposer();

    const userMessage = { id: uid(), role: "user", text };
    state.messages.push(userMessage);
    appendMessageNode(userMessage);
    updateQuickReplyVisibility();
    saveMessages();
    showTyping();

    const started = performance.now();
    let payload = null;
    let errorText = "";
    try {
      payload = await postChat(text);
    } catch (error) {
      errorText = error?.message || "Something went wrong. Please try again.";
    }

    const minDelay = prefersReducedMotion() ? 160 : 480;
    const elapsed = performance.now() - started;
    if (elapsed < minDelay) await delay(minDelay - elapsed);
    if (generation !== state.generation) return;

    clearTyping();
    const botMessage = errorText
      ? {
          id: uid(),
          role: "bot",
          text: errorText,
          quickReplies: [
            { label: "Try again", send: text },
            { label: "Scrap prices", send: "Show scrap prices" },
          ],
          card: null,
        }
      : {
          id: uid(),
          role: "bot",
          text: payload.reply,
          quickReplies: Array.isArray(payload.quickReplies) ? payload.quickReplies : [],
          card: payload.card || null,
        };

    state.messages.push(botMessage);
    state.sending = false;
    const overflow = state.messages.length > MAX_STORED;
    if (overflow) state.messages = state.messages.slice(-MAX_STORED);
    saveMessages();
    updateComposer();

    if (overflow) {
      renderAll();
    } else {
      appendMessageNode(botMessage);
      updateQuickReplyVisibility();
      scrollToBottom();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Teaser, open/close, boot                                             */
  /* ------------------------------------------------------------------ */

  function hideTeaser(mark = false) {
    if (!ui) return;
    if (teaserTimer) {
      window.clearTimeout(teaserTimer);
      teaserTimer = null;
    }
    ui.teaser.hidden = true;
    if (mark) markSeen();
  }

  function showTeaser() {
    if (!ui || state.open || hasSeenTeaser()) return;
    ui.teaser.hidden = false;
    ui.badge.hidden = false;
    teaserTimer = window.setTimeout(() => {
      hideTeaser(true);
    }, 12000);
  }

  function openChat() {
    if (!ui || state.open) return;
    state.open = true;
    hideTeaser(true);
    if (teaserTimer) {
      window.clearTimeout(teaserTimer);
      teaserTimer = null;
    }
    ui.root.classList.add("is-open");
    ui.panel.hidden = false;
    ui.launcher.setAttribute("aria-expanded", "true");
    ui.launcher.setAttribute("aria-label", "Close Scrap Assistant");
    ui.badge.hidden = true;
    scrollToBottom();
    if (!state.messages.length) ensureGreeting();
    const finePointer = !window.matchMedia || window.matchMedia("(pointer: fine)").matches;
    if (finePointer) {
      window.setTimeout(() => {
        if (state.open) ui.input.focus({ preventScroll: true });
      }, 90);
    }
  }

  function closeChat() {
    if (!ui || !state.open) return;
    state.open = false;
    ui.root.classList.remove("is-open");
    ui.panel.hidden = true;
    ui.launcher.setAttribute("aria-expanded", "false");
    ui.launcher.setAttribute("aria-label", "Open Scrap Assistant");
    ui.launcher.focus({ preventScroll: true });
  }

  function startNewChat() {
    if (!ui) return;
    state.generation += 1;
    state.sending = false;
    state.greetingPromise = null;
    state.messages = [];
    clearTyping();
    saveMessages();
    renderAll();
    updateComposer();
    ui.input.value = "";
    ensureGreeting(true);
    ui.input.focus({ preventScroll: true });
  }

  async function resolveUser() {
    try {
      if (window.SU && typeof window.SU.getMe === "function") {
        return (await window.SU.getMe()) || null;
      }
      const response = await fetch("/api/auth/me", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return null;
      const payload = await response.json();
      return payload?.user || null;
    } catch (error) {
      return null;
    }
  }

  function bootWidget() {
    state.readyPromise = (async () => {
      const user = await resolveUser();
      state.user = user;
      state.owner = user ? `${user.role || "user"}:${user.id ?? "me"}` : "guest";
      state.messages = readStoredMessages();
      if (state.messages.length) {
        renderAll();
      } else if (state.open) {
        /* Opened before boot finished. */
        ensureGreeting();
      }
      if (!state.messages.length && !hasSeenTeaser() && !state.open) {
        window.setTimeout(showTeaser, 1100);
      }
    })();
  }

  function buildUi() {
    const root = h("div", "su-chat");
    root.id = "suChat";

    const teaser = h("div", "su-chat-teaser");
    teaser.id = "suChatTeaser";
    teaser.hidden = true;
    const teaserOpen = button("su-chat-teaser-open");
    teaserOpen.append(
      h("strong", "", "Scrap Assistant"),
      h("span", "", "Get an instant estimate for your scrap")
    );
    const teaserDismiss = button("su-chat-teaser-dismiss");
    teaserDismiss.setAttribute("aria-label", "Dismiss chat suggestion");
    teaserDismiss.append(iconEl("x"));
    teaser.append(teaserOpen, teaserDismiss);

    const panel = h("section", "su-chat-panel");
    panel.id = "suChatPanel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Scrap Assistant chat");
    panel.hidden = true;

    const head = h("header", "su-chat-head");
    const avatar = h("span", "su-chat-avatar");
    avatar.setAttribute("aria-hidden", "true");
    avatar.append(iconEl("chat"));
    const avatarSpark = h("span", "su-chat-avatar-spark");
    avatarSpark.setAttribute("aria-hidden", "true");
    avatarSpark.append(iconEl("sparkles"));
    avatar.append(avatarSpark);

    const idBox = h("span", "su-chat-id");
    idBox.append(h("strong", "", "Scrap Assistant"));
    const status = h("span", "su-chat-status");
    const statusDot = h("span", "su-chat-status-dot");
    statusDot.setAttribute("aria-hidden", "true");
    status.append(statusDot, document.createTextNode("Online \u00b7 replies instantly"));
    idBox.append(status);

    const newBtn = button("su-chat-icon-btn");
    newBtn.dataset.chatNew = "";
    newBtn.setAttribute("aria-label", "Start a new chat");
    newBtn.title = "New chat";
    newBtn.append(iconEl("refresh"));

    const closeBtn = button("su-chat-icon-btn");
    closeBtn.dataset.chatClose = "";
    closeBtn.setAttribute("aria-label", "Minimize chat");
    closeBtn.title = "Minimize";
    closeBtn.append(iconEl("minus"));
    head.append(avatar, idBox, newBtn, closeBtn);

    const messagesEl = h("div", "su-chat-messages");
    messagesEl.id = "suChatMessages";
    messagesEl.setAttribute("role", "log");
    messagesEl.setAttribute("aria-live", "polite");
    messagesEl.setAttribute("aria-relevant", "additions text");
    messagesEl.setAttribute("aria-label", "Conversation with Scrap Assistant");

    const form = h("form", "su-chat-form");
    form.id = "suChatForm";
    form.noValidate = true;
    form.autocomplete = "off";
    const inputLabel = h("label", "sr-only", "Message Scrap Assistant");
    inputLabel.htmlFor = "suChatInput";
    const input = h("input", "su-chat-input");
    input.id = "suChatInput";
    input.name = "message";
    input.type = "text";
    input.maxLength = MAX_LEN;
    input.placeholder = "Ask about prices, pickup or your order\u2026";
    input.autocomplete = "off";
    input.setAttribute("enterkeyhint", "send");
    const sendBtn = button("su-chat-send");
    sendBtn.type = "submit";
    sendBtn.id = "suChatSend";
    sendBtn.setAttribute("aria-label", "Send message");
    sendBtn.title = "Send";
    sendBtn.append(iconEl("send"));
    form.append(inputLabel, input, sendBtn);

    const foot = h("p", "su-chat-foot", "Scrap Assistant \u00b7 final amount is confirmed after weighing");
    panel.append(head, messagesEl, form, foot);

    const launcher = button("su-chat-launcher");
    launcher.id = "suChatLauncher";
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "suChatPanel");
    launcher.setAttribute("aria-label", "Open Scrap Assistant");
    const haloOne = h("span", "su-chat-halo");
    haloOne.setAttribute("aria-hidden", "true");
    const haloTwo = h("span", "su-chat-halo su-chat-halo--2");
    haloTwo.setAttribute("aria-hidden", "true");
    const badge = h("span", "su-chat-badge", "1");
    badge.id = "suChatBadge";
    badge.hidden = true;
    badge.setAttribute("aria-hidden", "true");
    launcher.append(haloOne, haloTwo, iconEl("chat", "su-chat-icon-open"), iconEl("x", "su-chat-icon-close"), badge);

    root.append(teaser, panel, launcher);
    document.body.append(root);

    ui = { root, teaser, teaserOpen, teaserDismiss, panel, newBtn, closeBtn, messagesEl, form, input, sendBtn, launcher, badge };

    launcher.addEventListener("click", () => {
      if (state.open) closeChat();
      else openChat();
    });
    closeBtn.addEventListener("click", closeChat);
    newBtn.addEventListener("click", startNewChat);
    teaserOpen.addEventListener("click", openChat);
    teaserDismiss.addEventListener("click", () => {
      hideTeaser(true);
      ui.badge.hidden = true;
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = ui.input.value.trim();
      if (!value || state.sending) return;
      ui.input.value = "";
      sendMessage(value);
    });
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeChat();
      }
    });
    root.addEventListener("click", (event) => event.stopPropagation());
  }

  function init() {
    if (document.getElementById("suChat")) return;
    buildUi();
    bootWidget();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
