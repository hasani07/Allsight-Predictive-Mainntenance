-- ALLSIGHT: kirim kejadian ke Telegram. Jalankan SETELAH tambah-fitur.sql
-- dan SETELAH Edge Function "allsight-telegram" dibuat (lihat supabase/functions/PANDUAN-TELEGRAM.md).
-- Aman dijalankan ulang.

create extension if not exists pg_net;

-- Pengaturan rahasia: tidak bisa dibaca dari web.
create table if not exists app_config (key text primary key, value text not null);
alter table app_config enable row level security;
revoke all on app_config from anon, authenticated;

insert into app_config (key, value) values
  ('telegram_url', 'https://jsicbviwulkkrjesrqpx.supabase.co/functions/v1/allsight-telegram')
on conflict (key) do update set value = excluded.value;
insert into app_config (key, value) values
  ('hook_secret', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

create or replace function notify_telegram() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare url text; sec text;
begin
  if not new.notify then return new; end if;
  select value into url from app_config where key = 'telegram_url';
  select value into sec from app_config where key = 'hook_secret';
  if url is null then return new; end if;
  perform net.http_post(
    url := url,
    body := jsonb_build_object('event_id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-allsight-secret', sec));
  return new;
exception when others then
  return new;            -- notifikasi gagal tidak boleh menggagalkan penyimpanan data
end $$;

drop trigger if exists trg_notify_telegram on events;
create trigger trg_notify_telegram after insert on events
  for each row execute function notify_telegram();

-- Salin nilai di bawah ini ke secret Edge Function bernama HOOK_SECRET.
select value as "HOOK_SECRET (salin ke Edge Function)" from app_config where key = 'hook_secret';
