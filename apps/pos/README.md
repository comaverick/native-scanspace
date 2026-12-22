# Multirays staff system

One web app for the staff of all three branches, on the same database as the customer app.

| Module | Who | Folder |
| --- | --- | --- |
| Dashboard: sales, best sellers, low stock | Manager (own branch), owner (all) | `src/reports` |
| Sell and receipts, refunds by a manager | Everyone | `src/sales` |
| Orders from the customer app: ready, collect, cancel | Everyone | `src/orders` |
| Stock: counts, history, adjustments by a manager | Everyone | `src/inventory` |
| Transfers between branches | Manager | `src/transfers` |
| Purchasing: suppliers and orders (owner), receiving (manager) | Manager | `src/purchasing` |
| Products, staff, branches, activity | Owner | `src/admin` |

An owner works in one branch at a time, chosen at the top of the sidebar.

```bash
cd apps/pos
npm install
npm run dev     # http://127.0.0.1:4190
npm test        # database rules, on a throwaway database
```

Without settings it runs a demo shop on this computer: the same tables and rules as Supabase
(`supabase/migrations`), filled from the customer app's product list and saved in `apps/pos/.local-db`. It updates itself
when a migration is added. Stop the POS and delete that folder to start fresh. The demo accounts are in `local/db.mjs`.

## How stock stays right

- Only the database changes stock, in one place (`private.move_stock`), and it records every change.
- A reservation holds stock until two hours after its pickup time. The count itself drops when it is collected and paid.
- A transfer leaves the sending branch when sent and joins the other when received. Missing items show on the transfer.
- Screens check roles for show. The database checks them for real, on every call.

## Customer app with the demo shop

With the POS running, start the customer app in a browser (this address does not work from a phone):

```powershell
cd apps/ecommerce; $env:EXPO_PUBLIC_SHOP_URL='http://127.0.0.1:4190'; npx expo start --web
```

## Going live

1. In the Supabase SQL editor run the first shop file (tables and samples), then `supabase/migrations/20261222150000_modules.sql`.
2. Create the owner's sign-in in Supabase (Authentication, Users), then run this once with their email and name:

   ```sql
   insert into staff (user_id, name, branch_id, role)
   select id, 'Owner name', 'branch-makati', 'owner' from auth.users where email = 'owner@example.com'
   on conflict (user_id) do update set role = 'owner', active = true;
   ```

3. POS: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `apps/pos/.env.local`.
4. Customer app: set `EXPO_PUBLIC_SHOP_URL` and `EXPO_PUBLIC_SHOP_KEY` to the same two values for the build. Without them the
   app keeps its built-in products and saves reservations on the phone only.

Other staff choose New staff on the sign-in page, and the owner then gives them a role under Staff. Keep email confirmation
on in Supabase, so nobody can sign up with someone else's email.
