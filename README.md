# Jug Ledger

A water-jug inventory and delivery app for independent distributors. Each company has a warehouse, its own customers and drivers, and an audited stock ledger. Drivers can use English, ગુજરાતી, or हिन्दी and save work offline.

## Run locally

Use Node.js 22.12 or later. Copy `.env.example` to `.env.local` and enter the Supabase project URL and publishable API key. The connected project needs the SQL under `supabase/migrations`.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Run `npm run build` to type-check and build into `dist/`. Run `npm run preview` to serve the production build locally.

## Try an offline delivery

Open a production preview while online, sign in as a driver, and let the workspace load. Disconnect the device, load or return jugs, or record a delivery. The entries remain on the device and can be edited before sync. Reconnect while Jug Ledger is open to send them to the company ledger. The production build caches the app shell so it can reopen offline after the first online visit.

## Configure public sign-up

Configure your production site URL and allowed authentication redirects in Supabase Auth. Configure custom SMTP so email confirmations can reach owners and drivers outside the Supabase organization. Owners share the driver invitation link from the Drivers screen. The invited driver uses the matching email address to join.

See [rules.md](rules.md) for the frontend design process.
