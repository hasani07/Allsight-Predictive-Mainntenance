window.CONFIG = {
  SUPABASE_URL: "https://jsicbviwulkkrjesrqpx.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_VreqO3ryUY2vzyIVWhAhmw_RobS6fMG",
  DEVICE_ID: "rumah-pompa-1",

  // Ambang batas. Sesuaikan dengan kondisi lapangan.
  WATER: { waspada: 1.5, siaga: 2.0, awas: 2.5 },          // meter
  VIB:   { waspada: 0.71, siaga: 1.8, bahaya: 4.5 },        // mm/s
  TEMP:  { waspada: 60, bahaya: 75 },                       // °C
  PRESSURE_MIN_RUNNING: 0.5,                                // bar
  CURRENT_MAX: 6.0                                          // A
};
