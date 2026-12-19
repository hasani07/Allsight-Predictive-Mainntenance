// ALLSIGHT: bot Telegram (Supabase Edge Function "allsight-telegram").
// Secret yang perlu diisi di Supabase > Edge Functions > Secrets:
//   TELEGRAM_BOT_TOKEN  token dari @BotFather
//   TELEGRAM_CHAT_ID    chat ID Anda (kirim /id ke bot untuk melihatnya)
//   HOOK_SECRET         hasil tambah-telegram.sql
//   TG_WEBHOOK_SECRET   teks acak bebas (huruf/angka, 20+ karakter)
// SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY sudah disediakan Supabase.

const env = (k: string) => Deno.env.get(k) ?? "";
const TOKEN = env("TELEGRAM_BOT_TOKEN");
const CHAT = env("TELEGRAM_CHAT_ID");
const HOOK = env("HOOK_SECRET");
const TG_SECRET = env("TG_WEBHOOK_SECRET");
const SB_URL = env("SUPABASE_URL");
const SB_KEY = env("SERVICE_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
const WEB_URL = env("WEB_URL") || "https://allsight-predictive-maintenance.vercel.app";

function sbHeaders(): HeadersInit {
  const h: Record<string, string> = { apikey: SB_KEY, "Content-Type": "application/json" };
  if (SB_KEY.startsWith("eyJ")) h.Authorization = `Bearer ${SB_KEY}`;
  return h;
}
async function sbGet(path: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${await r.text()}`);
  return r.json();
}
async function sbRpc(fn: string, args: unknown) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: sbHeaders(), body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${await r.text()}`);
  return r.json();
}
async function tg(method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return r.json();
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const time = (ts: string) =>
  new Date(ts).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const num = (v: unknown, d = 1) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? "–" : Number(v).toLocaleString("id-ID", { minimumFractionDigits: d, maximumFractionDigits: d });
const rp = (v: number) => "Rp" + Math.round(v).toLocaleString("id-ID");
const ok = (v: unknown) => v !== null && v !== undefined && Number.isFinite(Number(v));
const enc = encodeURIComponent;
const DEF = { level_on: 2, level_off: 1, level_dry: 0.3, level_alarm: 2.5, vib_alarm: 4.5, temp_alarm: 100,
  tariff_rp: 1699.53, diesel_rp: 6800, genset_l_per_kwh: 0.35, service_interval_h: 2000, last_service_hours: 0 };

function rainClass(mm: number) {          // intensitas per jam, kategori BMKG (sama dengan web)
  if (mm > 20) return "sangat lebat";
  if (mm > 10) return "lebat";
  if (mm > 5) return "sedang";
  if (mm >= 0.5) return "ringan";
  return "tidak hujan";
}

// ---------- Notifikasi kejadian ----------
const KIND: Record<string, [string, string]> = {
  // judul, arti / tindakan untuk orang awam
  auto_request: ["🟠 POMPA MINTA DINYALAKAN", "Air sudah melewati batas nyala. Tekan <b>Nyalakan pompa</b> bila setuju, atau <b>Tolak</b>.\n⚠️ Pastikan tidak ada orang yang sedang bekerja di dekat pompa. Bila tidak dijawab 10 menit, permintaan batal dan ditanyakan lagi bila air masih tinggi."],
  auto_ok: ["✅ POMPA DINYALAKAN", "Permintaan nyala disetujui. Pompa akan mati sendiri saat air turun ke batas mati."],
  auto_no: ["⛔ NYALA DITOLAK", "Pompa tidak dinyalakan. Sistem tidak bertanya lagi selama 10 menit."],
  auto_expired: ["⌛ PERMINTAAN KEDALUWARSA", "Tidak ada yang menjawab dalam 10 menit. Bila air masih tinggi, sistem akan bertanya lagi."],
  auto_stop: ["🟢 POMPA MATI OTOMATIS", "Air sudah surut sampai batas mati, pompa dimatikan supaya hemat listrik dan tidak menyedot kering."],
  dry_stop: ["🔴 PROTEKSI POMPA KERING", "Air terlalu rendah, pompa dihentikan supaya tidak rusak karena berputar tanpa air."],
  dry_block: ["🟠 PERINTAH JALAN DITOLAK", "Air terlalu rendah untuk menyalakan pompa. Tunggu air naik."],
  command: ["ℹ️ PERINTAH POMPA", "Ada perintah dari dashboard web."],
  command_failed: ["🔴 PERINTAH GAGAL", "Inverter tidak menjalankan perintah. Cek lampu error di inverter, kabel RS485, dan listrik panel."],
  settings: ["⚙️ PENGATURAN DIUBAH", "Pengaturan sistem diubah lewat dashboard web."],
  service: ["🔧 SERVIS DICATAT", "Hitungan jam servis berikutnya dimulai dari nol."],
  daily: ["📊 RINGKASAN HARIAN", "Rekap pemakaian pompa kemarin."],
  normal: ["🟢 KEMBALI NORMAL", "Kondisi yang tadi diperingatkan sudah normal lagi."],
  boot: ["ℹ️ PERANGKAT", ""],
  radar_lost: ["🟠 SENSOR AIR", "Sensor tinggi air tidak terbaca. Mode otomatis tidak bisa bekerja sampai sensor normal."],
};
function alarmHelp(msg: string): string {
  const m = msg.toLowerCase();
  if (m.includes("offline")) return "Alat di rumah pompa tidak mengirim data. Kemungkinan listrik panel mati, WiFi putus, atau ESP32 macet. Cek ke lokasi.";
  if (m.includes("banjir")) return "Air sudah di level bahaya. Pastikan pompa berjalan dan siapkan langkah darurat banjir.";
  if (m.includes("getaran")) return "Pompa bergetar berlebihan, tanda bearing aus, poros tidak lurus, atau ada benda tersangkut. Sebaiknya matikan dan periksa.";
  if (m.includes("suhu")) return "Motor terlalu panas. Cek kipas motor, beban, dan tegangan. Matikan bila terus naik.";
  if (m.includes("faktor daya")) return "Listrik terpakai kurang efisien. Tidak berbahaya langsung, tapi perlu dicek teknisi.";
  if (m.includes("tegangan")) return "Tegangan listrik tidak normal. Motor bisa panas atau inverter berhenti sendiri.";
  if (m.includes("servis")) return "Sudah waktunya perawatan rutin pompa (pelumasan bearing, cek baut dan saringan).";
  if (m.includes("sensor tinggi air")) return "Radar tidak mengirim data. Cek kabel dan listrik sensor radar.";
  return "Mohon dicek.";
}

async function latestLine() {
  try {
    const [r] = await sbGet("readings?select=ts,water_level_m,inv_running,inv_freq_hz&order=ts.desc&limit=1");
    if (!r) return "";
    return `\n\n<b>Kondisi sekarang:</b> air ${num(r.water_level_m, 2)} m, pompa ${r.inv_running ? `JALAN ${num(r.inv_freq_hz, 0)} Hz` : "BERHENTI"}`;
  } catch { return ""; }
}

// Kejadian baru dari database → pesan Telegram.
async function sendEvent(id: number) {
  const [e] = await sbGet(`events?id=eq.${id}&select=*`);
  if (!e) return;
  const icon = e.level === "danger" ? "🔴" : e.level === "warn" ? "🟠" : "🟢";
  const [title, help] = e.kind === "alarm"
    ? [`${icon} ${e.level === "danger" ? "BAHAYA" : "PERINGATAN"}`, alarmHelp(e.message)]
    : KIND[e.kind] ?? [`${icon} ALLSIGHT`, ""];
  const text = `<b>${title}</b>\n${esc(e.message)}` + (help ? `\n\n<i>Artinya:</i> ${help}` : "") +
    (["auto_request", "alarm", "auto_stop", "dry_stop", "command_failed"].includes(e.kind) ? await latestLine() : "") +
    `\n\n🕒 ${time(e.ts)} WIB · Rumah pompa ${esc(e.device_id)}\nKetik /menu untuk menu tombol.`;
  const body: Record<string, unknown> = { chat_id: CHAT, text, parse_mode: "HTML", disable_web_page_preview: true };
  const menuRow = [{ text: "🏠 Menu", callback_data: "n:home" }, { text: "📋 Status lengkap", callback_data: "n:full" }];
  body.reply_markup = e.kind === "auto_request" && e.ref_id
    ? { inline_keyboard: [[
        { text: "✅ Nyalakan pompa", callback_data: `ok:${e.ref_id}` },
        { text: "❌ Tolak", callback_data: `no:${e.ref_id}` },
      ], menuRow] }
    : { inline_keyboard: [menuRow] };
  await tg("sendMessage", body);
}

// ---------- Data untuk laporan ----------
async function loadCtx() {
  const [r] = await sbGet("readings?select=*&order=ts.desc&limit=1");
  if (!r) return null;
  const dev = r.device_id;
  const [sRow] = await sbGet(`settings?device_id=eq.${enc(dev)}&select=*`);
  const pend = await sbGet(`auto_requests?device_id=eq.${enc(dev)}&status=eq.pending&select=id,level_m,created_at&order=id.desc&limit=1`);
  const since = new Date(Date.now() - 60 * 60e3).toISOString();
  const hist: any[] = await sbGet(`readings?device_id=eq.${enc(dev)}&ts=gte.${enc(since)}&select=ts,water_level_m,rain_total_mm&order=ts.asc&limit=1500`);
  let daily: any[] = [];
  try { daily = await sbRpc("energy_daily", { p_device: dev, p_days: 35 }); } catch { /* boleh kosong */ }
  return { r, dev, sRow, s: { ...DEF, ...(sRow ?? {}) }, pend: pend[0] ?? null, hist, daily };
}

// Semua bagian laporan dalam bahasa awam. Masalah dikumpulkan di "issues".
function build(c: any) {
  const { r, s, sRow, pend, hist, daily } = c;
  const issues: string[] = [];
  const age = (Date.now() - new Date(r.ts).getTime()) / 1000;
  const online = age <= 120;
  const head = online ? `🟢 Alat online, data ${Math.round(age)} detik lalu`
    : `🔴 <b>Alat OFFLINE</b>: data terakhir ${time(r.ts)} WIB. Angka di bawah bukan kondisi sekarang.`;
  if (!online) issues.push("Alat tidak mengirim data. Cek listrik panel dan WiFi.");

  // Air
  const lvl = ok(r.water_level_m) ? Number(r.water_level_m) : null;
  const lv = hist.filter((x: any) => ok(x.water_level_m));
  let trend = "";
  if (lv.length > 20) {
    const t0 = new Date(lv[0].ts).getTime(), t1 = new Date(lv[lv.length - 1].ts).getTime();
    const h0 = lv.slice(0, 5).reduce((a: number, x: any) => a + Number(x.water_level_m), 0) / 5;
    const h1 = lv.slice(-5).reduce((a: number, x: any) => a + Number(x.water_level_m), 0) / 5;
    const perH = (h1 - h0) / Math.max((t1 - t0) / 3600e3, 0.1);
    trend = Math.abs(perH) < 0.02 ? "stabil" : `${perH > 0 ? "naik" : "turun"} ± ${num(Math.abs(perH) * 100, 0)} cm/jam`;
  }
  let airTxt = "tidak terbaca", airIcon = "⚪";
  if (lvl != null) {
    if (lvl >= s.level_alarm) { airTxt = "BAHAYA"; airIcon = "🔴"; issues.push(`Air ${num(lvl, 2)} m sudah di level bahaya.`); }
    else if (lvl >= s.level_on) { airTxt = "TINGGI, perlu dipompa"; airIcon = "🟠"; }
    else if (lvl <= s.level_off) { airTxt = "rendah, aman"; airIcon = "🟢"; }
    else { airTxt = "normal"; airIcon = "🟢"; }
  }
  const air = [`<b>🌊 Tinggi air</b>`,
    `${airIcon} <b>${num(lvl, 2)} m</b>, ${airTxt}${trend ? `, ${trend}` : ""}`,
    `Batas: pompa nyala ${num(s.level_on, 2)} m · bahaya ${num(s.level_alarm, 2)} m`];
  const rn = hist.filter((x: any) => ok(x.rain_total_mm));
  const hujan: string[] = [];
  if (rn.length > 1) {
    const mm = Math.max(0, Number(rn[rn.length - 1].rain_total_mm) - Number(rn[0].rain_total_mm));
    hujan.push(`<b>🌧️ Hujan 1 jam terakhir</b>`, `${mm >= 10 ? "🟠" : "🟢"} ${num(mm, 1)} mm (${rainClass(mm)})`);
  }

  // Pompa
  const run = !!r.inv_running;
  const pompa = [`<b>⚙️ Pompa</b>`,
    run ? `🟢 <b>JALAN</b> ${num(r.inv_freq_hz, 0)} Hz (${num(Number(r.inv_freq_hz) / 50 * 100, 0)}% kecepatan penuh)` : `⚪ <b>BERHENTI</b>`,
    sRow?.mode === "auto"
      ? `Mode <b>OTOMATIS</b>: minta izin nyala saat air ≥ ${num(s.level_on, 2)} m, mati sendiri saat ≤ ${num(s.level_off, 2)} m`
      : `Mode <b>MANUAL</b>: pompa hanya dinyalakan dari dashboard`];
  if (pend) { pompa.push(`⚠️ Ada permintaan nyala (air ${num(pend.level_m, 2)} m) yang <b>menunggu jawaban</b>.`); issues.push("Ada permintaan nyala pompa yang belum dijawab."); }
  if (run && ok(r.pressure_bar) && Number(r.pressure_bar) < 0.5) {
    pompa.push(`🟠 Tekanan pipa ${num(r.pressure_bar, 2)} bar: pompa berputar tapi air mungkin tidak terpompa`);
    issues.push("Tekanan pipa rendah saat pompa jalan (cek saringan, udara di pipa, atau impeler).");
  } else if (run && ok(r.pressure_bar)) pompa.push(`🟢 Tekanan pipa ${num(r.pressure_bar, 2)} bar, air terpompa normal`);

  // Mesin
  const cd = Number(s.vib_alarm), ab = cd * 0.158, bc = cd * 0.4;     // rasio zona ISO 10816-1 kelas I
  const mesin = [`<b>🩺 Kesehatan mesin</b>`];
  if (ok(r.vib_mms)) {
    const v = Number(r.vib_mms);
    const [z, t] = v < ab ? ["🟢", "sangat baik"] : v < bc ? ["🟢", "normal"] : v < cd ? ["🟠", "mulai kasar, perlu dijadwalkan cek"] : ["🔴", "BERBAHAYA, sebaiknya matikan dan periksa"];
    mesin.push(`${z} Getaran ${num(v, 2)} mm/s: ${t}`);
    if (v >= bc) issues.push(`Getaran ${num(v, 2)} mm/s ${v >= cd ? "berbahaya" : "di atas normal"}.`);
  }
  if (ok(r.temp_c)) {
    const tc = Number(r.temp_c), ta = Number(s.temp_alarm);
    const [z, t] = tc >= ta ? ["🔴", "TERLALU PANAS"] : tc >= ta - 20 ? ["🟠", "hangat, pantau"] : ["🟢", "normal"];
    mesin.push(`${z} Suhu motor ${num(tc, 1)} °C: ${t} (batas ${num(ta, 0)} °C)`);
    if (tc >= ta - 20) issues.push(`Suhu motor ${num(tc, 1)} °C ${tc >= ta ? "terlalu panas" : "mendekati batas"}.`);
  }
  if (mesin.length === 1) mesin.push("Sensor getaran/suhu belum mengirim data.");

  // Listrik
  const listrik = [`<b>⚡ Listrik</b> (${sRow?.power_source === "genset" ? "dari GENSET" : "dari PLN"})`];
  if (ok(r.voltage_v)) {
    const v = Number(r.voltage_v), good = v >= 198 && v <= 231;
    listrik.push(`${good ? "🟢" : "🔴"} Tegangan ${num(v, 0)} V: ${good ? "normal" : "di luar batas aman 198–231 V"}`);
    if (!good) issues.push(`Tegangan ${num(v, 0)} V tidak normal.`);
  }
  if (run && ok(r.pf)) {
    const pf = Number(r.pf);
    listrik.push(`${pf >= 0.85 ? "🟢" : "🟠"} Faktor daya (cos φ) ${num(pf, 2)}: ${pf >= 0.85 ? "efisien" : "kurang efisien (batas PLN 0,85)"}`);
  }
  if (ok(r.power_kw)) listrik.push(`Daya terpakai sekarang ${num(r.power_kw, 2)} kW`);

  // Biaya
  const biaya: string[] = [];
  if (daily.length) {
    const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const cost = (d: any) => (Number(d.kwh || 0) - Number(d.kwh_genset || 0)) * s.tariff_rp + Number(d.kwh_genset || 0) * s.genset_l_per_kwh * s.diesel_rp;
    const t = daily.find((d: any) => String(d.day) === today);
    const m = daily.filter((d: any) => String(d.day).startsWith(month));
    const mk = m.reduce((a: number, d: any) => a + Number(d.kwh || 0), 0), mc = m.reduce((a: number, d: any) => a + cost(d), 0);
    const saved = m.reduce((a: number, d: any) => a + Number(d.saved_kwh || 0), 0);
    biaya.push(`<b>💰 Biaya listrik</b>`);
    if (t) biaya.push(`Hari ini ${num(t.kwh, 2)} kWh ≈ ${rp(cost(t))}, pompa jalan ${num(t.run_h, 1)} jam`);
    biaya.push(`Bulan ini ${num(mk, 1)} kWh ≈ <b>${rp(mc)}</b>`);
    if (saved > 0) biaya.push(`Hemat dari inverter ± ${rp(saved * s.tariff_rp)} bulan ini`);
    const gen = m.reduce((a: number, d: any) => a + Number(d.kwh_genset || 0), 0);
    if (gen > 0) biaya.push(`Solar genset bulan ini ± ${num(gen * s.genset_l_per_kwh, 1)} liter`);
    biaya.push(`<i>Tarif ${esc(String(s.tariff_name ?? ""))} Rp${num(s.tariff_rp, 2)}/kWh</i>`);
  }

  // Servis
  const servis = [`<b>🔧 Servis</b>`];
  if (ok(r.run_hours)) {
    const used = Number(r.run_hours) - Number(s.last_service_hours), left = Number(s.service_interval_h) - used;
    const past = daily.slice(-15, -1).filter((d: any) => ok(d.run_h));
    const perDay = past.length ? past.reduce((a: number, d: any) => a + Number(d.run_h), 0) / past.length : 0;
    servis.push(left <= 0 ? `🔴 Sudah waktunya servis (lewat ${num(-left, 0)} jam jalan)` :
      `${left < 100 ? "🟠" : "🟢"} Sisa ${num(left, 0)} jam jalan lagi sampai servis rutin` +
      (perDay > 0.05 ? `, ± ${num(left / perDay, 0)} hari lagi` : ""));
    servis.push(`Total jam jalan pompa ${num(r.run_hours, 0)} jam · interval servis ${num(s.service_interval_h, 0)} jam`);
    if (s.last_service_at) servis.push(`Servis terakhir ${time(s.last_service_at)}`);
    if (left <= 0) issues.push("Pompa sudah waktunya diservis.");
  } else servis.push("Jam jalan belum dikirim alat (upload .ino terbaru).");

  return { head, air, hujan, pompa, mesin, listrik, biaya, servis, issues, lvl, airIcon, airTxt, run, online };
}

const conclude = (issues: string[]) => `<b>📌 Kesimpulan</b>\n` +
  (issues.length ? issues.map(i => `• ${i}`).join("\n") : "✅ Semua normal. Tidak ada yang perlu dilakukan.");
const stamp = () => `<i>Diperbarui ${time(new Date().toISOString())} WIB</i>`;

// ---------- Menu tombol ----------
const btn = (text: string, data: string) => ({ text, callback_data: data });
function menuKeyboard(pend: any) {
  const rows: any[] = [];
  if (pend) rows.push([btn("✅ Nyalakan pompa", `ok:${pend.id}:m`), btn("❌ Tolak", `no:${pend.id}:m`)]);
  rows.push(
    [btn("📋 Status lengkap", "m:full")],
    [btn("🌊 Air & hujan", "m:air"), btn("⚙️ Pompa", "m:pompa")],
    [btn("🩺 Kesehatan mesin", "m:mesin"), btn("⚡ Listrik & biaya", "m:listrik")],
    [btn("🔧 Servis", "m:servis"), btn("📜 Riwayat", "m:log")],
    [btn("❓ Bantuan", "m:help"), btn("🔄 Perbarui", "m:home")],
    [{ text: "🌐 Buka dashboard", url: WEB_URL }],
  );
  return { inline_keyboard: rows };
}
const backKeyboard = (page: string) => ({ inline_keyboard: [[btn("🔄 Perbarui", `m:${page}`), btn("⬅️ Menu", "m:home")]] });
const REPLY_KB = { keyboard: [[{ text: "🏠 Menu" }, { text: "📋 Status lengkap" }]], resize_keyboard: true, is_persistent: true };

const HELP = [
  "<b>❓ BANTUAN BOT ALLSIGHT</b>",
  "",
  "Tekan tombol di menu, atau ketik /menu dan /status.",
  "",
  "<b>Arti warna</b>",
  "🟢 aman / normal · 🟠 perlu diperhatikan · 🔴 bahaya, segera cek",
  "",
  "<b>Istilah</b>",
  "• <b>Mode otomatis</b>: saat air tinggi, bot minta izin. Pompa baru nyala setelah Anda tekan <i>Nyalakan pompa</i>. Pompa mati sendiri saat air surut.",
  "• <b>Getaran (mm/s)</b>: makin besar makin kasar. Getaran tinggi tanda bearing aus atau ada yang tersangkut.",
  "• <b>Tekanan pipa (bar)</b>: bukti air benar-benar terpompa. Pompa jalan tapi tekanan ≈ 0 berarti ada masalah.",
  "• <b>Faktor daya (cos φ)</b>: efisiensi pemakaian listrik, idealnya ≥ 0,85.",
  "• <b>Hz</b>: kecepatan pompa. 50 Hz = kecepatan penuh, lebih rendah = lebih hemat.",
  "• <b>Jam jalan</b>: total waktu pompa bekerja, dipakai untuk jadwal servis.",
  "",
  "Tombol STOP darurat ada di panel / MCB rumah pompa, bukan di bot ini.",
].join("\n");

const LOG_ICON: Record<string, string> = { danger: "🔴", warn: "🟠", info: "🟢" };
async function logText(dev: string) {
  const ev: any[] = await sbGet(`events?device_id=eq.${enc(dev)}&select=ts,level,message&order=id.desc&limit=10`);
  if (!ev.length) return "<b>📜 Riwayat</b>\nBelum ada kejadian.";
  return "<b>📜 10 kejadian terakhir</b>\n\n" +
    ev.map(e => `${LOG_ICON[e.level] ?? "•"} <i>${time(e.ts)}</i>\n${esc(String(e.message)).slice(0, 180)}`).join("\n\n");
}

// Satu halaman: [teks, tombol]
async function page(name: string): Promise<[string, any]> {
  if (name === "help") return [HELP, backKeyboard("help")];
  const c = await loadCtx();
  if (!c) return ["Belum ada data dari rumah pompa.", backKeyboard(name)];
  const b = build(c);
  const title = `<b>ALLSIGHT · Rumah pompa ${esc(c.dev)}</b>`;
  const short = b.issues.length ? `⚠️ <b>${b.issues.length} hal perlu dicek</b> (lihat Status lengkap)` : "✅ <b>Semua normal</b>";
  switch (name) {
    case "home":
      return [[`🏠 ${title}`, b.head, "",
        `${b.airIcon} Air <b>${num(b.lvl, 2)} m</b> (${b.airTxt})`,
        `${b.run ? "🟢" : "⚪"} Pompa <b>${b.run ? `JALAN ${num(c.r.inv_freq_hz, 0)} Hz` : "BERHENTI"}</b> · mode ${c.sRow?.mode === "auto" ? "otomatis" : "manual"}`,
        short, "", "Pilih menu di bawah 👇", stamp()].join("\n"), menuKeyboard(c.pend)];
    case "full":
      return [[`📋 ${title}`, b.head, "", b.air.join("\n"), b.hujan.length ? "\n" + b.hujan.join("\n") : "",
        "", b.pompa.join("\n"), "", b.mesin.join("\n"), "", b.listrik.join("\n"),
        b.biaya.length ? "\n" + b.biaya.join("\n") : "", "", b.servis.join("\n"), "", conclude(b.issues), "", stamp()]
        .filter(x => x !== undefined).join("\n"), backKeyboard("full")];
    case "air": return [[b.air.join("\n"), b.hujan.length ? "\n" + b.hujan.join("\n") : "", "", short, stamp()].join("\n"), backKeyboard("air")];
    case "pompa": return [[b.pompa.join("\n"), "", short, stamp()].join("\n"), c.pend ? menuKeyboard(c.pend) : backKeyboard("pompa")];
    case "mesin": return [[b.mesin.join("\n"), "", "<i>Batas getaran mengikuti ISO 10816-1, suhu mengikuti kelas isolasi motor.</i>", "", short, stamp()].join("\n"), backKeyboard("mesin")];
    case "listrik": return [[b.listrik.join("\n"), b.biaya.length ? "\n" + b.biaya.join("\n") : "", "", short, stamp()].join("\n"), backKeyboard("listrik")];
    case "servis": return [[b.servis.join("\n"), "", short, stamp()].join("\n"), backKeyboard("servis")];
    case "log": return [await logText(c.dev) + "\n\n" + stamp(), backKeyboard("log")];
  }
  return page("home");
}

async function sendPage(name: string) {
  let text: string, kb: any;
  try { [text, kb] = await page(name); }
  catch (e) { text = "Gagal membaca data Supabase: " + esc((e as Error).message).slice(0, 300); kb = backKeyboard(name); }
  const r = await tg("sendMessage", { chat_id: CHAT, text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: kb });
  if (!r.ok) await tg("sendMessage", { chat_id: CHAT, text: "Gagal kirim: " + (r.description ?? "") });
}
async function editPage(msg: any, name: string) {
  let text: string, kb: any;
  try { [text, kb] = await page(name); }
  catch (e) { text = "Gagal membaca data Supabase: " + esc((e as Error).message).slice(0, 300); kb = backKeyboard(name); }
  const r = await tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, text, parse_mode: "HTML",
    disable_web_page_preview: true, reply_markup: kb });
  if (!r.ok && !String(r.description ?? "").includes("not modified")) await sendPage(name);   // pesan lama tidak bisa diedit
}

async function handleUpdate(u: any) {
  if (u.callback_query) {
    const q = u.callback_query;
    if (String(q.message?.chat?.id) !== CHAT) {
      await tg("answerCallbackQuery", { callback_query_id: q.id, text: "Tidak diizinkan" });
      return;
    }
    const [act, id, from] = String(q.data).split(":");
    if (act === "n") {                                   // dari notifikasi: buka sebagai pesan baru
      await tg("answerCallbackQuery", { callback_query_id: q.id });
      await sendPage(id);
      return;
    }
    if (act === "m") {                                   // navigasi menu
      await tg("answerCallbackQuery", { callback_query_id: q.id });
      await editPage(q.message, id);
      return;
    }
    let result: string;
    try {
      result = await sbRpc("decide_auto_internal", { p_id: Number(id), p_ok: act === "ok", p_by: "telegram" });
    } catch (e) { result = "Gagal: " + (e as Error).message; }
    await tg("answerCallbackQuery", { callback_query_id: q.id, text: result.slice(0, 190), show_alert: true });
    if (from === "m") { await editPage(q.message, "home"); return; }
    await tg("editMessageText", {
      chat_id: q.message.chat.id, message_id: q.message.message_id, parse_mode: "HTML",
      text: `${esc(q.message.text ?? "")}\n\n<b>➜ ${esc(result)}</b>`,
    });
    return;
  }
  const m = u.message;
  if (!m?.text) return;
  const raw = m.text.trim();
  const cmd = raw.split(/[\s@]/)[0].toLowerCase();
  if (cmd === "/id" || (cmd === "/start" && String(m.chat.id) !== CHAT)) {
    await tg("sendMessage", { chat_id: m.chat.id, text: `Chat ID Anda: ${m.chat.id}\nIsi angka ini ke secret TELEGRAM_CHAT_ID.` });
    return;
  }
  if (!CHAT) {
    await tg("sendMessage", { chat_id: m.chat.id, text: `Chat ID pemilik belum diatur. Isi secret TELEGRAM_CHAT_ID = ${m.chat.id}` });
    return;
  }
  if (String(m.chat.id) !== CHAT) {
    await tg("sendMessage", { chat_id: m.chat.id, text: "Bot ini hanya melayani pemiliknya." });
    return;
  }
  if (cmd === "/start") {
    await tg("sendMessage", { chat_id: CHAT, parse_mode: "HTML", reply_markup: REPLY_KB,
      text: "👋 <b>Selamat datang di bot ALLSIGHT</b>\nBot ini mengirim peringatan dan laporan rumah pompa.\n\nTombol <b>🏠 Menu</b> dan <b>📋 Status lengkap</b> sudah dipasang di bawah kolom ketik." });
    await sendPage("home");
  } else if (cmd === "/status" || raw === "📋 Status lengkap") {
    await sendPage("full");
  } else if (cmd === "/bantuan" || cmd === "/help") {
    await sendPage("help");
  } else {
    await sendPage("home");                              // /menu, "🏠 Menu", atau teks apa saja
  }
}

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);

    // Sekali saja: daftarkan webhook. Buka https://<proyek>.supabase.co/functions/v1/allsight-telegram?setup=<HOOK_SECRET>
    if (req.method === "GET" && url.searchParams.get("setup")) {
      if (!HOOK || url.searchParams.get("setup") !== HOOK) return new Response("Ditolak", { status: 403 });
      const r = await tg("setWebhook", {
        url: `${SB_URL}/functions/v1/allsight-telegram`, secret_token: TG_SECRET,
        allowed_updates: ["message", "callback_query"],
      });
      await tg("setMyCommands", { commands: [
        { command: "menu", description: "Menu tombol" },
        { command: "status", description: "Kondisi air, pompa, listrik, biaya sekarang" },
        { command: "bantuan", description: "Penjelasan istilah dan arti warna" },
      ] });
      return Response.json({ webhook: r, token_ada: !!TOKEN, chat_id_ada: !!CHAT, kunci_supabase_ada: !!SB_KEY });
    }
    if (req.method !== "POST") return new Response("ALLSIGHT bot aktif");

    // Dari database (trigger kejadian baru)
    if (req.headers.get("x-allsight-secret")) {
      if (!HOOK || req.headers.get("x-allsight-secret") !== HOOK) return new Response("Ditolak", { status: 403 });
      const { event_id } = await req.json();
      await sendEvent(Number(event_id));
      return new Response("ok");
    }

    // Dari Telegram (tombol & perintah)
    if (!TG_SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== TG_SECRET) {
      return new Response("Ditolak", { status: 403 });
    }
    await handleUpdate(await req.json());
    return new Response("ok");
  } catch (e) {
    console.error("ALLSIGHT error:", e);
    return new Response("error", { status: 200 });   // Telegram jangan mengulang terus
  }
});
