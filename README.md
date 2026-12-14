<div align="center">

# ♻ Scrap Uncle

**Turning waste into wealth — a doorstep scrap pickup and recycling platform that connects households with verified vendors.**

[![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=flat&logo=html5&logoColor=white)](#)
[![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=flat&logo=css3&logoColor=white)](#)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat&logo=javascript&logoColor=black)](#)
[![No Build Tools](https://img.shields.io/badge/Build%20Tools-None-success)](#)

<img src="assets/images/scrap-uncle-poster.png" alt="Scrap Uncle — Recycle. Earn. Repeat." width="560">

</div>

---

## 📖 Overview

**Scrap Uncle** (also branded as **Recyo** on a few pages) is a front-end web application that makes selling scrap simple. Customers estimate their scrap value, book a convenient pickup slot, and get paid at their doorstep — while verified vendors receive quality supply and help keep waste out of landfills.

The project is built with plain **HTML, CSS, and JavaScript** — no frameworks, no bundler, no backend. Order details are passed between pages using `localStorage`, and the UI is enhanced with GSAP animations, Leaflet maps, and a Razorpay checkout demo.

> ⚠️ This is a **prototype / demo**. Authentication, payments, and order management are not connected to a real backend yet.

---

## ✨ Features

### Customer
- **Marketing landing page** with a live pickup-estimate card, an interactive four-step pickup workflow (click, keyboard, and timed autoplay), a platform overview, impact counters, and verified customer reviews. Motion is progressive enhancement: GSAP scroll effects layer on top of a fully usable static page, and the workflow pauses on hover/focus and respects reduced-motion preferences.
- **Colour themes** — the landing header opens a seven-swatch palette picker with Cobalt, Teal, Forest, Olive, Copper, Burgundy, and Slate options. Each choice retints the page background and surfaces along with accents, borders, and charts, so the whole landing page shifts hue while staying dark and readable. Selection is remembered in `localStorage`; inner pages keep their own styling.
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
- Fully responsive layouts using Poppins and a dark navy/green/indigo eco theme.
- Accessible navigation with a skip link, keyboard-operable workflow tabs, visible focus states, and `prefers-reduced-motion` support.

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

No `npm install`, no build step — just serve the project folder in a browser.

---

## 📁 Project Structure

The project follows a **static, no-build production layout**: a single entry point at the root, pages grouped by user journey, and page-scoped CSS/JS named after the page they style.

```text
Project/
├── index.html                          # Marketing landing page (entry point)
├── pages/
│   ├── role-selection.html             # Choose Customer / Vendor
│   ├── about.html                      # About page
│   ├── contact.html                    # Contact page
│   ├── customer/
│   │   ├── auth.html                   # Customer login / signup
│   │   ├── scrap-selection.html        # Pick scrap items & weights
│   │   ├── schedule-pickup.html        # Pickup date, time slot & address
│   │   ├── order-confirmation.html     # Booking confirmation summary
│   │   └── tracking.html               # Customer live vendor tracking
│   └── vendor/
│       ├── auth.html                   # Vendor login / signup
│       ├── dashboard.html              # Vendor orders / history / profile
│       └── payment.html                # Vendor payment page (Razorpay demo)
├── assets/
│   ├── css/
│   │   └── pages/
│   │       ├── role-selection.css
│   │       ├── landing.css
│   │       ├── about.css
│   │       ├── contact.css
│   │       ├── auth.css
│   │       ├── scrap-selection.css
│   │       ├── schedule-pickup.css
│   │       ├── order-confirmation.css
│   │       ├── tracking.css
│   │       ├── vendor-dashboard.css
│   │       └── vendor-payment.css
│   ├── js/
│   │   └── pages/
│   │       ├── role-selection.js
│   │       ├── landing.js
│   │       ├── about.js
│   │       ├── contact.js
│   │       ├── auth.js
│   │       ├── scrap-selection.js
│   │       ├── schedule-pickup.js
│   │       ├── order-confirmation.js
│   │       ├── tracking.js
│   │       ├── vendor-dashboard.js
│   │       └── vendor-payment.js
│   └── images/
│       ├── scrap-uncle-poster.png
│       └── favicon.svg
├── .editorconfig
├── .gitignore
└── README.md
```

### Conventions
- **`index.html`** is the marketing landing page and the only file at the repository root; all other pages live in `pages/`.
- **`pages/role-selection.html`** is the gateway into the customer and vendor journeys.
- **`pages/`** is organised by role (`customer/`, `vendor/`) so URLs match the user journey.
- **CSS and JS are page-scoped** and mirror page names (`schedule-pickup.html` → `schedule-pickup.css` + `schedule-pickup.js`).
- Shared assets live under **`assets/`** (`css/`, `js/`, `images/`).
- Internal links use **relative paths**, so the site can be deployed to any subfolder or static host.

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
http://localhost:5500/
```

> 💡 In VS Code, the **Live Server** extension works too.

### 3. Configure the APIs (optional, for full functionality)

| Service | Where | What to do |
|---------|-------|------------|
| Google Maps | `pages/vendor/dashboard.html` | Replace `YOUR_API_KEY` in the Maps script URL. Enable **Maps JavaScript API**. |
| Google Places | `pages/customer/schedule-pickup.html` | Replace `YOUR_API_KEY` and enable **Places API** for address autocomplete. |
| Razorpay | `assets/js/pages/vendor-payment.js` | Replace `YOUR_KEY_HERE` with your Razorpay test key. The demo amount is hardcoded to ₹500. |

The live tracking page uses OpenStreetMap tiles and needs **no API key**.

> An internet connection is required for CDN assets (fonts, icons, images, GSAP, Leaflet, Razorpay).

---

## 🔄 App Flow

```text
index.html  (marketing landing page)
│
├── pages/role-selection.html  (choose role)
│     │
│     ├── pages/customer/auth.html
│     │     └── pages/customer/scrap-selection.html
│     │           └── pages/customer/schedule-pickup.html
│     │                 └── pages/customer/order-confirmation.html
│     │                       └── pages/customer/tracking.html
│     │
│     └── pages/vendor/auth.html
│           └── pages/vendor/dashboard.html
│                 └── pages/vendor/payment.html      (standalone payment demo)
│
└── pages/about.html / pages/contact.html
```

### Data passed between pages (`localStorage`)

| Key | Set on | Used on |
|-----|--------|---------|
| `scrapAmount` | `pages/customer/scrap-selection.html` | `schedule-pickup.html`, `order-confirmation.html` |
| `pickupDate` | `pages/customer/schedule-pickup.html` | `order-confirmation.html` |
| `pickupTime` | `pages/customer/schedule-pickup.html` | `order-confirmation.html` |
| `pickupNote` | `pages/customer/schedule-pickup.html` | `order-confirmation.html` |
| `customerLat` / `customerLng` | — (not written yet) | `assets/js/pages/tracking.js` |

---

## 🌐 Deployment

The project is a static site, so it can be deployed as-is:

- **GitHub Pages** — Settings → Pages → Deploy from branch `main`, folder `/ (root)`.
- **Netlify / Vercel** — import the repo, leave the build command empty, and set the publish directory to `.` (repository root).
- **Any static host** — upload the repository contents, keeping the folder structure intact.

No environment variables or server configuration are required.

---

## 🧭 Known Limitations / Roadmap

- **No backend** — accounts, orders, and payments are simulated; data lives only in the current browser.
- **Auth forms are UI-only** — login/signup do not submit or redirect yet.
- **Slot page needs wiring** — `initAutocomplete()` is called but not defined, and `customerLat` / `customerLng` are never written to `localStorage`, so confirming a slot currently fails. Add the Places autocomplete handler and save the selected coordinates.
- **Custom scrap bug** — `assets/js/pages/scrap-selection.js` reads `customRate` while the input uses id `customPrice`.
- **Demo data** — vendor orders, history, and profile are hardcoded in `pages/vendor/dashboard.html`.
- **Placeholder keys** — Google Maps and Razorpay keys must be configured.
- **Branding mix** — the project is called both “Scrap Uncle” and “Recyo” across pages; unify the name before launch.
- **CDN assets** — external images, fonts, and libraries require an internet connection.

### Suggested next steps
1. Add a backend (Node/Express + database) with real auth and order APIs.
2. Wire the customer flow end-to-end and store pickup coordinates.
3. Integrate the Razorpay order API server-side.
4. Replace hardcoded vendor data with live order feeds.
5. Move CDN images/fonts into `assets/` for offline reliability.
6. Add tests, a linter, and CI/CD.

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
