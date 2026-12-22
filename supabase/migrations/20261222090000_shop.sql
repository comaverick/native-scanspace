-- The shop: branches, products, stock, staff and sales.
-- Nobody reads or writes these tables directly. Staff go through the functions at the end, which check who is asking.

create schema if not exists private;
revoke all on schema private from public;

create table public.branches (
  id text primary key,
  code text not null unique,
  name text not null,
  address text not null default '',
  phone text not null default '',
  last_receipt bigint not null default 0
);

create table public.products (
  id text primary key,
  sku text not null unique,
  name text not null,
  brand text not null default '',
  category text not null default '',
  unit text not null,
  price numeric(12, 2) not null check (price >= 0),
  -- true for items sold by the metre or kilo
  allow_fraction boolean not null default false,
  active boolean not null default true
);

create table public.stock (
  branch_id text not null references public.branches,
  product_id text not null references public.products,
  quantity numeric(12, 3) not null default 0 check (quantity >= 0),
  primary key (branch_id, product_id)
);

create table public.staff (
  user_id uuid primary key references auth.users on delete restrict,
  name text not null,
  branch_id text not null references public.branches,
  role text not null check (role in ('cashier', 'manager')),
  active boolean not null default true
);

create table public.sales (
  -- made by the till, so sending the same sale twice records it once
  id uuid primary key,
  -- counts up one by one within a branch
  receipt_no bigint not null,
  branch_id text not null references public.branches,
  staff_id uuid not null references public.staff,
  payment_method text not null default 'cash' check (payment_method in ('cash')),
  total numeric(12, 2) not null check (total >= 0),
  cash_received numeric(12, 2) not null,
  created_at timestamptz not null default now(),
  check (cash_received >= total),
  unique (branch_id, receipt_no)
);

create table public.sale_items (
  sale_id uuid not null references public.sales,
  product_id text not null references public.products,
  name text not null,
  unit text not null,
  unit_price numeric(12, 2) not null,
  quantity numeric(12, 3) not null check (quantity > 0),
  line_total numeric(12, 2) not null,
  primary key (sale_id, product_id)
);

-- Every stock change, with who made it and the count it left.
create table public.stock_movements (
  id bigint generated always as identity primary key,
  branch_id text not null references public.branches,
  product_id text not null references public.products,
  change numeric(12, 3) not null,
  balance numeric(12, 3) not null,
  reason text not null check (reason in ('sale', 'delivery', 'damage', 'recount')),
  note text not null default '',
  sale_id uuid references public.sales,
  -- made by the screen, so sending the same adjustment twice counts it once
  request_id uuid unique,
  staff_id uuid not null references public.staff,
  created_at timestamptz not null default now()
);
create index on public.stock_movements (branch_id, product_id, id);

alter table public.branches enable row level security;
alter table public.products enable row level security;
alter table public.stock enable row level security;
alter table public.staff enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.stock_movements enable row level security;
revoke all on public.branches, public.products, public.stock, public.staff, public.sales, public.sale_items,
  public.stock_movements from public, anon, authenticated;

-- The signed-in staff member, or an error.
create function private.current_staff() returns public.staff
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff;
begin
  select * into me from public.staff where user_id = auth.uid() and active;
  if not found then
    raise exception 'This account is not set up as shop staff.' using errcode = '42501';
  end if;
  return me;
end $$;

create function private.receipt(p_sale uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id,
    'receiptNo', b.code || '-' || lpad(s.receipt_no::text, greatest(6, length(s.receipt_no::text)), '0'),
    'createdAt', s.created_at,
    'branch', jsonb_build_object('name', b.name, 'address', b.address, 'phone', b.phone),
    'cashier', st.name,
    'total', s.total,
    'cash', s.cash_received,
    'change', s.cash_received - s.total,
    'items', (select jsonb_agg(jsonb_build_object('productId', i.product_id, 'name', i.name, 'unit', i.unit,
        'unitPrice', i.unit_price, 'quantity', i.quantity, 'total', i.line_total) order by i.name)
      from public.sale_items i where i.sale_id = s.id))
  from public.sales s
  join public.branches b on b.id = s.branch_id
  join public.staff st on st.user_id = s.staff_id
  where s.id = p_sale
$$;

create function public.pos_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return jsonb_build_object('name', me.name, 'role', me.role,
    'branch', (select jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name)
      from public.branches b where b.id = me.branch_id));
end $$;

-- Products on sale, with the count at the staff member's own branch.
create function public.pos_products() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name, 'brand', p.brand,
      'category', p.category, 'unit', p.unit, 'price', p.price, 'allowFraction', p.allow_fraction,
      'stock', coalesce(s.quantity, 0)) order by p.category, p.name)
    from public.products p
    left join public.stock s on s.product_id = p.id and s.branch_id = me.branch_id
    where p.active), '[]'::jsonb);
end $$;

-- Records a cash sale and lowers the stock, all or nothing.
-- p_items: [{"productId": "...", "quantity": 2}]. p_total is what the cashier saw; prices come from the database.
create function public.pos_record_sale(p_sale_id uuid, p_items jsonb, p_cash numeric, p_total numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  line record;
  left_over numeric;
  receipt bigint;
  sum_total numeric := 0;
begin
  if p_sale_id is null or p_cash is null or p_total is null or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items) not between 1 and 200 then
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

  for line in
    select i."productId" as product_id, i.quantity, p.name, p.price, p.allow_fraction
    from jsonb_to_recordset(p_items) as i("productId" text, quantity numeric)
    left join public.products p on p.id = i."productId" and p.active
  loop
    if line.name is null then
      raise exception 'One of the items is no longer sold.';
    end if;
    if line.quantity is null or line.quantity <= 0 or line.quantity > 99999
      or line.quantity <> round(line.quantity, case when line.allow_fraction then 3 else 0 end) then
      raise exception 'Enter a valid quantity for %.', line.name;
    end if;
    sum_total := sum_total + round(line.price * line.quantity, 2);
  end loop;

  if sum_total <> p_total then
    raise exception 'A price has changed. Check the new total and try again.';
  end if;
  if p_cash < sum_total or p_cash <> round(p_cash, 2) then
    raise exception 'The cash received is less than the total.';
  end if;

  update public.branches set last_receipt = last_receipt + 1 where id = me.branch_id returning last_receipt into receipt;
  insert into public.sales (id, receipt_no, branch_id, staff_id, total, cash_received)
  values (p_sale_id, receipt, me.branch_id, me.user_id, sum_total, p_cash);

  insert into public.sale_items (sale_id, product_id, name, unit, unit_price, quantity, line_total)
  select p_sale_id, p.id, p.name, p.unit, p.price, i.quantity, round(p.price * i.quantity, 2)
  from jsonb_to_recordset(p_items) as i("productId" text, quantity numeric)
  join public.products p on p.id = i."productId";

  -- Always in product order, so a sale and a stock adjustment never wait on each other.
  for line in select * from public.sale_items where sale_id = p_sale_id order by product_id loop
    update public.stock set quantity = quantity - line.quantity
    where branch_id = me.branch_id and product_id = line.product_id and quantity >= line.quantity
    returning quantity into left_over;
    if not found then
      raise exception 'Not enough stock of %. Only % left.', line.name,
        coalesce((select trim_scale(quantity) from public.stock
          where branch_id = me.branch_id and product_id = line.product_id), 0);
    end if;
    insert into public.stock_movements (branch_id, product_id, change, balance, reason, sale_id, staff_id)
    values (me.branch_id, line.product_id, -line.quantity, left_over, 'sale', p_sale_id, me.user_id);
  end loop;

  -- A price edited between the two reads above must not slip through.
  if (select sum(line_total) from public.sale_items where sale_id = p_sale_id) <> sum_total then
    raise exception 'A price has changed. Check the new total and try again.';
  end if;
  return private.receipt(p_sale_id);
end $$;

-- Managers only. delivery adds p_quantity, damage takes it away, recount sets the count to it. Returns the new count.
create function public.pos_adjust_stock(p_request_id uuid, p_product_id text, p_reason text, p_quantity numeric,
  p_note text default '') returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  me public.staff := private.current_staff();
  item public.products;
  before numeric;
  after numeric;
begin
  if me.role <> 'manager' then
    raise exception 'Only a manager can adjust stock.' using errcode = '42501';
  end if;
  select * into item from public.products where id = p_product_id;
  if not found or p_request_id is null then
    raise exception 'Choose a product to adjust.';
  end if;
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

  if exists (select 1 from public.stock_movements where request_id = p_request_id) then
    return before;
  end if;

  after := case p_reason when 'delivery' then before + p_quantity when 'damage' then before - p_quantity
    else p_quantity end;
  if after < 0 then
    raise exception 'Only % in stock.', trim_scale(before);
  end if;
  update public.stock set quantity = after where branch_id = me.branch_id and product_id = p_product_id;
  insert into public.stock_movements (branch_id, product_id, change, balance, reason, note, request_id, staff_id)
  values (me.branch_id, p_product_id, after - before, after, p_reason, left(coalesce(p_note, ''), 200), p_request_id,
    me.user_id);
  return after;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.pos_me(), public.pos_products(), public.pos_record_sale(uuid, jsonb, numeric, numeric),
  public.pos_adjust_stock(uuid, text, text, numeric, text) from public, anon;
grant execute on function public.pos_me(), public.pos_products(),
  public.pos_record_sale(uuid, jsonb, numeric, numeric), public.pos_adjust_stock(uuid, text, text, numeric, text)
  to authenticated;
