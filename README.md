<div align="center">

# ♻ Scrap Uncle

**Turning waste into wealth — a doorstep scrap pickup platform that connects households with verified vendors.**

[![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=flat&logo=html5&logoColor=white)](#)
[![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=flat&logo=css3&logoColor=white)](#)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat&logo=javascript&logoColor=black)](#)
[![Node.js](https://img.shields.io/badge/Node.js-22-339933?style=flat&logo=node.js&logoColor=white)](#)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat&logo=sqlite&logoColor=white)](#)
[![Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-success)](#)

<img src="assets/images/scrap-uncle-poster.png" alt="Scrap Uncle — Recycle. Earn. Repeat." width="560">

</div>

---

## 📖 Overview

**Scrap Uncle** lets households turn scrap into money in four steps: estimate the value, book a pickup slot, track the vendor live, and settle up at the doorstep. Vendors get a real-time board of nearby requests, an editable business profile, and a complete pickup history.

The frontend is plain **HTML, CSS, and JavaScript** — no frameworks and no bundler. The backend is a **zero-dependency Node.js 22 server** using the built-in `node:sqlite` database, a small custom router, server-sent events for live updates, and `fetch` for the Razorpay REST API.

> **Payment direction:** Scrap Uncle is a *selling* marketplace — the **vendor pays the customer** for the scrap at pickup. The payment desk is vendor-authenticated, only unlocks once the vendor has arrived, and records a receipt on both sides. If you need the opposite model (customer pays the vendor), the payment desk and order amounts need to be reversed — see [Payment model](#-payment-model).

---

## ✨ Features

### Customer
- **Marketing landing page** with a live pickup-estimate card, an interactive four-step pickup workflow (click, keyboard, and timed autoplay), a platform overview, impact counters, and verified customer reviews. Motion is progressive enhancement: GSAP scroll effects layer on top of a fully usable static page, and the workflow pauses on hover/focus and respects reduced-motion preferences.
- **Colour themes** — the landing header opens a seven-palette picker built on a cream/paper/ink base: **Meadow** (the default reference green), Sage, Terracotta, Ochre, Lagoon, Plum, and Ink. Selection is remembered in `localStorage`.
- **Real accounts** — signup and login hit the server. Passwords are hashed with scrypt, sessions are HttpOnly cookies, and every protected page calls `SU.requireAuth(role)` before rendering.
- **Scrap selection** with per-kg pricing:

  | Scrap type | Rate |
  |------------|------|
  | Paper      | ₹10 / kg |
  | Plastic    | ₹15 / kg |
  | Metal      | ₹20 / kg |
  | Custom scrap | User-defined rate |

- **Live order total** with a flat ₹10 service charge, calculated again on the server.
- **Pickup scheduling** — date, one of five time slots, address, an optional note, and optional geolocation. The server rejects past dates, unknown slots, short addresses, and invalid items.
- **Order confirmation** with the server order ID, formatted date, slot, address, payout amount, and live status badge via SSE.
- **Live vendor tracking** using Leaflet + OpenStreetMap. The vendor streams coordinates to the server while the order is active; the customer's map updates over SSE until pickup, and shows "arrived" and "completed" states without a refresh.
- **History tab** — active and past orders, lifetime stats, cancel-before-acceptance, and a receipt for every completed pickup.

### Vendor
- **Dashboard** with New / Active / History boards that refresh over SSE. New orders appear instantly, before acceptance the customer's first name and masked area are shown (never the exact address or phone).
- **Accept / reject** — accepting assigns the order, notifies the customer, and starts live location sharing. Rejected orders leave that vendor's board but remain available to others.
- **Status flow** — `accepted → en_route → arrived → completed` with server-side transition checks.
- **Live location map** using browser geolocation; positions are posted while the vendor has an active order and are broadcast only to that order's customer.
- **Editable profile** — business name, phone, service area, availability, and yard address. Changes are reflected on the customer's receipt immediately.
- **Payment desk** with Razorpay checkout, a cash-at-pickup fallback, and a clearly labelled demo mode when keys are not configured.

### General
- About page with editorial split hero, floating trust badges, and scroll-triggered counters in the same cream/meadow system.
- Contact page with validation, server-side rate limiting, and a keyless Leaflet/OpenStreetMap office map.
- Fully responsive, accessible layouts using Poppins and the cream/paper/meadow-green reference palette — fluid grids and compact headers scale from 280px feature phones through tablets to wide laptops.
- Accessible navigation with a skip link, collapsible mobile menus on every page (Escape / outside-click close, 44px touch targets), keyboard-operable tabs, visible focus states, and `prefers-reduced-motion` support.
- Notification bell with unread counts, a slide-over panel, and mark-all-read, fed by the same SSE stream as order updates.
- A consistent 24px line-icon sprite (`stroke-width 1.75`, Lucide-style geometry) across every page — no emoji or AI-styled icon sets.

---

## 🛠 Tech Stack

| Layer | Technology |
|-------|------------|
| Structure | HTML5 |
| Styling | CSS3 (shared design tokens, flexbox, grid, layered landing retheme) |
| Client logic | Vanilla JavaScript (ES modules / classic scripts, `window.SU` API client) |
| Server | Node.js 22 ESM, zero runtime dependencies, custom HTTP router |
| Database | `node:sqlite` (`DatabaseSync`, WAL mode) |
| Realtime | Server-sent events (`/api/events`) |
| Auth | scrypt password hashing, HttpOnly session cookies, hashed server-side tokens |
| Animation | [GSAP](https://gsap.com/) + ScrollTrigger (CDN) on the landing page, plus `assets/js/motion.js` |
| Maps | [Leaflet](https://leafletjs.com/) + OpenStreetMap tiles |
| Payments | [Razorpay Orders API](https://razorpay.com/docs/api/orders/) + checkout + webhooks |
| Fonts / Icons | Google Fonts (Poppins), local line-icon sprite (`assets/images/icons.svg`) |

No `npm install` is required — the server uses only Node built-ins.

---

## 📁 Project Structure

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
│   │   ├── tracking.html               # Live vendor tracking
│   │   └── history.html                # Active / past orders + receipts
│   └── vendor/
│       ├── auth.html                   # Vendor login / signup
│       ├── dashboard.html              # Orders / history / profile
│       └── payment.html                # Payment desk (Razorpay / cash)
├── server/
│   ├── server.js                       # HTTP server, router, API handlers, SSE, static files
│   ├── db.js                           # Schema, migrations, demo seeding, WAL
│   ├── security.js                     # Hashing, cookies, rate limiting, validation, headers
│   └── config.js                       # Environment configuration
├── test/
│   └── api.test.mjs                    # End-to-end API tests (node:test)
├── assets/
│   ├── css/
│   │   ├── theme.css                   # Shared tokens, type, buttons, fields, motion
│   │   ├── app.css                     # Inner-page shell, flow steps, panels, badges, map frame
│   │   └── pages/                      # Page-scoped styles (auth, tracking, dashboards…)
│   ├── js/
│   │   ├── api.js                      # Shared API client, auth guard, SSE, toasts, icons
│   │   ├── motion.js                   # Reveals, count-ups, pointer tilt
│   │   └── pages/                      # Page-scoped controllers
│   └── images/
│       ├── icons.svg                   # 24px line-icon sprite used across pages
│       ├── logo-mark.svg
│       ├── scrap-uncle-poster.png
│       └── …                           # Local SVG illustrations
├── .env.example                        # Environment template
├── .editorconfig
├── .gitignore
└── README.md
```

### Conventions
- **`index.html`** is the marketing landing page and the only file at the repository root; all other pages live in `pages/`.
- **`pages/role-selection.html`** is the gateway into the customer and vendor journeys.
- **CSS and JS are page-scoped** and mirror page names (`schedule-pickup.html` → `schedule-pickup.css` + `schedule-pickup.js`).
- **`assets/js/api.js`** is loaded before page scripts and exposes `window.SU`: `api`, `requireAuth`, `onEvent`, `toast`, formatting helpers, and the notification bell.
- **Server files** are ESM modules; `server.js` is the only entry point.

---

## 🚀 Getting Started

### Requirements

- **Node.js 22.5+** (uses the built-in `node:sqlite` module)
- No package installation needed

### 1. Clone the repository

```bash
git clone https://github.com/deepsingh-co/Project.git
cd Project
```

### 2. Configure the environment

```bash
cp .env.example .env
```

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `5500` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in a container) |
| `NODE_ENV` | `development` | `production` disables demo seeding |
| `DATA_DIR` | `./data` | SQLite directory (created automatically) |
| `COOKIE_SECURE` | `0` | Set to `1` when served over HTTPS |
| `SESSION_DAYS` | `7` | Session lifetime (1–30) |
| `SEED_DEMO` | `1` | Seed demo accounts on first run (never in production) |
| `TRUST_PROXY` | `0` | Set to `1` behind a trusted reverse proxy |
| `RAZORPAY_KEY_ID` | — | Razorpay key ID (public) |
| `RAZORPAY_KEY_SECRET` | — | Razorpay key secret (server only) |
| `RAZORPAY_WEBHOOK_SECRET` | — | Webhook signing secret |

> The server reads `.env` itself; no dotenv package is involved.

### 3. Run it

```bash
npm start        # production-style start
npm run dev      # restart on file changes
```

Open **http://127.0.0.1:5500/**.

### Demo accounts

With `SEED_DEMO=1` and `NODE_ENV` not set to `production`:

| Role | Email | Password |
|------|-------|----------|
| Customer | `customer@scrapuncle.in` | `Scrap@1234` |
| Vendor | `vendor@scrapuncle.in` | `Scrap@1234` |

The sign-in pages read `/api/config` and show these credentials only when demo accounts are enabled.

### 4. Run the tests

```bash
npm test
```

The suite boots the real server twice on free ports with temporary data directories: once in demo mode and once with fake Razorpay keys. It covers health/config, static serving, path-traversal blocking, CSP and security headers, signup/login/logout, CSRF and role guards, profile editing, the full order lifecycle, vendor visibility rules, live location events, notifications, demo/cash payments, rate limits, and Razorpay signature + webhook verification (including mismatched orders, wrong amounts, duplicates, and payment failures).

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
│     │                             └── pages/customer/history.html
│     │
│     └── pages/vendor/auth.html
│           └── pages/vendor/dashboard.html
│                 └── pages/vendor/payment.html
│
└── pages/about.html / pages/contact.html
```

### Order lifecycle

```text
new ──accept──▶ accepted ──▶ en_route ──▶ arrived ──payment──▶ completed
 │                 │                          │
 └──cancel──▶ cancelled   (customer, before acceptance)
                   ▲
                   └──reject── (vendor, before assignment)
```

Every transition is validated on the server, written to SQLite, and broadcast over SSE to the customer and the assigned vendor. The customer's history and the vendor's history both show the final state and payment receipt.

### Live location

1. The vendor accepts an order and the dashboard starts a `watchPosition` loop.
2. Each fix is `POST`ed to `/api/vendor/location` (rate-limited to 120/min).
3. The server stores the latest coordinates on the order and emits `order:location` only to that order's customer.
4. Tracking maps the vendor marker and stops showing location after pickup.

---

## 🔌 API

All routes are JSON, same-origin, and rate-limited. State-changing requests require the session cookie and a same-origin `Origin`/`Referer`.

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| `GET` | `/api/health` | — | Liveness + Razorpay mode |
| `GET` | `/api/config` | — | Public config (demo accounts, Razorpay key ID) |
| `POST` | `/api/auth/signup` | — | Create customer/vendor account |
| `POST` | `/api/auth/login` | — | Sign in, sets `su_session` |
| `POST` | `/api/auth/logout` | session | Revoke session |
| `GET` | `/api/auth/me` | session | Current user |
| `PATCH` | `/api/me` | session | Update name / vendor profile fields |
| `GET` | `/api/orders` | customer | List own orders |
| `POST` | `/api/orders` | customer | Create pickup order |
| `GET` | `/api/orders/:id` | owner/vendor | Order detail (masked before acceptance) |
| `POST` | `/api/orders/:id/cancel` | customer | Cancel while `new` |
| `GET` | `/api/vendor/orders` | vendor | New / active / history boards |
| `POST` | `/api/orders/:id/accept` | vendor | Accept an unassigned order |
| `POST` | `/api/orders/:id/reject` | vendor | Decline (removed from that board) |
| `POST` | `/api/orders/:id/status` | assigned vendor | `en_route` / `arrived` |
| `POST` | `/api/vendor/location` | vendor | Push current coordinates |
| `POST` | `/api/orders/:id/payment/order` | assigned vendor | Create Razorpay order (or demo intent) |
| `POST` | `/api/orders/:id/payment/verify` | assigned vendor | Verify checkout signature |
| `POST` | `/api/orders/:id/payment/demo` | assigned vendor | Record demo payment (keys absent) |
| `POST` | `/api/orders/:id/payment/cash` | assigned vendor | Record cash settlement |
| `POST` | `/api/webhooks/razorpay` | signature | `payment.captured` / `payment.failed` |
| `GET` | `/api/notifications` | session | List + unread count |
| `POST` | `/api/notifications/read` | session | Mark one or all read |
| `GET` | `/api/events` | session | SSE: `order:update`, `order:location`, `notification` |
| `POST` | `/api/contact` | — | Contact form (rate-limited) |

---

## 🔐 Security

- **Passwords** — scrypt with per-user salts; login compares against a dummy hash when the email is unknown so timing does not reveal account existence.
- **Sessions** — random 32-byte tokens, stored hashed in SQLite, sent in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` when `COOKIE_SECURE=1`). Logout revokes the row.
- **CSRF** — state-changing API requests are rejected when `Origin`/`Referer` is present and cross-origin.
- **Rate limits** — per IP: 300 API req/min, 8 signups/10 min, 25 logins/5 min, 5 contact messages/10 min; per account: 8 failed logins/15 min, 10 orders/min, 60 order actions/min, 120 location updates/min, 20 payment attempts/min.
- **Headers** — strict CSP with no inline scripts (`'self'` plus Razorpay/Leaflet/GSAP CDNs only), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and a restrictive `Permissions-Policy`.
- **Input validation** — bounded JSON bodies (64 KB), strict content types, length/format checks on every field, and server-side recomputation of order amounts.
- **Data exposure** — unassigned vendors see only the customer's first name and a masked area; exact address, phone, and coordinates are revealed after acceptance. Vendor history omits customer phone numbers. Password hashes never leave the server.
- **Static serving** — only `/index.html`, `/robots.txt`, `/assets/*`, and `/pages/*`; dotfiles, `server/`, `data/`, and encoded traversal paths return 404.
- **Payments** — Razorpay signatures verified with HMAC-SHA256; verification and webhooks require the matching Razorpay order ID, exact amount, and `captured` status.

---

## 💳 Payment model

Scrap Uncle follows the product copy used throughout the UI: **the vendor pays the customer for the scrap at pickup**.

1. The vendor marks the order `arrived`.
2. The vendor opens the payment desk (`pages/vendor/payment.html?order=…`).
3. With Razorpay configured, the server creates an order for the exact amount and the vendor completes checkout; the signature is verified server-side and a webhook is the source of truth.
4. Without keys, the desk offers a labelled **demo** payment (or cash), and records `paid-demo` / `paid-cash`.
5. The order becomes `completed`; both histories and the customer receipt update over SSE.

If the business should instead collect money **from** the customer, the payment desk needs to move behind customer auth, the amount sign flips, and the vendor payout copy changes — the current build intentionally keeps the vendor-pays-customer model.

### Razorpay setup

1. Create an account at [dashboard.razorpay.com](https://dashboard.razorpay.com/) and generate API keys.
2. Put `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env`.
3. Add a webhook pointing to `https://your-domain/api/webhooks/razorpay` with the `payment.captured` and `payment.failed` events, and copy its secret to `RAZORPAY_WEBHOOK_SECRET`.
4. Restart the server. `/api/config` now reports `razorpayEnabled: true`, demo payments are refused, and cash remains available as a real fallback.

The secret key is only read by the server and is never included in `/api/config` or any response.

---

## 🌐 Deployment

The app is now a Node service plus static assets, so it needs a host that runs Node 22.

- **Render / Railway / Fly.io** — start command `npm start`, health check `/api/health`, and a persistent volume mounted at `DATA_DIR` (e.g. `/var/data`) so the SQLite file survives deploys.
- **VPS / Docker** — run behind Caddy or Nginx for TLS, set `HOST=127.0.0.1`, `TRUST_PROXY=1`, `NODE_ENV=production`, and `COOKIE_SECURE=1`.
- **GitHub Pages / static hosts** are no longer sufficient on their own because auth, orders, and payments require the server.

Production checklist:

```text
NODE_ENV=production
COOKIE_SECURE=1
TRUST_PROXY=1            # only behind a trusted proxy
SEED_DEMO=0              # demo seeding is disabled automatically anyway
DATA_DIR=/var/data       # persistent disk
RAZORPAY_KEY_ID=…        # live/test keys
RAZORPAY_KEY_SECRET=…
RAZORPAY_WEBHOOK_SECRET=…
```

SQLite runs in WAL mode with a busy timeout. For a single small instance that is sufficient; for horizontal scaling, move orders/sessions to Postgres and keep SSE behind a shared bus.

---

## 🧭 Known Limitations / Roadmap

- **Single-process SQLite** — fine for one instance; not designed for multi-replica writes.
- **In-memory rate limiting** — resets on restart and is per process; move to Redis for a cluster.
- **No email/SMS delivery** — notifications are in-app and over SSE only. Password reset and phone verification are not implemented.
- **Location is vendor-reported** — the server stores what the vendor's browser sends; it is not independently verified.
- **CDN assets** — Google Fonts, GSAP, Leaflet, and Razorpay checkout load from CDNs and need an internet connection. Illustrations, icons, and photos are local.
- **Payment direction** — see the note above; the current build is vendor-pays-customer.

### Suggested next steps

1. Add email/SMS notifications and password reset.
2. Add vendor verification (documents, admin review) and payout reconciliation.
3. Add an admin dashboard for orders, disputes, and refunds.
4. Bundle fonts and Leaflet locally, then tighten the CSP further.
5. Add CI (GitHub Actions) running `npm test` on every push.

---

## 🤝 Contributing

Contributions are welcome! Feel free to open an issue or submit a pull request.

1. Fork the repository.
2. Create a feature branch: `git checkout -b feature/my-feature`.
3. Run `npm test` before committing.
4. Commit your changes: `git commit -m "Add my feature"`.
5. Push the branch: `git push origin feature/my-feature`.
6. Open a pull request.

---

## 📄 License

No license is currently specified. This project is intended for educational and demonstration purposes.

---

<div align="center">

Made with ♻ and ❤️ — **Scrap Uncle**

</div>
