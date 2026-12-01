create table if not exists public.admin_users (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  salt text not null,
  password_hash text not null,
  password_scheme text not null default 'scrypt' check (password_scheme in ('scrypt', 'pbkdf2')),
  role text not null default 'user' check (role in ('master', 'user')),
  permissions_json jsonb not null default '["view_reports", "manage_settings", "correct_attendance"]'::jsonb
    check (jsonb_typeof(permissions_json) = 'array'),
  created_at timestamptz not null default now()
);

create unique index if not exists admin_users_username_case_insensitive
  on public.admin_users (lower(username));

create unique index if not exists admin_users_single_master
  on public.admin_users (role) where role = 'master';

alter table public.admin_users enable row level security;

do $$
begin
  if to_regclass('public.admins') is not null then
    insert into public.admin_users (
      username, salt, password_hash, password_scheme, role, permissions_json
    )
    select username, salt, password_hash, password_scheme, 'master', '[]'::jsonb
    from public.admins
    on conflict do nothing;
  end if;
end;
$$;

create or replace function public.get_admin_user_by_username(p_username text)
returns table (
  id uuid,
  username text,
  salt text,
  password_hash text,
  password_scheme text,
  role text,
  permissions_json jsonb,
  created_at timestamptz
)
language sql
security definer
set search_path = ''
as $$
  select admin.id, admin.username, admin.salt, admin.password_hash,
    admin.password_scheme, admin.role, admin.permissions_json, admin.created_at
  from public.admin_users as admin
  where lower(admin.username) = lower(p_username)
  limit 1
$$;

revoke all on function public.get_admin_user_by_username(text) from public, anon, authenticated;
grant execute on function public.get_admin_user_by_username(text) to service_role;
