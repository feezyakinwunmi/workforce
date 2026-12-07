-- Workbase Sign (7 Dec 2026): sign a PDF in the browser and download it.
--
-- The documents themselves NEVER reach our servers: the PDF is opened, signed and saved inside
-- the visitor's browser (pdf.js + pdf-lib). Anyone can sign without an account.
--
-- The only thing we store is a signed-in person's saved signatures and initials, so next time
-- signing is one tap. Each one is a small transparent PNG kept as a data URL (≤ 150 KB), private
-- to its owner (not company admins, not anyone else). Meet guests (anonymous logins) can't save.

create table public.sign_signatures (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind        text not null default 'signature' check (kind in ('signature', 'initials')),
  label       text not null default '' check (char_length(label) <= 40),
  -- "data:image/png;base64,…" only: no other types, no links.
  image       text not null check (image like 'data:image/png;base64,%' and char_length(image) <= 200000),
  created_at  timestamptz not null default now()
);
create index sign_signatures_owner_idx on public.sign_signatures (owner_id, created_at desc);

-- Owner and time always come from the login; guests refused; at most 10 saved per person.
create or replace function private.guard_sign_signature()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
      raise exception 'Sign in with your account to save a signature.';
    end if;
    new.owner_id := auth.uid();
  end if;
  new.created_at := now();
  if (select count(*) from public.sign_signatures s where s.owner_id = new.owner_id) >= 10 then
    raise exception 'You can keep up to 10 saved signatures. Delete one first.';
  end if;
  return new;
end $$;

create trigger sign_signatures_guard before insert on public.sign_signatures
  for each row execute function private.guard_sign_signature();

-- Same rate-limit helper every other product uses: 30 new saves an hour per person.
create trigger sign_signatures_rate before insert on public.sign_signatures
  for each row execute function private.rate_guard('sign_signatures', '30', '3600');

-- Row level security: owner only. Insert only the drawing itself; no updates (save a new one).
alter table public.sign_signatures enable row level security;
revoke all on public.sign_signatures from anon, authenticated;
grant select, delete on public.sign_signatures to authenticated;
grant insert (kind, label, image) on public.sign_signatures to authenticated;

create policy sign_signatures_own on public.sign_signatures for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
