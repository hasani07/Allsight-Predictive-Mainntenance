// Kosongkan URL = MODE DEMO (data simulasi).
// Isi dari Supabase > Project Settings > API. Pakai kunci "anon/publishable", JANGAN service_role.
window.CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
  DEVICE_ID: "rumah-pompa-1",

  // Ambang batas. Sesuaikan dengan kondisi lapangan.
  WATER: { waspada: 1.5, siaga: 2.0, awas: 2.5 },          // meter
  VIB:   { waspada: 0.71, siaga: 1.8, bahaya: 4.5 },        // mm/s RMS (acuan ISO 10816-1 kelas I, motor kecil)
  TEMP:  { waspada: 60, bahaya: 75 },                       // °C bodi motor
  PRESSURE_MIN_RUNNING: 0.5,                                // bar, saat pompa jalan
  CURRENT_MAX: 6.0                                          // A, sisi input inverter
};
