-- The rest of the 3-branch system: an owner role, orders from the customer app, refunds, transfers between branches,
-- purchasing, products and staff screens, and reports. Same rule as before: the tables are closed, and every read and
-- change goes through a function that checks who is asking.

-- ---------------------------------------------------------------- tables

alter table public.products
  add column description text not null default '',
  -- at or below this count, a branch's stock is reported as low
  add column low_stock_at numeric(12, 3) not null default 5 check (low_stock_at >= 0);

-- An owner works in one branch at a time (branch_id) and may switch it.
alter table public.staff drop constraint staff_role_check;
alter table public.staff add constraint staff_role_check check (role in ('cashier', 'manager', 'owner'));

-- Reservations made in the customer app. The app makes the id, and knowing it is what lets a customer see the order.
create table public.orders (
  id uuid primary key,
  number bigint generated always as identity unique,
  branch_id text not null references public.branches,
  customer_name text not null,
  customer_phone text not null default '',
  status text not null default 'placed' check (status in ('placed', 'ready', 'collected', 'cancelled')),
  total numeric(12, 2) not null,
  pickup_at timestamptz not null,
  -- the stock is held until then
  expires_at timestamptz not null,
  sale_id uuid references public.sales,
  created_at timestamptz not null default now()
);
create index on public.orders (branch_id, created_at);
create index orders_open on public.orders (branch_id) where status in ('placed', 'ready');

create table public.order_items (
  order_id uuid not null references public.orders,
  product_id text not null references public.products,
  name text not null,
  unit text not null,
  unit_price numeric(12, 2) not null,
  quantity numeric(12, 3) not null check (quantity > 0),
  line_total numeric(12, 2) not null,
  primary key (order_id, product_id)
);

create table public.refunds (
  id uuid primary key,
  sale_id uuid not null references public.sales,
  branch_id text not null references public.branches,
  staff_id uuid not null references public.staff,
  amount numeric(12, 2) not null check (amount >= 0),
  reason text not null,
  -- false when the goods came back damaged, so they do not return to stock
  restocked boolean not null,
  created_at timestamptz not null default now()
);
create index on public.refunds (sale_id);
create index on public.refunds (branch_id, created_at);

create table public.refund_items (
  refund_id uuid not null references public.refunds,
  product_id text not null references public.products,
  quantity numeric(12, 3) not null check (quantity > 0),
  amount numeric(12, 2) not null,
  primary key (refund_id, product_id)
);

-- Stock leaves from_branch when sent and joins to_branch when received.
create table public.transfers (
  id uuid primary key,
  number bigint generated always as identity unique,
  from_branch text not null references public.branches,
  to_branch text not null references public.branches,
  status text not null default 'requested' check (status in ('requested', 'sent', 'received', 'cancelled')),
  note text not null default '',
  requested_by uuid not null references public.staff,
  sent_by uuid references public.staff,
  received_by uuid references public.staff,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  received_at timestamptz,
  check (from_branch <> to_branch)
);

create table public.transfer_items (
  transfer_id uuid not null references public.transfers,
  product_id text not null references public.products,
  requested numeric(12, 3) not null check (requested > 0),
  sent numeric(12, 3) check (sent >= 0),
  received numeric(12, 3) check (received >= 0 and received <= sent),
  primary key (transfer_id, product_id)
);

create table public.suppliers (
  id uuid primary key,
  name text not null unique,
  contact text not null default '',
  phone text not null default '',
  active boolean not null default true
);

create table public.purchases (
  id uuid primary key,
  number bigint generated always as identity unique,
  branch_id text not null references public.branches,
  supplier_id uuid not null references public.suppliers,
  -- closed: received in full, or the rest is no longer expected
  status text not null default 'ordered' check (status in ('ordered', 'closed', 'cancelled')),
  note text not null default '',
  ordered_by uuid not null references public.staff,
  created_at timestamptz not null default now()
);

create table public.purchase_items (
  purchase_id uuid not null references public.purchases,
  product_id text not null references public.products,
  ordered numeric(12, 3) not null check (ordered > 0),
  received numeric(12, 3) not null default 0 check (received >= 0 and received <= ordered),
  unit_cost numeric(12, 2) not null check (unit_cost >= 0),
  primary key (purchase_id, product_id)
);

-- Who did what, for everything that is not a sale.
create table public.activity (
  id bigint generated always as identity primary key,
  staff_id uuid not null references public.staff,
  branch_id text not null references public.branches,
  what text not null,
  created_at timestamptz not null default now()
);

-- Requests already carried out, so the same button press sent twice counts once.
create table private.done_requests (id uuid primary key, created_at timestamptz not null default now());

alter table public.stock_movements drop constraint stock_movements_reason_check;
alter table public.stock_movements add constraint stock_movements_reason_check check (reason in
  ('sale', 'refund', 'delivery', 'damage', 'recount', 'transfer out', 'transfer in'));
-- The receipt, transfer or purchase it belongs to, as people write it: TR-000012
alter table public.stock_movements add column reference text not null default '';

do $$ declare t text; begin
  foreach t in array array['orders', 'order_items', 'refunds', 'refund_items', 'transfers', 'transfer_items',
    'suppliers', 'purchases', 'purchase_items', 'activity'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;
revoke all on private.done_requests from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers

-- The signed-in staff member if their role is at least p_role, or an error.
create function private.staff_at_least(p_role text) returns public.staff
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  ranks text[] := array['cashier', 'manager', 'owner'];
begin
  if array_position(ranks, me.role) < array_position(ranks, p_role) then
    raise exception 'Only %.', case p_role when 'owner' then 'the owner can do this' else 'a manager can do this' end
      using errcode = '42501';
  end if;
  return me;
end $$;

create function private.code(p_prefix text, p_number bigint) returns text
language sql immutable set search_path = '' as $$
  select p_prefix || '-' || lpad(p_number::text, greatest(6, length(p_number::text)), '0')
$$;

create function private.log(me public.staff, p_what text) returns void
language sql security definer set search_path = '' as $$
  insert into public.activity (staff_id, branch_id, what) values (me.user_id, me.branch_id, p_what)
$$;

-- False when this request was already carried out. A second copy sent at the same moment waits for the first.
create function private.first_time(p_request uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_request is null then raise exception 'Something went wrong. Please try again.'; end if;
  insert into private.done_requests (id) values (p_request) on conflict do nothing;
  return found;
end $$;

-- What open reservations hold at each branch.
create view private.held as
  select o.branch_id, i.product_id, sum(i.quantity) as quantity
  from public.orders o join public.order_items i on i.order_id = o.id
  where o.status in ('placed', 'ready') and o.expires_at > now()
  group by o.branch_id, i.product_id;
revoke all on private.held from public, anon, authenticated;

-- Reads [{"productId": "...", "quantity": 2}], checks every line, and returns them in product order.
create function private.read_items(p_items jsonb, p_zero_ok boolean default false)
  returns table (product_id text, quantity numeric, name text, unit text, price numeric, active boolean)
language plpgsql stable security definer set search_path = '' as $$
declare line record;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'Add at least one item.';
  end if;
  if (select count(*) <> count(distinct i."productId") from jsonb_to_recordset(p_items) as i("productId" text)) then
    raise exception 'An item is listed twice.';
  end if;
  for line in
    select i.quantity as asked, p.*
    from jsonb_to_recordset(p_items) as i("productId" text, quantity numeric)
    left join public.products p on p.id = i."productId"
    order by p.id
  loop
    if line.id is null then raise exception 'One of the items is no longer sold.'; end if;
    if line.asked is null or line.asked < 0 or (line.asked = 0 and not p_zero_ok) or line.asked > 99999
      or line.asked <> round(line.asked, case when line.allow_fraction then 3 else 0 end) then
      raise exception 'Enter a valid quantity for %.', line.name;
    end if;
    product_id := line.id; quantity := line.asked; name := line.name; unit := line.unit; price := line.price;
    active := line.active;
    return next;
  end loop;
end $$;

-- The only place stock changes. Call it in product order, so two changes never wait on each other.
-- p_keep_held: what reservations hold may not be taken.
create function private.move_stock(me public.staff, p_product text, p_change numeric, p_reason text,
  p_reference text default '', p_note text default '', p_sale uuid default null, p_keep_held boolean default true)
  returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  before numeric;
  held numeric := 0;
begin
  insert into public.stock (branch_id, product_id) values (me.branch_id, p_product) on conflict do nothing;
  select quantity into before from public.stock where branch_id = me.branch_id and product_id = p_product for update;
  if p_change < 0 then
    if p_keep_held then
      held := coalesce((select h.quantity from private.held h
        where h.branch_id = me.branch_id and h.product_id = p_product), 0);
    end if;
    if before + p_change < held then
      raise exception 'Not enough stock of %. Only % left%.', (select name from public.products where id = p_product),
        trim_scale(greatest(before - held, 0)),
        case when held > 0 then format(', with %s reserved', trim_scale(held)) else '' end;
    end if;
  end if;
  update public.stock set quantity = before + p_change where branch_id = me.branch_id and product_id = p_product;
  insert into public.stock_movements (branch_id, product_id, change, balance, reason, reference, note, sale_id, staff_id)
  values (me.branch_id, p_product, p_change, before + p_change, p_reason, p_reference, left(coalesce(p_note, ''), 200),
    p_sale, me.user_id);
  return before + p_change;
end $$;

create or replace function private.receipt(p_sale uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id,
    'receiptNo', private.code(b.code, s.receipt_no),
    'createdAt', s.created_at,
    'branch', jsonb_build_object('name', b.name, 'address', b.address, 'phone', b.phone),
    'cashier', st.name,
    'order', (select private.code('RES', o.number) from public.orders o where o.sale_id = s.id),
    'total', s.total,
    'cash', s.cash_received,
    'change', s.cash_received - s.total,
    'refunded', coalesce((select sum(r.amount) from public.refunds r where r.sale_id = s.id), 0),
    'items', (select jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name, 'unit', i.unit,
        'unitPrice', i.unit_price, 'quantity', i.quantity, 'total', i.line_total,
        'allowFraction', (select p.allow_fraction from public.products p where p.id = i.product_id),
        'returned', coalesce((select sum(ri.quantity) from public.refunds r
          join public.refund_items ri on ri.refund_id = r.id
          where r.sale_id = s.id and ri.product_id = i.product_id), 0)) order by i.name)
      from public.sale_items i where i.sale_id = s.id))
  from public.sales s
  join public.branches b on b.id = s.branch_id
  join public.staff st on st.user_id = s.staff_id
  where s.id = p_sale
$$;

-- ---------------------------------------------------------------- who is signed in

create or replace function public.pos_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return jsonb_build_object('id', me.user_id, 'name', me.name, 'role', me.role,
    'branch', (select jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name)
      from public.branches b where b.id = me.branch_id),
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'address', b.address,
      'phone', b.phone) order by b.code) from public.branches b));
end $$;

create function public.pos_switch_branch(p_branch text) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  if not exists (select 1 from public.branches where id = p_branch) then raise exception 'Choose a branch.'; end if;
  update public.staff set branch_id = p_branch where user_id = me.user_id;
end $$;

-- ---------------------------------------------------------------- selling

-- stock is what is on the shelf; available leaves out what reservations hold.
create or replace function public.pos_products() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name, 'brand', p.brand,
      'category', p.category, 'unit', p.unit, 'price', p.price, 'allowFraction', p.allow_fraction,
      'stock', coalesce(mine.quantity, 0), 'available', coalesce(mine.available, 0), 'lowStockAt', p.low_stock_at,
      'branches', coalesce(everywhere.counts, '{}'::jsonb)) order by p.category, p.name)
    from public.products p
    left join lateral (
      select jsonb_object_agg(s.branch_id, greatest(s.quantity - coalesce(h.quantity, 0), 0)) as counts
      from public.stock s left join private.held h on h.branch_id = s.branch_id and h.product_id = s.product_id
      where s.product_id = p.id) everywhere on true
    left join lateral (
      select s.quantity, greatest(s.quantity - coalesce(h.quantity, 0), 0) as available
      from public.stock s left join private.held h on h.branch_id = s.branch_id and h.product_id = s.product_id
      where s.product_id = p.id and s.branch_id = me.branch_id) mine on true
    where p.active), '[]'::jsonb);
end $$;

-- Records a cash sale and lowers the stock, all or nothing.
-- p_total is what the cashier saw; prices come from the database. With p_order_id it is the pickup of a reservation:
-- the items and prices are the reserved ones, and p_items is not used.
drop function public.pos_record_sale(uuid, jsonb, numeric, numeric);
create function public.pos_record_sale(p_sale_id uuid, p_items jsonb, p_cash numeric, p_total numeric,
  p_order_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  o public.orders;
  line record;
  receipt bigint;
  reference text;
  sum_total numeric;
begin
  if p_sale_id is null or p_cash is null or p_cash < 0 or p_total is null then
    raise exception 'Add at least one item to sell.';
  end if;

  -- One sale at a time per branch: receipt numbers have no gaps, and a sale sent twice at once finds the first one.
  perform 1 from public.branches where id = me.branch_id for update;
  if exists (select 1 from public.sales where id = p_sale_id) then
    if not exists (select 1 from public.sales where id = p_sale_id and staff_id = me.user_id) then
      raise exception 'This sale belongs to someone else.' using errcode = '42501';
    end if;
    return private.receipt(p_sale_id);
  end if;

  update public.branches set last_receipt = last_receipt + 1 where id = me.branch_id
  returning last_receipt, private.code(code, last_receipt) into receipt, reference;
  -- The total is set below, once the lines are in.
  insert into public.sales (id, receipt_no, branch_id, staff_id, total, cash_received)
  values (p_sale_id, receipt, me.branch_id, me.user_id, 0, p_cash);

  if p_order_id is null then
    insert into public.sale_items (sale_id, product_id, name, unit, unit_price, quantity, line_total)
    select p_sale_id, i.product_id, i.name, i.unit, i.price, i.quantity, round(i.price * i.quantity, 2)
    from private.read_items(p_items) i where i.active;
    if (select count(*) from public.sale_items where sale_id = p_sale_id) <> jsonb_array_length(p_items) then
      raise exception 'One of the items is no longer sold.';
    end if;
  else
    select * into o from public.orders where id = p_order_id and branch_id = me.branch_id for update;
    if not found or o.status not in ('placed', 'ready') then
      raise exception 'This order is no longer waiting for pickup.';
    end if;
    -- Its own hold ends here, so the items can be taken.
    update public.orders set status = 'collected', sale_id = p_sale_id where id = o.id;
    insert into public.sale_items (sale_id, product_id, name, unit, unit_price, quantity, line_total)
    select p_sale_id, i.product_id, i.name, i.unit, i.unit_price, i.quantity, i.line_total
    from public.order_items i where i.order_id = o.id;
  end if;

  select sum(line_total) into sum_total from public.sale_items where sale_id = p_sale_id;
  if sum_total <> p_total then
    raise exception 'A price has changed. Check the new total and try again.';
  end if;
  if p_cash < sum_total or p_cash <> round(p_cash, 2) then
    raise exception 'The cash received is less than the total.';
  end if;
  update public.sales set total = sum_total where id = p_sale_id;

  for line in select * from public.sale_items where sale_id = p_sale_id order by product_id loop
    perform private.move_stock(me, line.product_id, -line.quantity, 'sale', reference, '', p_sale_id);
  end loop;
  return private.receipt(p_sale_id);
end $$;

-- Sales of the branch, newest first, by day (Philippine time) or by receipt number.
create function public.pos_sales(p_day date default null, p_search text default '') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(row_to_json(x) order by x."createdAt" desc) from (
    select s.id, private.code(b.code, s.receipt_no) as "receiptNo", s.created_at as "createdAt", s.total,
      st.name as cashier, coalesce((select sum(r.amount) from public.refunds r where r.sale_id = s.id), 0) as refunded
    from public.sales s join public.branches b on b.id = s.branch_id join public.staff st on st.user_id = s.staff_id
    where s.branch_id = me.branch_id
      and (coalesce(p_search, '') <> '' or p_day is null or (s.created_at at time zone 'Asia/Manila')::date = p_day)
      and (coalesce(p_search, '') = '' or strpos(lower(private.code(b.code, s.receipt_no)), lower(trim(p_search))) > 0)
    order by s.created_at desc limit 200) x), '[]'::jsonb);
end $$;

create function public.pos_sale(p_sale_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  if not exists (select 1 from public.sales where id = p_sale_id and branch_id = me.branch_id) then
    raise exception 'This receipt is not from your branch.';
  end if;
  return private.receipt(p_sale_id);
end $$;

-- Gives money back for some or all of a sale. Cancelling a sale is refunding all of it.
create function public.pos_refund(p_refund_id uuid, p_sale_id uuid, p_items jsonb, p_reason text, p_restock boolean)
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('manager');
  line record;
  sold public.sale_items;
  returned numeric;
  paid_back numeric;
  amount numeric;
  total_back numeric := 0;
begin
  perform 1 from public.sales where id = p_sale_id and branch_id = me.branch_id for update;
  if not found then raise exception 'This receipt is not from your branch.'; end if;
  if p_refund_id is null or p_restock is null or coalesce(trim(p_reason), '') = '' then
    raise exception 'Enter a reason for the refund.';
  end if;
  if exists (select 1 from public.refunds where id = p_refund_id) then return private.receipt(p_sale_id); end if;

  insert into public.refunds (id, sale_id, branch_id, staff_id, amount, reason, restocked)
  values (p_refund_id, p_sale_id, me.branch_id, me.user_id, 0, left(trim(p_reason), 200), p_restock);
  for line in select * from private.read_items(p_items) loop
    select * into sold from public.sale_items where sale_id = p_sale_id and product_id = line.product_id;
    if not found then raise exception '% is not on this receipt.', line.name; end if;
    select coalesce(sum(ri.quantity), 0), coalesce(sum(ri.amount), 0) into returned, paid_back
    from public.refunds r join public.refund_items ri on ri.refund_id = r.id
    where r.sale_id = p_sale_id and ri.product_id = line.product_id;
    if returned + line.quantity > sold.quantity then
      raise exception 'Only % of % can still be returned.', trim_scale(sold.quantity - returned), sold.name;
    end if;
    -- Worked out from the whole line, so returning it bit by bit gives back exactly what was paid.
    amount := round(sold.line_total * (returned + line.quantity) / sold.quantity, 2) - paid_back;
    insert into public.refund_items values (p_refund_id, line.product_id, line.quantity, amount);
    total_back := total_back + amount;
    if p_restock then
      perform private.move_stock(me, line.product_id, line.quantity, 'refund',
        (private.receipt(p_sale_id) ->> 'receiptNo'), p_reason, p_sale_id);
    end if;
  end loop;
  update public.refunds set amount = total_back where id = p_refund_id;
  perform private.log(me, format('Refunded ₱%s on %s: %s', to_char(total_back, 'FM999,999,990.00'),
    private.receipt(p_sale_id) ->> 'receiptNo', trim(p_reason)));
  return private.receipt(p_sale_id);
end $$;

-- ---------------------------------------------------------------- stock

create or replace function public.pos_adjust_stock(p_request_id uuid, p_product_id text, p_reason text,
  p_quantity numeric, p_note text default '') returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('manager');
  item public.products;
  before numeric;
  change numeric;
begin
  select * into item from public.products where id = p_product_id;
  if not found then raise exception 'Choose a product to adjust.'; end if;
  if p_reason is null or p_reason not in ('delivery', 'damage', 'recount') then
    raise exception 'Choose a reason.';
  end if;
  if p_quantity is null or p_quantity < 0 or p_quantity > 999999 or (p_quantity = 0 and p_reason <> 'recount')
    or p_quantity <> round(p_quantity, case when item.allow_fraction then 3 else 0 end) then
    raise exception 'Enter a valid quantity.';
  end if;

  insert into public.stock (branch_id, product_id) values (me.branch_id, p_product_id) on conflict do nothing;
  select quantity into before from public.stock
  where branch_id = me.branch_id and product_id = p_product_id for update;
  if not private.first_time(p_request_id) then return before; end if;

  change := case p_reason when 'delivery' then p_quantity when 'damage' then -p_quantity else p_quantity - before end;
  if before + change < 0 then raise exception 'Only % in stock.', trim_scale(before); end if;
  -- What is broken or missing is gone, even when a reservation was counting on it.
  return private.move_stock(me, p_product_id, change, p_reason, '', p_note, null, false);
end $$;

-- The last changes to one product's count at the branch.
create function public.pos_movements(p_product_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(row_to_json(x) order by x.id desc) from (
    select m.id, m.change, m.balance, m.reason, m.reference, m.note, m.created_at as "createdAt", st.name as staff
    from public.stock_movements m join public.staff st on st.user_id = m.staff_id
    where m.branch_id = me.branch_id and m.product_id = p_product_id order by m.id desc limit 50) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- orders from the customer app

create function private.order_json(p_order uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'number', private.code('RES', o.number), 'branchId', o.branch_id,
    'status', case when o.status in ('placed', 'ready') and o.expires_at <= now() then 'expired' else o.status end,
    'customerName', o.customer_name, 'customerPhone', o.customer_phone, 'total', o.total, 'pickupAt', o.pickup_at,
    'expiresAt', o.expires_at, 'createdAt', o.created_at,
    'items', (select jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name, 'unit', i.unit,
      'unitPrice', i.unit_price, 'quantity', i.quantity, 'total', i.line_total) order by i.name)
      from public.order_items i where i.order_id = o.id))
  from public.orders o where o.id = p_order
$$;

-- Open orders by pickup time, then the last finished ones.
create function public.pos_orders() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return jsonb_build_object(
    'open', coalesce((select jsonb_agg(private.order_json(o.id) order by o.pickup_at) from public.orders o
      where o.branch_id = me.branch_id and o.status in ('placed', 'ready')
        and o.expires_at > now() - interval '7 days'), '[]'::jsonb),
    'done', coalesce((select jsonb_agg(private.order_json(x.id) order by x.created_at desc) from (
      select o.id, o.created_at from public.orders o
      where o.branch_id = me.branch_id and o.status in ('collected', 'cancelled')
      order by o.created_at desc limit 50) x), '[]'::jsonb));
end $$;

create function public.pos_update_order(p_order_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  o public.orders;
begin
  select * into o from public.orders where id = p_order_id and branch_id = me.branch_id for update;
  if not found or p_status is null or p_status not in ('ready', 'cancelled') then
    raise exception 'This order is not at your branch.';
  end if;
  if o.status <> p_status then
    if o.status not in ('placed', 'ready') then
      raise exception 'This order is no longer waiting for pickup.';
    end if;
    update public.orders set status = p_status where id = o.id;
    perform private.log(me, format('Order %s: %s', private.code('RES', o.number), p_status));
  end if;
  return private.order_json(o.id);
end $$;

-- What the customer app shows. No sign-in: only what anyone may see in the shop.
create function public.shop_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'address', b.address,
      'phone', b.phone) order by b.code) from public.branches b),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name,
        'brand', p.brand, 'category', p.category, 'description', p.description, 'unit', p.unit, 'price', p.price,
        'stock', coalesce((select jsonb_object_agg(s.branch_id, floor(greatest(s.quantity - coalesce(h.quantity, 0), 0)))
          from public.stock s left join private.held h on h.branch_id = s.branch_id and h.product_id = s.product_id
          where s.product_id = p.id), '{}'::jsonb)) order by p.category, p.name)
      from public.products p where p.active), '[]'::jsonb))
$$;

create function public.shop_place_order(p_order_id uuid, p_branch text, p_name text, p_phone text, p_pickup_at timestamptz,
  p_items jsonb, p_total numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  line record;
  free numeric;
  sum_total numeric := 0;
begin
  if p_order_id is null or not exists (select 1 from public.branches where id = p_branch) then
    raise exception 'Choose a pickup branch.';
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter a pickup name.'; end if;
  if p_pickup_at is null or p_pickup_at <= now() or p_pickup_at > now() + interval '7 days 1 hour' then
    raise exception 'Choose a pickup time within the next seven days.';
  end if;
  -- One order at a time per branch, so the same order sent twice at once is made once.
  perform pg_advisory_xact_lock(hashtext('order:' || p_branch));
  if exists (select 1 from public.orders where id = p_order_id) then return private.order_json(p_order_id); end if;
  -- Customers have no account, so this is what stops someone filling a branch with false orders.
  if (select count(*) from public.orders where branch_id = p_branch and created_at > now() - interval '10 minutes') >= 20
    or (select count(*) from public.orders where branch_id = p_branch and status in ('placed', 'ready')
      and expires_at > now()) >= 200 then
    raise exception 'This branch has too many reservations right now. Please try again later.';
  end if;

  insert into public.orders (id, branch_id, customer_name, customer_phone, total, pickup_at, expires_at)
  values (p_order_id, p_branch, left(trim(p_name), 100), left(trim(coalesce(p_phone, '')), 30), 0, p_pickup_at,
    p_pickup_at + interval '2 hours');
  for line in select * from private.read_items(p_items) loop
    if not line.active then raise exception '% is no longer sold.', line.name; end if;
    -- Locked before it is counted, so a sale at the counter can't take the same item.
    select quantity into free from public.stock where branch_id = p_branch and product_id = line.product_id for update;
    free := coalesce(free, 0) - coalesce((select h.quantity from private.held h
      where h.branch_id = p_branch and h.product_id = line.product_id), 0);
    if line.quantity > free then
      raise exception 'Only % of % left at this branch.', trim_scale(greatest(free, 0)), line.name;
    end if;
    insert into public.order_items (order_id, product_id, name, unit, unit_price, quantity, line_total)
    values (p_order_id, line.product_id, line.name, line.unit, line.price, line.quantity,
      round(line.price * line.quantity, 2));
    sum_total := sum_total + round(line.price * line.quantity, 2);
  end loop;
  if sum_total is distinct from p_total then
    raise exception 'A price has changed. Check the new total and try again.';
  end if;
  update public.orders set total = sum_total where id = p_order_id;
  return private.order_json(p_order_id);
end $$;

-- The orders this phone made, by the ids only it knows.
create function public.shop_orders(p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(private.order_json(o.id)) from public.orders o
    where o.id = any (p_ids[1:100])), '[]'::jsonb)
$$;

create function public.shop_cancel_order(p_order_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.orders set status = 'cancelled' where id = p_order_id and status in ('placed', 'ready');
  return private.order_json(p_order_id);
end $$;

-- ---------------------------------------------------------------- transfers between branches

create function private.transfer_json(p_transfer uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'number', private.code('TR', t.number), 'from', t.from_branch, 'to', t.to_branch,
    'status', t.status, 'note', t.note, 'createdAt', t.created_at, 'sentAt', t.sent_at, 'receivedAt', t.received_at,
    'requestedBy', (select name from public.staff where user_id = t.requested_by),
    'sentBy', (select name from public.staff where user_id = t.sent_by),
    'receivedBy', (select name from public.staff where user_id = t.received_by),
    'items', (select jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', p.name, 'unit', p.unit,
      'allowFraction', p.allow_fraction, 'requested', i.requested, 'sent', i.sent, 'received', i.received)
      order by p.name) from public.transfer_items i join public.products p on p.id = i.product_id
      where i.transfer_id = t.id))
  from public.transfers t where t.id = p_transfer
$$;

create function public.pos_transfers() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('manager');
begin
  return coalesce((select jsonb_agg(private.transfer_json(x.id) order by x.number desc) from (
    select t.id, t.number from public.transfers t where me.branch_id in (t.from_branch, t.to_branch)
    order by t.status in ('requested', 'sent') desc, t.number desc limit 100) x), '[]'::jsonb);
end $$;

-- Asks p_from_branch to send stock to your branch.
create function public.pos_request_transfer(p_transfer_id uuid, p_from_branch text, p_items jsonb, p_note text default '')
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('manager');
begin
  if p_from_branch is null or p_from_branch = me.branch_id
    or not exists (select 1 from public.branches where id = p_from_branch) then
    raise exception 'Choose the branch to ask.';
  end if;
  if not private.first_time(p_transfer_id) then return private.transfer_json(p_transfer_id); end if;
  insert into public.transfers (id, from_branch, to_branch, note, requested_by)
  values (p_transfer_id, p_from_branch, me.branch_id, left(coalesce(p_note, ''), 200), me.user_id);
  insert into public.transfer_items (transfer_id, product_id, requested)
  select p_transfer_id, i.product_id, i.quantity from private.read_items(p_items) i;
  perform private.log(me, format('Requested %s', private.transfer_json(p_transfer_id) ->> 'number'));
  return private.transfer_json(p_transfer_id);
end $$;

-- Sends, receives or cancels. p_items: how many of each item were sent, or arrived.
create function public.pos_update_transfer(p_transfer_id uuid, p_status text, p_items jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('manager');
  t public.transfers;
  code text;
  line record;
  item public.transfer_items;
begin
  select * into t from public.transfers where id = p_transfer_id and me.branch_id in (from_branch, to_branch) for update;
  if not found or p_status is null or p_status not in ('sent', 'received', 'cancelled') then
    raise exception 'This transfer is not for your branch.';
  end if;
  code := private.code('TR', t.number);
  if t.status = p_status then return private.transfer_json(t.id); end if;

  if p_status = 'cancelled' then
    if t.status <> 'requested' then raise exception 'The items were already sent.'; end if;
    update public.transfers set status = 'cancelled' where id = t.id;
    perform private.log(me, format('Cancelled %s', code));
    return private.transfer_json(t.id);
  end if;

  if (p_status = 'sent' and (t.status <> 'requested' or me.branch_id <> t.from_branch))
    or (p_status = 'received' and (t.status <> 'sent' or me.branch_id <> t.to_branch)) then
    raise exception 'This transfer has moved on. Refresh and look again.';
  end if;
  if (select count(*) from private.read_items(p_items, true)) <>
    (select count(*) from public.transfer_items where transfer_id = t.id) then
    raise exception 'Enter a quantity for every item.';
  end if;
  if p_status = 'sent' and (select sum(quantity) from private.read_items(p_items, true)) = 0 then
    raise exception 'Nothing to send. Cancel the request instead.';
  end if;

  for line in select * from private.read_items(p_items, true) loop
    select * into item from public.transfer_items where transfer_id = t.id and product_id = line.product_id;
    if not found then raise exception '% is not in this transfer.', line.name; end if;
    if p_status = 'sent' then
      if line.quantity > item.requested then
        raise exception 'Only % of % were requested.', trim_scale(item.requested), line.name;
      end if;
      update public.transfer_items set sent = line.quantity where transfer_id = t.id and product_id = line.product_id;
      if line.quantity > 0 then
        perform private.move_stock(me, line.product_id, -line.quantity, 'transfer out', code);
      end if;
    else
      if line.quantity > item.sent then
        raise exception 'Only % of % were sent.', trim_scale(item.sent), line.name;
      end if;
      update public.transfer_items set received = line.quantity
      where transfer_id = t.id and product_id = line.product_id;
      if line.quantity > 0 then
        perform private.move_stock(me, line.product_id, line.quantity, 'transfer in', code);
      end if;
    end if;
  end loop;
  if p_status = 'sent' then
    update public.transfers set status = 'sent', sent_by = me.user_id, sent_at = now() where id = t.id;
    perform private.log(me, format('Sent %s', code));
  else
    update public.transfers set status = 'received', received_by = me.user_id, received_at = now() where id = t.id;
    perform private.log(me, format('Received %s%s', code, case when exists (select 1 from public.transfer_items
      where transfer_id = t.id and received < sent) then ', with items missing' else '' end));
  end if;
  return private.transfer_json(t.id);
end $$;

-- ---------------------------------------------------------------- purchasing

create function private.purchase_json(p_purchase uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'number', private.code('PO', o.number), 'branchId', o.branch_id,
    'supplier', s.name, 'status', o.status, 'note', o.note, 'createdAt', o.created_at,
    'orderedBy', (select name from public.staff where user_id = o.ordered_by),
    'items', (select jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', p.name, 'unit', p.unit,
      'allowFraction', p.allow_fraction, 'ordered', i.ordered, 'received', i.received, 'unitCost', i.unit_cost)
      order by p.name) from public.purchase_items i join public.products p on p.id = i.product_id
      where i.purchase_id = o.id))
  from public.purchases o join public.suppliers s on s.id = o.supplier_id where o.id = p_purchase
$$;

create function public.pos_purchases() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('manager');
begin
  return jsonb_build_object(
    'suppliers', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'contact', s.contact,
      'phone', s.phone, 'active', s.active) order by s.name) from public.suppliers s), '[]'::jsonb),
    'purchases', coalesce((select jsonb_agg(private.purchase_json(x.id) order by x.number desc) from (
      select o.id, o.number from public.purchases o where o.branch_id = me.branch_id
      order by o.status = 'ordered' desc, o.number desc limit 100) x), '[]'::jsonb));
end $$;

create function public.pos_save_supplier(p_id uuid, p_name text, p_contact text, p_phone text, p_active boolean)
  returns void
language plpgsql security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  if p_id is null or coalesce(trim(p_name), '') = '' then raise exception 'Enter the supplier''s name.'; end if;
  if exists (select 1 from public.suppliers where lower(name) = lower(trim(p_name)) and id <> p_id) then
    raise exception 'There is already a supplier with this name.';
  end if;
  insert into public.suppliers (id, name, contact, phone, active)
  values (p_id, left(trim(p_name), 100), left(trim(coalesce(p_contact, '')), 100), left(trim(coalesce(p_phone, '')), 30),
    coalesce(p_active, true))
  on conflict (id) do update set name = excluded.name, contact = excluded.contact, phone = excluded.phone,
    active = excluded.active;
  perform private.log(me, format('Saved supplier %s', trim(p_name)));
end $$;

-- p_items: [{"productId": "...", "quantity": 10, "unitCost": 450}], delivered to the branch the owner is working in.
create function public.pos_create_purchase(p_purchase_id uuid, p_supplier_id uuid, p_items jsonb, p_note text default '')
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  if not exists (select 1 from public.suppliers where id = p_supplier_id and active) then
    raise exception 'Choose a supplier.';
  end if;
  if not private.first_time(p_purchase_id) then return private.purchase_json(p_purchase_id); end if;
  insert into public.purchases (id, branch_id, supplier_id, note, ordered_by)
  values (p_purchase_id, me.branch_id, p_supplier_id, left(coalesce(p_note, ''), 200), me.user_id);
  if exists (select 1 from jsonb_to_recordset(p_items) as c("unitCost" numeric)
    where c."unitCost" is null or c."unitCost" < 0 or c."unitCost" > 9999999
      or c."unitCost" <> round(c."unitCost", 2)) then
    raise exception 'Enter the cost of every item.';
  end if;
  insert into public.purchase_items (purchase_id, product_id, ordered, unit_cost)
  select p_purchase_id, i.product_id, i.quantity, c."unitCost"
  from private.read_items(p_items) i
  join jsonb_to_recordset(p_items) as c("productId" text, "unitCost" numeric) on c."productId" = i.product_id;
  perform private.log(me, format('Ordered %s', private.purchase_json(p_purchase_id) ->> 'number'));
  return private.purchase_json(p_purchase_id);
end $$;

-- p_items: how many of each item arrived now. A delivery may come in parts.
create function public.pos_receive_purchase(p_request_id uuid, p_purchase_id uuid, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('manager');
  o public.purchases;
  code text;
  line record;
  item public.purchase_items;
begin
  select * into o from public.purchases where id = p_purchase_id and branch_id = me.branch_id for update;
  if not found then raise exception 'This purchase is not for your branch.'; end if;
  if not private.first_time(p_request_id) then return private.purchase_json(o.id); end if;
  if o.status <> 'ordered' then raise exception 'This purchase is already closed.'; end if;
  if (select sum(quantity) from private.read_items(p_items, true)) = 0 then
    raise exception 'Enter how many arrived.';
  end if;
  code := private.code('PO', o.number);
  for line in select * from private.read_items(p_items, true) where quantity > 0 loop
    select * into item from public.purchase_items where purchase_id = o.id and product_id = line.product_id;
    if not found then raise exception '% is not in this purchase.', line.name; end if;
    if item.received + line.quantity > item.ordered then
      raise exception 'Only % of % still to come.', trim_scale(item.ordered - item.received), line.name;
    end if;
    update public.purchase_items set received = received + line.quantity
    where purchase_id = o.id and product_id = line.product_id;
    perform private.move_stock(me, line.product_id, line.quantity, 'delivery', code);
  end loop;
  if not exists (select 1 from public.purchase_items where purchase_id = o.id and received < ordered) then
    update public.purchases set status = 'closed' where id = o.id;
  end if;
  perform private.log(me, format('Received delivery for %s', code));
  return private.purchase_json(o.id);
end $$;

-- Stops waiting for the rest: cancelled when nothing came, closed when some did.
create function public.pos_close_purchase(p_purchase_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('owner');
  o public.purchases;
begin
  select * into o from public.purchases where id = p_purchase_id and branch_id = me.branch_id for update;
  if not found then raise exception 'This purchase is not for your branch.'; end if;
  if o.status = 'ordered' then
    update public.purchases set status = case when exists (select 1 from public.purchase_items
      where purchase_id = o.id and received > 0) then 'closed' else 'cancelled' end where id = o.id;
    perform private.log(me, format('Closed %s', private.code('PO', o.number)));
  end if;
  return private.purchase_json(o.id);
end $$;

-- ---------------------------------------------------------------- products, branches and staff (owner)

create function public.pos_catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name, 'brand', p.brand,
    'category', p.category, 'description', p.description, 'unit', p.unit, 'price', p.price,
    'allowFraction', p.allow_fraction, 'lowStockAt', p.low_stock_at, 'active', p.active) order by p.category, p.name)
    from public.products p), '[]'::jsonb);
end $$;

-- p_product as pos_catalog returns it. The id is made by the screen for a new product, and never changes after.
create function public.pos_save_product(p_product jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('owner');
  n record;
  old public.products;
begin
  select trim(x.id) as id, trim(x.sku) as sku, trim(x.name) as name, trim(coalesce(x.brand, '')) as brand,
    trim(coalesce(x.category, '')) as category, trim(coalesce(x.description, '')) as description, trim(x.unit) as unit,
    x.price, coalesce(x."allowFraction", false) as fraction, coalesce(x."lowStockAt", 5) as low,
    coalesce(x.active, true) as active
  into n from jsonb_to_record(p_product) as x(id text, sku text, name text, brand text, category text, description text,
    unit text, price numeric, "allowFraction" boolean, "lowStockAt" numeric, active boolean);
  if coalesce(n.id, '') = '' or coalesce(n.sku, '') = '' or coalesce(n.name, '') = '' or coalesce(n.unit, '') = '' then
    raise exception 'Enter a name, SKU and unit.';
  end if;
  if length(n.id) > 80 or length(n.sku) > 40 or length(n.name) > 150 or length(n.brand) > 80 or length(n.category) > 80
    or length(n.unit) > 20 or length(n.description) > 2000 then
    raise exception 'One of the entries is too long.';
  end if;
  if n.price is null or n.price < 0 or n.price > 9999999 or n.price <> round(n.price, 2) then
    raise exception 'Enter a valid price.';
  end if;
  if n.low < 0 or n.low > 999999 then raise exception 'Enter a valid low stock count.'; end if;
  if exists (select 1 from public.products where lower(sku) = lower(n.sku) and id <> n.id) then
    raise exception 'Another product already uses this SKU.';
  end if;
  select * into old from public.products where id = n.id for update;
  insert into public.products (id, sku, name, brand, category, description, unit, price, allow_fraction, low_stock_at, active)
  values (n.id, n.sku, n.name, n.brand, n.category, n.description, n.unit, n.price, n.fraction, n.low, n.active)
  on conflict (id) do update set sku = excluded.sku, name = excluded.name, brand = excluded.brand,
    category = excluded.category, description = excluded.description, unit = excluded.unit, price = excluded.price,
    allow_fraction = excluded.allow_fraction, low_stock_at = excluded.low_stock_at, active = excluded.active;
  perform private.log(me, case
    when old.id is null then format('Added %s at ₱%s', n.name, n.price)
    when old.price <> n.price then format('Changed the price of %s from ₱%s to ₱%s', n.name, old.price, n.price)
    when old.active and not n.active then format('Stopped selling %s', n.name)
    else format('Edited %s', n.name) end);
end $$;

create function public.pos_save_branch(p_id text, p_name text, p_address text, p_phone text) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter the branch''s name.'; end if;
  update public.branches set name = left(trim(p_name), 100), address = left(trim(coalesce(p_address, '')), 200),
    phone = left(trim(coalesce(p_phone, '')), 30) where id = p_id;
  if not found then raise exception 'Choose a branch.'; end if;
  perform private.log(me, format('Edited branch %s', trim(p_name)));
end $$;

create function public.pos_staff() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  return jsonb_build_object(
    'staff', (select jsonb_agg(jsonb_build_object('id', s.user_id, 'name', s.name, 'email', u.email, 'role', s.role,
      'branchId', s.branch_id, 'active', s.active) order by s.active desc, s.name)
      from public.staff s join auth.users u on u.id = s.user_id),
    'activity', coalesce((select jsonb_agg(row_to_json(x) order by x.id desc) from (
      select a.id, a.what, a.created_at as "createdAt", s.name as staff, b.name as branch
      from public.activity a join public.staff s on s.user_id = a.staff_id join public.branches b on b.id = a.branch_id
      order by a.id desc limit 100) x), '[]'::jsonb));
end $$;

-- Gives a person who already made a sign-in their role and branch, or changes them.
create function public.pos_save_staff(p_email text, p_name text, p_role text, p_branch text, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('owner');
  person uuid;
begin
  select u.id into person from auth.users u
  where lower(u.email) = lower(trim(p_email)) and u.email_confirmed_at is not null;
  if not found then
    raise exception 'No confirmed sign-in uses this email. Ask them to create one on the sign-in page first.';
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter a name.'; end if;
  if p_role is null or p_role not in ('cashier', 'manager', 'owner') then raise exception 'Choose a role.'; end if;
  if not exists (select 1 from public.branches where id = p_branch) then raise exception 'Choose a branch.'; end if;
  -- So the shop always has an owner who can get in.
  if person = me.user_id and (p_role <> 'owner' or p_active is not true) then
    raise exception 'You can''t remove your own owner access.';
  end if;
  insert into public.staff (user_id, name, branch_id, role, active)
  values (person, left(trim(p_name), 100), p_branch, p_role, coalesce(p_active, true))
  on conflict (user_id) do update set name = excluded.name, branch_id = excluded.branch_id, role = excluded.role,
    active = excluded.active;
  perform private.log(me, format('Saved staff %s: %s%s', trim(p_name), p_role,
    case when p_active then '' else ', no access' end));
end $$;

-- ---------------------------------------------------------------- dashboard

-- Sales between two days (Philippine time). A manager sees their own branch; an owner one branch, or all with null.
create function public.pos_report(p_from date, p_to date, p_branch text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('manager');
  first_moment timestamptz;
  last_moment timestamptz;
  result jsonb;
begin
  if me.role <> 'owner' then p_branch := me.branch_id; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Choose a period of up to a year.';
  end if;
  first_moment := p_from::timestamp at time zone 'Asia/Manila';
  last_moment := (p_to + 1)::timestamp at time zone 'Asia/Manila';

  with b as (
    select * from public.branches where p_branch is null or id = p_branch
  ), s as (
    select x.*, (x.created_at at time zone 'Asia/Manila')::date as day from public.sales x join b on b.id = x.branch_id
    where x.created_at >= first_moment and x.created_at < last_moment
  ), r as (
    select x.*, (x.created_at at time zone 'Asia/Manila')::date as day from public.refunds x join b on b.id = x.branch_id
    where x.created_at >= first_moment and x.created_at < last_moment
  )
  select jsonb_build_object(
    'sales', (select count(*) from s),
    'gross', (select coalesce(sum(total), 0) from s),
    'refunds', (select coalesce(sum(amount), 0) from r),
    'days', (select jsonb_agg(jsonb_build_object('day', d::date,
        'net', coalesce((select sum(total) from s where s.day = d::date), 0)
          - coalesce((select sum(amount) from r where r.day = d::date), 0)) order by d)
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d),
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name,
        'sales', (select count(*) from s where s.branch_id = b.id),
        'net', coalesce((select sum(total) from s where s.branch_id = b.id), 0)
          - coalesce((select sum(amount) from r where r.branch_id = b.id), 0),
        'openOrders', (select count(*) from public.orders o where o.branch_id = b.id and o.status in ('placed', 'ready')
          and o.expires_at > now()),
        'incoming', (select count(*) from public.transfers t where t.to_branch = b.id and t.status = 'sent'))
      order by b.code) from b),
    'top', coalesce((select jsonb_agg(row_to_json(x)) from (
      select i.product_id as id, max(i.name) as name, max(i.unit) as unit, sum(i.quantity) as quantity,
        sum(i.line_total) as total
      from public.sale_items i join s on s.id = i.sale_id group by i.product_id
      order by sum(i.line_total) desc, i.product_id limit 10) x), '[]'::jsonb),
    'low', coalesce((select jsonb_agg(row_to_json(x)) from (
      select p.id, p.name, p.unit, b.name as branch, b.id as "branchId",
        greatest(coalesce(st.quantity, 0) - coalesce(h.quantity, 0), 0) as available
      from public.products p cross join b
      left join public.stock st on st.product_id = p.id and st.branch_id = b.id
      left join private.held h on h.product_id = p.id and h.branch_id = b.id
      where p.active and coalesce(st.quantity, 0) - coalesce(h.quantity, 0) <= p.low_stock_at
      order by available, p.name, b.code limit 100) x), '[]'::jsonb)
  ) into result;
  return result;
end $$;

-- ---------------------------------------------------------------- who may call what

revoke all on all functions in schema private from public, anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as signature, p.proname from pg_proc p
    where p.pronamespace = 'public'::regnamespace and (p.proname like 'pos\_%' or p.proname like 'shop\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.signature);
    execute format('grant execute on function %s to %s', f.signature,
      case when f.proname like 'shop\_%' then 'anon, authenticated' else 'authenticated' end);
  end loop;
end $$;
