# Multirays staff system

One web app for the staff of all three branches, on the same database as the customer app.

| Module | Who | Folder |
| --- | --- | --- |
| Dashboard: sales, best sellers, low stock | Manager (own branch), owner (all) | `src/reports` |
| Sell (cash), receipts, refunds by a manager | Everyone | `src/sales` |
| Cash drawer: count it, see what is short or over | Everyone | `src/sales` |
| Orders from the customer app: ready, collect, cancel | Everyone | `src/orders` |
| Stock: counts, history, adjustments by a manager | Everyone | `src/inventory` |
| Transfers between branches | Manager | `src/transfers` |
| Purchasing: suppliers and orders (owner), receiving (manager) | Manager | `src/purchasing` |
| Products, staff, branches, activity | Owner | `src/admin` |

The owner adds a product's photo under Products. It is made small in the browser (`src/photos.js`), kept in the database, and shown on
every screen and in the customer app. A product without one shows what is in `src/Picture.jsx`: the customer app's own photos and
colors for the products it knows, and the icon of the category for the others.

An owner works in one branch at a time on each device, chosen at the top of the sidebar.

```bash
cd apps/pos
npm install
npm run dev     # http://127.0.0.1:4190
npm test        # database rules, on a throwaway database (also run by GitHub on every push)
```

Without settings it runs a demo shop on this computer: the same tables and rules as Supabase
(`supabase/migrations`), filled from the customer app's product list and saved in `apps/pos/.local-db`. It updates itself
when a migration is added. Stop the POS and delete that folder to start fresh. Sign in
with one of the demo accounts in `local/db.mjs`.

## How stock stays right

- Only the database changes stock, in one place (`private.move_stock`), and it records every change.
- A reservation holds stock until two hours after its pickup time. The count itself drops when it is collected and paid.
- A transfer leaves the sending branch when sent and joins the other when received. Missing items show on the transfer.
- Orders from the customer app hold at most half of an item (at least one piece) until staff mark them ready, so false
  orders can't empty the counter.
- The screens take cash only. The database can still record GCash and card, for the receipts from when they were taken.
- Screens check roles for show. The database checks them for real, on every call.

## Barcodes

Add a product's barcode under Products. A USB or Bluetooth scanner that types like a keyboard then works on the Sell screen,
with nothing to click first.

## Customer app with the demo shop

With the POS running, start the customer app in a browser (this address does not work from a phone):

```powershell
cd apps/ecommerce; $env:EXPO_PUBLIC_SHOP_URL='http://127.0.0.1:4190'; npx expo start --web
```

## Going live

1. In Supabase, open Authentication, Users, and add yourself. Keep email confirmation on, so nobody can sign up with
   someone else's email.
2. Run `npm run live-setup` here. Put your email and name on the two lines marked HERE in the `live-setup.sql` it writes,
   then paste the whole file into the Supabase SQL editor and run it. It adds the tables, the sample products and you as
   owner. It is safe to run again, and running a newer one later adds only what is new.
3. Staff system: put `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `apps/pos/.env.local`, then `npm run build`
   and host the `dist` folder. `npm run dev` with that file also uses the live shop.
   Cloudflare Pages reads the protection settings in `public/_headers`; another host needs the same ones set its own way.
   In Supabase, under Authentication, URL Configuration, set the Site URL to the address of the staff system, so the link
   in the email to new staff opens it.
4. iPhone app: on GitHub, under Settings, Secrets and variables, Actions, Variables, add `SHOP_URL` and `SHOP_KEY` with the
   same two values. The next build connects to the shop. Without them the app keeps its built-in products and saves
   reservations on the phone only.

Other staff choose New staff on the sign-in page, and the owner then gives them a role under Staff.
