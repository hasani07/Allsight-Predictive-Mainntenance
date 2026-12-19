// Prediksi berbasis tren (regresi linier) dan aturan. Fungsi murni, bisa diuji dengan node.
(function (root) {
  const H = 3600e3;
  const t = r => new Date(r.ts).getTime();
  const num = v => v !== null && v !== undefined && Number.isFinite(Number(v));

  // Kemiringan per jam dari titik dalam jendela waktu. null jika data kurang.
  function slopePerHour(rows, key, windowMs, minSpanMs) {
    if (!rows.length) return null;
    const end = t(rows[rows.length - 1]);
    const pts = rows.filter(r => num(r[key]) && end - t(r) <= windowMs)
                    .map(r => [(t(r) - end) / H, Number(r[key])]);
    if (pts.length < 5 || (pts[pts.length - 1][0] - pts[0][0]) * H < minSpanMs) return null;
    const n = pts.length;
    const mx = pts.reduce((s, p) => s + p[0], 0) / n;
    const my = pts.reduce((s, p) => s + p[1], 0) / n;
    let sxy = 0, sxx = 0;
    for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
    return sxx ? sxy / sxx : null;
  }

  // Curah hujan dalam jendela, dari nilai akumulasi (tahan terhadap reset sensor).
  function rainInWindow(rows, windowMs) {
    if (!rows.length) return 0;
    const end = t(rows[rows.length - 1]);
    let prev = null, sum = 0;
    for (const r of rows) {
      if (!num(r.rain_total_mm)) continue;
      const v = Number(r.rain_total_mm);
      if (prev !== null && end - t(r) < windowMs) sum += v >= prev ? v - prev : v;
      prev = v;
    }
    return sum;
  }

  function rainClass(mm) {          // intensitas per jam, kategori BMKG
    if (mm > 20) return "Sangat lebat";
    if (mm > 10) return "Lebat";
    if (mm > 5) return "Sedang";
    if (mm >= 0.5) return "Ringan";
    return "Tidak hujan";
  }

  function flood(rows, cfg) {
    const last = rows[rows.length - 1] || {};
    const rain1h = rainInWindow(rows, H);
    const out = { level: null, rise: null, in1h: null, eta: null, rain1h,
                  rain24h: rainInWindow(rows, 24 * H), status: "TIDAK ADA DATA", rank: -1 };
    if (!num(last.water_level_m)) return out;
    const level = Number(last.water_level_m);
    const rise = slopePerHour(rows, "water_level_m", 0.5 * H, 5 * 60e3);
    const in1h = rise === null ? null : Math.max(0, level + rise);
    let rank = level >= cfg.awas ? 3 : level >= cfg.siaga ? 2 : level >= cfg.waspada ? 1 : 0;
    // Peringatan dini: proyeksi 1 jam atau hujan lebat menaikkan status (maksimal SIAGA).
    if (in1h !== null && rise > 0.05) {
      if (in1h >= cfg.siaga) rank = Math.max(rank, 2);
      else if (in1h >= cfg.waspada) rank = Math.max(rank, 1);
    }
    if (rain1h > 10) rank = Math.max(rank, 1);
    const next = [cfg.waspada, cfg.siaga, cfg.awas].find(x => x > level);
    let eta = null;
    if (next !== undefined && rise > 0.05) {
      const hours = (next - level) / rise;
      if (hours <= 6) eta = { minutes: Math.round(hours * 60), target: next };
    }
    return Object.assign(out, { level, rise, in1h, eta, rank,
      status: ["NORMAL", "WASPADA", "SIAGA", "AWAS"][rank] });
  }

  // ---------- Standar ----------
  // ISO 10816-1 (Annex B): batas zona kecepatan getaran RMS 10–1000 Hz, mm/s.
  const ISO_VIB = {
    I:   { ab: 0.71, bc: 1.8, cd: 4.5,  name: "Kelas I (mesin kecil ≤ 15 kW)" },
    II:  { ab: 1.12, bc: 2.8, cd: 7.1,  name: "Kelas II (15–75 kW)" },
    III: { ab: 1.8,  bc: 4.5, cd: 11.2, name: "Kelas III (> 75 kW, dudukan kaku)" },
    IV:  { ab: 2.8,  bc: 7.1, cd: 18.0, name: "Kelas IV (> 75 kW, dudukan lentur)" }
  };
  const VIB_ZONE = {
    A: "Baik (seperti mesin baru)", B: "Memuaskan, aman jangka panjang",
    C: "Kurang memuaskan, rencanakan perbaikan", D: "Tidak dapat diterima, bisa merusak"
  };
  // IEC 60034-1: suhu maksimum belitan per kelas isolasi. Sensor menempel di bodi,
  // yang biasanya 20–30 °C lebih dingin dari belitan, jadi batas bodi = belitan − 30 °C.
  const IEC_CLASS = { B: 130, F: 155, H: 180 };

  function vibStd(cfg) {
    const k = (cfg.VIB_CLASS || "I").toUpperCase();
    return Object.assign({ cls: k }, ISO_VIB[k] || ISO_VIB.I);
  }
  function tempStd(cfg) {
    const k = ((cfg.MOTOR && cfg.MOTOR.insulation) || "B").toUpperCase();
    const winding = IEC_CLASS[k] || IEC_CLASS.B;
    const bahaya = winding - 30;
    return { cls: k, winding, bahaya, waspada: bahaya - 20 };
  }
  const vibZone = (v, z) => v >= z.cd ? "D" : v >= z.bc ? "C" : v >= z.ab ? "B" : "A";
  function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; }
  // Jam sampai nilai mencapai target dari tren naik. null kalau tidak naik / terlalu jauh.
  function etaHours(now, target, slope, maxH) {
    if (slope === null || slope <= 0 || now >= target) return null;
    const h = (target - now) / slope;
    return h <= maxH ? h : null;
  }

  function health(rows, cfg) {
    const last = rows[rows.length - 1] || {};
    const VZ = vibStd(cfg), TZ = tempStd(cfg);
    const out = { score: null, status: "TIDAK ADA DATA", issues: [], vibEtaHours: null, vib: null, temp: null,
                  std: { vib: VZ, temp: TZ } };
    if (!num(last.vib_mms) && !num(last.temp_c)) return out;
    let score = 100; const issues = [];
    const add = (pts, msg) => { score -= pts; issues.push(msg); };
    const running = rows.filter(r => r.inv_running);

    // Getaran: kriteria I (besaran) dan kriteria II (perubahan dari kondisi normal).
    if (num(last.vib_mms)) {
      const v = Number(last.vib_mms), zone = vibZone(v, VZ);
      const s = slopePerHour(running, "vib_mms", 24 * H, 2 * H);
      const end = t(last);
      const base = median(running.filter(r => num(r.vib_mms) && end - t(r) > H && end - t(r) <= 24 * H).map(r => Number(r.vib_mms)));
      const change = base === null ? null : v - base;
      const changeLimit = 0.25 * VZ.bc;
      out.vib = { value: v, zone, label: VIB_ZONE[zone], baseline: base, change, changeLimit,
                  etaC: etaHours(v, VZ.bc, s, 720), etaD: etaHours(v, VZ.cd, s, 720) };
      if (zone === "D") add(60, `Getaran zona D (${v.toFixed(2)} mm/s): hentikan pompa, periksa bearing, kopling, dan baut dudukan.`);
      else if (zone === "C") add(30, `Getaran zona C (${v.toFixed(2)} mm/s): jangan dipakai jangka panjang, jadwalkan perbaikan.`);
      else if (zone === "B") add(5, "");
      if (change !== null && Math.abs(change) > changeLimit)
        add(15, `Getaran berubah ${change > 0 ? "+" : ""}${change.toFixed(2)} mm/s dari normal (batas ISO ${changeLimit.toFixed(2)}): periksa penyebabnya.`);
      out.vibEtaHours = out.vib.etaD;
    }

    // Suhu bodi motor terhadap kelas isolasi.
    if (num(last.temp_c)) {
      const T = Number(last.temp_c);
      const zone = T >= TZ.bahaya ? "bahaya" : T >= TZ.waspada ? "waspada" : "normal";
      const s = slopePerHour(rows, "temp_c", 2 * H, 20 * 60e3);
      out.temp = { value: T, zone, etaWaspada: etaHours(T, TZ.waspada, s, 24), etaBahaya: etaHours(T, TZ.bahaya, s, 24) };
      if (zone === "bahaya") add(40, `Bodi motor ${T.toFixed(1)} °C, melewati batas kelas ${TZ.cls}: cek pendinginan dan beban.`);
      else if (zone === "waspada") add(15, `Bodi motor ${T.toFixed(1)} °C, mendekati batas kelas ${TZ.cls}.`);
      else if (out.temp.etaBahaya !== null && out.temp.etaBahaya < 2) add(10, "Suhu motor naik cepat: diperkirakan melewati batas dalam 2 jam.");
    }

    // Tekanan dan arus hanya dinilai saat pompa berjalan.
    if (last.inv_running) {
      if (num(last.pressure_bar) && last.pressure_bar < cfg.PRESSURE_MIN_RUNNING)
        add(25, "Tekanan rendah saat pompa jalan: cek dry run, sumbatan hisap, atau kebocoran.");
      if (num(last.current_a) && last.current_a > cfg.CURRENT_MAX)
        add(25, "Arus berlebih: cek impeller tersumbat atau motor bermasalah.");
    }
    score = Math.max(0, score);
    return Object.assign(out, { score, issues: issues.filter(Boolean),
      status: score >= 85 ? "BAIK" : score >= 60 ? "PERLU DIPANTAU" : "PERLU TINDAKAN" });
  }

  // Jadwal servis: pilih yang paling cepat antara (1) sisa jam jalan dan (2) tren getaran/suhu.
  // daily: hasil energy_daily, s: settings, hr: hasil health(), hoursNow: jam jalan terkini.
  function service(daily, s, hr, hoursNow, now = Date.now()) {
    const out = { days: null, reason: null, byHours: null, byCondition: null, sinceService: null,
                  remainingH: null, avgDailyH: null, urgent: false, todo: [] };
    if (!s) return out;
    const today = new Date(now).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    const past = (daily || []).filter(d => d.day < today).slice(-14);
    const used = past.filter(d => num(d.run_h));
    out.avgDailyH = used.length ? used.reduce((a, d) => a + Number(d.run_h), 0) / used.length : null;

    if (num(hoursNow)) {
      out.sinceService = Math.max(0, hoursNow - Number(s.last_service_hours || 0));
      out.remainingH = Number(s.service_interval_h) - out.sinceService;
      if (out.remainingH <= 0) out.byHours = 0;
      else if (out.avgDailyH > 0.01) out.byHours = out.remainingH / out.avgDailyH;
    }

    const cond = [];
    if (hr && hr.vib) {
      if (hr.vib.zone === "C" || hr.vib.zone === "D") cond.push([0, `getaran sudah zona ${hr.vib.zone} (ISO 10816-1)`]);
      else if (hr.vib.etaC != null) cond.push([hr.vib.etaC / 24, "tren getaran menuju zona C"]);
    }
    if (hr && hr.temp) {
      if (hr.temp.zone !== "normal") cond.push([0, "suhu motor di atas batas waspada"]);
      else if (hr.temp.etaWaspada != null) cond.push([hr.temp.etaWaspada / 24, "tren suhu motor naik"]);
    }
    cond.sort((a, b) => a[0] - b[0]);
    if (cond.length) out.byCondition = cond[0][0];

    const cands = [];
    if (out.byHours != null) cands.push([out.byHours, out.remainingH <= 0 ? "jam jalan sudah melewati interval servis" : "sisa jam jalan sampai interval servis"]);
    if (cond.length) cands.push(cond[0]);
    cands.sort((a, b) => a[0] - b[0]);
    if (cands.length) { out.days = cands[0][0]; out.reason = cands[0][1]; }
    out.urgent = out.days != null && out.days < 3;

    if (out.byHours != null && out.byHours <= (out.days ?? Infinity) + 0.01)
      out.todo.push("Servis rutin: lumasi bearing, cek baut dudukan dan kopling, bersihkan saringan isap");
    if (hr && hr.vib && (hr.vib.zone >= "C" || hr.vib.etaC != null))
      out.todo.push("Getaran: cek kelurusan poros (alignment), keseimbangan impeler, dan kondisi bearing");
    if (hr && hr.temp && (hr.temp.zone !== "normal" || hr.temp.etaWaspada != null))
      out.todo.push("Suhu: cek kipas pendingin motor, beban berlebih, dan tegangan suplai");
    return out;
  }

  const api = { slopePerHour, rainInWindow, rainClass, flood, health, service, vibStd, tempStd, vibZone, ISO_VIB };
  if (typeof module !== "undefined") module.exports = api; else root.Predict = api;
})(this);
