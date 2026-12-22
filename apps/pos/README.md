# Multirays POS

Staff web app: sign in, sell for cash, print a receipt, see and adjust stock.

```bash
cd apps/pos
npm install
npm run dev     # http://127.0.0.1:4190
npm test        # database rules, on a throwaway database
```

Without settings it runs a demo shop on this computer: the same tables and rules as Supabase
(`supabase/migrations`), filled from the customer app's product list and saved in `apps/pos/.local-db`.
Stop the POS and delete that folder to start fresh (also after a migration changes). The demo accounts are in `local/db.mjs`.

For the live database, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `apps/pos/.env.local`.
Each staff member needs a Supabase sign-in and a row in `staff`.
