/* Customer live tracking — Leaflet + OpenStreetMap, no API key required. */

(function setupTracking() {
  const mapNode = document.getElementById("map");
  const statusNode = document.getElementById("trackingStatus");
  if (!mapNode || typeof L === "undefined") {
    if (statusNode) {
      statusNode.textContent = "The map library could not load. Check your connection and refresh.";
      statusNode.dataset.state = "error";
    }
    return;
  }

  const setStatus = (message, state) => {
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.state = state || "";
  };

  const savedLat = parseFloat(localStorage.getItem("customerLat"));
  const savedLng = parseFloat(localStorage.getItem("customerLng"));
  const customerLat = Number.isFinite(savedLat) ? savedLat : 28.7041;
  const customerLng = Number.isFinite(savedLng) ? savedLng : 77.1025;
  const address = localStorage.getItem("pickupAddress") || localStorage.getItem("pickupNote");

  let order = null;
  try {
    order = JSON.parse(localStorage.getItem("scrapuncle.lastOrder") || "null");
  } catch (error) {
    order = null;
  }

  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = value;
  };
  const amount = Number(order?.amount ?? (localStorage.getItem("scrapAmount") || 0));
  setText("trackingOrderId", order?.id || "—");
  setText(
    "trackingSlot",
    order?.time || localStorage.getItem("pickupTime") || "Not selected"
  );
  setText("trackingAddress", address || "Not provided");
  setText("trackingAmount", amount > 0 ? `₹${amount.toFixed(2)}` : "—");

  const map = L.map("map").setView([customerLat, customerLng], 13);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap contributors",
  }).addTo(map);

  L.marker([customerLat, customerLng])
    .addTo(map)
    .bindPopup(address ? `Pickup: ${address}` : "Customer pickup location")
    .openPopup();

  const vendorIcon = L.icon({
    iconUrl: "../../assets/images/vendor-marker.svg",
    iconSize: [40, 40],
    iconAnchor: [20, 40],
    popupAnchor: [0, -38],
  });

  let vendorMarker = null;
  let routingControl = null;
  let lastRoute = null;

  const hasMoved = (lat, lng) => {
    if (!lastRoute) return true;
    return (
      Math.abs(lat - lastRoute[0]) > 0.0005 || Math.abs(lng - lastRoute[1]) > 0.0005
    );
  };

  if (!navigator.geolocation) {
    setStatus("This browser does not support live location. Showing the pickup area only.", "error");
    return;
  }

  setStatus("Waiting for the pickup partner's live location…");

  navigator.geolocation.watchPosition(
    (position) => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;

      if (!vendorMarker) {
        vendorMarker = L.marker([lat, lng], { icon: vendorIcon })
          .addTo(map)
          .bindPopup("Pickup partner (live)")
          .openPopup();
        setStatus("Live location connected.", "success");
      } else {
        vendorMarker.setLatLng([lat, lng]);
      }

      if (!hasMoved(lat, lng)) return;
      lastRoute = [lat, lng];

      if (routingControl) {
        map.removeControl(routingControl);
      }

      routingControl = L.Routing.control({
        waypoints: [L.latLng(lat, lng), L.latLng(customerLat, customerLng)],
        routeWhileDragging: false,
        show: false,
        addWaypoints: false,
        draggableWaypoints: false,
        createMarker: () => null,
      }).addTo(map);
    },
    (error) => {
      const messages = {
        1: "Location permission was denied. Showing the pickup area only.",
        2: "Live location is unavailable right now. Showing the pickup area only.",
        3: "Live location timed out. Showing the pickup area only.",
      };
      setStatus(messages[error.code] || "Live location is unavailable.", "error");
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
  );
})();
