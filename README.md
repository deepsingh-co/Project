<div align="center">

# ♻ Scrap Uncle

**Turning waste into wealth — a doorstep scrap pickup and recycling platform that connects households with verified vendors.**

[![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=flat&logo=html5&logoColor=white)](#)
[![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=flat&logo=css3&logoColor=white)](#)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat&logo=javascript&logoColor=black)](#)
[![No Build Tools](https://img.shields.io/badge/Build%20Tools-None-success)](#)

</div>

---

## 📖 Overview

**Scrap Uncle** (also branded as **Recyo** on a few pages) is a front-end web application that makes selling scrap simple. Customers estimate their scrap value, book a convenient pickup slot, and get paid at their doorstep — while verified vendors receive quality supply and help keep waste out of landfills.

The project is built with plain **HTML, CSS, and JavaScript** — no frameworks, no bundler, no backend. Order details are passed between pages using `localStorage`, and the UI is enhanced with GSAP animations, Leaflet maps, and a Razorpay checkout demo.

> ⚠️ This is a **prototype / demo**. Authentication, payments, and order management are not connected to a real backend yet.

---

## ✨ Features

### Customer
- **Marketing landing page** with a hero slideshow, GSAP scroll animations, process timeline, and testimonial carousel.
- **Role-based entry** — choose Customer or Vendor.
- **Login / signup UI** with tab switching.
- **Scrap selection** with per-kg pricing:
  | Scrap type | Rate |
  |------------|------|
  | Paper      | ₹10 / kg |
  | Plastic    | ₹15 / kg |
  | Metal      | ₹20 / kg |
  | Custom scrap | User-defined rate |
- **Live order total** with a flat ₹10 service charge, saved across pages.
- **Pickup scheduling** — choose a date, one of five time slots, and enter a pickup address.
- **Order confirmation** screen summarising date, slot, address, and payout amount.
- **Live vendor tracking** using Leaflet + OpenStreetMap with a real-time route drawn by Leaflet Routing Machine (OSRM).

### Vendor
- **Dashboard** with new orders, order history, and profile sections.
- **Accept / reject orders** — the card is updated with a status badge and moved to Order History automatically.
- **Live location map** using the Google Maps JavaScript API and browser geolocation.
- **Vendor payment page** with UPI, card, wallet, and cash-on-delivery tabs (Razorpay demo).

### General
- About page with animated, glass-style sections.
- Contact page with form validation and an embedded Google Map.
- Fully responsive layouts using Poppins and a dark/green eco theme.

---

## 🛠 Tech Stack

| Layer | Technology |
|-------|------------|
| Structure | HTML5 |
| Styling | CSS3 (custom properties, flexbox, grid, glassmorphism) |
| Logic | Vanilla JavaScript (ES6) |
| Animation | [GSAP](https://gsap.com/) + ScrollTrigger (CDN) |
| Maps | [Leaflet](https://leafletjs.com/) + [Leaflet Routing Machine](https://www.liedman.net/leaflet-routing-machine/) (tracking), Google Maps JS API (vendor map & places) |
| Payments | [Razorpay Checkout](https://razorpay.com/) (demo integration) |
| Fonts / Icons | Google Fonts (Poppins), Flaticon / Unsplash / iconscout CDNs |
| State | Browser `localStorage` |

No `npm install`, no build step — just open the files in a browser.

---

## 📁 Project Structure

```text
Project/
├── index.html              # Role selection (main entry point)
├── landing.html            # Marketing landing page
├── customer-auth.html      # Customer login / signup
├── vendor-auth.html        # Vendor login / signup
├── scrap-selection.html    # Pick scrap items & weights
├── slot.html               # Pickup date, time slot & address
├── payment.html            # Order confirmation summary
├── paymentMet.html         # Vendor payment page (Razorpay demo)
├── tracking.html           # Live vendor tracking map
├── vendor.html             # Vendor dashboard
├── about.html              # About page
├── contact.html            # Contact page
├── *.css                   # Page-specific styles
├── *.js                    # Page-specific scripts
├── scripts.js              # Legacy role-redirect helper
├── assets/                 # Images
└── ven                     # Empty placeholder file
```

---

## 🚀 Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/deepsingh-co/Project.git
cd Project
```

### 2. Serve the app locally

No dependencies are required. You can either:

- Open `index.html` directly in a browser **or**
- Use a local server (recommended, since geolocation and some APIs require `localhost` or HTTPS):

```bash
# Python 3
python -m http.server 5500
```

Then visit:

```text
http://localhost:5500/index.html
```

> 💡 In VS Code, the **Live Server** extension works too.

### 3. Configure the APIs (optional, for full functionality)

| Service | Where | What to do |
|---------|-------|------------|
| Google Maps | `vendor.html` | Replace `YOUR_API_KEY` in the Maps script URL. Enable **Maps JavaScript API**. |
| Google Places | `slot.html` | Replace `YOUR_API_KEY` and enable **Places API** for address autocomplete. |
| Razorpay | `paymentMet.js` | Replace `YOUR_KEY_HERE` with your Razorpay test key. The demo amount is hardcoded to ₹500. |

The live tracking page uses OpenStreetMap tiles and needs **no API key**.

> An internet connection is required for CDN assets (fonts, icons, images, GSAP, Leaflet, Razorpay).

---

## 🔄 App Flow

```text
index.html  (choose role)
│
├── customer-auth.html
│     └── scrap-selection.html
│           └── slot.html
│                 └── payment.html          (booking confirmed)
│                       └── tracking.html   (live vendor map)
│
└── vendor-auth.html
      └── vendor.html                        (orders / history / profile)
            └── paymentMet.html              (standalone payment demo)

landing.html  ──►  about.html / contact.html
```

### Data passed between pages (`localStorage`)

| Key | Set on | Used on |
|-----|--------|---------|
| `scrapAmount` | `scrap-selection.html` | `slot.html`, `payment.html` |
| `pickupDate` | `slot.html` | `payment.html` |
| `pickupTime` | `slot.html` | `payment.html` |
| `pickupNote` | `slot.html` | `payment.html` |
| `customerLat` / `customerLng` | — (not written yet) | `tracking.js` |

---

## 🧭 Known Limitations / Roadmap

- **No backend** — accounts, orders, and payments are simulated; data lives only in the current browser.
- **Auth forms are UI-only** — login/signup do not submit or redirect yet.
- **Slot page needs wiring** — `initAutocomplete()` is called but not defined, and `customerLat` / `customerLng` are never written to `localStorage`, so confirming a slot currently fails. Add the Places autocomplete handler and save the selected coordinates.
- **Custom scrap bug** — `scrap.js` reads `customRate` while the input uses id `customPrice`.
- **Broken landing links** — `landing.html` points to `role.html`, but the role page is `index.html`.
- **Demo data** — vendor orders, history, and profile are hardcoded in `vendor.html`.
- **Placeholder keys** — Google Maps and Razorpay keys must be configured.
- **Branding mix** — the project is called both “Scrap Uncle” and “Recyo” across pages; unify the name before launch.

### Suggested next steps
1. Add a backend (Node/Express + database) with real auth and order APIs.
2. Wire the customer flow end-to-end and store pickup coordinates.
3. Integrate the Razorpay order API server-side.
4. Replace hardcoded vendor data with live order feeds.
5. Add tests, a linter, and deployment (Netlify/Vercel/GitHub Pages).

---

## 🤝 Contributing

Contributions are welcome! Feel free to open an issue or submit a pull request.

1. Fork the repository.
2. Create a feature branch: `git checkout -b feature/my-feature`.
3. Commit your changes: `git commit -m "Add my feature"`.
4. Push the branch: `git push origin feature/my-feature`.
5. Open a pull request.

---

## 📄 License

No license is currently specified. This project is intended for educational and demonstration purposes.

---

<div align="center">

Made with ♻ and ❤️ — **Scrap Uncle**

</div>
