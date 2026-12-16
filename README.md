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

**Scrap Uncle** is a front-end web application that makes selling scrap simple. Customers estimate their scrap value, book a convenient pickup slot, and get paid at their doorstep — while verified vendors receive quality supply and help keep waste out of landfills.

The project is built with plain **HTML, CSS, and JavaScript** — no frameworks, no bundler, no backend. Order details are passed between pages using `localStorage`, and the UI is enhanced with GSAP animations, Leaflet maps, and a Razorpay checkout demo.

> ⚠️ This is a **prototype / demo**. Authentication, payments, and order management are not connected to a real backend yet.

---

## ✨ Features

### Customer
- **Marketing landing page** with a live pickup-estimate card, an interactive four-step pickup workflow (click, keyboard, and timed autoplay), a platform overview, impact counters, and verified customer reviews. Motion is progressive enhancement: GSAP scroll effects layer on top of a fully usable static page, and the workflow pauses on hover/focus and respects reduced-motion preferences.
- **Colour themes** — the landing header opens a seven-palette picker built on a cream/paper/ink base: **Meadow** (the default reference green), Sage, Terracotta, Ochre, Lagoon, Plum, and Ink. Each choice retints the page background, surfaces, accents, borders, and charts while staying legible and tactile. Selection is remembered in `localStorage`.
- **Reference visual language** — heavy Poppins display type, uppercase letter-spaced labels, thin-line local SVG icons, pill buttons, large-radius paper cards, circular icon buttons, and scroll-reveal/tilt/count-up motion. Inner pages share the same theme through `assets/css/theme.css` and `assets/css/app.css`.
- **Role-based entry** — choose Customer or Vendor.
- **Demo login / signup** — both forms validate input, save a role-aware session in `localStorage`, and redirect customers to scrap selection and vendors to the dashboard.
- **Scrap selection** with per-kg pricing:

  | Scrap type | Rate |
  |------------|------|
  | Paper      | ₹10 / kg |
  | Plastic    | ₹15 / kg |
  | Metal      | ₹20 / kg |
  | Custom scrap | User-defined rate |

- **Live order total** with a flat ₹10 service charge, saved across pages.
- **Pickup scheduling** — choose a date, one of five time slots, and enter a pickup address.
- **Order confirmation** screen with an order ID, formatted date, slot, address, payout amount, and a link to tracking.
- **Live vendor tracking** using Leaflet + OpenStreetMap with a real-time route drawn by Leaflet Routing Machine (OSRM). Location permission is optional — the pickup area still renders without it.

### Vendor
- **Dashboard** with new orders, order history, tracking, and profile sections. Orders placed by customers appear automatically.
- **Accept / reject orders** — the card is updated with a status badge and moved to Order History automatically.
- **Live location map** using Leaflet + OpenStreetMap and browser geolocation. No API key required.
- **Vendor payment page** with UPI, card, wallet, and cash-on-delivery tabs. It uses the saved order amount and falls back to a clearly labelled demo payment when no Razorpay key is configured.

### General
- About page with editorial split hero, floating trust badges, and scroll-triggered counters in the same cream/meadow system.
- Contact page with form validation and a keyless Leaflet/OpenStreetMap office map.
- Fully responsive, accessible layouts using Poppins and the cream/paper/meadow-green reference palette — fluid grids and compact headers scale from 280px feature phones through tablets to wide laptops.
- Accessible navigation with a skip link, collapsible mobile menus on the landing page and every inner-page header (Escape / outside-click close, 44px touch targets), keyboard-operable tabs, visible focus states, and `prefers-reduced-motion` support.

---

## 🛠 Tech Stack

| Layer | Technology |
|-------|------------|
| Structure | HTML5 |
| Styling | CSS3 (shared design tokens, flexbox, grid, layered landing retheme) |
| Logic | Vanilla JavaScript (ES6) |
| Animation | [GSAP](https://gsap.com/) + ScrollTrigger (CDN) on the landing page, plus `assets/js/motion.js` for reveals, counters, and tilt |
| Maps | [Leaflet](https://leafletjs.com/) + [Leaflet Routing Machine](https://www.liedman.net/leaflet-routing-machine/) with OpenStreetMap tiles |
| Payments | [Razorpay Checkout](https://razorpay.com/) (optional demo integration) |
| Fonts / Icons | Google Fonts (Poppins), local line-icon sprite (`assets/images/icons.svg`), and local SVG illustrations |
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
│   │   ├── theme.css                   # Shared tokens, type, buttons, fields, motion
│   │   ├── app.css                     # Inner-page shell, flow steps, panels, badges, map frame
│   │   └── pages/
│   │       ├── landing.css
│   │       ├── landing-reference.css   # Reference palette/type/motion layer for the landing page
│   │       ├── role-selection.css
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
│   │   ├── motion.js                   # Reveals, count-ups, pointer tilt (shared)
│   │   └── pages/
│   │       ├── role-selection.js
│   │       ├── landing.js
│   │       ├── contact.js
│   │       ├── auth.js
│   │       ├── scrap-selection.js
│   │       ├── schedule-pickup.js
│   │       ├── order-confirmation.js
│   │       ├── tracking.js
│   │       ├── vendor-dashboard.js
│   │       └── vendor-payment.js
│   └── images/
│       ├── icons.svg                   # Thin-line SVG sprite used across inner pages
│       ├── logo-mark.svg
│       ├── scrap-uncle-poster.png
│       ├── scrap-paper.svg / scrap-plastic.svg / scrap-metal.svg
│       ├── customer-review.svg / vendor-collection.svg / role-customer.svg / role-vendor.svg
│       ├── vendor-marker.svg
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

### 3. Configure payments (optional)

| Service | Where | What to do |
|---------|-------|------------|
| Razorpay | `assets/js/pages/vendor-payment.js` | Replace `YOUR_KEY_HERE` with your Razorpay test key. Without a key the page records a clearly labelled demo payment using the current order amount. |

All maps use OpenStreetMap tiles and need **no API key**.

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
| `scrapuncle.user` | Customer / vendor auth | Dashboard profile, order customer name |
| `scrapuncle.cart` | `pages/customer/scrap-selection.html` | Cart restore + order items |
| `scrapAmount` | `pages/customer/scrap-selection.html` | `schedule-pickup.html`, `order-confirmation.html`, vendor payment |
| `pickupDate` | `pages/customer/schedule-pickup.html` | `order-confirmation.html` |
| `pickupTime` | `pages/customer/schedule-pickup.html` | `order-confirmation.html` |
| `pickupAddress` / `pickupNote` | `pages/customer/schedule-pickup.html` | `order-confirmation.html`, tracking |
| `scrapuncle.orders` | `pages/customer/schedule-pickup.html` | Vendor dashboard (accept / reject) |
| `scrapuncle.lastOrder` | `pages/customer/schedule-pickup.html` | Confirmation, vendor payment |
| `customerLat` / `customerLng` | Optional geolocation | `assets/js/pages/tracking.js` (falls back to Delhi) |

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
- **Demo authentication** — any valid-looking email and password signs in; credentials are not stored or verified. Do not use real passwords.
- **Demo payments** — without a Razorpay key, transactions are marked `paid-demo`; no money moves.
- **Demo seed data** — the vendor dashboard seeds three example orders the first time it runs. Accepted / rejected decisions persist in `localStorage`.
- **Optional live location** — tracking and the vendor map request browser geolocation. Without permission they show a fallback area; the routing line also depends on the public OSRM service.
- **CDN assets** — Google Fonts, GSAP, Leaflet, and Razorpay still load from CDNs and need an internet connection. All illustrations, icons, and photos are local.

### Suggested next steps
1. Add a backend (Node/Express + database) with real auth and order APIs.
2. Save real pickup coordinates and verify vendor locations server-side.
3. Integrate the Razorpay order API server-side.
4. Replace the seeded vendor orders with a live order feed.
5. Bundle GSAP, Leaflet, and fonts locally for offline use.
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
