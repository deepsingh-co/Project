/* Scrap Uncle assistant — deterministic intent engine for POST /api/chat.
   No external AI service or API key is needed: rates, estimates, pickup
   guidance and signed-in order status all come from the app's own data.
   The client renders every field as text, and the endpoint is rate-limited. */

import { PICKUP_SLOTS, SERVICE_CHARGE } from "./config.js";

export const CHAT_MAX_MESSAGE = 500;

const MATERIALS = [
  {
    key: "paper",
    name: "Paper",
    scrapName: "Paper Scrap",
    rate: 10,
    icon: "inbox",
    note: "Newspapers, cardboard, books",
    aliases: [
      "newspapers",
      "newspaper",
      "news paper",
      "cardboard",
      "cartons",
      "carton",
      "magazines",
      "magazine",
      "notebooks",
      "books",
      "papers",
      "paper",
    ],
  },
  {
    key: "plastic",
    name: "Plastic",
    scrapName: "Plastic Scrap",
    rate: 15,
    icon: "recycle",
    note: "Bottles, containers, polythene",
    aliases: [
      "pet bottles",
      "pet bottle",
      "plastics",
      "polythene",
      "containers",
      "container",
      "bottles",
      "bottle",
      "plastic",
    ],
  },
  {
    key: "metal",
    name: "Metal",
    scrapName: "Metal Scrap",
    rate: 20,
    icon: "scale",
    note: "Iron, steel, aluminium, copper",
    aliases: [
      "scrap metal",
      "aluminium",
      "aluminum",
      "metals",
      "copper",
      "brass",
      "steel",
      "metal",
      "iron",
      "tin",
    ],
  },
];

const MATERIAL_ORDER = new Map(MATERIALS.map((material, index) => [material.key, index]));

const ALIAS_ENTRIES = MATERIALS.flatMap((material) =>
  material.aliases.map((alias) => ({ alias, material }))
).sort((a, b) => b.alias.length - a.alias.length);

const ALIAS_TO_MATERIAL = new Map(ALIAS_ENTRIES.map((entry) => [entry.alias, entry.material]));
const ALIAS_SOURCE = ALIAS_ENTRIES.map((entry) => entry.alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const ROLE_PAGES = {
  book: "pages/customer/scrap-selection.html",
  history: "pages/customer/history.html",
  order: (id) => `pages/customer/order-confirmation.html?order=${encodeURIComponent(id)}`,
  tracking: (id) => `pages/customer/tracking.html?order=${encodeURIComponent(id)}`,
  payment: (id) => `pages/vendor/payment.html?order=${encodeURIComponent(id)}`,
  dashboard: "pages/vendor/dashboard.html",
  dashboardHistory: "pages/vendor/dashboard.html#history",
  customerAuth: "pages/customer/auth.html",
  vendorAuth: "pages/vendor/auth.html",
  contact: "pages/contact.html",
  about: "pages/about.html",
};

const STATUS_META = {
  new: { label: "Awaiting vendor", tone: "new", icon: "clock" },
  accepted: { label: "Vendor accepted", tone: "accepted", icon: "check-circle" },
  en_route: { label: "On the way", tone: "accepted", icon: "truck" },
  arrived: { label: "Arrived at pickup", tone: "arrived", icon: "pin" },
  completed: { label: "Completed", tone: "completed", icon: "check-circle" },
  cancelled: { label: "Cancelled", tone: "rejected", icon: "x" },
  rejected: { label: "Declined", tone: "rejected", icon: "x" },
};

const PAYMENT_META = {
  unpaid: { label: "Due at pickup", tone: "due" },
  pending: { label: "Payment in progress", tone: "pending" },
  paid: { label: "Paid via Razorpay", tone: "paid" },
  "paid-demo": { label: "Paid (demo mode)", tone: "paid" },
  "paid-cash": { label: "Paid in cash", tone: "paid" },
  failed: { label: "Payment failed", tone: "failed" },
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const chip = (label, send = label) => ({ label, send });
const link = (label, href) => ({ label, href });

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function inr(value) {
  const amount = Number(value) || 0;
  const formatted = Number.isInteger(amount)
    ? amount.toLocaleString("en-IN")
    : amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `₹${formatted}`;
}

function formatWeight(value) {
  const weight = Number(value) || 0;
  return Number.isInteger(weight) ? String(weight) : String(round2(weight));
}

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9.\u20b9'\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function respond(reply, quickReplies = [], extra = {}) {
  const payload = {
    reply,
    intent: extra.intent || "general",
    quickReplies: Array.isArray(quickReplies) ? quickReplies.filter(Boolean) : [],
  };
  if (extra.card) payload.card = extra.card;
  return payload;
}

/* ------------------------------------------------------------------ */
/* Scrap mention + estimate parser                                     */
/* ------------------------------------------------------------------ */

function parseScrapMentions(text) {
  const quantities = [];
  const qtyRe = /(\d+(?:\.\d+)?)\s*(?:kgs?|kilos?|kilograms?)\b/g;
  let match;
  while ((match = qtyRe.exec(text))) {
    const weight = Number(match[1]);
    if (Number.isFinite(weight) && weight > 0 && weight <= 100000) {
      quantities.push({ weight, start: match.index, end: qtyRe.lastIndex });
    }
  }

  const mentions = [];
  const aliasRe = new RegExp(`\\b(${ALIAS_SOURCE})\\b`, "g");
  while ((match = aliasRe.exec(text))) {
    const material = ALIAS_TO_MATERIAL.get(match[1]);
    if (material) mentions.push({ material, start: match.index, end: aliasRe.lastIndex });
  }

  const materialsSeen = [];
  for (const mention of mentions) {
    if (!materialsSeen.some((material) => material.key === mention.material.key)) {
      materialsSeen.push(mention.material);
    }
  }

  if (quantities.length && mentions.length) {
    /* Greedy nearest pairing: each quantity claims its closest unused
       material mention, so "paper 8 kg plastic 3 kg" and
       "8 kg paper and 3 kg plastic" both resolve correctly. */
    const pairs = [];
    quantities.forEach((quantity, qIndex) => {
      mentions.forEach((mention, mIndex) => {
        const distance =
          mention.end <= quantity.start
            ? quantity.start - mention.end
            : mention.start >= quantity.end
              ? mention.start - quantity.end
              : 0;
        pairs.push({ qIndex, mIndex, distance });
      });
    });
    pairs.sort((a, b) => a.distance - b.distance || a.qIndex - b.qIndex || a.mIndex - b.mIndex);

    const quantityMaterials = new Array(quantities.length).fill(null);
    const usedMentions = new Set();
    for (const pair of pairs) {
      if (quantityMaterials[pair.qIndex] || usedMentions.has(pair.mIndex)) continue;
      quantityMaterials[pair.qIndex] = mentions[pair.mIndex].material;
      usedMentions.add(pair.mIndex);
    }

    /* "5 kg and 3 kg paper" — only one material in the sentence, so all
       weights belong to it. */
    if (materialsSeen.length === 1) {
      for (let index = 0; index < quantityMaterials.length; index++) {
        if (!quantityMaterials[index]) quantityMaterials[index] = materialsSeen[0];
      }
    }

    const grouped = new Map();
    const unmatchedWeights = [];
    quantities.forEach((quantity, index) => {
      const material = quantityMaterials[index];
      if (!material) {
        unmatchedWeights.push(quantity.weight);
        return;
      }
      const current = grouped.get(material.key);
      if (current) current.weight = round2(current.weight + quantity.weight);
      else grouped.set(material.key, { material, weight: quantity.weight });
    });

    const items = [...grouped.values()]
      .sort((a, b) => MATERIAL_ORDER.get(a.material.key) - MATERIAL_ORDER.get(b.material.key))
      .map(({ material, weight }) => ({
        key: material.key,
        name: material.name,
        scrapName: material.scrapName,
        rate: material.rate,
        weight,
        cost: round2(weight * material.rate),
      }));

    const subtotal = round2(items.reduce((sum, item) => sum + item.cost, 0));
    const total = items.length ? round2(subtotal + SERVICE_CHARGE) : 0;
    return { quantities, items, subtotal, total, materialsSeen, unmatchedWeights: items.length ? unmatchedWeights : quantities.map((q) => q.weight) };
  }

  return {
    quantities,
    items: [],
    subtotal: 0,
    total: 0,
    materialsSeen,
    unmatchedWeights: quantities.map((quantity) => quantity.weight),
  };
}

function pricesCard() {
  return {
    type: "prices",
    rows: MATERIALS.map((material) => ({
      key: material.key,
      name: material.name,
      rate: material.rate,
      icon: material.icon,
      note: material.note,
    })),
    serviceCharge: SERVICE_CHARGE,
    custom: true,
  };
}

/* ------------------------------------------------------------------ */
/* Intent copy                                                         */
/* ------------------------------------------------------------------ */

function greetingReply(context) {
  const user = context.user || null;
  if (user?.role === "customer") {
    const firstName = String(user.name || "").trim().split(/\s+/)[0] || "there";
    const active = (context.orders || []).filter((order) =>
      ["new", "accepted", "en_route", "arrived"].includes(order.status)
    );
    if (active.length) {
      return respond(
        `Hi ${firstName}! You have ${active.length} active pickup${active.length === 1 ? "" : "s"} in motion. Ask me for a status update, or tell me what scrap you're selling for a quick estimate.`,
        [chip("Track my pickup"), chip("Estimate my scrap"), chip("Scrap prices"), chip("How do I get paid?")],
        { intent: "greeting" }
      );
    }
    return respond(
      `Hi ${firstName}! I can price your scrap, help you book a pickup and explain how payment works. What would you like to do?`,
      [chip("Estimate my scrap"), chip("Scrap prices"), chip("Book a pickup"), chip("How do I get paid?")],
      { intent: "greeting" }
    );
  }
  if (user?.role === "vendor") {
    const biz = user.businessName || String(user.name || "").trim().split(/\s+/)[0] || "there";
    const newCount = context.vendor?.newCount || 0;
    const line = newCount
      ? `You have ${newCount} new request${newCount === 1 ? "" : "s"} waiting on your board.`
      : "Your board is all caught up right now.";
    return respond(
      `Hi ${biz}! ${line} I can summarise your board, explain payouts or point you around the dashboard.`,
      [chip("Show my board"), chip("How does payout work?"), link("Open dashboard", ROLE_PAGES.dashboard)],
      { intent: "greeting" }
    );
  }
  return respond(
    "Hi, I'm the Scrap Uncle assistant. I can estimate your scrap value, share today's rates, help you book a doorstep pickup or explain how payment works. What would you like to try?",
    [chip("Estimate my scrap"), chip("Scrap prices"), chip("Book a pickup"), chip("How do I get paid?")],
    { intent: "greeting" }
  );
}

function estimateResponse(scrap, context) {
  const role = context.user?.role || "guest";
  const totalWeight = scrap.items.reduce((sum, item) => sum + item.weight, 0);

  if (!scrap.items.length) {
    const weight = scrap.quantities[0].weight;
    const prompt = formatWeight(weight);
    return respond(
      `I can price Paper, Plastic and Metal straight away. Which material is closest to ${prompt} kg? Anything else can be added as custom scrap when you book.`,
      [
        ...MATERIALS.map((material) => chip(`${prompt} kg ${material.key}`, `${prompt} kg ${material.key}`)),
        link("Book with custom scrap", ROLE_PAGES.book),
      ],
      { intent: "estimate" }
    );
  }

  const name = context.user?.name ? String(context.user.name).trim().split(/\s+/)[0] : "";
  let reply = `${name ? `Nice, ${name} — here's` : "Here's"} your estimate for ${formatWeight(totalWeight)} kg of scrap: ${inr(scrap.total)} at pickup. That includes the flat ${inr(SERVICE_CHARGE)} service charge; the final amount is confirmed after weighing.`;
  if (scrap.unmatchedWeights.length) {
    const extraWeight = formatWeight(round2(scrap.unmatchedWeights.reduce((sum, weight) => sum + weight, 0)));
    reply += ` I couldn't price ${extraWeight} kg — add anything else as custom scrap on the booking page.`;
  }

  const actions = [];
  if (role !== "vendor") {
    actions.push({
      label: "Book this pickup",
      href: ROLE_PAGES.book,
      primary: true,
      prefillItems: scrap.items.map((item) => ({
        name: item.scrapName,
        weight: item.weight,
        rate: item.rate,
        cost: item.cost,
      })),
    });
  }
  actions.push({ label: "See all prices", send: "Show scrap prices" });

  const card = {
    type: "estimate",
    items: scrap.items,
    subtotal: scrap.subtotal,
    serviceCharge: SERVICE_CHARGE,
    total: scrap.total,
    actions,
  };

  const quickReplies =
    role === "vendor"
      ? [chip("Show my board"), chip("How does payout work?")]
      : [chip("Estimate another item", "Estimate my scrap"), chip("How do I get paid?")];

  return respond(reply, quickReplies, { intent: "estimate", card });
}

function materialPriceResponse(materials, context) {
  const first = materials[0];
  const names = materials.map((material) => `${material.name} is ${inr(material.rate)}/kg`).join(" and ");
  const reply = `${names} right now. Tell me the weight — for example "${first.name.toLowerCase()} 8 kg" — and I'll total it with the ${inr(SERVICE_CHARGE)} service charge.`;
  const quickReplies = [
    chip(`8 kg ${first.key}`, `8 kg ${first.key}`),
    chip(`15 kg ${first.key}`, `15 kg ${first.key}`),
    chip("Show all scrap prices", "Show scrap prices"),
  ];
  if (materials.length === 1) {
    return respond(reply, quickReplies, { intent: "prices", card: pricesCard() });
  }
  return respond(reply, quickReplies, { intent: "prices", card: pricesCard() });
}

/* ------------------------------------------------------------------ */
/* Orders                                                              */
/* ------------------------------------------------------------------ */

function itemsSummary(items, max = 2) {
  const list = Array.isArray(items) ? items : [];
  const names = list.slice(0, max).map((item) => item.name).filter(Boolean);
  const extra = list.length > max ? ` +${list.length - max} more` : "";
  return names.join(", ") + extra;
}

function itemsWeight(items) {
  return round2((Array.isArray(items) ? items : []).reduce((sum, item) => sum + (Number(item.weight) || 0), 0));
}

function buildOrderCard(order, context) {
  const user = context.user || null;
  const isVendor = user?.role === "vendor";
  const statusMeta = STATUS_META[order.status] || { label: order.status, tone: "new", icon: "info" };
  const paymentMeta = PAYMENT_META[order.paymentStatus] || { label: order.paymentStatus || "Unpaid", tone: "due" };
  const card = {
    type: "order",
    id: order.id,
    status: order.status,
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    statusIcon: statusMeta.icon,
    paymentStatus: order.paymentStatus,
    paymentLabel: paymentMeta.label,
    paymentTone: paymentMeta.tone,
    itemsSummary: itemsSummary(order.items) || "Scrap pickup",
    itemCount: Array.isArray(order.items) ? order.items.length : 0,
    weight: itemsWeight(order.items),
    amount: Number(order.finalAmount ?? order.amount ?? 0),
    pickupDate: order.pickupDate,
    pickupSlot: order.pickupSlot,
    vendorName: order.vendorBusinessName || order.vendorName || "",
    customerName: isVendor ? order.customerName || "Customer" : "",
    addressPreview: isVendor && !order.vendorId ? order.addressPreview || "" : "",
    handoverVerified: Boolean(order.handoverVerified),
    actions: [],
  };

  if (isVendor) {
    if (order.vendorId && Number(order.vendorId) === Number(user.id)) {
      if (order.status === "arrived") {
        if (order.handoverVerified) {
          card.actions.push({ label: "Open payment desk", href: ROLE_PAGES.payment(order.id), primary: true });
        } else {
          card.actions.push({ label: "Verify handover OTP", href: ROLE_PAGES.dashboard, primary: true });
        }
      } else if (["accepted", "en_route"].includes(order.status)) {
        card.actions.push({ label: "Open board", href: ROLE_PAGES.dashboard, primary: true });
      } else if (["completed", "cancelled"].includes(order.status)) {
        card.actions.push({ label: "View in history", href: ROLE_PAGES.dashboardHistory, primary: true });
      }
    } else if (order.status === "new") {
      card.actions.push({ label: "Open dashboard to accept", href: ROLE_PAGES.dashboard, primary: true });
    }
  } else {
    if (["new", "accepted", "en_route", "arrived"].includes(order.status)) {
      const href = order.status === "new" ? ROLE_PAGES.order(order.id) : ROLE_PAGES.tracking(order.id);
      card.actions.push({ label: order.status === "new" ? "View order" : "Track live", href, primary: true });
    } else if (order.status === "completed") {
      card.actions.push({ label: "View receipt", href: ROLE_PAGES.order(order.id), primary: true });
    } else if (order.status === "cancelled") {
      card.actions.push({ label: "Book a new pickup", href: ROLE_PAGES.book, primary: true });
    }
    card.actions.push({ label: "All orders", href: ROLE_PAGES.history });
  }

  return card;
}

function orderStatusResponse(order, context, options = {}) {
  const user = context.user || null;
  const isVendor = user?.role === "vendor";
  const meta = STATUS_META[order.status] || { label: order.status, tone: "new", icon: "info" };
  const statusText = String(meta.label).toLowerCase();
  const vendorName = order.vendorBusinessName || order.vendorName || "Your vendor";
  const paymentLabel = PAYMENT_META[order.paymentStatus]?.label || "paid";
  let reply;

  if (isVendor) {
    if (order.status === "new") {
      reply = `Order ${order.id} is unassigned and waiting for a vendor to accept it. Until then it only shows the customer's first name and a masked area.`;
    } else if (order.status === "arrived") {
      reply = order.handoverVerified
        ? `Order ${order.id} is marked arrived and the handover OTP is verified. The payment desk is unlocked so you can settle the payout with the customer.`
        : `Order ${order.id} is marked arrived. Ask the customer for their 6-digit handover OTP and verify it on your dashboard to unlock the payment desk.`;
    } else if (order.status === "completed") {
      reply = `Order ${order.id} is completed — ${paymentLabel}${order.paymentMethod ? ` (${order.paymentMethod})` : ""}. You'll find it in your history.`;
    } else if (order.status === "cancelled") {
      reply = `Order ${order.id} was cancelled.`;
    } else {
      reply = `Order ${order.id} is currently ${statusText} for ${order.customerName || "the customer"}.`;
    }
  } else if (order.status === "new") {
    reply = `Order ${order.id} is placed and waiting for a verified vendor to accept it. You'll get a notification the moment someone does.`;
  } else if (order.status === "accepted") {
    reply = `Good news — ${vendorName} accepted ${order.id} and will share live location once on the way.`;
  } else if (order.status === "en_route") {
    reply = `${vendorName} is on the way for ${order.id}. Open tracking to follow their live location.`;
  } else if (order.status === "arrived") {
    reply = order.handoverVerified
      ? `${vendorName} has arrived for ${order.id} and your handover OTP is verified. They'll weigh your scrap and pay you on the spot.`
      : `${vendorName} has arrived for ${order.id}. Share the 6-digit handover OTP from live tracking once your scrap is ready so they can unlock payment.`;
  } else if (order.status === "completed") {
    reply = `Order ${order.id} is complete — ${paymentLabel}${order.paymentMethod ? ` (${order.paymentMethod})` : ""}. Your receipt is saved in My Orders.`;
  } else if (order.status === "cancelled") {
    reply = `Order ${order.id} was cancelled. You can book a fresh pickup anytime.`;
  } else {
    reply = `Order ${order.id} is ${statusText}.`;
  }

  if (options.prefix) reply = `${options.prefix} ${reply}`;

  const quickReplies =
    options.quickReplies ||
    (isVendor
      ? [chip("Show my board"), chip("How does payout work?")]
      : [chip("Estimate my scrap"), chip("How do I get paid?")]);

  return respond(reply, quickReplies, { intent: "track", card: buildOrderCard(order, context) });
}

function vendorBoardResponse(context) {
  const board = context.vendor || { newCount: 0, activeOrders: [], completedCount: 0 };
  const active = Array.isArray(board.activeOrders) ? board.activeOrders : [];
  const arrived = active.find((order) => order.status === "arrived");
  const arrivedCount = active.filter((order) => order.status === "arrived").length;
  const arrivedReady = arrived && arrived.handoverVerified;

  const parts = [];
  if (board.newCount) parts.push(`${board.newCount} new request${board.newCount === 1 ? "" : "s"} waiting for a response`);
  if (active.length) parts.push(`${active.length} active pickup${active.length === 1 ? "" : "s"}`);
  if (arrivedReady) parts.push(`${arrived.id} is arrived with OTP verified and ready for payment`);
  else if (arrived) parts.push(`${arrived.id} is arrived — verify the customer's handover OTP to unlock payment`);
  const reply = parts.length
    ? `Here's your board snapshot: ${parts.join(", ")}.`
    : "Your board is clear right now. New customer requests show up the moment they're booked.";

  const actions = [];
  if (arrivedReady) actions.push({ label: "Open payment desk", href: ROLE_PAGES.payment(arrived.id), primary: true });
  else if (arrived) actions.push({ label: "Verify handover OTP", href: ROLE_PAGES.dashboard, primary: true });
  actions.push({ label: "Open dashboard", href: ROLE_PAGES.dashboard, primary: arrived ? undefined : true });

  const card = {
    type: "vendor",
    stats: [
      { label: "New requests", value: board.newCount || 0, tone: "new" },
      { label: "Active", value: active.length, tone: "accepted" },
      { label: "Awaiting payment", value: arrivedCount, tone: "arrived" },
      { label: "Completed", value: board.completedCount || 0, tone: "completed" },
    ],
    activeOrders: active.slice(0, 3).map((order) => {
      const meta = STATUS_META[order.status] || { label: order.status, tone: "new", icon: "info" };
      return {
        id: order.id,
        status: order.status,
        statusLabel: meta.label,
        statusTone: meta.tone,
        customerName: order.customerName || "Customer",
        amount: Number(order.amount) || 0,
        handoverVerified: Boolean(order.handoverVerified),
      };
    }),
    actions,
  };

  return respond(reply, [chip("How does payout work?"), chip("Show scrap rates", "What are the scrap rates?")], {
    intent: "vendor",
    card,
  });
}

function trackResponse({ orderId, context }) {
  const user = context.user || null;
  const role = user?.role || "guest";

  if (orderId) {
    if (!user) {
      return respond(
        `Sign in and I'll pull up the status of ${orderId} for you.`,
        [link("Customer sign in", ROLE_PAGES.customerAuth), link("Vendor sign in", ROLE_PAGES.vendorAuth)],
        { intent: "track" }
      );
    }
    const order = context.orderLookup;
    if (!order) {
      return respond(
        `I couldn't find ${orderId} on your account. Double-check the order ID, or open your orders list to pick the right pickup.`,
        role === "vendor"
          ? [link("Open dashboard", ROLE_PAGES.dashboard), chip("Show my board")]
          : [link("All orders", ROLE_PAGES.history), chip("Book a pickup")],
        { intent: "track" }
      );
    }
    return orderStatusResponse(order, context);
  }

  if (role === "vendor") return vendorBoardResponse(context);

  if (role === "guest") {
    return respond(
      "Sign in as a customer and I can show your live pickup status, vendor location and receipts. Vendors can check their board from the vendor dashboard.",
      [link("Customer sign in", ROLE_PAGES.customerAuth), link("Vendor sign in", ROLE_PAGES.vendorAuth), chip("Estimate my scrap")],
      { intent: "track" }
    );
  }

  const orders = Array.isArray(context.orders) ? context.orders : [];
  const active = orders.filter((order) => ["new", "accepted", "en_route", "arrived"].includes(order.status));
  if (active.length) {
    const latest = active[0];
    const more = active.length > 1
      ? ` You have ${active.length} active pickups — here's the latest. Tap another order ID below to check it.`
      : "";
    const quickReplies = active.slice(1, 4).map((order) => chip(order.id, `status ${order.id}`));
    quickReplies.push(chip("Estimate my scrap"));
    return orderStatusResponse(latest, context, {
      prefix: `Here's your live pickup.${more}`,
      quickReplies,
    });
  }
  if (orders.length) {
    return orderStatusResponse(orders[0], context, {
      prefix: "You don't have any pickups in motion right now. Here's your most recent order.",
    });
  }
  return respond(
    "You don't have any pickups booked yet. Tell me what scrap you have — for example \"8 kg paper\" — and I'll estimate it, or book a pickup when you're ready.",
    [link("Book a pickup", ROLE_PAGES.book), chip("Estimate my scrap"), link("All orders", ROLE_PAGES.history)],
    { intent: "track" }
  );
}

function cancelResponse(context) {
  const user = context.user || null;
  if (!user) {
    return respond(
      "Sign in as a customer and you can cancel a pickup yourself while it's still waiting for a vendor. Once a vendor accepts, contact support and we'll help.",
      [link("Customer sign in", ROLE_PAGES.customerAuth), link("Contact support", ROLE_PAGES.contact)],
      { intent: "cancel" }
    );
  }
  if (user.role === "vendor") {
    return respond(
      "Before accepting, you can decline a request from your dashboard and it disappears from your board. Once you've accepted a pickup, message the team from the Contact page if something changes.",
      [link("Open dashboard", ROLE_PAGES.dashboard), link("Contact support", ROLE_PAGES.contact)],
      { intent: "cancel" }
    );
  }
  const active = (context.orders || []).filter((order) =>
    ["new", "accepted", "en_route", "arrived"].includes(order.status)
  );
  const cancellable = active.find((order) => order.status === "new");
  if (cancellable) {
    return respond(
      `Order ${cancellable.id} is still awaiting a vendor, so you can cancel it yourself from My Orders or its order page. Once a vendor accepts, the pickup is already in progress — contact support if plans change.`,
      [link("Open My Orders", ROLE_PAGES.history), link("Contact support", ROLE_PAGES.contact)],
      { intent: "cancel" }
    );
  }
  if (active.length) {
    return respond(
      `Pickup ${active[0].id} is already in progress with a vendor, so it can't be cancelled in the app. Reach the Scrap Uncle team from the Contact page and we'll help you sort it out.`,
      [link("Contact support", ROLE_PAGES.contact), link("All orders", ROLE_PAGES.history)],
      { intent: "cancel" }
    );
  }
  return respond(
    "You don't have any active pickups to cancel right now. If you need help with a past pickup, send the team a note.",
    [link("Contact support", ROLE_PAGES.contact), link("All orders", ROLE_PAGES.history)],
    { intent: "cancel" }
  );
}

/* ------------------------------------------------------------------ */
/* Intent patterns                                                     */
/* ------------------------------------------------------------------ */

const GREETING_PREFIX =
  /^(?:hi+|hello+|hey+|hiya|namaste|namaskar|hola|yo|good (?:morning|afternoon|evening))\b[\s,!.-]*/;
const GREETING_FILLER =
  /^(?:there|scrap uncle|uncle|friend|buddy|how are you(?: doing)?|how's it going|kaise ho(?: n)?|kaise hain|what's up|whats up)?$/;
const THANKS_RE =
  /^(?:thanks?|thank you|thanks a lot|thank you so much|thanku|thx|ty|dhanyavad|shukriya)(?: (?:a lot|so much|again|buddy|bro|bhai))?$/;
const BYE_RE =
  /^(?:bye+|goodbye|good bye|good night|see you(?: soon| later)?|see ya|talk later|alvida)(?: scrap uncle)?$/;
const SMALL_TALK_RE =
  /^(?:how are you(?: doing)?|how's it going|kaise ho(?: n)?|kaise hain|what's up|whats up)(?: scrap uncle)?$/;
const HELP_RE =
  /\b(?:who are you|what are you|what can you do|what do you do|what can i ask|your capabilities|what all can you do|how can you help)\b|^(?:help|help me|options|menu)$/;
const HUMAN_RE =
  /\b(?:human|agent|representative|executive|real person|talk to (?:a |an |the )?(?:human|person|agent|someone)|customer care|customer service|complaint|complain)\b|^(?:support|contact support)$/;
const CANCEL_RE = /\b(?:cancel|cancellation|stop (?:my |the )?pickup|remove (?:my |the )?order|delete (?:my |the )?order)\b/;
const TRACK_RE =
  /\b(?:track|tracking|status|live location|location of (?:the |my )?vendor|where(?:'s| is| are)? (?:my |the )?(?:order|pickup|vendor|truck|gadi)|where.{0,24}(?:order|pickup|vendor|gadi)|kahan|kaha|on the way|how far|eta|my (?:orders?|pickups?)|order id|order status|find my order)\b/;
const PAYMENT_RE =
  /\b(?:pay|pays|paid|payment|payments|payout|payouts|settle|settlement|razorpay|upi|cash|money|wallet|bank|refund|charges?|fees?|paisa|paise|earn|earning|earnings)\b/;
const SLOT_RE = /\b(?:slot|slots|time ?slots?|timing|timings|hours|open|close|closing|when can|how soon|today|tomorrow|kab|samay)\b/;
const AREA_RE =
  /\b(?:area|areas|city|cities|delhi|noida|gurugram|gurgaon|faridabad|ghaziabad|ncr|location|where do you (?:serve|operate|work)|serve|serviceable|coverage|pin ?code|pincode)\b/;
const HOW_RE =
  /\b(?:how (?:does|do) (?:it|you|scrap uncle|this) work|how it works|process|steps|what happens|recycl\w*|environment\w*|impact|trees?|planet|sustainab\w*|about scrap uncle|about you)\b/;
const VENDOR_JOIN_RE = /\b(?:vendors?|partner|partners|driver|drivers|collector|collectors|franchise|join as|work with (?:you|scrap)|become a|earn as)\b/;
const VENDOR_BOARD_RE = /\b(?:board|dashboard|new (?:orders?|requests?)|requests?|active (?:orders?|pickups?)|pending|my (?:orders?|pickups?)|to ?do)\b/;
const ACCOUNT_RE = /\b(?:sign ?in|log ?in|login|sign ?up|register|account|password|forgot|reset|otp|verify)\b/;
const CONTACT_RE = /\b(?:contact|email|phone number|helpline|office|reach you|support number|call you)\b/;
const ESTIMATE_RE = /\b(?:estimate|value|worth|quote|calculator|calculate|how much|kitna|kitne|kimat|daam|bhav|bhaav|kamai|milega|total)\b/;
const PRICES_RE = /\b(?:price|prices|rate|rates|pricing|per kg|kg rate|cost|list)\b/;
const BOOK_RE = /\b(?:book|booking|schedule|pickup|pick up|pick-up|arrange|request|come (?:over|by|to collect)|collect|aana|aa jao)\b/;

/* ------------------------------------------------------------------ */
/* Main entry                                                          */
/* ------------------------------------------------------------------ */

export function buildChatReply({ message, context = {}, razorpayEnabled = false }) {
  const user = context.user || null;
  const role = user?.role || "guest";
  const firstName = String(user?.name || "").trim().split(/\s+/)[0] || "";
  const rawNorm = normalize(message);
  const orderIdMatch = String(message || "").toUpperCase().match(/\bSU-[A-Z0-9]{8}\b/);
  const hasGreeting = GREETING_PREFIX.test(rawNorm);
  const n = hasGreeting ? rawNorm.replace(GREETING_PREFIX, "").trim() : rawNorm;

  /* --- Small talk --- */
  if (hasGreeting && GREETING_FILLER.test(n)) return greetingReply(context);

  if (SMALL_TALK_RE.test(n)) {
    return respond(
      firstName
        ? `I'm running smoothly, ${firstName} — thanks for asking! Ready when you are: I can price scrap, book a pickup or check an order.`
        : "I'm running smoothly, thanks for asking! I can price scrap, help you book a pickup or check an order.",
      [chip("Estimate my scrap"), chip("Scrap prices"), chip("Book a pickup")],
      { intent: "smalltalk" }
    );
  }

  if (THANKS_RE.test(n)) {
    return respond(
      `${firstName ? `You're welcome, ${firstName}` : "You're welcome"}! Happy recycling — anything else I can help with?`,
      [chip("Estimate my scrap"), chip("Scrap prices"), chip("Track my pickup")],
      { intent: "thanks" }
    );
  }

  if (BYE_RE.test(n)) {
    return respond(
      `${firstName ? `See you soon, ${firstName}!` : "See you soon!"} Happy recycling — I'll be right here when you need a price or a pickup update.`,
      [],
      { intent: "goodbye" }
    );
  }

  if (HELP_RE.test(n)) {
    if (role === "vendor") {
      return respond(
        "I'm the Scrap Uncle assistant for vendors. I can summarise your live board, explain payouts and payment-desk steps, and point you to the right part of your dashboard.",
        [chip("Show my board"), chip("How does payout work?"), link("Open dashboard", ROLE_PAGES.dashboard)],
        { intent: "help" }
      );
    }
    return respond(
      "I'm the Scrap Uncle assistant — part price calculator, part booking guide, part order tracker. I can estimate your scrap value from weights, list current per-kg rates, help you book a pickup, explain payouts (the vendor pays you at pickup) and look up your live orders once you're signed in.",
      [chip("Estimate my scrap"), chip("Scrap prices"), chip("Book a pickup"), chip("Track my pickup")],
      { intent: "help" }
    );
  }

  if (HUMAN_RE.test(n)) {
    return respond(
      "A real person from the Scrap Uncle team can help — send a message from the Contact page (Mon–Sat, 9 AM – 7 PM) and we'll reply by email. Meanwhile, I can help with prices, bookings and order status.",
      [link("Open Contact page", ROLE_PAGES.contact), chip("Track my pickup"), chip("Scrap prices")],
      { intent: "support" }
    );
  }

  /* --- Cancel and order tracking before estimates so "cancel my 5 kg
         order" or "where is my 5 kg pickup" stay on track. --- */
  if (CANCEL_RE.test(n)) return cancelResponse(context);

  if (orderIdMatch || TRACK_RE.test(n)) {
    return trackResponse({ orderId: orderIdMatch ? orderIdMatch[0] : null, context });
  }

  /* --- Estimates and rates --- */
  const scrap = parseScrapMentions(n);
  if (scrap.quantities.length) return estimateResponse(scrap, context);

  const materialsSeen = scrap.materialsSeen;
  const wantsPrice = PRICES_RE.test(n) || ESTIMATE_RE.test(n);

  if (materialsSeen.length && wantsPrice) return materialPriceResponse(materialsSeen, context);

  if (PRICES_RE.test(n)) {
    return respond(
      `Here are the current per-kg rates. A flat ${inr(SERVICE_CHARGE)} service charge is added to every pickup order, and anything else can be added as custom scrap at your own expected rate.`,
      [
        chip("8 kg paper", "8 kg paper"),
        chip("5 kg plastic", "5 kg plastic"),
        chip("2 kg metal", "2 kg metal"),
        chip("Estimate my scrap"),
      ],
      { intent: "prices", card: pricesCard() }
    );
  }

  if (ESTIMATE_RE.test(n)) {
    return respond(
      `Tell me what you're selling and how much — for example "8 kg paper, 5 kg plastic and 2 kg metal" — and I'll add it up with the ${inr(SERVICE_CHARGE)} service charge.`,
      [chip("8 kg paper", "8 kg paper"), chip("5 kg plastic", "5 kg plastic"), chip("2 kg metal", "2 kg metal"), chip("Show scrap prices")],
      { intent: "estimate" }
    );
  }

  /* --- Payments --- */
  if (PAYMENT_RE.test(n)) {
    if (role === "vendor") {
      const arrived = (context.vendor?.activeOrders || []).find((order) => order.status === "arrived");
      const modeLine = razorpayEnabled
        ? "Razorpay checkout is live, so you can settle by card or UPI, with cash as a fallback."
        : "Right now the desk uses a clearly labelled demo mode for online payments, or you can record cash at pickup.";
      const arrivedLine = arrived
        ? arrived.handoverVerified
          ? ` Order ${arrived.id} is already marked Arrived with the handover OTP verified — settle it from the payment desk.`
          : ` Order ${arrived.id} is marked Arrived. Ask the customer for their 6-digit handover OTP and verify it on your dashboard to unlock the payment desk.`
        : "";
      return respond(
        `At pickup, you pay the customer the scrap value. Mark the order "Arrived", verify the customer's handover OTP, then settle it from the payment desk.${arrivedLine} ${modeLine} Either way the order completes, the customer gets a receipt and it lands in your history.`,
        [
          arrived && arrived.handoverVerified
            ? link("Open payment desk", ROLE_PAGES.payment(arrived.id))
            : link("Open dashboard", ROLE_PAGES.dashboard),
          chip("Show my board"),
        ],
        { intent: "payment" }
      );
    }
    const active = (context.orders || []).find((order) =>
      ["new", "accepted", "en_route", "arrived"].includes(order.status)
    );
    const linkChip = active
      ? link(active.status === "arrived" ? "View order" : "Track my pickup", active.status === "arrived" ? ROLE_PAGES.order(active.id) : ROLE_PAGES.tracking(active.id))
      : link("Book a pickup", ROLE_PAGES.book);
    return respond(
      "You never pay to use Scrap Uncle — the vendor pays you for your scrap at pickup. The amount is calculated when you book (a flat ₹10 service charge is included). Once the vendor marks \"Arrived\", share the 6-digit handover OTP from live tracking so they can verify it, then they settle via Razorpay/UPI or cash and your receipt is saved automatically in My Orders.",
      [linkChip, chip("Estimate my scrap"), chip("Scrap prices")],
      { intent: "payment" }
    );
  }

  /* --- Slots, areas, how it works --- */
  if (SLOT_RE.test(n)) {
    return respond(
      `Pickups run Monday to Saturday in five two-hour slots: ${PICKUP_SLOTS.join(", ")}. You can schedule from today onward — choose a date and slot when you book. The team is available 9 AM – 7 PM, Mon–Sat.`,
      role === "vendor"
        ? [link("Open dashboard", ROLE_PAGES.dashboard), chip("Show my board")]
        : [link("Book a pickup", ROLE_PAGES.book), chip("Estimate my scrap")],
      { intent: "slots" }
    );
  }

  if (AREA_RE.test(n)) {
    return respond(
      "Scrap Uncle is live across Delhi NCR. Add your full address and PIN code when booking and your request appears on the boards of verified vendors covering your area right away.",
      role === "vendor"
        ? [link("Open dashboard", ROLE_PAGES.dashboard), chip("Show my board")]
        : [link("Book a pickup", ROLE_PAGES.book), chip("Estimate my scrap")],
      { intent: "area" }
    );
  }

  if (HOW_RE.test(n)) {
    if (role === "vendor") {
      return respond(
        "Here's the vendor loop: new customer requests appear on your board instantly, you accept the ones in your area, share live location as you head over, mark \"Arrived\" at pickup, verify the customer's 6-digit handover OTP, then settle the payment and the order completes. Your profile, service area and availability can be edited from the dashboard anytime.",
        [chip("Show my board"), chip("How does payout work?"), link("Open dashboard", ROLE_PAGES.dashboard)],
        { intent: "how-it-works" }
      );
    }
    return respond(
      "Here's the loop: 1) Choose your scrap and weights — paper ₹10/kg, plastic ₹15/kg, metal ₹20/kg. 2) Pick a date, one of five two-hour slots and your address. 3) A verified vendor accepts and shares live location while heading over. 4) They weigh the scrap and pay you on the spot. Every pickup keeps reusable material out of landfill.",
      [chip("Estimate my scrap"), link("Book a pickup", ROLE_PAGES.book), chip("How do I get paid?")],
      { intent: "how-it-works" }
    );
  }

  /* --- Vendors --- */
  if (role === "vendor" && VENDOR_BOARD_RE.test(n)) return vendorBoardResponse(context);

  if (VENDOR_JOIN_RE.test(n)) {
    if (role === "vendor") {
      return respond(
        "You're already set up as a vendor. New customer requests appear on your dashboard the moment they're booked, and you can edit your business profile, service area and availability there too.",
        [link("Open dashboard", ROLE_PAGES.dashboard), chip("Show my board"), chip("How does payout work?")],
        { intent: "vendor" }
      );
    }
    return respond(
      "Vendors partner with Scrap Uncle to collect verified household scrap nearby. Sign up as a vendor, keep your profile and service area updated, accept requests from your live board, share your location while en route, and settle payment at pickup. New requests appear the moment a customer books.",
      [link("Become a vendor", ROLE_PAGES.vendorAuth), link("How it works", ROLE_PAGES.about), chip("How do I get paid?")],
      { intent: "vendor" }
    );
  }

  /* --- Accounts --- */
  if (ACCOUNT_RE.test(n)) {
    if (user) {
      const destination = role === "vendor" ? link("Open dashboard", ROLE_PAGES.dashboard) : link("All orders", ROLE_PAGES.history);
      return respond(
        `You're already signed in as ${user.email || user.name || "a Scrap Uncle user"}. To switch accounts, log out from the header and sign in with the other role — your details stay safe.`,
        [destination, chip("Scrap prices"), link("Contact support", ROLE_PAGES.contact)],
        { intent: "account" }
      );
    }
    return respond(
      "Use the sign-in page for your role — Customer or Vendor. New here? Tap Sign up on the same page and you're in within seconds. I can't reset passwords yet, so if you're locked out, message the team from the Contact page.",
      [link("Customer sign in", ROLE_PAGES.customerAuth), link("Vendor sign in", ROLE_PAGES.vendorAuth), link("Contact support", ROLE_PAGES.contact)],
      { intent: "account" }
    );
  }

  /* --- Booking --- */
  if (BOOK_RE.test(n)) {
    if (role === "vendor") {
      return respond(
        "Vendors don't book pickups — customer requests land on your board the moment they're placed. Open your dashboard to accept the ones in your area.",
        [link("Open dashboard", ROLE_PAGES.dashboard), chip("Show my board")],
        { intent: "book" }
      );
    }
    if (role === "guest") {
      return respond(
        "Booking takes about a minute. Continue as a customer, sign in or create an account, add your scrap and weights, then choose a pickup date, one of five two-hour slots and your address. A verified vendor accepts and heads over — and pays you at pickup.",
        [link("Continue as customer", ROLE_PAGES.book), link("See how it works", ROLE_PAGES.about), chip("Scrap prices")],
        { intent: "book" }
      );
    }
    return respond(
      "You're ready to book. Add your scrap and weights (paper ₹10/kg, plastic ₹15/kg, metal ₹20/kg), then pick a date, a two-hour slot and your address. A verified vendor accepts the request and shares live location while heading over.",
      [link("Open scrap selection", ROLE_PAGES.book), chip("What time slots are available?"), chip("Scrap prices")],
      { intent: "book" }
    );
  }

  /* --- Contact --- */
  if (CONTACT_RE.test(n)) {
    return respond(
      "The Scrap Uncle team is available Mon–Sat, 9 AM – 7 PM. Send a message from the Contact page and we'll get back to you by email.",
      [link("Open Contact page", ROLE_PAGES.contact), link("About Scrap Uncle", ROLE_PAGES.about), chip("Scrap prices")],
      { intent: "contact" }
    );
  }

  /* --- Fallback --- */
  const fallbackReplies =
    role === "vendor"
      ? [chip("Show my board"), chip("How does payout work?"), chip("Scrap rates", "What are the scrap rates?")]
      : [chip("Estimate my scrap"), chip("Scrap prices"), chip("Book a pickup"), chip("Track my pickup")];
  return respond(
    "I'm best at scrap prices, estimates, booking pickups, payouts and order tracking. Try one of these, or tell me what scrap you have — like \"8 kg paper and 5 kg plastic\".",
    fallbackReplies,
    { intent: "fallback" }
  );
}
