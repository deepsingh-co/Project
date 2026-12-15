/* Contact — inline form feedback plus a keyless Leaflet office map. */

document.getElementById("contactForm").addEventListener("submit", function (event) {
  event.preventDefault();

  const status = document.getElementById("contactStatus");
  const name = document.getElementById("name").value.trim();
  const email = document.getElementById("email").value.trim();
  const message = document.getElementById("message").value.trim();
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  const announce = (text, state) => {
    if (!status) return;
    status.textContent = text;
    status.dataset.state = state || "";
  };

  if (!name || !validEmail || !message) {
    announce("Add your name, a valid email, and a message before sending.", "error");
    return;
  }

  announce(`Thanks, ${name}! Your message is on its way — we’ll reply by email.`, "success");
  this.reset();
});

document.addEventListener("DOMContentLoaded", () => {
  const mapNode = document.getElementById("contactMap");
  if (!mapNode || typeof L === "undefined") return;

  const office = [19.7822, 72.7851];
  const map = L.map("contactMap", { scrollWheelZoom: false }).setView(office, 15);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap contributors",
  }).addTo(map);

  const icon = L.icon({
    iconUrl: "../assets/images/vendor-marker.svg",
    iconSize: [40, 40],
    iconAnchor: [20, 40],
    popupAnchor: [0, -38],
  });

  L.marker(office, { icon, title: "Scrap Uncle office" })
    .addTo(map)
    .bindPopup("Scrap Uncle — Theem College, Boisar")
    .openPopup();
});
