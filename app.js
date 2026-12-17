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

// ---------- Animasi ----------
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Angka berjalan dari nilai lama ke nilai baru.
function countTo(el, v, dec = 1) {
  if (v === null || v === undefined || isNaN(v)) { cancelAnimationFrame(el._raf); el._v = null; el.textContent = "–"; return; }
  v = Number(v);
  const from = el._v == null ? 0 : el._v;
  el._v = v;
  cancelAnimationFrame(el._raf);
  if (REDUCED || from === v) { el.textContent = v.toFixed(dec); return; }
  const t0 = performance.now(), dur = 900;
  const tick = t => {
    const p = Math.min(1, (t - t0) / dur), e = 1 - (1 - p) ** 3;
    el.textContent = (from + (v - from) * e).toFixed(dec);
    if (p < 1) el._raf = requestAnimationFrame(tick);
  };
  el._raf = requestAnimationFrame(tick);
}

// Ubin dibuat sekali, lalu angkanya saja yang diperbarui.
function tiles(id, items) {
  const box = $(id);
  items.forEach(([name, v, unit, dec], i) => {
    let t = box.querySelector(`[data-k="${name}"]`);
    if (!t) {
      t = document.createElement("div");
      t.className = "tile"; t.dataset.k = name; t.style.setProperty("--i", i);
      t.innerHTML = `<span>${name}</span><strong></strong><small>${unit}</small>`;
      box.appendChild(t);
    }
    countTo(t.querySelector("strong"), v, dec);
  });
}

// ---------- Grafik ----------
const charts = {};
function chart(id, rows, key, color) {
  if (!window.Chart) return;
  const labels = rows.map(r => new Date(r.ts).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }));
  const data = rows.map(r => r[key]);
  if (!charts[id]) charts[id] = new Chart($(id), {
    type: "line",
    data: { labels, datasets: [{ data, borderColor: color, borderWidth: 2.2, pointRadius: 0, tension: 0.35, fill: true,
      backgroundColor: ctx => {
        const a = ctx.chart.chartArea;
        if (!a) return color + "22";
        const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
        g.addColorStop(0, color + "55"); g.addColorStop(1, color + "00");
        return g;
      } }] },
    options: { animation: REDUCED ? false : { duration: 1000, easing: "easeOutQuart" }, maintainAspectRatio: false,
      plugins: { legend: { display: false },
        tooltip: { backgroundColor: "#0f3a33", padding: 10, cornerRadius: 10, displayColors: false } },
      scales: {
        x: { ticks: { maxTicksLimit: 6, maxRotation: 0, color: "#7d918c" }, grid: { display: false }, border: { display: false } },
        y: { ticks: { maxTicksLimit: 5, color: "#7d918c" }, grid: { color: "#e8efec" }, border: { display: false } } },
      interaction: { intersect: false, mode: "index" } }
  });
  else { charts[id].data.labels = labels; charts[id].data.datasets[0].data = data; charts[id].update("none"); }
}

const list = (id, pairs) => $(id).innerHTML = pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
const pct = (v, max) => Math.max(0, Math.min(100, (v || 0) / max * 100));

// ---------- Tampilan ----------
function render({ rows, cmds }) {
  const last = rows[rows.length - 1] || {};
  const online = !!last.ts && Date.now() - new Date(last.ts) < OFFLINE_MS;
  $("online").textContent = online ? "Perangkat online" : "Perangkat offline";
  $("online").className = "pill " + (online ? "ok" : "bad");

  // Banjir. Data basi tidak boleh tampil seolah kondisi sekarang.
  const f = Predict.flood(rows, C.WATER);
  $("floodStatus").textContent = online ? f.status : "DATA TIDAK TERKINI";
  $("floodStatus").className = "status r" + (online ? f.rank : 3);
  countTo($("floodLevel"), online ? f.level : null, 2);
  const gMax = C.WATER.awas * 1.25;
  if (!$("gauge").querySelector("b")) {
    [["Waspada", C.WATER.waspada], ["Siaga", C.WATER.siaga], ["Awas", C.WATER.awas]].forEach(([n, v]) => {
      $("gauge").insertAdjacentHTML("beforeend", `<b style="left:${pct(v, gMax)}%"></b>`);
      $("gaugeLegend").insertAdjacentHTML("beforeend", `<span style="left:${pct(v, gMax)}%" title="${n}"><em>${n} </em>${v} m</span>`);
    });
  }
  $("gaugeMark").style.left = pct(online ? f.level : 0, gMax) + "%";
  list("floodInfo", [
    ["Laju", f.rise === null ? "menunggu data" : (f.rise >= 0 ? "+" : "") + f.rise.toFixed(2) + " m/jam"],
    ["Perkiraan 1 jam lagi", fmt(f.in1h, 2) + " m"],
    ["Ambang berikutnya", f.eta ? `${f.eta.target} m dalam ± ${f.eta.minutes} menit` : "belum diperkirakan"],
    ["Hujan 1 jam", `${fmt(f.rain1h)} mm (${Predict.rainClass(f.rain1h)})`],
    ["Hujan 24 jam", fmt(f.rain24h) + " mm"]
  ]);

  // Kesehatan pompa
  const h = Predict.health(rows, C);
  const hr = h.score === null ? -1 : h.score >= 85 ? 0 : h.score >= 60 ? 1 : 3;
  $("healthStatus").textContent = !online ? "DATA TIDAK TERKINI" : h.status;
  $("healthStatus").className = "status r" + (online ? hr : 3);
  const score = online ? h.score : null;
  countTo($("healthScore"), score, 0);
  $("ringFg").style.strokeDashoffset = 326.7 * (1 - (score || 0) / 100);
  $("ringFg").style.stroke = hr === 0 ? "var(--emerald)" : hr === 1 ? "var(--amber)" : "var(--red)";
  list("healthInfo", [["Getaran menuju bahaya",
    h.vibEtaHours ? `± ${Math.round(h.vibEtaHours)} jam lagi` : "tidak ada tren naik"]]);
  $("issues").innerHTML = h.issues.map(i => `<li>${i}</li>`).join("");

  // Peringatan
  const alerts = [];
  if (!online) alerts.push(["bad", "Perangkat tidak mengirim data. Cek listrik dan WiFi ESP32."]);
  else {
    if (f.rank >= 1) alerts.push([f.rank >= 2 ? "bad" : "warn", `Status banjir ${f.status}: tinggi air ${fmt(f.level, 2)} m.`]);
    h.issues.forEach(i => alerts.push(["warn", i]));
  }
  $("alerts").innerHTML = (alerts.length ? alerts : [["", "Semua normal. Tidak ada peringatan."]])
    .map(([c, t]) => `<li class="${c}">${t}</li>`).join("");

  // Ubin
  tiles("tiles", [
    ["Tinggi air", last.water_level_m, "m", 2], ["Hujan 1 jam", f.rain1h, "mm", 1],
    ["Tekanan", last.pressure_bar, "bar", 2], ["Getaran", last.vib_mms, "mm/s", 2],
    ["Suhu", last.temp_c, "°C", 1], ["Tegangan", last.voltage_v, "V", 0],
    ["Arus", last.current_a, "A", 2], ["Daya", last.power_kw, "kW", 2],
    ["Energi", last.energy_kwh, "kWh", 1], ["Faktor daya", last.pf, "", 2]
  ]);
  tiles("solarTiles", [
    ["Tegangan panel", last.pv_v, "V", 2], ["Arus panel", last.pv_a, "A", 2],
    ["Tegangan baterai", last.batt_v, "V", 2], ["Arus pengisian", last.batt_a, "A", 2],
    ["Arus beban", last.load_a, "A", 2], ["Isi baterai", last.batt_soc, "%", 0]
  ]);
  countTo($("socVal"), last.batt_soc, 0);
  $("socBar").style.height = pct(last.batt_soc, 100) + "%";

  // Motor
  const known = online && last.inv_running != null;
  const run = known && last.inv_running;
  const text = !known ? "Status tidak diketahui" : run ? `JALAN, ${fmt(last.inv_freq_hz)} Hz` : "BERHENTI";
  for (const id of ["motorState", "motorChip", "heroMotor"]) {
    $(id).textContent = id === "heroMotor" ? "Motor: " + text : id === "motorChip" ? (!known ? "–" : run ? "JALAN" : "BERHENTI") : text;
    $(id).classList.toggle("run", run); $(id).classList.toggle("stop", known && !run);
  }
  countTo($("motorHz"), known ? last.inv_freq_hz : null, 1);
  $("motorBar").style.height = pct(known ? last.inv_freq_hz : 0, 50) + "%";
  $("start").disabled = $("setFreq").disabled = !online;   // STOP selalu bisa ditekan

  // Grafik 1 jam terakhir
  const view = rows.filter(r => Date.now() - new Date(r.ts) < 3600e3);
  chart("cWater", view, "water_level_m", "#0b6e8a"); chart("cRain", view, "rain_total_mm", "#3b5bdb");
  chart("cVib", view, "vib_mms", "#7048a8"); chart("cTemp", view, "temp_c", "#d0632a");
  chart("cBatt", view, "batt_v", "#2a9d78"); chart("cPv", view, "pv_v", "#ee8a57");
  chart("cPress", view, "pressure_bar", "#17694f"); chart("cPower", view, "power_kw", "#b07d00");

  // Riwayat perintah
  const names = { start: "Jalankan", stop: "Stop", set_freq: "Atur frekuensi" };
  const st = { pending: "menunggu", sent: "dikirim", done: "berhasil", failed: "gagal", expired: "kedaluwarsa", cancelled: "dibatalkan" };
  const html = cmds.map(c => `<li><time>${new Date(c.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
    <span>${names[c.action] || c.action}${c.action === "set_freq" ? " " + Number(c.value) + " Hz" : ""}</span>
    <span class="st ${c.status}">${st[c.status] || c.status}</span></li>`).join("") || `<li><span></span><span>Belum ada perintah</span></li>`;
  if ($("cmds")._h !== html) { $("cmds").innerHTML = html; $("cmds")._h = html; }
}

// ---------- Menu ----------
const VIEWS = { home: "Beranda", sensor: "Grafik sensor", surya: "Panel surya", kontrol: "Kontrol motor" };
function moveInd() {
  const b = document.querySelector(".nav button.active"), ind = $("navInd");
  if (!b) return;
  ind.style.width = b.offsetWidth + "px"; ind.style.height = b.offsetHeight + "px";
  ind.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
}
function show(name) {
  if (!VIEWS[name]) name = "home";
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === "v-" + name));
  [...$("v-" + name).children].forEach((c, i) => c.style.setProperty("--i", i));
  document.querySelectorAll(".nav button").forEach(b => {
    const on = b.dataset.view === name;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  $("viewTitle").textContent = VIEWS[name];
  moveInd();
  if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
  scrollTo({ top: 0, behavior: REDUCED ? "auto" : "smooth" });
}
document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => show(b.dataset.view)));
addEventListener("resize", moveInd);
show(location.hash.slice(1));

function tickClock() {
  $("clock").textContent = new Date().toLocaleString("id-ID",
    { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
tickClock(); setInterval(tickClock, 15000);

// ---------- Layar pembuka ----------
let opened = false;
const splashMin = new Promise(r => setTimeout(r, REDUCED ? 0 : 1500));
async function openApp() {
  if (opened) return;
  opened = true;
  await splashMin;
  $("splash").classList.add("out");
  $("shell").classList.add("in");
  show(location.hash.slice(1));          // kartu muncul satu per satu saat halaman terbuka
  setTimeout(() => { $("shell").classList.add("done"); $("splash").remove(); moveInd(); }, REDUCED ? 0 : 1300);
}
setTimeout(openApp, 4000);               // jangan menunggu selamanya kalau internet lambat

// ---------- Mulai ----------
let source, timer, loading = false, again = false;
async function refresh() {
  if (loading) { again = true; return; }    // jangan memuat dobel
  loading = true; clearTimeout(timer);
  try {
    const data = await source.load();
    if (!opened) { await splashMin; openApp(); }
    render(data); $("appError").textContent = "";
  } catch (e) {
    openApp();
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
