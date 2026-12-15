/* Vendor dashboard — renders orders saved by the customer flow, handles
   accept/reject decisions, navigation, logout, and the live Leaflet map. */

const ORDERS_KEY = "scrapuncle.orders";
const SESSION_KEY = "scrapuncle.user";

let vendorMap = null;
let mapReady = false;

function readJSON(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value ?? fallback;
  } catch (error) {
    return fallback;
  }
}

function saveOrders(orders) {
  try {
    localStorage.setItem(ORDERS_KEY, JSON.stringify(orders));
  } catch (error) {
    /* The dashboard still works for this visit. */
  }
}

function isoDate(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function seedOrders() {
  if (localStorage.getItem(ORDERS_KEY) !== null) return readJSON(ORDERS_KEY, []);
  const demo = [
    {
      id: "SU-1042",
      customer: "Anurudh Singh",
      email: "anurudh@example.com",
      date: isoDate(1),
      time: "10:00 - 12:00 PM",
      address: "Connaught Place, New Delhi",
      amount: 450,
      items: [{ name: "Paper Scrap", weight: 20, rate: 10, cost: 200 }],
      status: "new",
      createdAt: new Date().toISOString(),
    },
    {
      id: "SU-1038",
      customer: "Swayam",
      email: "swayam@example.com",
      date: isoDate(-5),
      time: "2:00 - 4:00 PM",
      address: "Dwarka, Boisar",
      amount: 550,
      items: [{ name: "Metal Scrap", weight: 25, rate: 20, cost: 500 }],
      status: "accepted",
      createdAt: new Date().toISOString(),
    },
    {
      id: "SU-1031",
      customer: "Kajal",
      email: "kajal@example.com",
      date: isoDate(-10),
      time: "11:00 - 1:00 PM",
      address: "Rohini, Nallasopara",
      amount: 300,
      items: [{ name: "Plastic Scrap", weight: 20, rate: 15, cost: 300 }],
      status: "rejected",
      createdAt: new Date().toISOString(),
    },
  ];
  saveOrders(demo);
  return demo;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function formatDate(value) {
  if (!value) return "Not set";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function statusBadge(status) {
  const map = {
    accepted: { className: "badge--accepted", label: "Accepted" },
    rejected: { className: "badge--rejected", label: "Rejected" },
    new: { className: "badge--new", label: "New request" },
  };
  const statusInfo = map[status] || map.new;
  return `<span class="badge ${statusInfo.className}">${statusInfo.label}</span>`;
}

function orderCard(order, withActions) {
  const itemCount = Array.isArray(order.items) ? order.items.length : 0;
  const itemNames = Array.isArray(order.items)
    ? order.items.map((item) => item.name).filter(Boolean).slice(0, 2).join(", ")
    : "";
  const amount = Number(order.amount || 0).toFixed(2);

  return `
    <article class="order-card" data-order-id="${escapeHtml(order.id)}">
      <div class="order-card-top">
        <div>
          <span class="order-kicker">${escapeHtml(order.id)}</span>
          <h3>${escapeHtml(order.customer || "Customer")}</h3>
        </div>
        ${statusBadge(order.status)}
      </div>
      <dl class="order-meta">
        <div>
          <dt>Pickup</dt>
          <dd>${formatDate(order.date)}<span>${escapeHtml(order.time || "Time not set")}</span></dd>
        </div>
        <div>
          <dt>Address</dt>
          <dd>${escapeHtml(order.address || "Not provided")}</dd>
        </div>
        <div>
          <dt>Scrap</dt>
          <dd>${itemCount} item${itemCount === 1 ? "" : "s"}${
            itemNames ? `<span>${escapeHtml(itemNames)}</span>` : ""
          }</dd>
        </div>
      </dl>
      <div class="order-card-foot">
        <div class="order-amount">
          <span>Payout</span>
          <strong>₹${amount}</strong>
        </div>
        ${
          withActions
            ? `<div class="actions">
                 <button class="accept" type="button" data-action="accepted">
                   <svg class="icon" aria-hidden="true"><use href="../../assets/images/icons.svg#i-check"/></svg>
                   Accept
                 </button>
                 <button class="reject" type="button" data-action="rejected">
                   <svg class="icon" aria-hidden="true"><use href="../../assets/images/icons.svg#i-x"/></svg>
                   Reject
                 </button>
               </div>`
            : ""
        }
      </div>
    </article>`;
}

function renderOrders() {
  const orders = seedOrders();
  const newGrid = document.getElementById("newOrdersGrid");
  const historyGrid = document.getElementById("historyGrid");
  const newEmpty = document.getElementById("newOrdersEmpty");
  const historyEmpty = document.getElementById("historyEmpty");

  const fresh = orders.filter((order) => order.status === "new");
  const handled = orders.filter((order) => order.status !== "new");

  if (newGrid) newGrid.innerHTML = fresh.map((order) => orderCard(order, true)).join("");
  if (historyGrid) historyGrid.innerHTML = handled.map((order) => orderCard(order, false)).join("");
  if (newEmpty) newEmpty.hidden = fresh.length > 0;
  if (historyEmpty) historyEmpty.hidden = handled.length > 0;

  const accepted = orders.filter((order) => order.status === "accepted");
  const payout = accepted.reduce((sum, order) => sum + (Number(order.amount) || 0), 0);
  const statNew = document.getElementById("statNew");
  const statAccepted = document.getElementById("statAccepted");
  const statPayout = document.getElementById("statPayout");
  const newCountBadge = document.getElementById("newCountBadge");

  if (statNew) statNew.textContent = String(fresh.length);
  if (statAccepted) statAccepted.textContent = String(accepted.length);
  if (statPayout) statPayout.textContent = payout.toFixed(0);
  if (newCountBadge) {
    newCountBadge.textContent = `${fresh.length} waiting`;
  }
}

function decideOrder(orderId, status) {
  const orders = readJSON(ORDERS_KEY, []);
  const order = orders.find((item) => item.id === orderId);
  if (!order) return;
  order.status = status;
  order.decidedAt = new Date().toISOString();
  saveOrders(orders);
  renderOrders();
}

function showSection(sectionId) {
  document.querySelectorAll(".page-section").forEach((section) => {
    section.classList.toggle("active", section.id === sectionId);
  });
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle("active", button.dataset.section === sectionId);
  });
  if (sectionId === "tracking") {
    initVendorMap();
    window.setTimeout(() => vendorMap?.invalidateSize(), 120);
  }
}

function initVendorMap() {
  if (mapReady) return;
  const mapNode = document.getElementById("map");
  const statusNode = document.getElementById("mapStatus");

  if (!mapNode || typeof L === "undefined") {
    if (statusNode) {
      statusNode.textContent = "The map library could not load. Check your connection and refresh.";
      statusNode.dataset.state = "error";
    }
    return;
  }

  mapReady = true;
  const base = { lat: 28.6139, lng: 77.209 };
  vendorMap = L.map("map").setView(base, 13);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap contributors",
  }).addTo(vendorMap);

  const icon = L.icon({
    iconUrl: "../../assets/images/vendor-marker.svg",
    iconSize: [40, 40],
    iconAnchor: [20, 40],
    popupAnchor: [0, -38],
  });

  const marker = L.marker(base, { icon, title: "Vendor base" })
    .addTo(vendorMap)
    .bindPopup("Vendor base — New Delhi")
    .openPopup();

  if (statusNode) statusNode.textContent = "Showing the vendor base in New Delhi.";

  if (!navigator.geolocation) return;

  navigator.geolocation.watchPosition(
    (position) => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      marker.setLatLng([lat, lng]);
      vendorMap.setView([lat, lng], 14);
      if (statusNode) {
        statusNode.textContent = "Live vendor location connected.";
        statusNode.dataset.state = "success";
      }
    },
    () => {
      if (statusNode) {
        statusNode.textContent = "Location permission unavailable — showing the vendor base instead.";
        statusNode.dataset.state = "";
      }
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 12000 }
  );
}

document.addEventListener("DOMContentLoaded", () => {
  renderOrders();

  const session = readJSON(SESSION_KEY, null);
  const profileEmail = document.getElementById("profileEmail");
  if (profileEmail) {
    profileEmail.textContent = session?.email || "Guest vendor (demo)";
  }

  document.querySelectorAll(".nav-link").forEach((button) => {
    button.addEventListener("click", () => showSection(button.dataset.section));
  });

  document.getElementById("logoutBtn")?.addEventListener("click", () => {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* Ignore storage failures on logout. */
    }
    window.location.href = "auth.html";
  });

  document.addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]");
    if (!action) return;
    const card = action.closest("[data-order-id]");
    if (!card) return;
    decideOrder(card.dataset.orderId, action.dataset.action);
  });
});
