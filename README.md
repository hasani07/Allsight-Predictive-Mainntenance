# ALLSIGHT Web

Dashboard monitoring + prediksi banjir + predictive maintenance + kontrol inverter.
HTML/JS biasa, tanpa proses build.

## Coba di laptop
Buka `index.html` di browser (perlu internet untuk pustaka grafik). Selama `config.js`
belum diisi, web berjalan dalam **MODE DEMO** dengan data simulasi.

## Sambungkan Supabase
1. Buat project di supabase.com.
2. SQL Editor: ganti `GANTI-DENGAN-KUNCI-ACAK-PANJANG` di `supabase/schema.sql`, lalu jalankan.
   Simpan kunci itu untuk kode ESP32. Jangan unggah kunci aslinya ke GitHub.
3. Di baris terakhir `schema.sql`, ganti `GANTI-PIN` dengan PIN 6 angka (di SQL Editor saja).
4. Project Settings > API: salin URL dan kunci anon/publishable ke `config.js`.

Semua orang bisa melihat data. Jalankan, Stop, dan atur frekuensi memerlukan PIN.

## Fitur energi, servis, mode otomatis, Telegram
Lihat `supabase/PANDUAN-FITUR-BARU.md`. Ringkasnya: jalankan `supabase/tambah-fitur.sql`,
lalu (opsional) bot Telegram lewat `supabase/functions/allsight-telegram` + `supabase/tambah-telegram.sql`.

## Deploy ke Vercel
Unggah folder ini ke repo GitHub, lalu di vercel.com: Add New > Project > import repo.
Framework Preset: **Other**. Build Command kosong. Klik Deploy.
(Atau lewat terminal di folder ini: `npx vercel --prod`.)

## Kontrak data untuk ESP32
`POST {SUPABASE_URL}/rest/v1/rpc/ingest_reading`
Header: `apikey: <anon key>`, `Content-Type: application/json`

```json
{"p_device":"rumah-pompa-1","p_key":"<kunci>","p_data":{
 "water_level_m":1.23,"rain_total_mm":4.5,"pressure_bar":2.1,"vib_mms":0.8,"temp_c":44,
 "voltage_v":224,"current_a":2.1,"power_kw":0.42,"energy_kwh":12.5,"pf":0.85,
 "inv_running":true,"inv_freq_hz":40}}
```
Balasan: daftar perintah, misalnya `[{"id":7,"action":"set_freq","value":35}]`.
Setelah dijalankan: `POST .../rpc/ack_command`
dengan `{"p_device":"...","p_key":"...","p_id":7,"p_ok":true}`.

Kirim data tiap 5 detik (web menganggap offline setelah 30 detik tanpa data).

## Catatan
- Prediksi memakai tren linier dan ambang batas, belum machine learning.
  Ambang di `config.js` adalah nilai awal dan harus dikalibrasi di lapangan.
- Data bertambah sekitar 17 ribu baris per hari pada interval 5 detik; hapus data lama berkala.
- Keselamatan motor (E-stop fisik, saklar Lokal/Remote, proteksi dry run dan beban lebih)
  harus ada di panel dan ESP32, tidak boleh bergantung pada web.
