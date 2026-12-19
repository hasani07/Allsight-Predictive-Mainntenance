# ALLSIGHT: memasang fitur baru (energi, servis, mode otomatis, Telegram)

Urutan pengerjaan: database dulu, lalu web, lalu ESP32, terakhir Telegram.

## 1. Database (wajib)
1. Supabase > **SQL Editor** > New query.
2. Tempel seluruh isi `tambah-fitur.sql`, klik **Run**.
3. Kalau muncul pesan *pg_cron tidak tersedia*: buka **Database > Extensions**, aktifkan **pg_cron**,
   lalu jalankan `tambah-fitur.sql` sekali lagi. pg_cron menjalankan pemeriksa peringatan tiap menit
   dan ringkasan harian pukul 07.00 WIB.

File ini aman dijalankan ulang. Data lama tidak dihapus.

## 2. Web
Upload isi zip ke GitHub seperti biasa (tanpa `config.js`). Setelah Vercel selesai, buka web, Ctrl+F5.
Menu baru: **Energi**, **Servis**, **Atur**. Semua pengaturan diubah di menu Atur dengan PIN.

## 3. ESP32
Di `allsight_esp32.ino`:
1. Isi `MOUNT_HEIGHT_M` = tinggi sensor radar dari dasar saluran (meter, ukur pakai meteran).
2. Upload, cek angka tinggi air di web sudah benar.
3. Baru ubah `LEVEL_CALIBRATED = true` lalu upload lagi.
   Selama masih `false`, mode otomatis **tidak bekerja**,
   karena tinggi air yang salah akan membuat keputusan yang salah.
   Proteksi pompa kering diatur terpisah di menu Atur (bawaan MATI).
4. Opsional: isi jam jalan pompa yang sudah ada lewat Serial Monitor, contoh `jam 1520`.

## 4. Telegram
### a. Buat bot
1. Di Telegram, buka **@BotFather**, kirim `/newbot`, ikuti petunjuk.
2. Simpan token yang diberikan. **Jangan kirim token ke chat mana pun** dan jangan taruh di GitHub.

### b. Buat Edge Function
1. Supabase > **Edge Functions** > **Deploy a new function** > **Via Editor**.
2. Nama: `allsight-telegram` (harus persis).
3. Hapus isi contoh, tempel seluruh isi `functions/allsight-telegram/index.ts`, klik **Deploy**.
4. Buka pengaturan fungsi itu, **matikan "Verify JWT"** (Enforce JWT verification).
   Telegram dan database tidak mengirim JWT, keamanan memakai kode rahasia sendiri.

### c. Isi secret
Supabase > **Edge Functions** > **Secrets**, tambahkan:

| Nama | Isi |
|---|---|
| `TELEGRAM_BOT_TOKEN` | token dari BotFather |
| `TG_WEBHOOK_SECRET` | teks acak buatan sendiri, huruf dan angka, minimal 20 karakter |
| `HOOK_SECRET` | dari langkah d |
| `TELEGRAM_CHAT_ID` | dari langkah f |

### d. Hubungkan database ke bot
1. SQL Editor: jalankan `tambah-telegram.sql`.
2. Hasilnya satu baris kode panjang. Salin ke secret `HOOK_SECRET`.

### e. Daftarkan webhook (sekali saja)
Buka di browser (ganti `<HOOK_SECRET>`):
```
https://jsicbviwulkkrjesrqpx.supabase.co/functions/v1/allsight-telegram?setup=<HOOK_SECRET>
```
Harus muncul `"ok":true` dan `"token_ada":true`.
Kalau `"kunci_supabase_ada":false`, tambahkan secret `SERVICE_KEY` berisi secret key dari
Project Settings > API Keys (hanya di Edge Function, **jangan** di web atau ESP32).

### f. Isi chat ID
1. Kirim `/id` ke bot Anda. Bot membalas angka chat ID.
2. Isi angka itu ke secret `TELEGRAM_CHAT_ID`.
3. Kirim `/status`. Bot membalas kondisi terkini.

Bot hanya menjawab chat ID ini. Orang lain tidak bisa menekan tombol Nyalakan.

## Yang dikirim ke Telegram
- Permintaan nyala otomatis, dengan tombol **Nyalakan / Tolak**
- Pompa mati otomatis, proteksi pompa kering, perintah gagal
- Bahaya banjir, getaran/suhu lewat batas, cos φ rendah, tegangan di luar 198–231 V
- Perangkat offline / online kembali, sensor tinggi air tidak terbaca
- Jadwal servis tiba, pengaturan diubah, ringkasan harian 07.00 WIB

## Cara kerja mode otomatis
1. Air ≥ batas nyala → ESP32 minta izin → muncul di web (banner) dan Telegram (tombol).
2. Disetujui (PIN di web, atau tombol Telegram) → pompa jalan dengan frekuensi otomatis.
3. Tidak dijawab 10 menit → kedaluwarsa, ditanyakan lagi kalau air masih tinggi.
   Ditolak → tidak ditanya lagi selama 10 menit.
4. Air ≤ batas mati → ESP32 mematikan pompa sendiri (tanpa konfirmasi).
5. Proteksi pompa kering (bawaan MATI, nyalakan di menu Atur): air ≤ batas kering → pompa dihentikan
   dan dilarang jalan, di mode manual juga.

Langkah 4 dan 5 dijalankan ESP32, jadi tetap bekerja walau internet putus.
Tombol STOP di web dan mode otomatis bukan pengganti emergency stop fisik di panel.
