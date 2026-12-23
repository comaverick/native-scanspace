-- Fixes from the audit of 2026-12-23: false orders, sales sent twice, scanned references, and the branch of each screen.
-- Functions repeated here are the earlier ones with only what these need changed.

-- ---------------------------------------------------------------- the branch on the screen

-- An owner can have a different branch open on each device, so each call says which one its screen shows.
-- Null when it says nothing (an older page) or names no branch.
create function private.screen_branch() returns text
language sql stable security definer set search_path = '' as $$
  select id from public.branches
  where id = nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-branch'
$$;

create function private.signed_in() returns public.staff
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff;
begin
  select * into me from public.staff where user_id = auth.uid() and active;
  if not found then
    raise exception 'This account is not set up as shop staff.' using errcode = '42501';
  end if;
  return me;
end $$;

-- Who is calling, at the branch their screen shows. Only an owner may choose it.
create or replace function private.current_staff() returns public.staff
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.staff := private.signed_in();
  shown text := private.screen_branch();
begin
  if shown <> me.branch_id then
    if me.role <> 'owner' then
      raise exception 'You were moved to another branch. Reload this page to continue.' using errcode = '42501';
    end if;
    me.branch_id := shown;
  end if;
  return me;
end $$;

-- Tells the page its branch, so someone who was moved gets the new one here instead of an error.
create or replace function public.pos_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.signed_in();
begin
  if me.role = 'owner' then me.branch_id := coalesce(private.screen_branch(), me.branch_id); end if;
  return jsonb_build_object('id', me.user_id, 'name', me.name, 'role', me.role,
    'branch', (select jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name)
      from public.branches b where b.id = me.branch_id),
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'address', b.address,
      'phone', b.phone) order by b.code) from public.branches b));
end $$;

-- ---------------------------------------------------------------- selling

-- Whether a saved sale is what is being sent now.
create function private.same_sale(p_sale uuid, p_items jsonb, p_cash numeric, p_total numeric, p_order uuid,
  p_payment text, p_reference text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sales s where s.id = p_sale and s.total = p_total and s.cash_received = p_cash
      and s.payment_method = p_payment and s.payment_reference = p_reference)
    and p_order is not distinct from (select o.id from public.orders o where o.sale_id = p_sale)
    and (p_order is not null or not exists (
      select 1 from (select product_id, quantity from public.sale_items where sale_id = p_sale) saved
      full join (select i ->> 'productId' as product_id, (i ->> 'quantity')::numeric as quantity
        from jsonb_array_elements(p_items) i) sent using (product_id, quantity)
      where saved is null or sent is null))
$$;
-- Looked up for every receipt.
create index orders_sale on public.orders (sale_id);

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
    -- Sent again after a lost answer. If anything was changed since, the saved receipt is not what is on the screen.
    if not private.same_sale(p_sale_id, p_items, p_cash, p_total, p_order_id, p_payment, paid_with) then
      raise exception 'Already saved on the first try as receipt %. Check it in Receipts, then start a new sale for anything missing.',
        private.receipt(p_sale_id) ->> 'receiptNo';
    end if;
    return private.receipt(p_sale_id);
  end if;

  -- A scanner types into whatever box is selected.
  if p_payment <> 'cash' and exists (select 1 from public.products where upper(barcode) = paid_with) then
    raise exception 'That is the barcode of a product, not a payment''s reference number.';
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

-- ---------------------------------------------------------------- orders from the customer app

-- What customers can still reserve. Anyone can order without an account, so orders that staff have not marked ready hold
-- at most half of an item (at least one piece): false orders can never empty the counter.
create view private.reservable as
  select s.branch_id, s.product_id,
    greatest(least(s.quantity - coalesce(h.quantity, 0), ceil(s.quantity / 2) - coalesce(n.quantity, 0)), 0) as quantity
  from public.stock s
  left join private.held h on h.branch_id = s.branch_id and h.product_id = s.product_id
  left join (select o.branch_id, i.product_id, sum(i.quantity) as quantity
    from public.orders o join public.order_items i on i.order_id = o.id
    where o.status = 'placed' and o.expires_at > now()
    group by o.branch_id, i.product_id) n on n.branch_id = s.branch_id and n.product_id = s.product_id;
revoke all on private.reservable from public, anon, authenticated;

create or replace function public.shop_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'address', b.address,
      'phone', b.phone) order by b.code) from public.branches b),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name,
        'brand', p.brand, 'category', p.category, 'description', p.description, 'unit', p.unit, 'price', p.price,
        'stock', coalesce((select jsonb_object_agg(s.branch_id, floor(s.quantity))
          from private.reservable s where s.product_id = p.id), '{}'::jsonb)) order by p.category, p.name)
      from public.products p where p.active), '[]'::jsonb))
$$;

create or replace function public.shop_place_order(p_order_id uuid, p_branch text, p_name text, p_phone text, p_pickup_at timestamptz,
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
    perform 1 from public.stock where branch_id = p_branch and product_id = line.product_id for update;
    free := coalesce((select r.quantity from private.reservable r
      where r.branch_id = p_branch and r.product_id = line.product_id), 0);
    if line.quantity > free then
      raise exception 'Only % of % can be reserved at this branch.', trim_scale(free), line.name;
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

-- As before: nothing is open except what was granted by name.
revoke all on all functions in schema private from public, anon, authenticated;
