-- ALLSIGHT: jalankan seluruh file ini di Supabase > SQL Editor.

create table if not exists devices (
  id text primary key,
  name text not null,
  key_hash bytea not null            -- sha256 dari kunci rahasia ESP32
);

-- Hanya user yang terdaftar di sini yang boleh melihat data dan mengontrol motor.
create table if not exists operators (
  user_id uuid primary key references auth.users(id) on delete cascade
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
  inv_freq_hz real
);
create index if not exists readings_device_ts on readings (device_id, ts desc);

create table if not exists commands (
  id bigint generated always as identity primary key,
  device_id text not null references devices(id),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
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
alter table devices   enable row level security;
alter table operators enable row level security;
alter table readings  enable row level security;
alter table commands  enable row level security;

create or replace function is_operator() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from operators where user_id = auth.uid()) $$;

drop policy if exists read_readings on readings;
create policy read_readings on readings for select to authenticated using (is_operator());

drop policy if exists read_commands on commands;
create policy read_commands on commands for select to authenticated using (is_operator());

drop policy if exists add_commands on commands;
create policy add_commands on commands for insert to authenticated
  with check (is_operator() and created_by = auth.uid() and status = 'pending');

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
    temp_c, voltage_v, current_a, power_kw, energy_kwh, pf, inv_running, inv_freq_hz)
  values (p_device, r.water_level_m, r.rain_total_mm, r.pressure_bar, r.vib_mms,
    r.temp_c, r.voltage_v, r.current_a, r.power_kw, r.energy_kwh, r.pf,
    r.inv_running, r.inv_freq_hz);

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

revoke all on devices, operators, readings, commands from anon, authenticated;
grant execute on function ingest_reading(text,text,jsonb) to anon;
grant execute on function ack_command(text,text,bigint,boolean) to anon;
grant select on readings, commands to authenticated;
grant insert (device_id, action, value) on commands to authenticated;

-- ---------- Data awal: GANTI kuncinya sebelum dijalankan ----------
insert into devices (id, name, key_hash) values
  ('rumah-pompa-1', 'Rumah Pompa 1',
   sha256(convert_to('GANTI-DENGAN-KUNCI-ACAK-PANJANG','UTF8')))
on conflict (id) do nothing;
