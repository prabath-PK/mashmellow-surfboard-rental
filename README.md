# Mashmellow Surfboard Rental

A complete management system for a surfboard rental shop: a counter POS for staff, a QR self check-in kiosk for guests, fleet and inventory control, digital board inspections, invoicing in USD and LKR, loyalty discounts, reports and WhatsApp notifications. It installs as an app (PWA) on phones, tablets and desktops.

**Live demo:** https://prabath-pk.github.io/mashmellow-surfboard-rental/
The demo opens without a login and runs on built-in sample data, so you can explore every screen. GitHub Pages cannot run the server, so changes are not saved there. To use the system for real, run it locally or deploy it to a Node.js host (see [Deployment](#deployment)).

## Features

### Guest self check-in (QR kiosk)
- Guests scan the shop's QR code or open the kiosk on a tablet, choose boards and a rental period, and send a rental request.
- Collects name, WhatsApp number, nationality, ID/passport and place of stay, with terms acceptance and privacy consent.
- Returning guests are recognised by WhatsApp number.
- Each rental gets a digital pass link where the guest can confirm handover, acknowledge the return and download the invoice PDF.

### Counter POS and rentals
- Approve or reject QR requests, or create walk-in rentals directly at the counter.
- Rental periods: hourly, daily, weekly or custom, with per-category prices in USD and LKR.
- Handover and return per board, extend a rental, swap a board, or add more boards to an open rental.
- Automatic late fees after a configurable grace period.
- Security deposits, extra charges and discounts (adjustments), and payments by cash, card, bank transfer or online.
- Final invoices with a printable PDF.
- Find any rental, guest or board quickly by name, board number, size or WhatsApp number.

### Fleet and inventory
- Board categories with photos, descriptions, default deposits and rate tables.
- Individual boards with number, brand, model, length, volume, fin setup, colour, condition notes and accessories (leashes, fins).
- Board statuses: Available, Reserved, Rented, Maintenance, Retired.
- Bulk edit and bulk delete for boards and categories. Boards with rental history are protected from deletion and can be retired instead.
- Full rental history for each board.

### Inspections and damage
- Digital check-out and return inspections with damage notes and photos.
- A configurable damage-fee schedule (minor dings to total loss) that feeds charges straight into the invoice.

### Guests and loyalty
- Guest profiles with rental history and lifetime spend.
- Loyalty tiers with automatic discounts, configurable by the owner.

### Reports and daily summary
- Earnings by currency and payment method, daily earnings trend, QR vs walk-in rentals and fleet utilisation by category.
- Detailed payment, board and customer tables, exportable to CSV.
- A daily summary of rentals opened and revenue in USD and LKR.

### Notifications
- Live updates across all open screens (new QR requests, returns, status changes).
- **Send via WhatsApp** on a finalized invoice: the actual PDF is sent as a document from the shop's business number through Meta's official WhatsApp Cloud API, with an approved template. Staff check the guest, number, amount and a PDF preview first; delivery and read receipts appear in the invoice's message history. Guest consent and STOP opt-outs are respected. Setup: [docs/whatsapp-setup.md](docs/whatsapp-setup.md).
- Reminders and confirmations open a prepared WhatsApp message for staff to send from their own phone.

### Administration
- Staff accounts with Owner, Manager and Staff roles and permissions; sign-in by password or a personal 4-digit PIN.
- Fingerprint or face sign-in on staff phones (passkeys): after the first PIN or password sign-in, staff can turn it on for their own phone. The fingerprint never leaves the phone; the owner can turn it off per staff member. Needs an `https` address (or `localhost`).
- Shop profile, terms and conditions, USD to LKR exchange rate, QR kiosk settings and light/dark theme.
- Data tools: download a full JSON backup, and remove old records by type and date range with a preview first.
- Every important action is written to an audit log.

## Tech stack

| Part | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, PWA (Workbox) |
| Backend | Node.js, Express, WebSocket (`ws`), PDFKit, QR code generation |
| Database | SQLite via Node's built-in `node:sqlite` |

## Getting started

**Requirements:** Node.js 22.13 or newer (for the built-in SQLite module) and npm.

```bash
git clone https://github.com/prabath-PK/mashmellow-surfboard-rental.git
cd mashmellow-surfboard-rental
npm install
npm run dev
```

Open http://localhost:3000.

On first start the database is created automatically in `database/data/`. You will be asked to set up the owner account (name plus a password or 4-digit PIN). Then, under the owner settings:

1. Enter the shop profile: WhatsApp number, address and terms.
2. Create board categories with their rates.
3. Add your boards to the inventory.
4. Add staff accounts if needed.

## Configuration

Settings are read from a `.env` file in the project root. Copy [.env.example](.env.example) to `.env` and fill in what you need. Everything is optional for local use.

| Variable | Purpose |
|---|---|
| `OWNER_NAME`, `OWNER_EMAIL`, `OWNER_PASSWORD` | Create the first owner account on startup instead of using the setup screen. Recommended on a public server so nobody else can claim the owner account first. |
| `OWNER_PASSCODE` | Optional server-side owner passcode. |
| `REQUIRE_POS_AUTH` | Set to `true` to require sign-in during development. |
| `SESSION_SECRET` | Key for signing staff sessions (16+ characters). Set it in production so sessions survive restarts. |
| `APP_URL` | Public address of the app, used in QR codes and guest links. |
| `META_WHATSAPP_ACCESS_TOKEN`, `META_WHATSAPP_PHONE_NUMBER_ID`, `META_WHATSAPP_BUSINESS_ACCOUNT_ID`, `META_WHATSAPP_APP_SECRET`, `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `META_WHATSAPP_API_VERSION`, `WHATSAPP_INVOICE_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE` | WhatsApp Business Cloud API, for sending invoice PDFs from the business number. Server-only secrets. See [docs/whatsapp-setup.md](docs/whatsapp-setup.md). The older `WHATSAPP_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` names still work but are deprecated. |
| `WEBAUTHN_ORIGINS`, `WEBAUTHN_RP_ID` | Optional, for fingerprint sign-in behind a proxy: the public address(es) of the app, e.g. `https://pos.example.com`, and its domain. Leave empty when the app is reached directly at its own address. |
| `PORT` | Server port (default `3000`). |
| `DATA_DIR` | Folder for the database and uploads (default `database/data`). Point it at a persistent disk on a server. |

Never commit your `.env` file. It is already excluded by `.gitignore`.

## Scripts

Run from the project root:

| Command | What it does |
|---|---|
| `npm run dev` | Start the server with the frontend in development mode on port 3000. |
| `npm run build` | Build the frontend into `frontend/dist/`. |
| `npm start` | Start the server. With `NODE_ENV=production` it serves the built frontend. |
| `npm run lint` | Type-check all packages. |
| `npm test` | Run the automated tests (throwaway database and a fake WhatsApp API; nothing is sent). |

## Project structure

The project is an npm workspace with four packages:

```
frontend/   React app: screens, components, PWA setup (Vite)
backend/    Express API, authentication, PDF invoices, WhatsApp, live updates
database/   SQLite connection, schema and default settings
  data/     The database file and uploaded photos (created at runtime, not in Git)
shared/     TypeScript types shared by frontend and backend
```

Packages import each other by name, for example `import { db } from '@mashmellow/database'`. To add a dependency to one package: `npm install <package> -w @mashmellow/backend`.

## Data and backups

All data lives in `database/data/`: the SQLite file plus uploaded guest documents and inspection photos. This folder is excluded from Git because it contains guest information.

- **Back up** from the owner's data tools (downloads a JSON file), or by copying `database/data/` while the server is stopped.
- **Start fresh** by stopping the server and deleting `database/data/`. A new empty database is created on the next start.

## Deployment

The app needs a Node.js server with persistent storage for the SQLite file; a static host such as GitHub Pages is not enough. On any Node.js host (a VPS, Render, Railway, Fly.io and similar):

1. Install with `npm ci` and build with `npm run build`.
2. Start with `NODE_ENV=production npm start`.
3. Keep the database on a persistent disk (`database/data/`, or set `DATA_DIR`).
4. Set `OWNER_PASSWORD`, `SESSION_SECRET` and `APP_URL` in the environment.

### GitHub Pages demo

The demo is built automatically from the `main` branch by [.github/workflows/pages.yml](.github/workflows/pages.yml). In that build the app answers its API requests from recorded sample responses in `frontend/src/demo/fixtures.json` instead of a server. Normal builds do not include any of the demo code or data.

To refresh the sample data, run the server on a demo database (sample data, no staff accounts) and record it:

```bash
DATA_DIR=/path/to/demo-data PORT=3100 npx tsx backend/server.ts
node scripts/capture-demo-data.mjs http://localhost:3100
```

Never point `DATA_DIR` at your real database for this, because the recording is published on a public website.
