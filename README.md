# Multirays

The shop's customer app and staff system, in one repo.

| Folder | What it is |
| --- | --- |
| `apps/ecommerce` | Customer app (Expo): products, reservations, room scanning |
| `apps/pos` | Staff web app: selling, orders, inventory, transfers, purchasing, reports |
| `packages/shared` | Code both apps can use: prices, database calls |
| `supabase/migrations` | The database: tables and access rules |
| `cloud` | 3D scan processing, run on Modal |
| `scripts` | Scan tools for this computer |

Each app installs and runs on its own.

## Customer app

```bash
cd apps/ecommerce
npm install
npx expo start
```

A push to `main` that changes the app builds the iPhone file on GitHub (`.github/workflows`).

## Staff system

```bash
cd apps/pos
npm install
npm run dev
```

It runs a demo shop on this computer. More in [its README](apps/pos/README.md).

## Scan viewer

Run it from the top folder, after `npm install` in `apps/ecommerce`. It shows a scan saved in `.scan-debug`.

```bash
node scripts/preview-scan.mjs <scan id>
```
