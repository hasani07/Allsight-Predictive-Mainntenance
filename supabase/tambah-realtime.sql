-- ALLSIGHT: perintah cepat + update web langsung. Jalankan sekali di Supabase > SQL Editor.
-- Aman dijalankan ulang, data lama tidak dihapus.

-- ESP32 mengecek perintah tiap 1 detik tanpa menyimpan data sensor.
create or replace function take_commands(p_device text, p_key text)
returns json
language plpgsql security definer set search_path = public as $$
declare result json;
begin
  if not device_ok(p_device, p_key) then raise exception 'unauthorized'; end if;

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
grant execute on function take_commands(text,text) to anon;

-- Web diberi tahu langsung saat ada data atau perubahan status perintah.
do $$
declare t text;
begin
  foreach t in array array['readings','commands'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
