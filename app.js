const C = window.CONFIG;
const DEMO = !C.SUPABASE_URL;
const $ = id => document.getElementById(id);
const fmt = (v, d = 1) => v === null || v === undefined ? "–" : Number(v).toFixed(d);
const OFFLINE_MS = 30000;

// ---------- Sumber data ----------
function demoSource() {
  const rows = [], cmds = [];
  let running = true, hz = 40, rain = 0, level = 1.15, energy = 12.4, nextId = 1;
  function step(ts, raining) {
    if (raining) rain += Math.random() < 0.5 ? 0.1 : 0;
    level += (raining ? 0.0014 : -0.0001) - (running ? 0.0001 * hz / 50 : 0) + (Math.random() - 0.5) * 0.002;
    level = Math.max(0.3, level);
    const n = () => Math.random() - 0.5, load = running ? hz / 50 : 0;
    const power = running ? 0.75 * load ** 3 + 0.08 + n() * 0.02 : 0.01;
    energy += power * 10 / 3600;
    rows.push({ ts: new Date(ts).toISOString(), water_level_m: level, rain_total_mm: rain,
      pressure_bar: running ? 2.4 * load ** 2 + n() * 0.1 : 0, vib_mms: running ? 0.9 * load + n() * 0.1 : 0.05,
      temp_c: 34 + 18 * load + n(), voltage_v: 224 + n() * 4, current_a: power * 1000 / (224 * 0.85),
      power_kw: power, energy_kwh: energy, pf: 0.85, inv_running: running, inv_freq_hz: running ? hz : 0,
      pv_v: 17.5 + n(), pv_a: 1.2 + n() * 0.2, batt_v: 12.8 + n() * 0.1, batt_a: 1.5 + n() * 0.2,
      load_a: 0.4 + n() * 0.05, batt_soc: 72 });
    if (rows.length > 1500) rows.shift();
  }
  const now = Date.now();
  for (let i = 360; i > 0; i--) step(now - i * 10000, i < 180);
  return {
    async load() { step(Date.now(), true); return { rows, cmds: cmds.slice(-8).reverse() }; },
    async send(pin, action, value) {
      if (action === "start") running = true;
      if (action === "stop") running = false;
      if (action === "set_freq") hz = value;
      cmds.push({ id: nextId++, created_at: new Date().toISOString(), action, value, status: "done" });
      return "ok";
    }
  };
}

function supabaseSource(db) {
  let rows = [];
  return {
    async load() {
      // Ambil bertahap (Supabase membatasi 1000 baris per permintaan), maksimal 6 jam.
      let since = rows.length ? rows[rows.length - 1].ts : new Date(Date.now() - 6 * 3600e3).toISOString();
      for (;;) {
        const { data, error } = await db.from("readings").select("*").eq("device_id", C.DEVICE_ID)
          .gt("ts", since).order("ts").limit(1000);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 1000) break;
        since = data[data.length - 1].ts;
      }
      rows = rows.filter(r => Date.now() - new Date(r.ts) < 24 * 3600e3);
      const c = await db.from("commands").select("*").eq("device_id", C.DEVICE_ID)
        .order("id", { ascending: false }).limit(8);
      if (c.error) throw c.error;
      return { rows, cmds: c.data };
    },
    listen(onChange) {          // Supabase Realtime: web diberi tahu saat ada perubahan
      if (!db.channel) return;
      db.channel("allsight")
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "readings" }, onChange)
        .on("postgres_changes", { event: "*", schema: "public", table: "commands" }, onChange)
        .subscribe();
    },
    async send(pin, action, value) {
      const { data, error } = await db.rpc("send_command",
        { p_device: C.DEVICE_ID, p_pin: pin, p_action: action, p_value: value });
      if (error) throw error;
      return data;
    }
  };
}

// ---------- Tampilan ----------
const charts = {};
function chart(id, rows, key, color) {
  if (!window.Chart) return;
  const labels = rows.map(r => new Date(r.ts).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }));
  const data = rows.map(r => r[key]);
  if (!charts[id]) charts[id] = new Chart($(id), {
    type: "line",
    data: { labels, datasets: [{ data, borderColor: color, borderWidth: 1.8, pointRadius: 0 }] },
    options: { animation: false, maintainAspectRatio: false, plugins: { legend: { display: false } },
      scales: { x: { ticks: { maxTicksLimit: 6, maxRotation: 0 }, grid: { display: false } } },
      interaction: { intersect: false, mode: "index" } }
  });
  else { charts[id].data.labels = labels; charts[id].data.datasets[0].data = data; charts[id].update(); }
}

const list = (id, pairs) => $(id).innerHTML = pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");

function render({ rows, cmds }) {
  const last = rows[rows.length - 1] || {};
  const online = !!last.ts && Date.now() - new Date(last.ts) < OFFLINE_MS;
  $("online").textContent = online ? "Perangkat online" : "Perangkat offline";
  $("online").className = "pill " + (online ? "ok" : "bad");

  const f = Predict.flood(rows, C.WATER);
  // Data basi tidak boleh tampil seolah kondisi sekarang.
  $("floodStatus").textContent = online ? f.status : "DATA TIDAK TERKINI";
  $("floodStatus").className = "status r" + (online ? f.rank : 3);
  list("floodInfo", [
    ["Tinggi air", fmt(f.level, 2) + " m"],
    ["Laju", f.rise === null ? "menunggu data" : (f.rise >= 0 ? "+" : "") + f.rise.toFixed(2) + " m/jam"],
    ["Perkiraan 1 jam lagi", fmt(f.in1h, 2) + " m"],
    ["Ambang berikutnya", f.eta ? `${f.eta.target} m dalam ± ${f.eta.minutes} menit` : "tidak diperkirakan tercapai / belum ada tren"],
    ["Hujan 1 jam", `${fmt(f.rain1h)} mm (${Predict.rainClass(f.rain1h)})`],
    ["Hujan tersimpan (maks. 24 jam)", fmt(f.rain24h) + " mm"]
  ]);

  const h = Predict.health(rows, C);
  const hr = h.score === null ? 1 : h.score >= 85 ? 0 : h.score >= 60 ? 1 : 3;
  $("healthStatus").textContent = !online ? "DATA TIDAK TERKINI" : h.score === null ? h.status : `${h.score}/100 ${h.status}`;
  $("healthStatus").className = "status r" + (online ? hr : 3);
  list("healthInfo", [["Getaran menuju batas bahaya",
    h.vibEtaHours ? `± ${Math.round(h.vibEtaHours)} jam lagi jika tren berlanjut` : "tidak ada tren naik / data belum cukup"]]);
  $("issues").innerHTML = h.issues.map(i => `<li>${i}</li>`).join("");

  const tiles = items => items.map(([n, v, u, d]) => `<div class="tile"><span>${n}</span><strong>${fmt(v, d)}</strong><small>${u}</small></div>`).join("");
  $("solarTiles").innerHTML = tiles([
    ["Tegangan panel", last.pv_v, "V", 2], ["Arus panel", last.pv_a, "A", 2],
    ["Tegangan baterai", last.batt_v, "V", 2], ["Arus pengisian", last.batt_a, "A", 2],
    ["Arus beban", last.load_a, "A", 2], ["Isi baterai", last.batt_soc, "%", 0]
  ]);

  $("tiles").innerHTML = tiles([
    ["Tinggi air", last.water_level_m, "m", 2], ["Hujan 1 jam", f.rain1h, "mm", 1],
    ["Tekanan", last.pressure_bar, "bar", 2], ["Getaran", last.vib_mms, "mm/s", 2],
    ["Suhu", last.temp_c, "°C", 1], ["Tegangan", last.voltage_v, "V", 0],
    ["Arus", last.current_a, "A", 2], ["Daya", last.power_kw, "kW", 2],
    ["Energi", last.energy_kwh, "kWh", 1], ["Faktor daya", last.pf, "", 2]
  ]);

  $("motorState").textContent = !online || last.inv_running == null ? "tidak diketahui" : last.inv_running ? `JALAN, ${fmt(last.inv_freq_hz)} Hz` : "BERHENTI";
  $("start").disabled = $("setFreq").disabled = !online;   // STOP selalu bisa ditekan

  const view = rows.filter(r => Date.now() - new Date(r.ts) < 3600e3);
  chart("cWater", view, "water_level_m", "#0b6e8a"); chart("cRain", view, "rain_total_mm", "#3b5bdb");
  chart("cVib", view, "vib_mms", "#7048a8"); chart("cTemp", view, "temp_c", "#c4530a");
  chart("cBatt", view, "batt_v", "#2b8a3e"); chart("cPv", view, "pv_v", "#d9480f");
  chart("cPress", view, "pressure_bar", "#1f7a4d"); chart("cPower", view, "power_kw", "#9a6700");

  const names = { start: "Jalankan", stop: "Stop", set_freq: "Atur frekuensi" };
  $("cmds").innerHTML = cmds.map(c => `<tr><td>${new Date(c.created_at).toLocaleTimeString("id-ID")}</td>
    <td>${names[c.action] || c.action}${c.action === "set_freq" ? " " + Number(c.value) + " Hz" : ""}</td>
    <td>${c.status}</td></tr>`).join("") || `<tr><td colspan="3">Belum ada perintah</td></tr>`;
}

// ---------- Mulai ----------
let source, timer, loading = false, again = false;
async function refresh() {
  if (loading) { again = true; return; }    // jangan memuat dobel
  loading = true; clearTimeout(timer);
  try { render(await source.load()); $("appError").textContent = ""; }
  catch (e) {
    $("appError").textContent = "Gagal memuat data: " + e.message;
    $("online").textContent = "Tidak terhubung"; $("online").className = "pill bad";
    $("floodStatus").textContent = $("healthStatus").textContent = "DATA TIDAK TERKINI";
  }
  loading = false;
  // Cadangan kalau Realtime putus: tetap cek tiap 2 detik.
  timer = setTimeout(refresh, again ? 0 : DEMO ? 3000 : 2000);
  again = false;
}

async function command(action, value = null) {
  const pin = $("pin").value;
  if (!/^\d{6}$/.test(pin)) { $("cmdMsg").textContent = "Masukkan PIN 6 angka dulu."; $("pin").focus(); return; }
  try {
    const result = await source.send(pin, action, value);
    $("cmdMsg").textContent = result === "ok" ? "Perintah terkirim." : result;
    refresh();
    if (result !== "ok") $("pin").value = "";
  } catch (e) { $("cmdMsg").textContent = "Perintah gagal dikirim: " + e.message; }
}
$("freq").oninput = e => $("freqOut").textContent = e.target.value;
$("setFreq").onclick = () => command("set_freq", Number($("freq").value));
$("start").onclick = () => confirm("Jalankan motor? Pastikan tidak ada orang di dekat pompa.") && command("start");
$("stop").onclick = () => command("stop");

if (DEMO) $("demoTag").hidden = false;
source = DEMO ? demoSource() : supabaseSource(supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY));
if (source.listen) source.listen(() => refresh());
refresh();
