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

  function health(rows, cfg) {
    const last = rows[rows.length - 1] || {};
    if (!num(last.vib_mms) && !num(last.temp_c))
      return { score: null, status: "TIDAK ADA DATA", issues: [], vibEtaHours: null };
    let score = 100; const issues = [];
    const add = (pts, msg) => { score -= pts; issues.push(msg); };
    const v = Number(last.vib_mms), T = Number(last.temp_c);
    if (num(last.vib_mms)) {
      if (v >= cfg.VIB.bahaya) add(50, "Getaran berbahaya: hentikan pompa, periksa bearing, kopling, dan baut dudukan.");
      else if (v >= cfg.VIB.siaga) add(25, "Getaran tinggi: jadwalkan pemeriksaan alignment dan bearing.");
      else if (v >= cfg.VIB.waspada) add(8, "Getaran mulai naik: pantau trennya.");
    }
    if (num(last.temp_c)) {
      if (T >= cfg.TEMP.bahaya) add(40, "Motor terlalu panas: cek pendinginan dan beban.");
      else if (T >= cfg.TEMP.waspada) add(15, "Suhu motor di atas normal.");
    }
    // Tekanan dan arus hanya dinilai saat pompa berjalan.
    if (last.inv_running) {
      if (num(last.pressure_bar) && last.pressure_bar < cfg.PRESSURE_MIN_RUNNING)
        add(25, "Tekanan rendah saat pompa jalan: cek dry run, sumbatan hisap, atau kebocoran.");
      if (num(last.current_a) && last.current_a > cfg.CURRENT_MAX)
        add(25, "Arus berlebih: cek impeller tersumbat atau motor bermasalah.");
    }
    score = Math.max(0, score);
    // Perkiraan waktu getaran mencapai batas bahaya (hanya data saat jalan).
    const s = slopePerHour(rows.filter(r => r.inv_running), "vib_mms", 24 * H, 2 * H);
    const vibEtaHours = s > 0.01 && v < cfg.VIB.bahaya ? (cfg.VIB.bahaya - v) / s : null;
    return { score, issues, vibEtaHours: vibEtaHours !== null && vibEtaHours <= 720 ? vibEtaHours : null,
             status: score >= 85 ? "BAIK" : score >= 60 ? "PERLU DIPANTAU" : "PERLU TINDAKAN" };
  }

  const api = { slopePerHour, rainInWindow, rainClass, flood, health };
  if (typeof module !== "undefined") module.exports = api; else root.Predict = api;
})(this);
