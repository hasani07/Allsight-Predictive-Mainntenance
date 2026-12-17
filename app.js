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
let RANGE_MIN = 60;                      // rentang grafik, menit
const charts = {};

// Garis ambang dan pita zona di belakang grafik.
const bandsPlugin = {
  id: "bands",
  beforeDatasetsDraw(c) {
    const b = c.options.plugins.bands;
    if (!b) return;
    const { ctx, chartArea: a, scales: { y } } = c;
    ctx.save();
    for (const z of b.zones || []) {
      const top = Math.max(a.top, y.getPixelForValue(z.to == null ? y.max : z.to));
      const bot = Math.min(a.bottom, y.getPixelForValue(z.from == null ? y.min : z.from));
      if (bot > top) { ctx.fillStyle = z.color; ctx.fillRect(a.left, top, a.right - a.left, bot - top); }
    }
    ctx.font = "600 10.5px Inter, sans-serif"; ctx.textAlign = "right";
    for (const l of b.lines || []) {
      const py = y.getPixelForValue(l.value);
      if (py < a.top - 1 || py > a.bottom + 1) continue;
      ctx.strokeStyle = l.color; ctx.lineWidth = 1.2; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = l.color; ctx.fillText(l.label, a.right - 4, py - 5);
    }
    ctx.restore();
  }
};

// Titik terlalu banyak diringkas jadi rata-rata per kelompok (maks ~300 titik).
function downsample(rows, key, max = 300) {
  const pts = rows.filter(r => r[key] != null).map(r => [new Date(r.ts).getTime(), Number(r[key])]);
  if (pts.length <= max) return pts;
  const step = pts.length / max, out = [];
  for (let i = 0; i < max; i++) {
    const g = pts.slice(Math.floor(i * step), Math.floor((i + 1) * step));
    out.push([g[g.length - 1][0], g.reduce((s, p) => s + p[1], 0) / g.length]);
  }
  return out;
}

function chart(id, rows, key, color, unit, dec = 2, bands = null) {
  if (!window.Chart) return;
  const pts = downsample(rows, key);
  const labels = pts.map(p => new Date(p[0]).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }));
  const data = pts.map(p => p[1]);

  // Ringkasan di pojok kartu: terkini, min, maks.
  const head = $(id).closest(".card").querySelector(".card-head");
  let st = head.querySelector(".stat");
  if (!st) { st = document.createElement("div"); st.className = "stat"; head.appendChild(st); }
  st.innerHTML = data.length
    ? `<span>min <b>${Math.min(...data).toFixed(dec)}</b></span><span>maks <b>${Math.max(...data).toFixed(dec)}</b></span><span class="now">terkini <b>${data[data.length - 1].toFixed(dec)}</b> ${unit}</span>`
    : `<span>belum ada data</span>`;

  // Sumbu dibuat cukup tinggi agar batas berikutnya terlihat.
  const max = data.length ? Math.max(...data) : 0;
  const next = bands && (bands.lines || []).map(l => l.value).filter(v => v > max).sort((a, b) => a - b)[0];
  const suggestedMax = next !== undefined ? next * 1.08 : undefined;

  if (!charts[id]) {
    charts[id] = new Chart($(id), {
      type: "line",
      data: { labels, datasets: [{ data, borderColor: color, borderWidth: 2.4, tension: 0.4, cubicInterpolationMode: "monotone",
        pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: color, pointHoverBorderColor: "#fff", pointHoverBorderWidth: 2,
        fill: true,
        backgroundColor: ctx => {
          const a = ctx.chart.chartArea;
          if (!a) return color + "22";
          const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
          g.addColorStop(0, color + "50"); g.addColorStop(0.7, color + "10"); g.addColorStop(1, color + "00");
          return g;
        } }] },
      options: {
        animation: REDUCED ? false : { duration: 1100, easing: "easeOutQuart" },
        maintainAspectRatio: false,
        layout: { padding: { top: 6 } },
        plugins: {
          legend: { display: false },
          bands,
          tooltip: { backgroundColor: "#0f3a33", titleColor: "#9ec4b9", bodyColor: "#fff", padding: 12, cornerRadius: 12,
            displayColors: false, titleFont: { weight: "500" }, bodyFont: { size: 14, weight: "600" },
            callbacks: { label: c => `${Number(c.raw).toFixed(dec)} ${unit}` } }
        },
        scales: {
          x: { ticks: { maxTicksLimit: 6, maxRotation: 0, color: "#8a9c97", font: { size: 11 } }, grid: { display: false }, border: { display: false } },
          y: { suggestedMax, ticks: { maxTicksLimit: 5, color: "#8a9c97", font: { size: 11 }, padding: 8 },
               grid: { color: "rgba(15,36,32,.06)", drawTicks: false }, border: { display: false } }
        },
        interaction: { intersect: false, mode: "index" },
        hover: { intersect: false }
      },
      plugins: [bandsPlugin, {
        id: "crosshair",          // garis vertikal mengikuti kursor
        afterDatasetsDraw(c) {
          const act = c.tooltip && c.tooltip.getActiveElements();
          if (!act || !act.length) return;
          const x = act[0].element.x, { top, bottom } = c.chartArea, ctx = c.ctx;
          ctx.save(); ctx.strokeStyle = "rgba(15,58,51,.25)"; ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke(); ctx.restore();
        }
      }]
    });
  } else {
    const c = charts[id];
    c.data.labels = labels; c.data.datasets[0].data = data;
    c.options.plugins.bands = bands; c.options.scales.y.suggestedMax = suggestedMax;
    c.update("none");
  }
}

// Pita zona dari daftar batas: [{v, label, color}] → zona berwarna + garis putus-putus.
function zones(limits, fills) {
  const z = [], l = [];
  limits.forEach((x, i) => {
    z.push({ from: i ? limits[i - 1].v : null, to: x.v, color: fills[i] });
    l.push({ value: x.v, label: x.label, color: x.color });
  });
  z.push({ from: limits[limits.length - 1].v, to: null, color: fills[limits.length] });
  return { zones: z, lines: l };
}

// Bar zona kecil (ISO/IEC) dengan penanda nilai.
function zbar(id, value, edges, colors, maxV) {
  const box = $(id);
  if (!box._built) {
    let prev = 0;
    box.innerHTML = edges.concat(maxV).map((e, i) => {
      const w = (e - prev) / maxV * 100; prev = e;
      return `<span style="width:${w}%;background:${colors[i]}"><em>${i < edges.length ? e : ""}</em></span>`;
    }).join("") + "<i></i>";
    box._built = true;
  }
  const m = box.querySelector("i");
  m.style.display = value == null ? "none" : "";
  if (value != null) m.style.left = Math.min(100, Math.max(0, value / maxV * 100)) + "%";
}
const eta = h => h == null ? null : h < 1 ? `± ${Math.max(1, Math.round(h * 60))} menit` : h < 48 ? `± ${Math.round(h)} jam` : `± ${Math.round(h / 24)} hari`;

const list = (id, pairs) => $(id).innerHTML = pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
const pct = (v, max) => Math.max(0, Math.min(100, (v || 0) / max * 100));

// ---------- Tampilan ----------
let lastData = null;
function render(d) {
  lastData = d;
  const { rows, cmds } = d;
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
  const VZ = h.std.vib, TZ = h.std.temp;
  const vib = online ? h.vib : null, tmp = online ? h.temp : null;
  countTo($("vibVal"), vib ? vib.value : null, 2);
  $("vibZone").textContent = vib ? "Zona " + vib.zone : "–";
  $("vibZone").className = "zone" + (vib ? " z" + vib.zone : "");
  $("vibZone").title = vib ? vib.label : "";
  zbar("vibBar", vib ? vib.value : null, [VZ.ab, VZ.bc, VZ.cd], ["#bfe8d6", "#d9efc4", "#ffe2a0", "#ffb8b8"], VZ.cd * 1.3);
  $("vibStd").textContent = `ISO 10816-1 ${VZ.name}` + (vib ? `: ${vib.label}` : "");
  countTo($("tempVal"), tmp ? tmp.value : null, 1);
  const tz = { normal: "Normal", waspada: "Waspada", bahaya: "Bahaya" };
  $("tempZone").textContent = tmp ? tz[tmp.zone] : "–";
  $("tempZone").className = "zone" + (tmp ? " z" + tmp.zone : "");
  zbar("tempBar", tmp ? tmp.value : null, [TZ.waspada, TZ.bahaya], ["#bfe8d6", "#ffe2a0", "#ffb8b8"], TZ.bahaya + 25);
  $("tempStd").textContent = `IEC 60034-1 isolasi kelas ${TZ.cls} (belitan maks ${TZ.winding} °C, batas bodi ± ${TZ.bahaya} °C)`;
  list("healthInfo", [
    ["Getaran ke zona C", vib ? (vib.zone >= "C" ? "sudah tercapai" : eta(vib.etaC) || "tidak ada tren naik") : "–"],
    ["Getaran ke zona D", vib ? (vib.zone === "D" ? "sudah tercapai" : eta(vib.etaD) || "tidak ada tren naik") : "–"],
    ["Perubahan dari normal", vib && vib.change != null ? `${vib.change >= 0 ? "+" : ""}${vib.change.toFixed(2)} mm/s (batas ${vib.changeLimit.toFixed(2)})` : "menunggu data 1 jam"],
    ["Suhu ke batas waspada", tmp ? (tmp.zone !== "normal" ? "sudah tercapai" : eta(tmp.etaWaspada) || "tidak ada tren naik") : "–"]
  ]);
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

  // Grafik sesuai rentang yang dipilih
  const view = rows.filter(r => Date.now() - new Date(r.ts) < RANGE_MIN * 60e3);
  const W = C.WATER;
  chart("cWater", view, "water_level_m", "#0b6e8a", "m", 2, zones(
    [{ v: W.waspada, label: "Waspada", color: "#b8860b" }, { v: W.siaga, label: "Siaga", color: "#c2581c" }, { v: W.awas, label: "Awas", color: "#c62828" }],
    ["rgba(42,157,120,.05)", "rgba(240,180,40,.08)", "rgba(240,130,60,.09)", "rgba(214,69,69,.1)"]));
  chart("cRain", view, "rain_total_mm", "#3b5bdb", "mm", 1);
  chart("cVib", view, "vib_mms", "#7048a8", "mm/s", 2, zones(
    [{ v: VZ.ab, label: "A/B", color: "#5f8f3e" }, { v: VZ.bc, label: "B/C", color: "#b8860b" }, { v: VZ.cd, label: "C/D", color: "#c62828" }],
    ["rgba(42,157,120,.06)", "rgba(120,190,80,.06)", "rgba(240,180,40,.09)", "rgba(214,69,69,.1)"]));
  chart("cTemp", view, "temp_c", "#d0632a", "°C", 1, zones(
    [{ v: TZ.waspada, label: "Waspada", color: "#b8860b" }, { v: TZ.bahaya, label: `Batas kelas ${TZ.cls}`, color: "#c62828" }],
    ["rgba(42,157,120,.05)", "rgba(240,180,40,.09)", "rgba(214,69,69,.1)"]));
  chart("cBatt", view, "batt_v", "#2a9d78", "V", 2);
  chart("cPv", view, "pv_v", "#ee8a57", "V", 2);
  chart("cPress", view, "pressure_bar", "#17694f", "bar", 2);
  chart("cPower", view, "power_kw", "#b07d00", "kW", 2);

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
  document.body.dataset.view = name;
  moveInd();
  if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
  scrollTo({ top: 0, behavior: REDUCED ? "auto" : "smooth" });
}
document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => show(b.dataset.view)));
addEventListener("resize", moveInd);
document.querySelectorAll("#range button").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll("#range button").forEach(x => x.classList.toggle("on", x === b));
  RANGE_MIN = Number(b.dataset.r);
  if (lastData) render(lastData);
}));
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
