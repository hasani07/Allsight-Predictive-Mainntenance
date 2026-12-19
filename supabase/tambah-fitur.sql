-- ALLSIGHT: energi, biaya, kesehatan listrik, servis, mode otomatis, riwayat kejadian.
-- Jalankan sekali di Supabase > SQL Editor SETELAH schema.sql, tambah-solar.sql, tambah-realtime.sql.
-- Aman dijalankan ulang, data lama tidak dihapus.

-- ---------- Kolom baru data sensor ----------
alter table readings
  add column if not exists grid_hz real,                 -- frekuensi jaringan (kWh meter)
  add column if not exists run_hours double precision,   -- jam jalan pompa (dihitung ESP32)
  add column if not exists on_genset boolean;            -- listrik dari genset saat data ini dikirim

alter table commands add column if not exists source text not null default 'web';

-- ---------- Pengaturan (bisa diubah dari web dengan PIN) ----------
create table if not exists settings (
  device_id text primary key references devices(id),
  mode text not null default 'manual' check (mode in ('manual','auto')),
  level_on real not null default 2.0,        -- m, minta konfirmasi nyala
  level_off real not null default 1.0,       -- m, pompa mati sendiri (mode otomatis)
  level_dry real not null default 0.3,       -- m, proteksi pompa kering (semua mode)
  dry_protect boolean not null default false, -- proteksi kering aktif?
  level_alarm real not null default 2.5,     -- m, notifikasi bahaya
  auto_freq real not null default 45 check (auto_freq between 20 and 50),
  power_source text not null default 'pln' check (power_source in ('pln','genset')),
  tariff_name text not null default 'P-1/TR 6.600 VA-200 kVA',
  tariff_rp real not null default 1699.53 check (tariff_rp >= 0),
  diesel_rp real not null default 6800 check (diesel_rp >= 0),
  genset_l_per_kwh real not null default 0.35 check (genset_l_per_kwh > 0 and genset_l_per_kwh < 2),
  service_interval_h real not null default 2000 check (service_interval_h > 0),
  last_service_at timestamptz,
  last_service_hours double precision not null default 0,
  vib_alarm real not null default 4.5,       -- mm/s, batas zona C/D ISO 10816-1 kelas I
  temp_alarm real not null default 100,      -- °C bodi motor
  updated_at timestamptz not null default now(),
  check (level_dry < level_off and level_off < level_on and level_on <= level_alarm)
);
alter table settings add column if not exists dry_protect boolean not null default false;
insert into settings (device_id) select id from devices on conflict do nothing;

-- ---------- Riwayat kejadian (tampil di web, dikirim ke Telegram) ----------
create table if not exists events (
  id bigint generated always as identity primary key,
  device_id text not null references devices(id),
  ts timestamptz not null default now(),
  kind text not null,
  level text not null default 'info' check (level in ('info','warn','danger')),
  message text not null,
  ref_id bigint,
  notify boolean not null default true
);
create index if not exists events_device_ts on events (device_id, ts desc);

-- ---------- Permintaan nyala otomatis (wajib dikonfirmasi) ----------
create table if not exists auto_requests (
  id bigint generated always as identity primary key,
  device_id text not null references devices(id),
  created_at timestamptz not null default now(),
  level_m real,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','expired','cancelled')),
  decided_at timestamptz,
  decided_by text
);
create index if not exists auto_requests_pending on auto_requests (device_id, status, created_at desc);

-- Status peringatan supaya notifikasi tidak dikirim berulang.
create table if not exists alert_state (
  device_id text not null references devices(id),
  key text not null,
  active boolean not null default false,
  since timestamptz not null default now(),
  primary key (device_id, key)
);

alter table settings      enable row level security;
alter table events        enable row level security;
alter table auto_requests enable row level security;
alter table alert_state   enable row level security;
drop policy if exists public_settings on settings;
create policy public_settings on settings for select to anon, authenticated using (true);
drop policy if exists public_events on events;
create policy public_events on events for select to anon, authenticated using (true);
drop policy if exists public_auto on auto_requests;
create policy public_auto on auto_requests for select to anon, authenticated using (true);
revoke all on settings, events, auto_requests, alert_state from anon, authenticated;
grant select on settings, events, auto_requests to anon, authenticated;

-- ---------- Pemeriksa PIN (dipakai bersama) ----------
create or replace function check_pin(p_pin text) returns text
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
  return 'ok';
end $$;
revoke execute on function check_pin(text) from public, anon, authenticated;

create or replace function send_command(p_device text, p_pin text, p_action text, p_value real default null)
returns text
language plpgsql security definer set search_path = public as $$
declare ok text;
begin
  ok := check_pin(p_pin);
  if ok <> 'ok' then return ok; end if;
  insert into commands (device_id, action, value, source) values (p_device, p_action, p_value, 'web');
  return 'ok';
end $$;

-- ---------- Catat kejadian dari perintah ----------
create or replace function log_command_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text := case new.source when 'telegram' then 'Telegram' when 'auto' then 'mode otomatis' else 'web' end;
begin
  if tg_op = 'INSERT' then
    if new.action in ('start','stop') then
      insert into events (device_id, kind, level, message, ref_id, notify)
      values (new.device_id, 'command', 'info',
        case new.action when 'start' then 'Perintah JALANKAN pompa dari ' || who
                        else 'Perintah STOP pompa dari ' || who end, new.id, new.source = 'web');
    end if;
  elsif new.status = 'failed' and old.status is distinct from 'failed' then
    insert into events (device_id, kind, level, message, ref_id)
    values (new.device_id, 'command_failed', 'warn',
      'Perintah ' || case new.action when 'start' then 'jalankan' when 'stop' then 'STOP' else 'atur frekuensi' end
      || ' GAGAL dijalankan inverter', new.id);
  end if;
  return new;
end $$;
drop trigger if exists trg_log_command on commands;
create trigger trg_log_command after insert or update of status on commands
  for each row execute function log_command_event();

-- ---------- Pengaturan dari web ----------
create or replace function set_settings(p_device text, p_pin text, p_data jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare ok text; old settings; new_ settings; msg text := '';
begin
  ok := check_pin(p_pin);
  if ok <> 'ok' then return ok; end if;
  select * into old from settings where device_id = p_device;
  if not found then return 'Perangkat tidak dikenal'; end if;
  begin
    update settings set
      mode        = coalesce(p_data->>'mode', mode),
      level_on    = coalesce((p_data->>'level_on')::real, level_on),
      level_off   = coalesce((p_data->>'level_off')::real, level_off),
      level_dry   = coalesce((p_data->>'level_dry')::real, level_dry),
      dry_protect = coalesce((p_data->>'dry_protect')::boolean, dry_protect),
      level_alarm = coalesce((p_data->>'level_alarm')::real, level_alarm),
      auto_freq   = coalesce((p_data->>'auto_freq')::real, auto_freq),
      power_source = coalesce(p_data->>'power_source', power_source),
      tariff_name = coalesce(nullif(p_data->>'tariff_name',''), tariff_name),
      tariff_rp   = coalesce((p_data->>'tariff_rp')::real, tariff_rp),
      diesel_rp   = coalesce((p_data->>'diesel_rp')::real, diesel_rp),
      genset_l_per_kwh = coalesce((p_data->>'genset_l_per_kwh')::real, genset_l_per_kwh),
      service_interval_h = coalesce((p_data->>'service_interval_h')::real, service_interval_h),
      vib_alarm   = coalesce((p_data->>'vib_alarm')::real, vib_alarm),
      temp_alarm  = coalesce((p_data->>'temp_alarm')::real, temp_alarm),
      updated_at  = now()
    where device_id = p_device returning * into new_;
  exception when check_violation then
    return 'Nilai tidak valid. Syarat: batas kering < batas mati < batas nyala <= batas bahaya, frekuensi 20-50 Hz.';
  when invalid_text_representation or invalid_parameter_value then
    return 'Ada isian yang bukan angka.';
  end;

  if new_.mode <> old.mode then
    msg := 'Mode diubah ke ' || upper(case new_.mode when 'auto' then 'otomatis' else 'manual' end);
    if new_.mode = 'manual' then
      update auto_requests set status = 'cancelled', decided_at = now(), decided_by = 'web'
      where device_id = p_device and status = 'pending';
    end if;
  end if;
  if new_.dry_protect <> old.dry_protect then
    msg := concat_ws('. ', nullif(msg,''), 'Proteksi pompa kering ' || case when new_.dry_protect then 'DIAKTIFKAN' else 'DIMATIKAN' end);
  end if;
  if new_.power_source <> old.power_source then
    msg := concat_ws('. ', nullif(msg,''), 'Sumber listrik: ' || upper(new_.power_source));
  end if;
  if new_.level_on <> old.level_on or new_.level_off <> old.level_off or new_.level_dry <> old.level_dry then
    msg := concat_ws('. ', nullif(msg,''), format('Batas air: nyala %s m, mati %s m, kering %s m',
      new_.level_on, new_.level_off, new_.level_dry));
  end if;
  insert into events (device_id, kind, level, message, notify)
  values (p_device, 'settings', 'info', coalesce(nullif(msg,''), 'Pengaturan diubah dari web'), msg <> '');
  return 'ok';
end $$;

create or replace function mark_service(p_device text, p_pin text, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare ok text; h double precision;
begin
  ok := check_pin(p_pin);
  if ok <> 'ok' then return ok; end if;
  select run_hours into h from readings
  where device_id = p_device and run_hours is not null order by ts desc limit 1;
  update settings set last_service_at = now(), last_service_hours = coalesce(h, 0), updated_at = now()
  where device_id = p_device;
  insert into events (device_id, kind, level, message)
  values (p_device, 'service', 'info', 'Servis dicatat pada jam jalan ' || round(coalesce(h,0)::numeric, 1)
    || coalesce('. Catatan: ' || nullif(left(p_note, 200), ''), ''));
  return 'ok';
end $$;

-- ---------- Konfirmasi nyala otomatis ----------
create or replace function decide_auto_internal(p_id bigint, p_ok boolean, p_by text) returns text
language plpgsql security definer set search_path = public as $$
declare r auto_requests; s settings; lvl real;
begin
  select * into r from auto_requests where id = p_id for update;
  if not found then return 'Permintaan tidak ditemukan'; end if;
  if r.status <> 'pending' then return 'Permintaan sudah ' || r.status; end if;
  if r.created_at < now() - interval '10 minutes' then
    update auto_requests set status = 'expired', decided_at = now() where id = p_id;
    return 'Permintaan sudah kedaluwarsa (lebih dari 10 menit)';
  end if;
  select * into s from settings where device_id = r.device_id;
  if s.mode <> 'auto' then
    update auto_requests set status = 'cancelled', decided_at = now(), decided_by = p_by where id = p_id;
    return 'Mode sudah manual, permintaan dibatalkan';
  end if;

  if not p_ok then
    update auto_requests set status = 'rejected', decided_at = now(), decided_by = p_by where id = p_id;
    insert into events (device_id, kind, level, message, ref_id)
    values (r.device_id, 'auto_no', 'info', 'Nyala otomatis DITOLAK dari ' || p_by, p_id);
    return 'Ditolak. Pompa tidak dinyalakan.';
  end if;

  select water_level_m into lvl from readings
  where device_id = r.device_id and water_level_m is not null and ts > now() - interval '2 minutes'
  order by ts desc limit 1;
  if s.dry_protect and lvl is not null and lvl <= s.level_dry then
    update auto_requests set status = 'cancelled', decided_at = now(), decided_by = p_by where id = p_id;
    return 'Dibatalkan: air sudah di bawah batas kering';
  end if;

  update auto_requests set status = 'approved', decided_at = now(), decided_by = p_by where id = p_id;
  insert into commands (device_id, action, value, source) values (r.device_id, 'set_freq', s.auto_freq, 'auto');
  insert into commands (device_id, action, source) values (r.device_id, 'start', 'auto');
  insert into events (device_id, kind, level, message, ref_id)
  values (r.device_id, 'auto_ok', 'info',
    format('Nyala otomatis DISETUJUI dari %s. Pompa dinyalakan %s Hz.', p_by, s.auto_freq), p_id);
  return 'Disetujui. Pompa dinyalakan.';
end $$;
revoke execute on function decide_auto_internal(bigint,boolean,text) from public, anon, authenticated;

create or replace function decide_auto(p_device text, p_pin text, p_id bigint, p_ok boolean) returns text
language plpgsql security definer set search_path = public as $$
declare ok text;
begin
  ok := check_pin(p_pin);
  if ok <> 'ok' then return ok; end if;
  if not exists (select 1 from auto_requests where id = p_id and device_id = p_device) then
    return 'Permintaan tidak ditemukan';
  end if;
  return decide_auto_internal(p_id, p_ok, 'web');
end $$;

-- ---------- Fungsi untuk ESP32 ----------
create or replace function device_settings(p_device text, p_key text) returns json
language plpgsql security definer set search_path = public as $$
declare result json;
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;
  select json_build_object('mode', mode, 'on', level_on, 'off', level_off, 'dry', level_dry,
    'freq', auto_freq, 'genset', power_source = 'genset', 'dryp', dry_protect)
  into result from settings where device_id = p_device;
  return result;
end $$;

-- ESP32 meminta izin nyala. Jawaban: pending / approved / cooldown / manual / created.
create or replace function request_auto(p_device text, p_key text, p_level real) returns text
language plpgsql security definer set search_path = public as $$
declare s settings; r auto_requests; new_id bigint;
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;
  select * into s from settings where device_id = p_device;
  if s.mode <> 'auto' then return 'manual'; end if;

  update auto_requests set status = 'expired', decided_at = now()
  where device_id = p_device and status = 'pending' and created_at < now() - interval '10 minutes';

  select * into r from auto_requests where device_id = p_device order by id desc limit 1;
  if found then
    if r.status = 'pending' then return 'pending'; end if;
    if r.status = 'approved' and r.decided_at > now() - interval '2 minutes' then return 'approved'; end if;
    if r.status in ('rejected','cancelled') and r.decided_at > now() - interval '10 minutes' then return 'cooldown'; end if;
  end if;

  insert into auto_requests (device_id, level_m) values (p_device, p_level) returning id into new_id;
  insert into events (device_id, kind, level, message, ref_id)
  values (p_device, 'auto_request', 'warn',
    format('Air %s m (batas nyala %s m). Nyalakan pompa %s Hz? Konfirmasi dalam 10 menit.',
      round(p_level::numeric, 2), s.level_on, s.auto_freq), new_id);
  return 'created';
end $$;

-- ESP32 mencatat kejadian lokal (mati otomatis, proteksi kering).
create or replace function log_event(p_device text, p_key text, p_kind text, p_level text, p_message text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;
  if p_kind not in ('auto_stop','dry_stop','dry_block','boot','radar_lost') then raise exception 'jenis tidak dikenal'; end if;
  insert into events (device_id, kind, level, message)
  values (p_device, p_kind, case when p_level in ('info','warn','danger') then p_level else 'info' end, left(p_message, 300));
end $$;

-- Kirim data sensor (versi baru: ada frekuensi jaringan, jam jalan, sumber listrik).
create or replace function ingest_reading(p_device text, p_key text, p_data jsonb)
returns json
language plpgsql security definer set search_path = public as $$
declare r readings; result json; gen boolean;
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;
  select power_source = 'genset' into gen from settings where device_id = p_device;

  r := jsonb_populate_record(null::readings, p_data);
  insert into readings (device_id, water_level_m, rain_total_mm, pressure_bar, vib_mms,
    temp_c, voltage_v, current_a, power_kw, energy_kwh, pf, inv_running, inv_freq_hz,
    pv_v, pv_a, batt_v, batt_a, load_a, batt_soc, grid_hz, run_hours, on_genset)
  values (p_device, r.water_level_m, r.rain_total_mm, r.pressure_bar, r.vib_mms,
    r.temp_c, r.voltage_v, r.current_a, r.power_kw, r.energy_kwh, r.pf,
    r.inv_running, r.inv_freq_hz,
    r.pv_v, r.pv_a, r.batt_v, r.batt_a, r.load_a, r.batt_soc, r.grid_hz, r.run_hours, coalesce(gen, false));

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

-- ---------- Ringkasan energi per hari (WIB) ----------
create or replace function energy_daily(p_device text, p_days int default 35)
returns table (day date, kwh double precision, kwh_genset double precision, saved_kwh double precision,
  run_h double precision, pv_kwh double precision, pf_avg double precision, v_avg double precision,
  v_min double precision, v_max double precision, hz_avg double precision, starts bigint,
  level_max double precision, run_hours_end double precision)
language sql stable security definer set search_path = public as $$
  with r as (
    select ts, energy_kwh, power_kw, inv_running, inv_freq_hz, on_genset, pv_v, pv_a, pf, voltage_v,
      grid_hz, water_level_m, run_hours,
      lag(ts) over w as pts, lag(energy_kwh) over w as pe, lag(inv_running) over w as prun
    from readings
    where device_id = p_device
      and ts >= (((now() at time zone 'Asia/Jakarta')::date - (least(greatest(p_days,1),400) - 1))::timestamp at time zone 'Asia/Jakarta')
    window w as (order by ts)
  ), d as (
    select (ts at time zone 'Asia/Jakarta')::date as day, *,
      case when pe is not null and energy_kwh >= pe and energy_kwh - pe < 50 then energy_kwh - pe else 0 end as de,
      coalesce(least(extract(epoch from ts - pts), 60), 0) as dt
    from r
  )
  select day,
    sum(de),
    coalesce(sum(de) filter (where on_genset), 0),
    sum(case when inv_running and inv_freq_hz between 15 and 49.5 and power_kw > 0
             then power_kw * ((50 / inv_freq_hz) ^ 3 - 1) * dt / 3600 else 0 end),
    sum(case when inv_running then dt else 0 end) / 3600,
    coalesce(sum(greatest(pv_v * pv_a, 0) * dt) / 3.6e6, 0),
    avg(pf) filter (where inv_running and pf > 0),
    avg(voltage_v), min(voltage_v), max(voltage_v), avg(grid_hz),
    count(*) filter (where inv_running and prun is false),
    max(water_level_m),
    max(run_hours)
  from d group by day order by day
$$;
grant execute on function energy_daily(text,int) to anon, authenticated;

-- ---------- Pemeriksa peringatan (dijalankan tiap menit oleh pg_cron) ----------
create or replace function set_alert(p_device text, p_key text, p_on boolean, p_level text, p_msg_on text, p_msg_off text)
returns void language plpgsql security definer set search_path = public as $$
declare a alert_state;
begin
  select * into a from alert_state where device_id = p_device and key = p_key for update;
  if not found then
    insert into alert_state (device_id, key, active) values (p_device, p_key, false) returning * into a;
  end if;
  if p_on and not a.active then
    update alert_state set active = true, since = now() where device_id = p_device and key = p_key;
    insert into events (device_id, kind, level, message) values (p_device, 'alarm', p_level, p_msg_on);
  elsif not p_on and a.active then
    update alert_state set active = false, since = now() where device_id = p_device and key = p_key;
    if p_msg_off is not null then
      insert into events (device_id, kind, level, message) values (p_device, 'normal', 'info', p_msg_off);
    end if;
  end if;
end $$;
revoke execute on function set_alert(text,text,boolean,text,text,text) from public, anon, authenticated;

create or replace function check_alerts() returns void
language plpgsql security definer set search_path = public as $$
declare d record; s settings; last readings; v_lvl real; v_vib real; v_tmp real; v_pf real; v_volt real; n int;
  hrs double precision; left_h double precision;
begin
  for d in select id from devices loop
    select * into s from settings where device_id = d.id;
    if not found then continue; end if;
    select * into last from readings where device_id = d.id order by ts desc limit 1;
    if not found then continue; end if;

    perform set_alert(d.id, 'offline', last.ts < now() - interval '2 minutes', 'danger',
      'Perangkat OFFLINE: tidak ada data sejak ' || to_char(last.ts at time zone 'Asia/Jakarta', 'HH24:MI') || ' WIB',
      'Perangkat online kembali');
    if last.ts < now() - interval '2 minutes' then continue; end if;

    select water_level_m into v_lvl from readings
    where device_id = d.id and ts > now() - interval '2 minutes' and water_level_m is not null
    order by ts desc limit 1;
    perform set_alert(d.id, 'radar', v_lvl is null, 'warn',
      'Sensor tinggi air tidak mengirim data (2 menit). Mode otomatis tidak bisa bekerja.',
      'Sensor tinggi air normal kembali');
    perform set_alert(d.id, 'water', coalesce(v_lvl >= s.level_alarm, false), 'danger',
      format('BAHAYA BANJIR: tinggi air %s m (batas bahaya %s m)', round(v_lvl::numeric, 2), s.level_alarm),
      'Tinggi air turun di bawah batas bahaya');

    select avg(vib_mms), max(temp_c) into v_vib, v_tmp from readings
    where device_id = d.id and ts > now() - interval '5 minutes';
    perform set_alert(d.id, 'vib', coalesce(v_vib >= s.vib_alarm, false), 'danger',
      format('Getaran %s mm/s melewati batas %s mm/s (ISO 10816-1 zona D). Cek pompa.', round(v_vib::numeric, 2), s.vib_alarm),
      'Getaran kembali di bawah batas');
    perform set_alert(d.id, 'temp', coalesce(v_tmp >= s.temp_alarm, false), 'danger',
      format('Suhu motor %s °C melewati batas %s °C.', round(v_tmp::numeric, 1), s.temp_alarm),
      'Suhu motor kembali normal');

    select avg(pf), count(*) into v_pf, n from readings
    where device_id = d.id and ts > now() - interval '10 minutes' and inv_running and pf > 0;
    perform set_alert(d.id, 'pf', n >= 20 and coalesce(v_pf < 0.85, false), 'warn',
      format('Faktor daya (cos φ) rendah: %s, di bawah 0,85.', round(v_pf::numeric, 2)),
      'Faktor daya kembali normal');

    select avg(voltage_v) into v_volt from readings
    where device_id = d.id and ts > now() - interval '5 minutes' and voltage_v > 50;
    perform set_alert(d.id, 'volt', coalesce(v_volt < 198 or v_volt > 231, false), 'warn',
      format('Tegangan %s V di luar batas 198-231 V (220 V -10%%/+5%%).', round(v_volt::numeric, 0)),
      'Tegangan kembali normal');

    select run_hours into hrs from readings where device_id = d.id and run_hours is not null order by ts desc limit 1;
    left_h := s.service_interval_h - (coalesce(hrs, 0) - s.last_service_hours);
    perform set_alert(d.id, 'service', hrs is not null and left_h <= 0, 'warn',
      format('Jadwal servis sudah tiba (%s jam jalan sejak servis terakhir).', round((hrs - s.last_service_hours)::numeric, 0)),
      null);

    -- Permintaan nyala yang tidak dijawab 10 menit.
    with x as (
      update auto_requests set status = 'expired', decided_at = now()
      where device_id = d.id and status = 'pending' and created_at < now() - interval '10 minutes'
      returning id
    )
    insert into events (device_id, kind, level, message, ref_id)
    select d.id, 'auto_expired', 'warn', 'Permintaan nyala otomatis tidak dijawab 10 menit, kedaluwarsa. Akan ditanyakan lagi jika air masih tinggi.', id from x;
  end loop;
end $$;
revoke execute on function check_alerts() from public, anon, authenticated;

-- Ringkasan harian (dikirim pukul 07.00 WIB).
create or replace function daily_summary() returns void
language plpgsql security definer set search_path = public as $$
declare d record; s settings; e record; cost double precision;
begin
  for d in select id from devices loop
    select * into s from settings where device_id = d.id;
    select * into e from energy_daily(d.id, 2) where day = (now() at time zone 'Asia/Jakarta')::date - 1;
    if not found then continue; end if;
    cost := (e.kwh - e.kwh_genset) * s.tariff_rp + e.kwh_genset * s.genset_l_per_kwh * s.diesel_rp;
    insert into events (device_id, kind, level, message) values (d.id, 'daily', 'info', format(
      'Ringkasan kemarin: energi %s kWh, biaya ± Rp%s, pompa jalan %s jam (%s kali start), air tertinggi %s m.',
      replace(round(coalesce(e.kwh,0)::numeric, 2)::text, '.', ','), replace(to_char(round(cost::numeric), 'FM999,999,999,990'), ',', '.'),
      round(coalesce(e.run_h,0)::numeric, 1), e.starts, coalesce(round(e.level_max::numeric, 2)::text, '-')));
  end loop;
end $$;
revoke execute on function daily_summary() from public, anon, authenticated;

-- ---------- Hak akses ----------
grant execute on function set_settings(text,text,jsonb) to anon;
grant execute on function mark_service(text,text,text) to anon;
grant execute on function decide_auto(text,text,bigint,boolean) to anon;
grant execute on function device_settings(text,text) to anon;
grant execute on function request_auto(text,text,real) to anon;
grant execute on function log_event(text,text,text,text,text) to anon;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function decide_auto_internal(bigint,boolean,text) to service_role;
    grant execute on function energy_daily(text,int) to service_role;
    grant select on readings, settings, events, auto_requests, commands to service_role;
  end if;
end $$;

-- ---------- Web diberi tahu langsung ----------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['events','auto_requests','settings'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ---------- Jadwal otomatis (pg_cron): cek peringatan tiap menit, ringkasan 07.00 WIB ----------
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('allsight-alerts', '* * * * *', 'select public.check_alerts()');
    perform cron.schedule('allsight-daily', '0 0 * * *', 'select public.daily_summary()');   -- 00.00 UTC = 07.00 WIB
  else
    raise notice 'pg_cron tidak tersedia: peringatan otomatis tidak terjadwal';
  end if;
end $$;
