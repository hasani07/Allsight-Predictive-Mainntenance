-- ALLSIGHT: tambahan data panel surya (EPEVER). Jalankan sekali di Supabase > SQL Editor.
-- Aman dijalankan ulang, data lama tidak dihapus.
alter table readings
  add column if not exists pv_v real,
  add column if not exists pv_a real,
  add column if not exists batt_v real,
  add column if not exists batt_a real,
  add column if not exists load_a real,
  add column if not exists batt_soc real;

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
