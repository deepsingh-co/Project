/* Contact — sends messages to the backend and renders the keyless office map. */

(() => {
  "use strict";

  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function setupForm() {
    const form = document.getElementById("contactForm");
    const status = document.getElementById("contactStatus");
    if (!form) return;

    const announce = (text, state) => {
      if (!status) return;
      status.textContent = text;
      status.dataset.state = state || "";
    };

    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      const button = form.querySelector('button[type="submit"]');
      const name = document.getElementById("name").value.trim();
      const email = document.getElementById("email").value.trim();
      const message = document.getElementById("message").value.trim();

      if (name.length < 2) {
        announce("Add your name (at least 2 characters) before sending.", "error");
        document.getElementById("name")?.focus();
        return;
      }
      if (!EMAIL_PATTERN.test(email)) {
        announce("Enter a valid email address so we can reply.", "error");
        document.getElementById("email")?.focus();
        return;
      }
      if (message.length < 10) {
        announce("Tell us a little more — at least 10 characters.", "error");
        document.getElementById("message")?.focus();
        return;
      }

      if (button) {
        button.disabled = true;
        button.dataset.busy = "1";
      }
      announce("Sending your message…");

      try {
        await window.SU.api("/contact", {
          method: "POST",
          body: { name, email, message },
        });
        announce(`Thanks, ${name}! Your message is on its way — we’ll reply by email.`, "success");
        form.reset();
      } catch (error) {
        if (error?.status === 429) {
          announce(
            `${error.message} You can try again in about ${error.retryAfter || 60} seconds.`,
            "error"
          );
        } else {
          announce(error?.message || "Your message could not be sent. Please try again.", "error");
        }
      } finally {
        if (button) {
          button.disabled = false;
          delete button.dataset.busy;
        }
      }
    });
  }

  function setupMap() {
    const mapNode = document.getElementById("contactMap");
    if (!mapNode || typeof L === "undefined") return;

    const office = [19.7822, 72.7851];
    const map = L.map("contactMap", { scrollWheelZoom: false }).setView(office, 15);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap contributors",
    }).addTo(map);

    const icon = L.icon({
      iconUrl: window.SU.assetUrl("images/vendor-marker.svg"),
      iconSize: [40, 40],
      iconAnchor: [20, 40],
      popupAnchor: [0, -38],
    });

    L.marker(office, { icon, title: "Scrap Uncle office" })
      .addTo(map)
      .bindPopup("Scrap Uncle — Theem College, Boisar")
      .openPopup();
  }

  document.addEventListener("DOMContentLoaded", () => {
    setupForm();
    setupMap();
  });
})();
