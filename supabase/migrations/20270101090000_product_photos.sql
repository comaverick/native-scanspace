-- Product photos. The apps make them small before sending, and the lists carry only a photo's id: a new photo gets a new id,
-- so an app keeps each one it has and never loads it twice.

create table public.product_photos (
  product_id text primary key references public.products (id),
  id uuid not null unique default gen_random_uuid(),
  type text not null check (type in ('jpeg', 'webp')),
  data bytea not null check (octet_length(data) between 1 and 300000)
);
alter table public.product_photos enable row level security;
revoke all on public.product_photos from public, anon, authenticated;

-- Saves a product and its photo together. The photo is a data URL, or null to take it away.
create function public.pos_save_product_photo(p_product jsonb, p_photo text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  product text := trim(p_product ->> 'id');
  photo_type text;
  bytes bytea;
begin
  perform public.pos_save_product(p_product); -- owners only
  if p_photo is null then
    delete from public.product_photos where product_id = product;
    return;
  end if;
  if length(p_photo) > 410000 then raise exception 'This photo is too large.'; end if;
  photo_type := substring(p_photo from '^data:image/(jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$');
  if photo_type is null then raise exception 'This photo can’t be used. Choose a JPG, PNG or WebP picture.'; end if;
  bytes := decode(substr(p_photo, strpos(p_photo, ',') + 1), 'base64');
  if octet_length(bytes) > 300000 then raise exception 'This photo is too large.'; end if;
  if not ((photo_type = 'jpeg' and substr(bytes, 1, 3) = '\xffd8ff'::bytea)
    or (photo_type = 'webp' and substr(bytes, 1, 4) = 'RIFF'::bytea and substr(bytes, 9, 4) = 'WEBP'::bytea)) then
    raise exception 'This photo can’t be used. Choose a JPG, PNG or WebP picture.';
  end if;
  insert into public.product_photos (product_id, type, data) values (product, photo_type, bytes)
  on conflict (product_id) do update set id = gen_random_uuid(), type = excluded.type, data = excluded.data;
end $$;

-- Photos by id, at most 20 at a time, as data URLs. Customers see them too, so no sign-in is needed.
create function public.shop_photos(p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(ph.id, 'data:image/' || ph.type || ';base64,' || replace(encode(ph.data, 'base64'), E'\n', '')), '{}'::jsonb)
  from public.product_photos ph where ph.id = any (p_ids[1:20])
$$;

-- ---------------------------------------------------------------- the lists, as before, with the id of each photo

create or replace function public.pos_products() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.staff := private.current_staff();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'barcode', p.barcode, 'name', p.name, 'brand', p.brand,
      'category', p.category, 'unit', p.unit, 'price', p.price, 'allowFraction', p.allow_fraction,
      'stock', coalesce(mine.quantity, 0), 'available', coalesce(mine.available, 0), 'lowStockAt', p.low_stock_at,
      'photo', (select ph.id from public.product_photos ph where ph.product_id = p.id),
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
    'allowFraction', p.allow_fraction, 'lowStockAt', p.low_stock_at, 'active', p.active,
    'photo', (select ph.id from public.product_photos ph where ph.product_id = p.id)) order by p.category, p.name)
    from public.products p), '[]'::jsonb);
end $$;

create or replace function public.shop_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'branches', (select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code, 'name', b.name, 'address', b.address,
      'phone', b.phone) order by b.code) from public.branches b),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'sku', p.sku, 'name', p.name,
        'brand', p.brand, 'category', p.category, 'description', p.description, 'unit', p.unit, 'price', p.price,
        'photo', (select ph.id from public.product_photos ph where ph.product_id = p.id),
        'stock', coalesce((select jsonb_object_agg(s.branch_id, floor(s.quantity))
          from private.reservable s where s.product_id = p.id), '{}'::jsonb)) order by p.category, p.name)
      from public.products p where p.active), '[]'::jsonb))
$$;

revoke all on function public.pos_save_product_photo(jsonb, text), public.shop_photos(uuid[]) from public, anon, authenticated;
grant execute on function public.pos_save_product_photo(jsonb, text) to authenticated;
grant execute on function public.shop_photos(uuid[]) to anon, authenticated;
