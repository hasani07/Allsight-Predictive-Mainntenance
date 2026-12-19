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
const ICON: Record<string, string> = { danger: "🔴", warn: "🟠", info: "🟢" };
const time = (ts: string) =>
  new Date(ts).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const num = (v: unknown, d = 1) => (v === null || v === undefined ? "–" : Number(v).toFixed(d).replace(".", ","));

// Kejadian baru dari database → pesan Telegram.
async function sendEvent(id: number) {
  const [e] = await sbGet(`events?id=eq.${id}&select=*`);
  if (!e) return;
  const text = `${ICON[e.level] ?? "•"} <b>ALLSIGHT</b> · ${esc(e.device_id)}\n${esc(e.message)}\n<i>${time(e.ts)} WIB</i>`;
  const body: Record<string, unknown> = { chat_id: CHAT, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (e.kind === "auto_request" && e.ref_id) {
    body.reply_markup = { inline_keyboard: [[
      { text: "✅ Nyalakan pompa", callback_data: `ok:${e.ref_id}` },
      { text: "❌ Tolak", callback_data: `no:${e.ref_id}` },
    ]] };
  }
  await tg("sendMessage", body);
}

async function statusText() {
  const [r] = await sbGet("readings?select=*&order=ts.desc&limit=1");
  if (!r) return "Belum ada data.";
  const [s] = await sbGet(`settings?device_id=eq.${encodeURIComponent(r.device_id)}&select=*`);
  const pend = await sbGet(`auto_requests?device_id=eq.${encodeURIComponent(r.device_id)}&status=eq.pending&select=id`);
  const age = (Date.now() - new Date(r.ts).getTime()) / 1000;
  return [
    `<b>ALLSIGHT · ${esc(r.device_id)}</b>`,
    age > 120 ? `🔴 OFFLINE, data terakhir ${time(r.ts)} WIB` : `🟢 Online (${Math.round(age)} detik lalu)`,
    `Tinggi air: <b>${num(r.water_level_m, 2)} m</b>`,
    `Pompa: <b>${r.inv_running ? `JALAN ${num(r.inv_freq_hz)} Hz` : "BERHENTI"}</b>`,
    `Getaran ${num(r.vib_mms, 2)} mm/s · Suhu ${num(r.temp_c)} °C`,
    `Daya ${num(r.power_kw, 2)} kW · cos φ ${num(r.pf, 2)} · ${num(r.voltage_v, 0)} V`,
    s ? `Mode: <b>${s.mode === "auto" ? "OTOMATIS" : "MANUAL"}</b> (nyala ${num(s.level_on, 2)} m, mati ${num(s.level_off, 2)} m)` : "",
    s ? `Listrik: ${s.power_source === "genset" ? "GENSET" : "PLN"}` : "",
    pend.length ? `⚠️ Ada ${pend.length} permintaan nyala menunggu konfirmasi` : "",
    `<a href="${WEB_URL}">Buka dashboard</a>`,
  ].filter(Boolean).join("\n");
}

async function handleUpdate(u: any) {
  if (u.callback_query) {
    const q = u.callback_query;
    if (String(q.message?.chat?.id) !== CHAT) {
      await tg("answerCallbackQuery", { callback_query_id: q.id, text: "Tidak diizinkan" });
      return;
    }
    const [act, id] = String(q.data).split(":");
    let result: string;
    try {
      result = await sbRpc("decide_auto_internal", { p_id: Number(id), p_ok: act === "ok", p_by: "telegram" });
    } catch (e) { result = "Gagal: " + (e as Error).message; }
    await tg("answerCallbackQuery", { callback_query_id: q.id, text: result.slice(0, 190), show_alert: true });
    await tg("editMessageText", {
      chat_id: q.message.chat.id, message_id: q.message.message_id, parse_mode: "HTML",
      text: `${esc(q.message.text ?? "")}\n\n<b>➜ ${esc(result)}</b>`,
    });
    return;
  }
  const m = u.message;
  if (!m?.text) return;
  const cmd = m.text.trim().split(/[\s@]/)[0].toLowerCase();
  if (cmd === "/start" || cmd === "/id") {
    await tg("sendMessage", { chat_id: m.chat.id, text: `Chat ID Anda: ${m.chat.id}\nIsi angka ini ke secret TELEGRAM_CHAT_ID.` });
    return;
  }
  if (String(m.chat.id) !== CHAT) return;            // selain pemilik, abaikan
  if (cmd === "/status") {
    await tg("sendMessage", { chat_id: CHAT, text: await statusText(), parse_mode: "HTML", disable_web_page_preview: true });
  } else {
    await tg("sendMessage", { chat_id: CHAT, text: "Perintah: /status untuk kondisi terkini, /id untuk chat ID." });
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
    console.error(e);
    return new Response("error", { status: 200 });   // Telegram jangan mengulang terus
  }
});
