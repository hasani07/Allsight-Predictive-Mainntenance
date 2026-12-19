const C = window.CONFIG;
const DEMO = !C.SUPABASE_URL;
const $ = id => document.getElementById(id);
const fmt = (v, d = 1) => v === null || v === undefined ? "–" : Number(v).toFixed(d);
const ok = v => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const idn = (v, d = 1) => !ok(v) ? "–" : Number(v).toLocaleString("id-ID", { minimumFractionDigits: d, maximumFractionDigits: d });
const rp = v => !ok(v) ? "–" : Math.round(v).toLocaleString("id-ID");
const OFFLINE_MS = 30000;
const H = 3600e3;
const jkt = () => new Date(Date.now() + 7 * H);          // WIB tanpa musim panas
const todayJkt = () => jkt().toISOString().slice(0, 10);
const DEFAULT_SETTINGS = { mode: "manual", level_on: 2.0, level_off: 1.0, level_dry: 0.3, dry_protect: false, level_alarm: 2.5, auto_freq: 45,
  power_source: "pln", tariff_name: "P-1/TR 6.600 VA-200 kVA", tariff_rp: 1699.53, diesel_rp: 6800, genset_l_per_kwh: 0.35,
  service_interval_h: 2000, last_service_at: null, last_service_hours: 0, vib_alarm: 4.5, temp_alarm: 100 };

// ---------- Sumber data ----------
function demoSource() {
  const rows = [], cmds = [], events = [], reqs = [];
  let running = true, hz = 40, rain = 0, level = 1.15, energy = 12.4, nextId = 1, hours = 1612.3, evId = 1, reqId = 1;
  const settings = { device_id: C.DEVICE_ID, ...DEFAULT_SETTINGS, last_service_at: new Date(Date.now() - 40 * 24 * H).toISOString(),
    last_service_hours: 1420, updated_at: new Date().toISOString() };
  const ev = (kind, lvl, message, ref_id = null) => events.unshift({ id: evId++, ts: new Date().toISOString(), kind, level: lvl, message, ref_id });
  function step(ts, raining) {
    if (raining) rain += Math.random() < 0.5 ? 0.1 : 0;
    level += (raining ? 0.0014 : -0.0001) - (running ? 0.0001 * hz / 50 : 0) + (Math.random() - 0.5) * 0.002;
    level = Math.max(0.3, level);
    const n = () => Math.random() - 0.5, load = running ? hz / 50 : 0;
    const power = running ? 0.75 * load ** 3 + 0.08 + n() * 0.02 : 0.01;
    energy += power * 10 / 3600;
    if (running) hours += 10 / 3600;
    rows.push({ ts: new Date(ts).toISOString(), water_level_m: level, rain_total_mm: rain,
      pressure_bar: running ? 2.4 * load ** 2 + n() * 0.1 : 0, vib_mms: running ? 0.9 * load + n() * 0.1 : 0.05,
      temp_c: 34 + 18 * load + n(), voltage_v: 224 + n() * 4, current_a: power * 1000 / (224 * 0.85),
      power_kw: power, energy_kwh: energy, pf: running ? 0.86 + n() * 0.04 : null, inv_running: running, inv_freq_hz: running ? hz : 0,
      pv_v: 17.5 + n(), pv_a: 1.2 + n() * 0.2, batt_v: 12.8 + n() * 0.1, batt_a: 1.5 + n() * 0.2,
      load_a: 0.4 + n() * 0.05, batt_soc: 72, grid_hz: 50 + n() * 0.08, run_hours: hours, on_genset: settings.power_source === "genset" });
    if (rows.length > 1500) rows.shift();
  }
  const now = Date.now();
  for (let i = 360; i > 0; i--) step(now - i * 10000, i < 180);

  // 30 hari terakhir, sintetis
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const day = new Date(Date.now() + 7 * H - i * 24 * H).toISOString().slice(0, 10);
    const part = i === 0 ? jkt().getUTCHours() / 24 : 1;
    const run_h = (2.5 + Math.sin(i / 3) * 1.5 + Math.random()) * part;
    const kwh = run_h * 0.42 + 0.15 * part, gen = i === 12 || i === 13 ? kwh * 0.7 : 0;
    daily.push({ day, kwh, kwh_genset: gen, saved_kwh: kwh * 0.38, run_h, pv_kwh: (0.25 + Math.random() * 0.15) * part,
      pf_avg: 0.85 + Math.random() * 0.04, v_avg: 223, v_min: 214, v_max: 229, hz_avg: 50, starts: Math.round((3 + Math.random() * 4) * part),
      level_max: 1 + Math.random(), run_hours_end: hours - i * 3.2 });
  }
  ev("boot", "info", "Mode demo dimulai. Data di halaman ini simulasi.");

  function autoLogic() {
    const s = settings;
    if (s.dry_protect && level <= s.level_dry && running) { running = false; ev("dry_stop", "danger", `Air ${level.toFixed(2)} m di bawah batas kering. Pompa dihentikan (proteksi pompa kering).`); }
    if (s.mode !== "auto") return;
    const pend = reqs.find(r => r.status === "pending");
    if (pend && Date.now() - new Date(pend.created_at) > 10 * 60e3) { pend.status = "expired"; ev("auto_expired", "warn", "Permintaan nyala tidak dijawab 10 menit, kedaluwarsa."); }
    if (!running && level >= s.level_on && !reqs.some(r => r.status === "pending")) {
      const r = { id: reqId++, created_at: new Date().toISOString(), level_m: level, status: "pending" };
      reqs.push(r);
      ev("auto_request", "warn", `Air ${level.toFixed(2)} m (batas nyala ${s.level_on} m). Nyalakan pompa ${s.auto_freq} Hz? Konfirmasi dalam 10 menit.`, r.id);
    }
    if (running && level <= s.level_off) { running = false; ev("auto_stop", "info", `Air ${level.toFixed(2)} m mencapai batas mati ${s.level_off} m. Pompa mati otomatis.`); }
  }
  const pinOk = pin => /^\d{6}$/.test(pin) ? "ok" : "PIN salah";
  return {
    async load() {
      step(Date.now(), true); autoLogic();
      daily[daily.length - 1].run_h += running ? 3 / 3600 : 0;
      return { rows, cmds: cmds.slice(-8).reverse(), settings: { ...settings }, pending: reqs.find(r => r.status === "pending") || null,
        events: events.slice(0, 60), daily, missing: false };
    },
    async send(pin, action, value) {
      if (pinOk(pin) !== "ok") return "PIN salah";
      if (action === "start") {
        if (settings.dry_protect && level <= settings.level_dry) { cmds.push({ id: nextId++, created_at: new Date().toISOString(), action, value, status: "failed" }); ev("dry_block", "warn", "Perintah jalan ditolak: air di bawah batas kering."); return "ok"; }
        running = true; ev("command", "info", "Perintah JALANKAN pompa dari web");
      }
      if (action === "stop") { running = false; ev("command", "info", "Perintah STOP pompa dari web"); }
      if (action === "set_freq") hz = value;
      cmds.push({ id: nextId++, created_at: new Date().toISOString(), action, value, status: "done" });
      return "ok";
    },
    async setSettings(pin, data) {
      if (pinOk(pin) !== "ok") return "PIN salah";
      const n = { ...settings, ...data };
      if (!(n.level_dry < n.level_off && n.level_off < n.level_on && n.level_on <= n.level_alarm) || n.auto_freq < 20 || n.auto_freq > 50)
        return "Nilai tidak valid. Syarat: batas kering < batas mati < batas nyala <= batas bahaya, frekuensi 20-50 Hz.";
      const msg = [];
      if (n.mode !== settings.mode) { msg.push("Mode diubah ke " + (n.mode === "auto" ? "OTOMATIS" : "MANUAL")); if (n.mode === "manual") reqs.forEach(r => r.status === "pending" && (r.status = "cancelled")); }
      if (n.power_source !== settings.power_source) msg.push("Sumber listrik: " + n.power_source.toUpperCase());
      if (n.dry_protect !== settings.dry_protect) msg.push("Proteksi pompa kering " + (n.dry_protect ? "DIAKTIFKAN" : "DIMATIKAN"));
      Object.assign(settings, n, { updated_at: new Date().toISOString() });
      ev("settings", "info", msg.join(". ") || "Pengaturan diubah dari web");
      return "ok";
    },
    async decide(pin, id, yes) {
      if (pinOk(pin) !== "ok") return "PIN salah";
      const r = reqs.find(x => x.id === id);
      if (!r || r.status !== "pending") return "Permintaan sudah tidak berlaku";
      r.status = yes ? "approved" : "rejected";
      if (yes) { hz = settings.auto_freq; running = true; ev("auto_ok", "info", `Nyala otomatis DISETUJUI dari web. Pompa dinyalakan ${hz} Hz.`); return "Disetujui. Pompa dinyalakan."; }
      ev("auto_no", "info", "Nyala otomatis DITOLAK dari web"); return "Ditolak. Pompa tidak dinyalakan.";
    },
    async markService(pin, note) {
      if (pinOk(pin) !== "ok") return "PIN salah";
      settings.last_service_at = new Date().toISOString(); settings.last_service_hours = hours;
      ev("service", "info", `Servis dicatat pada jam jalan ${hours.toFixed(1)}` + (note ? `. Catatan: ${note}` : ""));
      return "ok";
    }
  };
}

function supabaseSource(db) {
  let rows = [], daily = [], dailyAt = 0;
  const one = async q => { const r = await q; if (r.error) throw r.error; return r.data; };
  const rpc = async (fn, args) => one(db.rpc(fn, { p_device: C.DEVICE_ID, ...args }));
  return {
    async load() {
      // Ambil bertahap (Supabase membatasi 1000 baris per permintaan), maksimal 6 jam.
      let since = rows.length ? rows[rows.length - 1].ts : new Date(Date.now() - 6 * H).toISOString();
      for (;;) {
        const { data, error } = await db.from("readings").select("*").eq("device_id", C.DEVICE_ID)
          .gt("ts", since).order("ts").limit(1000);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 1000) break;
        since = data[data.length - 1].ts;
      }
      rows = rows.filter(r => Date.now() - new Date(r.ts) < 24 * H);
      const cmds = await one(db.from("commands").select("*").eq("device_id", C.DEVICE_ID).order("id", { ascending: false }).limit(8));

      // Fitur baru (butuh tambah-fitur.sql). Kalau belum ada, halaman lain tetap jalan.
      const [s, p, e] = await Promise.all([
        db.from("settings").select("*").eq("device_id", C.DEVICE_ID).maybeSingle(),
        db.from("auto_requests").select("*").eq("device_id", C.DEVICE_ID).eq("status", "pending").order("id", { ascending: false }).limit(1),
        db.from("events").select("*").eq("device_id", C.DEVICE_ID).order("id", { ascending: false }).limit(60)
      ]);
      const missing = !!(s.error || p.error || e.error);
      if (!missing && Date.now() - dailyAt > 60e3) {
        const d = await db.rpc("energy_daily", { p_device: C.DEVICE_ID, p_days: 35 });
        if (!d.error) { daily = d.data || []; dailyAt = Date.now(); }
      }
      return { rows, cmds, settings: s.data || null, pending: (p.data || [])[0] || null, events: e.data || [], daily, missing };
    },
    listen(onChange) {          // Supabase Realtime: web diberi tahu saat ada perubahan
      if (!db.channel) return;
      const ch = db.channel("allsight");
      for (const t of ["readings", "commands", "events", "auto_requests", "settings"])
        ch.on("postgres_changes", { event: "*", schema: "public", table: t }, onChange);
      ch.subscribe();
    },
    async send(pin, action, value) { return rpc("send_command", { p_pin: pin, p_action: action, p_value: value }); },
    async setSettings(pin, data) { dailyAt = 0; return rpc("set_settings", { p_pin: pin, p_data: data }); },
    async decide(pin, id, yes) { return rpc("decide_auto", { p_pin: pin, p_id: id, p_ok: yes }); },
    async markService(pin, note) { return rpc("mark_service", { p_pin: pin, p_note: note || null }); },
    async eventsSince(days) {
      return one(db.from("events").select("*").eq("device_id", C.DEVICE_ID)
        .gt("ts", new Date(Date.now() - days * 24 * H).toISOString()).order("ts").limit(2000));
    }
  };
}

// ---------- Animasi ----------
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Angka berjalan dari nilai lama ke nilai baru. f: pemformat angka (opsional).
function countTo(el, v, dec = 1, f = null) {
  const show = x => f ? f(x) : x.toFixed(dec);
  if (v === null || v === undefined || v === "" || isNaN(v)) { cancelAnimationFrame(el._raf); el._v = null; el.textContent = "–"; return; }
  v = Number(v);
  const from = el._v == null ? 0 : el._v;
  el._v = v;
  cancelAnimationFrame(el._raf);
  if (REDUCED || from === v) { el.textContent = show(v); return; }
  const t0 = performance.now(), dur = 900;
  const tick = t => {
    const p = Math.min(1, (t - t0) / dur), e = 1 - (1 - p) ** 3;
    el.textContent = show(from + (v - from) * e);
    if (p < 1) el._raf = requestAnimationFrame(tick);
  };
  el._raf = requestAnimationFrame(tick);
}

// Ubin dibuat sekali, lalu angkanya saja yang diperbarui.
function tiles(id, items) {
  const box = $(id);
  items.forEach(([name, v, unit, dec, f], i) => {
    let t = box.querySelector(`[data-k="${name}"]`);
    if (!t) {
      t = document.createElement("div");
      t.className = "tile"; t.dataset.k = name; t.style.setProperty("--i", i);
      t.innerHTML = `<span>${name}</span><strong></strong><small>${unit}</small>`;
      box.appendChild(t);
    }
    countTo(t.querySelector("strong"), v, dec, f);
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
const TOOLTIP = { backgroundColor: "#0f3a33", titleColor: "#9ec4b9", bodyColor: "#fff", padding: 12, cornerRadius: 12,
  displayColors: false, titleFont: { weight: "500" }, bodyFont: { size: 14, weight: "600" } };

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
  const min = data.length ? Math.min(...data) : 0;
  const prev = bands && (bands.lines || []).map(l => l.value).filter(v => v < min).sort((a, b) => b - a)[0];
  const suggestedMin = bands && bands.fromBelow && prev !== undefined ? prev * 0.98 : undefined;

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
          tooltip: { ...TOOLTIP, callbacks: { label: c => `${Number(c.raw).toFixed(dec)} ${unit}` } }
        },
        scales: {
          x: { ticks: { maxTicksLimit: 6, maxRotation: 0, color: "#8a9c97", font: { size: 11 } }, grid: { display: false }, border: { display: false } },
          y: { suggestedMax, suggestedMin, ticks: { maxTicksLimit: 5, color: "#8a9c97", font: { size: 11 }, padding: 8 },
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
    c.options.plugins.bands = bands; c.options.scales.y.suggestedMax = suggestedMax; c.options.scales.y.suggestedMin = suggestedMin;
    c.update("none");
  }
}

// Grafik batang energi harian: PLN + genset bertumpuk, surya di sampingnya.
function dailyChart(daily, s) {
  if (!window.Chart) return;
  const d = daily.slice(-30);
  const labels = d.map(x => new Date(x.day + "T00:00:00").toLocaleDateString("id-ID", { day: "numeric", month: "short" }));
  const pln = d.map(x => Math.max(0, (Number(x.kwh) || 0) - (Number(x.kwh_genset) || 0)));
  const gen = d.map(x => Number(x.kwh_genset) || 0);
  const pv = d.map(x => Number(x.pv_kwh) || 0);
  const head = $("cDaily").closest(".card").querySelector(".card-head");
  const total = pln.reduce((a, b) => a + b, 0) + gen.reduce((a, b) => a + b, 0);
  let st = head.querySelector(".stat");
  if (!st) { st = document.createElement("div"); st.className = "stat"; head.appendChild(st); }
  st.innerHTML = d.length ? `<span>rata-rata <b>${idn(total / d.length, 2)}</b> kWh/hari</span>` : `<span>belum ada data</span>`;
  const cost = i => pln[i] * s.tariff_rp + gen[i] * s.genset_l_per_kwh * s.diesel_rp;
  const ds = (label, data, color, stack) => ({ label, data, backgroundColor: color, stack, borderRadius: 6, borderSkipped: false, maxBarThickness: 26 });
  const datasets = [ds("PLN", pln, "#2a9d78", "a"), ds("Genset", gen, "#ee8a57", "a"), ds("Surya", pv, "#f3c64b", "b")];
  if (!charts.cDaily) {
    charts.cDaily = new Chart($("cDaily"), {
      type: "bar", data: { labels, datasets },
      options: {
        maintainAspectRatio: false, animation: REDUCED ? false : { duration: 900, easing: "easeOutQuart" },
        plugins: { legend: { display: false },
          tooltip: { ...TOOLTIP, displayColors: true, bodyFont: { size: 13, weight: "600" },
            callbacks: { label: c => `${c.dataset.label}: ${idn(c.raw, 2)} kWh`, footer: it => `Biaya ± Rp${rp(cost(it[0].dataIndex))}` } } },
        scales: {
          x: { stacked: true, ticks: { maxTicksLimit: 10, maxRotation: 0, color: "#8a9c97", font: { size: 11 } }, grid: { display: false }, border: { display: false } },
          y: { stacked: true, beginAtZero: true, ticks: { maxTicksLimit: 5, color: "#8a9c97", font: { size: 11 }, padding: 8 },
               grid: { color: "rgba(15,36,32,.06)", drawTicks: false }, border: { display: false } }
        }
      }
    });
  } else {
    const c = charts.cDaily;
    c.data.labels = labels; c.data.datasets.forEach((x, i) => x.data = datasets[i].data);
    c.options.plugins.tooltip.callbacks.footer = it => `Biaya ± Rp${rp(cost(it[0].dataIndex))}`;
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

// Bar zona kecil (ISO/IEC/PLN) dengan penanda nilai.
function zbar(id, value, edges, colors, maxV, minV = 0) {
  const box = $(id);
  const key = edges.join() + maxV + minV;
  if (box._built !== key) {
    let prev = minV;
    box.innerHTML = edges.concat(maxV).map((e, i) => {
      const w = (e - prev) / (maxV - minV) * 100; prev = e;
      return `<span style="width:${w}%;background:${colors[i]}"><em>${i < edges.length ? String(e).replace(".", ",") : ""}</em></span>`;
    }).join("") + "<i></i>";
    box._built = key;
  }
  const m = box.querySelector("i");
  m.style.display = value == null ? "none" : "";
  if (value != null) m.style.left = Math.min(100, Math.max(0, (value - minV) / (maxV - minV) * 100)) + "%";
}
const eta = h => h == null ? null : h < 1 ? `± ${Math.max(1, Math.round(h * 60))} menit` : h < 48 ? `± ${Math.round(h)} jam` : `± ${Math.round(h / 24)} hari`;

const list = (id, pairs) => $(id).innerHTML = pairs.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
const pct = (v, max) => Math.max(0, Math.min(100, (v || 0) / max * 100));
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// ---------- Hitungan energi & biaya ----------
function energyStats(daily, s) {
  const today = todayJkt(), month = today.slice(0, 7);
  const m = daily.filter(d => String(d.day).slice(0, 7) === month);
  const t = daily.find(d => String(d.day) === today) || {};
  const sum = (arr, k) => arr.reduce((a, d) => a + (Number(d[k]) || 0), 0);
  const kwh = sum(m, "kwh"), gen = sum(m, "kwh_genset"), pln = kwh - gen;
  const liters = gen * s.genset_l_per_kwh, costPln = pln * s.tariff_rp, costGen = liters * s.diesel_rp, cost = costPln + costGen;
  const j = jkt(), dim = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth() + 1, 0)).getUTCDate();
  const elapsed = j.getUTCDate() - 1 + (j.getUTCHours() + j.getUTCMinutes() / 60) / 24;
  const tk = Number(t.kwh) || 0, tg = Number(t.kwh_genset) || 0;
  const runh = sum(m, "run_h"), saved = sum(m, "saved_kwh");
  return {
    kwh, gen, pln, liters, costPln, costGen, cost, saved, savedRp: saved * s.tariff_rp, runh, pv: sum(m, "pv_kwh"),
    pvRp: sum(m, "pv_kwh") * s.tariff_rp,
    proj: elapsed >= 0.5 && m.length ? cost / elapsed * dim : null,
    projKwh: elapsed >= 0.5 && m.length ? kwh / elapsed * dim : null,
    todayKwh: daily.length ? tk : null, todayCost: daily.length ? (tk - tg) * s.tariff_rp + tg * s.genset_l_per_kwh * s.diesel_rp : null,
    todayRun: Number(t.run_h) || 0, todayStarts: t.starts ?? null,
    perHour: runh > 0.05 ? kwh / runh : null, days: m.length
  };
}

// Kesehatan listrik dari data 10 menit terakhir.
function powerQuality(rows) {
  const now = Date.now();
  const rec = rows.filter(r => now - new Date(r.ts) < 10 * 60e3);
  const pfRun = rec.filter(r => r.inv_running && Number(r.pf) > 0).map(r => Number(r.pf));
  const v = rec.filter(r => Number(r.voltage_v) > 50).map(r => Number(r.voltage_v));
  const hz = rec.filter(r => Number(r.grid_hz) > 40).map(r => Number(r.grid_hz));
  const out = { pf: avg(pfRun), v: avg(v), vMin: v.length ? Math.min(...v) : null, vMax: v.length ? Math.max(...v) : null, hz: avg(hz), issues: [], rank: 0 };
  out.pfZone = out.pf == null ? null : out.pf >= 0.95 ? ["Baik", "zA"] : out.pf >= 0.85 ? ["Cukup", "zB"] : ["Rendah", "zD"];
  out.vZone = out.v == null ? null : out.v >= 198 && out.v <= 231 ? ["Normal", "zA"] : ["Di luar batas", "zD"];
  out.hzZone = out.hz == null ? null : out.hz >= 49.5 && out.hz <= 50.5 ? ["Normal", "zA"] : ["Di luar batas", "zD"];
  if (out.pf != null && out.pf < 0.85) { out.issues.push(`cos φ ${idn(out.pf, 2)} di bawah 0,85: daya reaktif tinggi, arus dan rugi kabel lebih besar.`); out.rank = Math.max(out.rank, 1); }
  if (out.v != null && (out.v < 198 || out.v > 231)) { out.issues.push(`Tegangan rata-rata ${idn(out.v, 0)} V di luar 198–231 V. Motor bisa panas atau inverter trip.`); out.rank = 3; }
  if (out.vMin != null && out.vMax - out.vMin > 15) { out.issues.push(`Tegangan naik-turun ${idn(out.vMax - out.vMin, 0)} V dalam 10 menit.`); out.rank = Math.max(out.rank, 1); }
  if (out.hz != null && (out.hz < 49.5 || out.hz > 50.5)) { out.issues.push(`Frekuensi ${idn(out.hz, 2)} Hz di luar 49,5–50,5 Hz (cek genset).`); out.rank = 3; }
  return out;
}

// ---------- Tampilan ----------
let lastData = null, formDirty = false, formStamp = null;
function render(d) {
  lastData = d;
  const { rows, cmds } = d;
  const S = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
  const daily = d.daily || [];
  const last = rows[rows.length - 1] || {};
  const online = !!last.ts && Date.now() - new Date(last.ts) < OFFLINE_MS;
  $("online").textContent = online ? "Perangkat online" : "Perangkat offline";
  $("online").className = "pill " + (online ? "ok" : "bad");
  $("setupNote").hidden = !d.missing;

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

  // Energi, listrik, servis
  const E = energyStats(daily, S);
  const PQ = powerQuality(rows);
  const hoursNow = ok(last.run_hours) ? Number(last.run_hours)
    : [...rows].reverse().map(r => r.run_hours).find(ok) ?? daily.map(x => x.run_hours_end).filter(ok).pop() ?? null;
  const SV = Predict.service(daily, d.settings ? S : null, online ? h : null, hoursNow != null ? Number(hoursNow) : null);

  // Peringatan
  const alerts = [];
  if (!online) alerts.push(["bad", "Perangkat tidak mengirim data. Cek listrik dan WiFi ESP32."]);
  else {
    if (f.rank >= 1) alerts.push([f.rank >= 2 ? "bad" : "warn", `Status banjir ${f.status}: tinggi air ${fmt(f.level, 2)} m.`]);
    h.issues.forEach(i => alerts.push(["warn", i]));
    PQ.issues.forEach(i => alerts.push([PQ.rank >= 3 ? "bad" : "warn", i]));
  }
  if (d.pending) alerts.unshift(["bad", "Pompa menunggu konfirmasi nyala otomatis."]);
  if (SV.urgent) alerts.push(["warn", `Servis pompa segera: ${SV.reason}.`]);
  $("alerts").innerHTML = (alerts.length ? alerts : [["", "Semua normal. Tidak ada peringatan."]])
    .map(([c, t]) => `<li class="${c}">${t}</li>`).join("");

  // Ubin
  tiles("sumTiles", [
    ["Biaya bulan ini (Rp)", daily.length ? E.cost : null, "", 0, rp],
    ["Energi hari ini", E.todayKwh, "kWh", 2, x => idn(x, 2)],
    ["Hemat inverter (Rp)", daily.length ? E.savedRp : null, "", 0, rp],
    ["cos φ", PQ.pf, "", 2, x => idn(x, 2)],
    ["Servis berikutnya", SV.days == null ? null : Math.max(0, SV.days), "hari", 0, x => x < 1 ? "0" : idn(x, 0)],
    ["Jam jalan hari ini", daily.length ? E.todayRun : null, "jam", 1, x => idn(x, 1)]
  ]);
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

  renderMode(d, S, last);
  renderEnergy(d, S, E, PQ);
  renderService(d, S, SV, E, hoursNow);
  renderEvents(d.events || []);
  fillSettings(d.settings, S, last);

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
  chart("cPf", view.filter(r => r.inv_running), "pf", "#2a9d78", "", 2,
    { ...zones([{ v: 0.85, label: "Batas PLN 0,85", color: "#c62828" }], ["rgba(214,69,69,.08)", "rgba(42,157,120,.05)"]), fromBelow: true });
  chart("cVolt", view, "voltage_v", "#3b5bdb", "V", 0,
    { ...zones([{ v: 198, label: "198 V", color: "#c62828" }, { v: 231, label: "231 V", color: "#c62828" }],
      ["rgba(214,69,69,.08)", "rgba(42,157,120,.05)", "rgba(214,69,69,.08)"]), fromBelow: true });
  dailyChart(daily, S);

  // Riwayat perintah
  const names = { start: "Jalankan", stop: "Stop", set_freq: "Atur frekuensi" };
  const st = { pending: "menunggu", sent: "dikirim", done: "berhasil", failed: "gagal", expired: "kedaluwarsa", cancelled: "dibatalkan" };
  const src = { auto: " (otomatis)", telegram: " (Telegram)" };
  const html = cmds.map(c => `<li><time>${new Date(c.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
    <span>${names[c.action] || c.action}${c.action === "set_freq" ? " " + Number(c.value) + " Hz" : ""}${src[c.source] || ""}</span>
    <span class="st ${c.status}">${st[c.status] || c.status}</span></li>`).join("") || `<li><span></span><span>Belum ada perintah</span></li>`;
  if ($("cmds")._h !== html) { $("cmds").innerHTML = html; $("cmds")._h = html; }
}

function renderMode(d, S, last) {
  const auto = d.settings && S.mode === "auto";
  $("modePill").textContent = !d.settings ? "Mode –" : auto ? "Mode OTOMATIS" : "Mode MANUAL";
  $("modePill").classList.toggle("auto", !!auto);
  $("modeInfo").innerHTML = !d.settings ? "Mode otomatis belum aktif (jalankan tambah-fitur.sql)."
    : (auto ? `Mode <b>OTOMATIS</b>: saat air ≥ <b>${idn(S.level_on, 2)} m</b> pompa minta konfirmasi (web/Telegram) lalu jalan ${S.auto_freq} Hz. Mati sendiri saat air ≤ <b>${idn(S.level_off, 2)} m</b>. `
            : `Mode <b>MANUAL</b>: pompa hanya dijalankan dari tombol. `) +
      (S.dry_protect ? `Proteksi kering <b>aktif</b>: pompa dihentikan dan dilarang jalan bila air ≤ ${idn(S.level_dry, 2)} m.` : `Proteksi kering <b>mati</b>.`);

  // Banner konfirmasi
  const p = d.pending;
  $("autoBanner").hidden = !p;
  if (p) {
    const left = Math.max(0, new Date(p.created_at).getTime() + 10 * 60e3 - Date.now());
    const mm = Math.floor(left / 60e3), ss = String(Math.floor(left / 1000) % 60).padStart(2, "0");
    $("autoText").textContent = `Air ${idn(p.level_m, 2)} m melewati batas nyala ${idn(S.level_on, 2)} m. Nyalakan pompa ${S.auto_freq} Hz? ` +
      (left ? `Sisa waktu ${mm}:${ss}.` : "Waktu habis, menunggu permintaan baru.");
    $("autoYes").dataset.id = $("autoNo").dataset.id = p.id;
  }
}

function renderEnergy(d, S, E, PQ) {
  const has = (d.daily || []).length > 0;
  countTo($("costMonth"), has ? E.cost : null, 0, rp);
  $("srcChip").textContent = S.power_source === "genset" ? "GENSET" : "PLN";
  $("srcChip").className = "chip " + (S.power_source === "genset" ? "stop" : "run");
  list("costInfo", [
    ["Hari ini", has ? "Rp" + rp(E.todayCost) : "–"],
    ["Perkiraan akhir bulan", E.proj != null ? "Rp" + rp(E.proj) : "menunggu data"],
    ["PLN", has ? `Rp${rp(E.costPln)} (${idn(E.pln, 1)} kWh)` : "–"],
    ["Genset (solar)", has ? `Rp${rp(E.costGen)}` : "–"],
    ["Tarif", `${esc(S.tariff_name)}, Rp${idn(S.tariff_rp, 2)}/kWh`]
  ]);
  countTo($("kwhMonth"), has ? E.kwh : null, 1, x => idn(x, 1));
  list("kwhInfo", [
    ["Hari ini", has ? idn(E.todayKwh, 2) + " kWh" : "–"],
    ["Perkiraan akhir bulan", E.projKwh != null ? idn(E.projKwh, 0) + " kWh" : "–"],
    ["Energi per jam pompa jalan", E.perHour != null ? idn(E.perHour, 2) + " kWh/jam" : "–"],
    ["Jam jalan bulan ini", has ? idn(E.runh, 1) + " jam" : "–"],
    ["Dari panel surya", has ? `${idn(E.pv, 2)} kWh (± Rp${rp(E.pvRp)})` : "–"]
  ]);
  countTo($("savedKwh"), has ? E.saved : null, 1, x => idn(x, 1));
  list("savedInfo", [
    ["Nilai rupiah", has ? "Rp" + rp(E.savedRp) : "–"],
    ["Dibanding pemakaian", has && E.kwh > 0 ? idn(E.saved / (E.kwh + E.saved) * 100, 0) + "% lebih hemat" : "–"]
  ]);

  // Kesehatan listrik
  const worst = PQ.pf == null && PQ.v == null ? -1 : PQ.rank;
  $("pqStatus").textContent = worst < 0 ? "MENUNGGU DATA" : worst === 0 ? "BAIK" : worst === 1 ? "PERHATIAN" : "BURUK";
  $("pqStatus").className = "status r" + (worst < 0 ? "" : worst);
  $("pfVal").textContent = idn(PQ.pf, 2);
  $("pfZone").textContent = PQ.pfZone ? PQ.pfZone[0] : "pompa belum jalan";
  $("pfZone").className = "zone " + (PQ.pfZone ? PQ.pfZone[1] : "");
  zbar("pfBar", PQ.pf, [0.85, 0.95], ["#ffb8b8", "#d9efc4", "#bfe8d6"], 1, 0.6);
  $("voltVal").textContent = idn(PQ.v, 0);
  $("voltZone").textContent = PQ.vZone ? PQ.vZone[0] : "–";
  $("voltZone").className = "zone " + (PQ.vZone ? PQ.vZone[1] : "");
  zbar("voltBar", PQ.v, [198, 231], ["#ffb8b8", "#bfe8d6", "#ffb8b8"], 250, 180);
  $("voltNote").textContent = PQ.vMin != null ? `Normal 198–231 V. 10 menit terakhir: ${idn(PQ.vMin, 0)}–${idn(PQ.vMax, 0)} V.` : "Normal 198–231 V (220 V −10% / +5%).";
  $("hzVal").textContent = idn(PQ.hz, 2);
  $("hzZone").textContent = PQ.hzZone ? PQ.hzZone[0] : "–";
  $("hzZone").className = "zone " + (PQ.hzZone ? PQ.hzZone[1] : "");
  zbar("hzBar", PQ.hz, [49.5, 50.5], ["#ffb8b8", "#bfe8d6", "#ffb8b8"], 51, 49);
  $("pqIssues").innerHTML = PQ.issues.map(i => `<li>${i}</li>`).join("") +
    (PQ.pf != null ? `<li class="muted-li">Inverter dengan penyearah membuat cos φ terbaca lebih rendah walau motor sehat. Pantau perubahannya dari nilai awal.</li>` : "");

  // Genset
  countTo($("dieselL"), has ? E.liters : null, 1, x => idn(x, 1));
  $("gensetChip").textContent = S.power_source === "genset" ? "SEDANG DIPAKAI" : "TIDAK DIPAKAI";
  $("gensetChip").className = "chip " + (S.power_source === "genset" ? "stop" : "");
  list("gensetInfo", [
    ["Energi dari genset", has ? idn(E.gen, 2) + " kWh" : "–"],
    ["Biaya solar", has ? "Rp" + rp(E.costGen) : "–"],
    ["Asumsi", `${idn(S.genset_l_per_kwh, 2)} L/kWh × Rp${rp(S.diesel_rp)}/L`],
    ["Biaya per jam pompa jalan", E.perHour != null ? `± Rp${rp(E.perHour * S.genset_l_per_kwh * S.diesel_rp)} (genset) / Rp${rp(E.perHour * S.tariff_rp)} (PLN)` : "–"]
  ]);
}

function renderService(d, S, SV, E, hoursNow) {
  const has = SV.days != null;
  $("svcDays").textContent = !has ? "–" : SV.days < 1 ? "Segera" : idn(SV.days, 0);
  $("svcUnit").textContent = has && SV.days >= 1 ? "hari lagi" : "";
  const date = has ? new Date(Date.now() + SV.days * 24 * H).toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" }) : "";
  $("svcWhen").textContent = !d.settings ? "Jalankan tambah-fitur.sql untuk mengaktifkan jadwal servis."
    : !has ? (hoursNow == null ? "Menunggu data jam jalan dari ESP32 (upload .ino terbaru)." : "Belum bisa diperkirakan: pompa belum cukup lama dipakai.")
    : SV.days < 1 ? `Alasan: ${SV.reason}.`
    : `${SV.days >= 7 ? `± ${idn(SV.days / 7, SV.days >= 14 ? 0 : 1)} minggu lagi, ` : ""}sekitar ${date}. Alasan: ${SV.reason}.`;
  $("svcStatus").textContent = !has ? "BELUM ADA DATA" : SV.urgent ? "SEGERA" : SV.days < 14 ? "DEKAT" : "AMAN";
  $("svcStatus").className = "status r" + (!has ? "" : SV.urgent ? 3 : SV.days < 14 ? 1 : 0);
  list("svcInfo", [
    ["Servis terakhir", S.last_service_at ? new Date(S.last_service_at).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }) : "belum dicatat"],
    ["Jam jalan sejak servis", SV.sinceService != null ? `${idn(SV.sinceService, 0)} dari ${idn(S.service_interval_h, 0)} jam` : "–"],
    ["Rata-rata pemakaian", SV.avgDailyH != null ? idn(SV.avgDailyH, 1) + " jam/hari (14 hari)" : "–"],
    ["Perkiraan dari jam jalan", SV.byHours != null ? (SV.byHours < 1 ? "sudah waktunya" : idn(SV.byHours, 0) + " hari") : "–"],
    ["Perkiraan dari kondisi", SV.byCondition != null ? (SV.byCondition < 1 ? "segera" : idn(SV.byCondition, 0) + " hari") : "tidak ada tren memburuk"]
  ]);
  $("svcTodo").innerHTML = SV.todo.map(t => `<li>${t}</li>`).join("");

  const daily = d.daily || [];
  const week = daily.slice(-7);
  const startsWeek = avg(week.map(x => Number(x.starts) || 0));
  tiles("opTiles", [
    ["Jam jalan total", hoursNow, "jam", 0, x => idn(x, 0)],
    ["Sejak servis", SV.sinceService, "jam", 0, x => idn(x, 0)],
    ["Jalan hari ini", daily.length ? E.todayRun : null, "jam", 1, x => idn(x, 1)],
    ["Start hari ini", E.todayStarts, "kali", 0],
    ["Rata-rata start", startsWeek, "kali/hari", 1, x => idn(x, 1)],
    ["Energi per jam jalan", E.perHour, "kWh", 2, x => idn(x, 2)]
  ]);
  const iss = [];
  if (E.todayStarts > 20 || startsWeek > 20) iss.push("Pompa terlalu sering start-stop. Perlebar jarak batas nyala dan batas mati di menu Atur.");
  $("opIssues").innerHTML = iss.map(i => `<li>${i}</li>`).join("");
}

const KIND = { auto_request: "Minta nyala", auto_ok: "Disetujui", auto_no: "Ditolak", auto_expired: "Kedaluwarsa", auto_stop: "Mati otomatis",
  dry_stop: "Proteksi kering", dry_block: "Proteksi kering", command: "Perintah", command_failed: "Perintah gagal", settings: "Pengaturan",
  service: "Servis", alarm: "Peringatan", normal: "Normal", daily: "Ringkasan", boot: "Perangkat", radar_lost: "Sensor" };
function renderEvents(events) {
  const html = events.map(e => `<li class="${e.level}"><time>${new Date(e.ts).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>
    <span><b>${KIND[e.kind] || esc(e.kind)}</b> · ${esc(e.message)}</span></li>`).join("") || `<li><time></time><span>Belum ada kejadian.</span></li>`;
  if ($("events")._h !== html) { $("events").innerHTML = html; $("events")._h = html; }
}

// ---------- Form pengaturan ----------
const TARIFFS = [
  ["P-1/TR 6.600 VA-200 kVA (kantor pemerintah)", 1699.53],
  ["P-3/TR (penerangan jalan umum)", 1699.53],
  ["B-2/TR 6.600 VA-200 kVA (bisnis)", 1444.70],
  ["R-1/TR 1.300-2.200 VA (rumah tangga)", 1444.70],
  ["R-2/TR 3.500-5.500 VA (rumah tangga)", 1699.53],
  ["R-3/TR 6.600 VA ke atas (rumah tangga)", 1699.53],
  ["S-1/TR 3.500 VA-200 kVA (sosial)", 900],
  ["Lainnya (isi manual)", null]
];
$("tariffPreset").innerHTML = TARIFFS.map(([n], i) => `<option value="${i}">${n}</option>`).join("");
const NUM_FIELDS = ["level_alarm", "level_on", "level_off", "level_dry", "auto_freq", "tariff_rp", "diesel_rp", "genset_l_per_kwh",
  "service_interval_h", "vib_alarm", "temp_alarm"];
let formMode = "manual", formSrc = "pln", formDry = false, liveLevel = null;
// Terima koma atau titik sebagai desimal: "0,6" = "0.6". Titik ribuan (1.699,53) juga dipahami.
function parseNum(v) {
  let t = String(v ?? "").trim().replace(/\s/g, "");
  if (!t) return NaN;
  if (t.includes(",") && t.includes(".")) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(",", ".");
  return /^-?\d*\.?\d+$/.test(t) ? Number(t) : NaN;
}
const showNum = v => ok(v) ? String(Number(v)).replace(".", ",") : "";

function segSet(box, attr, val) {
  box.querySelectorAll("button").forEach(b => { const on = b.dataset[attr] === val; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
}
function modeHelp() {
  $("modeHelp").textContent = formMode === "auto"
    ? "Otomatis: saat air mencapai batas nyala, pompa meminta konfirmasi di web dan Telegram, lalu jalan setelah disetujui. Mati sendiri di batas mati."
    : "Manual: pompa hanya jalan dari tombol di menu Kontrol.";
}
function ruler() {
  const v = k => parseNum($("s_" + k).value) || 0;
  const max = Math.max(v("level_alarm") * 1.25, (liveLevel || 0) * 1.1, 0.5);
  const pos = x => Math.max(0, Math.min(100, x / max * 100));
  const lines = [["level_alarm", "Bahaya", "#c62828"], ["level_on", "Nyala", "#c2581c"], ["level_off", "Mati", "#17694f"], ["level_dry", "Kering", "#7a5b00"]];
  $("ruler").innerHTML = `<div class="water" style="height:${pos(liveLevel || 0)}%"></div>` +
    lines.filter(([k]) => k !== "level_dry" || formDry).map(([k, n, c]) => `<div class="ln" style="bottom:${pos(v(k))}%;border-color:${c}"><em style="color:${c}">${n}</em></div>`).join("");
}
function fillSettings(settings, S, last) {
  liveLevel = ok(last.water_level_m) ? Number(last.water_level_m) : null;
  const stamp = settings ? settings.updated_at || JSON.stringify(settings) : "default";
  if (!formDirty && stamp !== formStamp) {
    formStamp = stamp;
    for (const k of NUM_FIELDS) $("s_" + k).value = showNum(S[k]);
    formMode = S.mode; formSrc = S.power_source; formDry = !!S.dry_protect;
    const i = TARIFFS.findIndex(([n, v]) => n.startsWith(S.tariff_name) || S.tariff_name.startsWith(n.split(" (")[0]));
    $("tariffPreset").value = i >= 0 && TARIFFS[i][1] === Number(S.tariff_rp) ? i : TARIFFS.length - 1;
  }
  segSet($("modeSeg"), "mode", formMode); segSet($("srcSeg"), "src", formSrc); segSet($("drySeg"), "dry", formDry ? "on" : "off");
  $("s_level_dry").closest("label").classList.toggle("dim", !formDry);
  modeHelp(); ruler();
  $("setSave").disabled = !settings && !DEMO;
}
document.querySelectorAll("#v-atur input, #v-atur select").forEach(el => el.addEventListener("input", () => {
  if (el.id !== "setPin") formDirty = true;
  if (el.id === "tariffPreset") { const t = TARIFFS[el.value]; if (t[1] != null) $("s_tariff_rp").value = showNum(t[1]); }
  ruler();
}));
$("modeSeg").onclick = e => { const b = e.target.closest("button"); if (!b) return; formMode = b.dataset.mode; formDirty = true; segSet($("modeSeg"), "mode", formMode); modeHelp(); };
$("drySeg").onclick = e => { const b = e.target.closest("button"); if (!b) return; formDry = b.dataset.dry === "on"; formDirty = true; segSet($("drySeg"), "dry", b.dataset.dry); $("s_level_dry").closest("label").classList.toggle("dim", !formDry); ruler(); };
$("srcSeg").onclick = e => { const b = e.target.closest("button"); if (!b) return; formSrc = b.dataset.src; formDirty = true; segSet($("srcSeg"), "src", formSrc); };

$("setSave").onclick = async () => {
  const pin = $("setPin").value;
  if (!/^\d{6}$/.test(pin)) { $("setMsg").textContent = "Masukkan PIN 6 angka dulu."; $("setPin").focus(); return; }
  const data = { mode: formMode, power_source: formSrc, dry_protect: formDry };
  const LABEL = { level_alarm: "Batas bahaya", level_on: "Batas nyala", level_off: "Batas mati", level_dry: "Batas kering",
    auto_freq: "Frekuensi otomatis", tariff_rp: "Tarif", diesel_rp: "Harga solar", genset_l_per_kwh: "Konsumsi genset",
    service_interval_h: "Interval servis", vib_alarm: "Batas getaran", temp_alarm: "Batas suhu" };
  for (const k of NUM_FIELDS) {
    const v = parseNum($("s_" + k).value);
    if (!Number.isFinite(v) || v < 0) { $("setMsg").textContent = `${LABEL[k]}: isi dengan angka, misalnya 0,6`; $("s_" + k).focus(); return; }
    data[k] = v;
  }
  const f2 = x => String(x).replace(".", ",");
  const bad = !(data.level_dry < data.level_off) ? `Batas kering (${f2(data.level_dry)}) harus lebih kecil dari batas mati (${f2(data.level_off)}).`
    : !(data.level_off < data.level_on) ? `Batas mati (${f2(data.level_off)}) harus lebih kecil dari batas nyala (${f2(data.level_on)}).`
    : !(data.level_on <= data.level_alarm) ? `Batas nyala (${f2(data.level_on)}) tidak boleh lebih besar dari batas bahaya (${f2(data.level_alarm)}).`
    : !(data.auto_freq >= 20 && data.auto_freq <= 50) ? "Frekuensi otomatis harus 20 sampai 50 Hz."
    : !(data.genset_l_per_kwh > 0 && data.genset_l_per_kwh < 2) ? "Konsumsi genset harus di antara 0 dan 2 L/kWh."
    : null;
  if (bad) { $("setMsg").textContent = bad; return; }
  const t = TARIFFS[$("tariffPreset").value];
  data.tariff_name = t[1] != null ? t[0].split(" (")[0] : "Tarif manual";
  if (data.mode === "auto" && lastData && lastData.settings && lastData.settings.mode !== "auto" &&
      !confirm("Aktifkan mode OTOMATIS? Pompa akan meminta konfirmasi saat air mencapai batas nyala, dan mati sendiri di batas mati.")) return;
  $("setSave").disabled = true; $("setMsg").textContent = "Menyimpan…";
  try {
    const r = await source.setSettings(pin, data);
    $("setMsg").textContent = r === "ok" ? "Pengaturan tersimpan. ESP32 memakai pengaturan baru dalam ± 15 detik." : r;
    if (r === "ok") { formDirty = false; formStamp = null; } else $("setPin").value = "";
    refresh();
  } catch (e) { $("setMsg").textContent = "Gagal menyimpan: " + e.message; }
  $("setSave").disabled = false;
};

// ---------- Servis & laporan ----------
$("svcSave").onclick = async () => {
  const pin = $("svcPin").value;
  if (!/^\d{6}$/.test(pin)) { $("svcMsg").textContent = "Masukkan PIN 6 angka dulu."; return; }
  if (!confirm("Catat servis sekarang? Hitungan jam jalan servis berikutnya dimulai dari nol.")) return;
  try {
    const r = await source.markService(pin, $("svcNote").value.trim());
    $("svcMsg").textContent = r === "ok" ? "Servis tercatat." : r;
    if (r === "ok") $("svcNote").value = "";
    $("svcPin").value = ""; refresh();
  } catch (e) { $("svcMsg").textContent = "Gagal: " + e.message; }
};

$("report").onclick = async () => {
  if (!lastData) return;
  const S = { ...DEFAULT_SETTINGS, ...(lastData.settings || {}) };
  let events = lastData.events.slice().reverse();
  try { if (source.eventsSince) events = await source.eventsSince(30); } catch (e) { /* pakai yang sudah ada */ }
  const n = (v, d = 2) => ok(v) ? Number(v).toFixed(d).replace(".", ",") : "";
  const rows = [["Laporan ALLSIGHT", C.DEVICE_ID], ["Dibuat", new Date().toLocaleString("id-ID")],
    ["Tarif", S.tariff_name, n(S.tariff_rp)], ["Solar per liter", n(S.diesel_rp, 0), "Konsumsi genset L/kWh", n(S.genset_l_per_kwh)], [],
    ["Tanggal", "Energi (kWh)", "Dari genset (kWh)", "Biaya (Rp)", "Solar (L)", "Hemat inverter (kWh)", "Pompa jalan (jam)", "Jumlah start",
     "cos phi rata-rata", "Tegangan rata-rata (V)", "Tegangan min (V)", "Tegangan maks (V)", "Air tertinggi (m)", "Energi surya (kWh)"]];
  for (const x of (lastData.daily || []).slice(-30)) {
    const gen = Number(x.kwh_genset) || 0, kwh = Number(x.kwh) || 0;
    rows.push([x.day, n(kwh), n(gen), n((kwh - gen) * S.tariff_rp + gen * S.genset_l_per_kwh * S.diesel_rp, 0), n(gen * S.genset_l_per_kwh),
      n(x.saved_kwh), n(x.run_h), x.starts ?? "", n(x.pf_avg), n(x.v_avg, 0), n(x.v_min, 0), n(x.v_max, 0), n(x.level_max), n(x.pv_kwh)]);
  }
  rows.push([], ["Riwayat kejadian 30 hari"], ["Waktu", "Tingkat", "Jenis", "Kejadian"]);
  for (const e of events) rows.push([new Date(e.ts).toLocaleString("id-ID"), e.level, KIND[e.kind] || e.kind, e.message]);
  const csv = rows.map(r => r.map(c => { c = String(c ?? ""); return /[;"\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c; }).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `laporan-allsight-${todayJkt()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
};

// ---------- Konfirmasi nyala otomatis ----------
async function decide(yes) {
  const pin = $("autoPin").value, id = Number($("autoYes").dataset.id);
  if (!/^\d{6}$/.test(pin)) { $("autoMsg").textContent = "Masukkan PIN 6 angka dulu."; $("autoPin").focus(); return; }
  if (yes && !confirm("Nyalakan pompa sekarang? Pastikan tidak ada orang di dekat pompa.")) return;
  $("autoYes").disabled = $("autoNo").disabled = true;
  try {
    const r = await source.decide(pin, id, yes);
    $("autoMsg").textContent = r;
    if (/PIN/.test(r)) $("autoPin").value = "";
    refresh();
  } catch (e) { $("autoMsg").textContent = "Gagal: " + e.message; }
  $("autoYes").disabled = $("autoNo").disabled = false;
  setTimeout(() => $("autoMsg").textContent = "", 6000);
}
$("autoYes").onclick = () => decide(true);
$("autoNo").onclick = () => decide(false);

// ---------- Menu ----------
const VIEWS = { home: "Beranda", sensor: "Grafik sensor", energi: "Energi & biaya", surya: "Panel surya", kontrol: "Kontrol motor",
  servis: "Servis & riwayat", atur: "Pengaturan" };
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
  Object.values(charts).forEach(c => c.resize());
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
