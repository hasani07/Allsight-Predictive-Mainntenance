-- ALLSIGHT: jalankan seluruh file ini di Supabase > SQL Editor.

create table if not exists devices (
  id text primary key,
  name text not null,
  key_hash bytea not null            -- sha256 dari kunci rahasia ESP32
);

-- PIN kontrol pompa (disimpan sebagai hash, tidak bisa dibaca dari web).
create table if not exists control_pin (
  id int primary key default 1 check (id = 1),
  pin_hash bytea not null,
  fails int not null default 0,
  locked_until timestamptz
);

create table if not exists readings (
  id bigint generated always as identity primary key,
  device_id text not null references devices(id),
  ts timestamptz not null default now(),
  water_level_m real,
  rain_total_mm real,               -- akumulasi dari SEM226O
  pressure_bar real,
  vib_mms real,
  temp_c real,
  voltage_v real,
  current_a real,
  power_kw real,
  energy_kwh double precision,
  pf real,
  inv_running boolean,
  inv_freq_hz real,
  pv_v real,                        -- panel surya (EPEVER)
  pv_a real,
  batt_v real,
  batt_a real,
  load_a real,
  batt_soc real
);
create index if not exists readings_device_ts on readings (device_id, ts desc);

create table if not exists commands (
  id bigint generated always as identity primary key,
  device_id text not null references devices(id),
  created_at timestamptz not null default now(),
  action text not null check (action in ('start','stop','set_freq')),
  value real,
  status text not null default 'pending'
    check (status in ('pending','sent','done','failed','expired','cancelled')),
  acked_at timestamptz,
  check (action <> 'set_freq' or (value is not null and value between 0 and 50))
);

-- STOP membatalkan START / set frekuensi yang masih antre.
create or replace function cancel_on_stop() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.action = 'stop' then
    update commands set status = 'cancelled'
    where device_id = new.device_id and status = 'pending'
      and action <> 'stop' and id <> new.id;
  end if;
  return new;
end $$;
drop trigger if exists trg_cancel_on_stop on commands;
create trigger trg_cancel_on_stop after insert on commands
  for each row execute function cancel_on_stop();

-- ---------- Keamanan (Row Level Security) ----------
alter table devices     enable row level security;
alter table control_pin enable row level security;
alter table readings    enable row level security;
alter table commands    enable row level security;

drop policy if exists public_readings on readings;
create policy public_readings on readings for select to anon using (true);
drop policy if exists public_commands on commands;
create policy public_commands on commands for select to anon using (true);

-- ---------- Kontrol pompa dengan PIN ----------
-- 5 kali salah = terkunci 5 menit.
create or replace function send_command(p_device text, p_pin text, p_action text, p_value real default null)
returns text
language plpgsql security definer set search_path = public as $$
declare p control_pin;
begin
  select * into p from control_pin where id = 1 for update;
  if not found then return 'PIN belum diatur di database'; end if;
  if p.locked_until > now() then return 'Terlalu banyak PIN salah. Coba lagi beberapa menit.'; end if;
  if p.pin_hash is distinct from sha256(convert_to(coalesce(p_pin,''),'UTF8')) then
    update control_pin set
      fails = case when fails >= 4 then 0 else fails + 1 end,
      locked_until = case when fails >= 4 then now() + interval '5 minutes' end
    where id = 1;
    return 'PIN salah';
  end if;
  update control_pin set fails = 0, locked_until = null where id = 1;
  insert into commands (device_id, action, value) values (p_device, p_action, p_value);
  return 'ok';
end $$;

-- ---------- Fungsi untuk ESP32 ----------
create or replace function device_ok(p_device text, p_key text) returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from devices
     where id = p_device and key_hash = sha256(convert_to(p_key,'UTF8'))) $$;
revoke execute on function device_ok(text,text) from public, anon, authenticated;

-- Kirim data sensor, sekaligus ambil perintah yang antre.
create or replace function ingest_reading(p_device text, p_key text, p_data jsonb)
returns json
language plpgsql security definer set search_path = public as $$
declare r readings; result json;
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;

  r := jsonb_populate_record(null::readings, p_data);
  insert into readings (device_id, water_level_m, rain_total_mm, pressure_bar, vib_mms,
    temp_c, voltage_v, current_a, power_kw, energy_kwh, pf, inv_running, inv_freq_hz,
    pv_v, pv_a, batt_v, batt_a, load_a, batt_soc)
  values (p_device, r.water_level_m, r.rain_total_mm, r.pressure_bar, r.vib_mms,
    r.temp_c, r.voltage_v, r.current_a, r.power_kw, r.energy_kwh, r.pf,
    r.inv_running, r.inv_freq_hz,
    r.pv_v, r.pv_a, r.batt_v, r.batt_a, r.load_a, r.batt_soc);

  -- Perintah basi tidak boleh dijalankan (mis. ESP32 sempat offline).
  update commands set status = 'expired'
  where device_id = p_device and status = 'pending'
    and created_at < now() - (case when action = 'stop' then interval '5 minutes'
                                   else interval '30 seconds' end);

  with taken as (
    update commands set status = 'sent'
    where device_id = p_device and status = 'pending'
    returning id, action, value
  )
  select coalesce(json_agg(taken order by id), '[]'::json) into result from taken;
  return result;
end $$;

create or replace function ack_command(p_device text, p_key text, p_id bigint, p_ok boolean)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;
  update commands set status = case when p_ok then 'done' else 'failed' end, acked_at = now()
  where id = p_id and device_id = p_device and status = 'sent';
end $$;

revoke all on devices, control_pin, readings, commands from anon, authenticated;
grant select on readings, commands to anon;
grant execute on function send_command(text,text,text,real) to anon;
grant execute on function ingest_reading(text,text,jsonb) to anon;
grant execute on function ack_command(text,text,bigint,boolean) to anon;
grant select on readings, commands to authenticated;
grant select on readings to anon;
grant insert (device_id, action, value) on commands to authenticated;

-- ---------- Data awal: GANTI kuncinya sebelum dijalankan ----------
insert into devices (id, name, key_hash) values
  ('rumah-pompa-1', 'Rumah Pompa 1',
   sha256(convert_to('GANTI-DENGAN-KUNCI-ACAK-PANJANG','UTF8')))
on conflict (id) do nothing;

-- GANTI-PIN dengan PIN 6 angka milik Anda (ketik di SQL Editor saja, jangan di GitHub).
insert into control_pin (id, pin_hash) values (1, sha256(convert_to('GANTI-PIN','UTF8')))
on conflict (id) do update set pin_hash = excluded.pin_hash, fails = 0, locked_until = null;
