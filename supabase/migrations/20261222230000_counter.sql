-- Ready for a real counter: GCash and card payments, counting the cash drawer, and barcodes.
-- Functions repeated here are the earlier ones with only what these need added.

-- ---------------------------------------------------------------- tables

-- One drawer per branch. A count takes in every cash sale and refund since the count before it.
create table public.cash_counts (
  id uuid primary key,
  number bigint generated always as identity unique,
  branch_id text not null references public.branches,
  staff_id uuid not null references public.staff,
  -- what the last count left in the drawer
  opening numeric(12, 2) not null,
  cash_sales numeric(12, 2) not null,
  cash_refunds numeric(12, 2) not null,
  counted numeric(12, 2) not null check (counted >= 0),
  -- left in the drawer to give change; the rest was taken out
  left_in numeric(12, 2) not null check (left_in >= 0 and left_in <= counted),
  note text not null default '',
  created_at timestamptz not null default now()
);
create index on public.cash_counts (branch_id, number);
alter table public.cash_counts enable row level security;
revoke all on public.cash_counts from public, anon, authenticated;

alter table public.sales drop constraint sales_payment_method_check, drop constraint sales_check,
  add constraint sales_payment_method_check check (payment_method in ('cash', 'gcash', 'card')),
  add constraint sales_cash_check check (case payment_method when 'cash' then cash_received >= total
    else cash_received = 0 end),
  add column payment_reference text not null default '',
  -- the count that took this sale in. Kept on the sale, so one saved during a count is never missed.
  add column cash_count_id uuid references public.cash_counts;
-- A GCash payment can pay for one sale only, whoever shows its screenshot again.
create unique index sales_gcash_reference on public.sales (payment_reference) where payment_method = 'gcash';
create index sales_not_counted on public.sales (branch_id) where cash_count_id is null and payment_method = 'cash';

alter table public.refunds
  add column payment_method text not null default 'cash' check (payment_method in ('cash', 'gcash', 'card')),
  add column cash_count_id uuid references public.cash_counts;

alter table public.products add column barcode text not null default '';
create unique index products_barcode on public.products (barcode) where barcode <> '';

-- ---------------------------------------------------------------- selling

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
    'payment', s.payment_method,
    'reference', s.payment_reference,
    'cash', s.cash_received,
    'change', case when s.payment_method = 'cash' then s.cash_received - s.total else 0 end,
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

-- Records a sale and lowers the stock, all or nothing.
-- p_total is what the cashier saw; prices come from the database. With p_order_id it is the pickup of a reservation:
-- the items and prices are the reserved ones, and p_items is not used. p_cash counts for cash only; GCash and card need
-- the payment's reference number instead.
drop function public.pos_record_sale(uuid, jsonb, numeric, numeric, uuid);
create or replace function public.pos_record_sale(p_sale_id uuid, p_items jsonb, p_cash numeric, p_total numeric,
  p_order_id uuid default null, p_payment text default 'cash', p_reference text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  o public.orders;
  line record;
  receipt bigint;
  reference text;
  sum_total numeric;
  paid_with text := upper(regexp_replace(coalesce(p_reference, ''), '\s', '', 'g'));
begin
  if p_sale_id is null or p_total is null then raise exception 'Add at least one item to sell.'; end if;
  if p_payment is null or p_payment not in ('cash', 'gcash', 'card') then
    raise exception 'Choose how the customer pays.';
  end if;
  if p_payment = 'cash' then
    paid_with := '';
    if p_cash is null or p_cash < 0 then raise exception 'Enter the cash received.'; end if;
  else
    p_cash := 0;
    if length(paid_with) not between 4 and 40 then raise exception 'Enter the payment''s reference number.'; end if;
  end if;

  -- "no key" lets a stock change finish meanwhile, instead of each waiting on the other.
  -- One sale at a time per branch: receipt numbers have no gaps, and a sale sent twice at once finds the first one.
  perform 1 from public.branches where id = me.branch_id for no key update;
  if exists (select 1 from public.sales where id = p_sale_id) then
    if not exists (select 1 from public.sales where id = p_sale_id and staff_id = me.user_id) then
      raise exception 'This sale belongs to someone else.' using errcode = '42501';
    end if;
    return private.receipt(p_sale_id);
  end if;

  if p_payment = 'gcash' and exists (select 1 from public.sales
    where payment_method = 'gcash' and payment_reference = paid_with) then
    raise exception 'This GCash reference was already used for another sale.';
  end if;
  update public.branches set last_receipt = last_receipt + 1 where id = me.branch_id
  returning last_receipt, private.code(code, last_receipt) into receipt, reference;
  -- The total is set below, once the lines are in.
  insert into public.sales (id, receipt_no, branch_id, staff_id, total, cash_received, payment_method,
    payment_reference)
  values (p_sale_id, receipt, me.branch_id, me.user_id, 0, p_cash, p_payment, paid_with);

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
  if p_payment = 'cash' and (p_cash < sum_total or p_cash <> round(p_cash, 2)) then
    raise exception 'The cash received is less than the total.';
  end if;
  update public.sales set total = sum_total where id = p_sale_id;

  for line in select * from public.sale_items where sale_id = p_sale_id order by product_id loop
    perform private.move_stock(me, line.product_id, -line.quantity, 'sale', reference, '', p_sale_id);
  end loop;
  return private.receipt(p_sale_id);
end $$;

create or replace function public.pos_sales(p_day date default null, p_search text default '') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(row_to_json(x) order by x."createdAt" desc) from (
    select s.id, private.code(b.code, s.receipt_no) as "receiptNo", s.created_at as "createdAt", s.total,
      s.payment_method as payment, st.name as cashier, coalesce((select sum(r.amount) from public.refunds r where r.sale_id = s.id), 0) as refunded
    from public.sales s join public.branches b on b.id = s.branch_id join public.staff st on st.user_id = s.staff_id
    where s.branch_id = me.branch_id
      and (coalesce(p_search, '') <> '' or p_day is null or (s.created_at at time zone 'Asia/Manila')::date = p_day)
      and (coalesce(p_search, '') = '' or strpos(lower(private.code(b.code, s.receipt_no)), lower(trim(p_search))) > 0)
    order by s.created_at desc limit 200) x), '[]'::jsonb);
end $$;

-- p_method: how the money goes back. Cash, or the way the sale was paid.
drop function public.pos_refund(uuid, uuid, jsonb, text, boolean);
create or replace function public.pos_refund(p_refund_id uuid, p_sale_id uuid, p_items jsonb, p_reason text, p_restock boolean,
  p_method text default 'cash') returns jsonb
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
  if p_method is null or p_method <> 'cash'
    and p_method <> (select payment_method from public.sales where id = p_sale_id) then
    raise exception 'Choose how the money goes back.';
  end if;
  if exists (select 1 from public.refunds where id = p_refund_id) then return private.receipt(p_sale_id); end if;

  insert into public.refunds (id, sale_id, branch_id, staff_id, amount, reason, restocked, payment_method)
  values (p_refund_id, p_sale_id, me.branch_id, me.user_id, 0, left(trim(p_reason), 200), p_restock,
    p_method);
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

-- ---------------------------------------------------------------- the cash drawer

-- What the branch's drawer should hold now, and its last counts.
create function public.pos_cash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  opening numeric := coalesce((select c.left_in from public.cash_counts c where c.branch_id = me.branch_id
    order by c.number desc limit 1), 0);
  sold numeric := (select coalesce(sum(total), 0) from public.sales
    where branch_id = me.branch_id and payment_method = 'cash' and cash_count_id is null);
  given_back numeric := (select coalesce(sum(amount), 0) from public.refunds
    where branch_id = me.branch_id and payment_method = 'cash' and cash_count_id is null);
begin
  return jsonb_build_object('opening', opening, 'sales', sold, 'refunds', given_back,
    'expected', opening + sold - given_back,
    'counts', coalesce((select jsonb_agg(row_to_json(x) order by x.number desc) from (
      select c.id, c.number, c.created_at as "createdAt", s.name as staff, c.opening, c.cash_sales as sales,
        c.cash_refunds as refunds, c.opening + c.cash_sales - c.cash_refunds as expected, c.counted,
        c.counted - (c.opening + c.cash_sales - c.cash_refunds) as difference, c.left_in as "leftIn", c.note
      from public.cash_counts c join public.staff s on s.user_id = c.staff_id
      where c.branch_id = me.branch_id order by c.number desc limit 50) x), '[]'::jsonb));
end $$;

-- Saves a count of the drawer. The next count starts from what is left in it.
create function public.pos_count_cash(p_count_id uuid, p_counted numeric, p_left_in numeric, p_note text default '')
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  start_with numeric;
  sold numeric;
  given_back numeric;
  difference numeric;
begin
  if p_counted is null or p_counted < 0 or p_counted > 99999999 or p_counted <> round(p_counted, 2) then
    raise exception 'Enter the cash you counted.';
  end if;
  if p_left_in is null or p_left_in < 0 or p_left_in > p_counted or p_left_in <> round(p_left_in, 2) then
    raise exception 'What stays in the drawer can''t be more than what you counted.';
  end if;
  -- Sales take the same lock, so none is saved halfway through a count.
  perform 1 from public.branches where id = me.branch_id for no key update;
  if not private.first_time(p_count_id) then return public.pos_cash(); end if;

  start_with := coalesce((select c.left_in from public.cash_counts c where c.branch_id = me.branch_id
    order by c.number desc limit 1), 0);
  insert into public.cash_counts (id, branch_id, staff_id, opening, cash_sales, cash_refunds, counted, left_in, note)
  values (p_count_id, me.branch_id, me.user_id, start_with, 0, 0, p_counted, p_left_in,
    left(trim(coalesce(p_note, '')), 200));
  with taken as (update public.sales set cash_count_id = p_count_id
    where branch_id = me.branch_id and payment_method = 'cash' and cash_count_id is null returning total)
  select coalesce(sum(total), 0) into sold from taken;
  with taken as (update public.refunds set cash_count_id = p_count_id
    where branch_id = me.branch_id and payment_method = 'cash' and cash_count_id is null returning amount)
  select coalesce(sum(amount), 0) into given_back from taken;
  update public.cash_counts set cash_sales = sold, cash_refunds = given_back where id = p_count_id;

  difference := p_counted - (start_with + sold - given_back);
  perform private.log(me, format('Counted the drawer: ₱%s%s', to_char(p_counted, 'FM999,999,990.00'),
    case when difference < 0 then format(', ₱%s short', to_char(-difference, 'FM999,999,990.00'))
      when difference > 0 then format(', ₱%s over', to_char(difference, 'FM999,999,990.00')) else ', exact' end));
  return public.pos_cash();
end $$;

-- ---------------------------------------------------------------- barcodes

create or replace function public.pos_products() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'barcode', p.barcode, 'name', p.name, 'brand', p.brand,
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

create or replace function public.pos_catalog() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.staff_at_least('owner');
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'barcode', p.barcode, 'name', p.name, 'brand', p.brand,
    'category', p.category, 'description', p.description, 'unit', p.unit, 'price', p.price,
    'allowFraction', p.allow_fraction, 'lowStockAt', p.low_stock_at, 'active', p.active) order by p.category, p.name)
    from public.products p), '[]'::jsonb);
end $$;

create or replace function public.pos_save_product(p_product jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.staff_at_least('owner');
  n record;
  old public.products;
begin
  select trim(x.id) as id, regexp_replace(coalesce(x.barcode, ''), '\s', '', 'g') as barcode, trim(x.sku) as sku, trim(x.name) as name, trim(coalesce(x.brand, '')) as brand,
    trim(coalesce(x.category, '')) as category, trim(coalesce(x.description, '')) as description, trim(x.unit) as unit,
    x.price, coalesce(x."allowFraction", false) as fraction, coalesce(x."lowStockAt", 5) as low,
    coalesce(x.active, true) as active
  into n from jsonb_to_record(p_product) as x(id text, barcode text, sku text, name text, brand text, category text, description text,
    unit text, price numeric, "allowFraction" boolean, "lowStockAt" numeric, active boolean);
  if coalesce(n.id, '') = '' or coalesce(n.sku, '') = '' or coalesce(n.name, '') = '' or coalesce(n.unit, '') = '' then
    raise exception 'Enter a name, SKU and unit.';
  end if;
  if length(n.id) > 80 or length(n.barcode) > 60 or length(n.sku) > 40 or length(n.name) > 150 or length(n.brand) > 80 or length(n.category) > 80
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
  if n.barcode <> '' and exists (select 1 from public.products where barcode = n.barcode and id <> n.id) then
    raise exception 'Another product already uses this barcode.';
  end if;
  select * into old from public.products where id = n.id for update;
  insert into public.products (id, barcode, sku, name, brand, category, description, unit, price, allow_fraction, low_stock_at, active)
  values (n.id, n.barcode, n.sku, n.name, n.brand, n.category, n.description, n.unit, n.price, n.fraction, n.low, n.active)
  on conflict (id) do update set barcode = excluded.barcode, sku = excluded.sku, name = excluded.name, brand = excluded.brand,
    category = excluded.category, description = excluded.description, unit = excluded.unit, price = excluded.price,
    allow_fraction = excluded.allow_fraction, low_stock_at = excluded.low_stock_at, active = excluded.active;
  perform private.log(me, case
    when old.id is null then format('Added %s at ₱%s', n.name, n.price)
    when old.price <> n.price then format('Changed the price of %s from ₱%s to ₱%s', n.name, old.price, n.price)
    when old.active and not n.active then format('Stopped selling %s', n.name)
    else format('Edited %s', n.name) end);
end $$;

-- ---------------------------------------------------------------- dashboard

create or replace function public.pos_report(p_from date, p_to date, p_branch text default null) returns jsonb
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
    'payments', (select jsonb_agg(jsonb_build_object('method', m.method,
        'net', coalesce((select sum(total) from s where s.payment_method = m.method), 0)
          - coalesce((select sum(amount) from r where r.payment_method = m.method), 0)) order by m.place)
      from (values (1, 'cash'), (2, 'gcash'), (3, 'card')) as m(place, method)),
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
