/* Stand-alone preview backend: used ONLY when the page cannot reach server.py.
   It mirrors server.py --sim (same API and state shape) so the dashboard can be
   tried without a rover. Every state has sim:true, which shows the SIMULATION
   banner. Driving runs faster than real time so a preview mission is short. */
window.MockBackend = class {
  constructor() {
    const P = window.Planner;
    this.CROPS = {
      tomato: { name: "Tomato", moist: [25, 35], ph: [6.0, 6.8], ec_max: 2500, root_mm: 300 },
      lettuce: { name: "Lettuce", moist: [28, 38], ph: [6.0, 7.0], ec_max: 1300, root_mm: 200 },
      pepper: { name: "Pepper", moist: [25, 35], ph: [6.0, 6.8], ec_max: 1700, root_mm: 300 },
      olive: { name: "Olive", moist: [15, 25], ph: [6.5, 8.0], ec_max: 4000, root_mm: 600 },
      grape: { name: "Grape", moist: [18, 28], ph: [5.5, 7.0], ec_max: 2500, root_mm: 500 },
      wheat: { name: "Wheat", moist: [20, 30], ph: [6.0, 7.5], ec_max: 6000, root_mm: 400 },
    };
    this.cfg = { crop: "tomato", wetted_area_m2: 0.01, max_dose_ml: 60, pump_ml_per_s: 1.6, auto_dose: true, cruise_pct: 40,
      ntrip: { host: "", port: 2101, mount: "", user: "", password: "" } };
    // ---- demo farms
    const B = [[0, 0], [60, 0], [65, 35], [20, 45], [0, 30]];
    const orchardPath = P.zigzag(B, 8, 0, 2);
    const orchard = { id: "demo-orchard", name: "Demo orchard", mode: "outdoor", origin: [41.3275, 19.8187], boundary: B,
      nogo: [[[28.5, 13], [31.5, 13], [31.5, 25], [28.5, 25]]], path: orchardPath, points: P.stopsEvery(orchardPath, 20), home: [2, 2, 0],
      stopSpacing: 20, rowSpacing: 8, rowAngle: 0 };
    const hallPath = [[0.6, 0.6], [7.4, 0.6], [7.4, 1.6], [0.6, 1.6], [0.6, 3.6], [7.4, 3.6], [7.4, 4.4], [0.6, 4.4]];
    const hall = { id: "competition-hall", name: "Competition hall", mode: "indoor", origin: null, boundary: [[0, 0], [8, 0], [8, 5], [0, 5]],
      nogo: [[[3.5, 2.1], [4.5, 2.1], [4.5, 3.1], [3.5, 3.1]]], path: hallPath, points: P.stopsEvery(hallPath, 3), home: [0.6, 0.6, 90],
      stopSpacing: 3, rowSpacing: 1, rowAngle: 90 };
    [orchard, hall].forEach((f) => { f.route = P.buildLegs(f.path, f.points); f.routeLength = P.length(f.path); });
    this.farms = { [orchard.id]: orchard, [hall.id]: hall };
    this.farm = null; this.farmRev = 0;
    // ---- world
    this.x = 0; this.y = 0; this.h = 0; this.probe = 0; this.watered = {};
    this.drive = [0, 0]; this.driveUntil = 0; this.act = 0; this.actEnd = ""; this.peak = 0; this.amps = 0;
    this.pumpUntil = 0; this.vbat = 12.45; this.samples = []; this.log = []; this.trk = [0, 0];
    this.cycle = { state: "IDLE", step: "", progress: 0, result: null };
    this.abort = false; this.live = null;
    this.pose = { valid: false };
    this.nav = { state: "IDLE", reason: "", leg: 0, wp: 0, done: [], skipped: [], started: 0 };
    this.activate("demo-orchard");
    this.seed();
    this.t = performance.now();
    setInterval(() => this.step(), 50);
  }
  note(m) { this.log.push({ t: Date.now() / 1000, msg: m }); this.log = this.log.slice(-40); }
  activate(id) {
    const f = this.farms[id]; if (!f) return false;
    this.farm = JSON.parse(JSON.stringify(f)); this.farmRev++;
    const [hx, hy, hh] = f.home || [0, 0, 0];
    this.x = hx; this.y = hy; this.h = hh * Math.PI / 180;
    this.pose.valid = f.mode !== "indoor";
    if (f.mode === "indoor") this.pose.valid = true;   // preview: rover placed on the start mark
    this.nav = { state: "IDLE", reason: "", leg: 0, wp: 0, done: [], skipped: [], started: 0 };
    this.note("farm active: " + f.name);
    return true;
  }
  moistAt(x, y) {
    const b = 22 + 8 * Math.sin(x / 9) + 6 * Math.cos(y / 7) + 3 * Math.sin((x + y) / 4);
    return Math.max(5, Math.min(48, b + (this.watered[Math.round(x) + "," + Math.round(y)] || 0)));
  }
  seed() {
    const f = this.farms["demo-orchard"];
    f.points.slice(0, 6).forEach((p, i) => {
      const m = +this.moistAt(p.x, p.y).toFixed(1), ph = +(6.4 + 0.3 * Math.sin(p.x / 8)).toFixed(1), ec = Math.round(600 + m * 18);
      const s = { moisture: m, ph, ec, soil_temp: 17.4 }, plan = this.water(m);
      this.samples.unshift({ id: i + 1, ts: Date.now() / 1000 - (6 - i) * 240, farm: f.id, point_id: p.id, x: p.x, y: p.y,
        moisture: m, ph, ec, soil_temp: 17.4, soil_index: this.index(s)[0], deficit_mm: plan.deficit_mm,
        dose_ml: plan.needs_water ? plan.dose_ml_applied : 0, moisture_after: plan.needs_water ? +(m + 4.1).toFixed(1) : null, status: "ok" });
    });
  }
  water(m) {
    const c = this.CROPS[this.cfg.crop], t = (c.moist[0] + c.moist[1]) / 2;
    const def = Math.max(0, (t - m) / 100 * c.root_mm), dose = def * this.cfg.wetted_area_m2 * 1000;
    return { target_pct: t, deficit_mm: +def.toFixed(1), dose_ml: +dose.toFixed(1), dose_ml_applied: +Math.min(dose, this.cfg.max_dose_ml).toFixed(1),
      capped: dose > this.cfg.max_dose_ml, needs_water: m < c.moist[0] };
  }
  index(s) {
    const c = this.CROPS[this.cfg.crop];
    const band = (v, lo, hi, w) => v == null ? null : (v >= lo && v <= hi) ? 100 : Math.max(0, 100 - ((v < lo ? lo - v : v - hi) / w) * 100);
    const parts = { moisture: band(s.moisture, ...c.moist, 15), ph: band(s.ph, ...c.ph, 1.5),
      ec: s.ec == null ? null : s.ec <= c.ec_max ? 100 : Math.max(0, 100 - (s.ec - c.ec_max) / c.ec_max * 100), temp: band(s.soil_temp, 12, 28, 12) };
    const v = Object.values(parts).filter((x) => x != null);
    return [Math.round(v.reduce((a, b) => a + b, 0) / v.length), parts];
  }
  // ---------------------------------------------------------------- physics + navigator
  step() {
    const now = performance.now(), dt = Math.min(0.2, (now - this.t) / 1000); this.t = now;
    if (["DRIVING"].includes(this.nav.state)) this.navTick();
    let [l, r] = Date.now() < this.driveUntil ? this.drive : [0, 0];
    l = Math.max(-60, Math.min(60, l)); r = Math.max(-60, Math.min(60, r));
    if (this.probe > 1) l = r = 0;
    this.trk = [l, r];
    const k = this.farm && this.farm.mode === "indoor" ? 2 : 6;        // preview time-lapse
    const vl = l / 100 * 0.5 * k, vr = r / 100 * 0.5 * k;
    this.h += (vl - vr) / 0.36 * dt;
    const v = (vl + vr) / 2; this.x += v * Math.sin(this.h) * dt; this.y += v * Math.cos(this.h) * dt;
    this.amps = 0;
    if (this.act) {
      this.probe += this.act * 40 * dt;
      this.amps = this.probe > 30 ? 0.6 + (this.probe - 30) / 70 * 1.6 + (Math.random() - .5) * .2 : 0.5;
      this.peak = Math.max(this.peak, this.amps);
      if (this.probe >= 100) { this.probe = 100; this.act = 0; this.actEnd = "lower limit"; }
      if (this.probe <= 0) { this.probe = 0; this.act = 0; this.actEnd = "upper limit"; }
    }
    this.vbat = Math.max(10.9, this.vbat - 0.000015 * (Math.abs(l) + Math.abs(r) + 4) * dt);
  }
  navTick() {
    const f = this.farm, nv = this.nav, route = f.route || [];
    if (nv.leg >= route.length) { this.drive = [0, 0]; nv.state = "DONE"; nv.reason = `${nv.done.filter((d) => d !== "END").length} stops sampled`; this.note("mission complete"); return; }
    const leg = route[nv.leg], path = leg.path, indoor = f.mode === "indoor";
    const arrive = indoor ? 0.25 : 0.15, look = indoor ? 0.5 : 0.8;
    while (nv.wp < path.length - 1) {
      let gate = look;
      if (nv.wp > 0) {
        const a = path[nv.wp - 1], b = path[nv.wp], c = path[nv.wp + 1];
        const t = Math.abs(((Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1])) * 180 / Math.PI + 540) % 360 - 180);
        if (t > 35) gate = arrive;
      }
      if (Math.hypot(path[nv.wp][0] - this.x, path[nv.wp][1] - this.y) < gate) nv.wp++; else break;
    }
    const [tx, ty] = path[nv.wp], dEnd = Math.hypot(path.at(-1)[0] - this.x, path.at(-1)[1] - this.y);
    if (nv.wp === path.length - 1 && dEnd < arrive * (indoor ? 1 : 3)) {
      this.drive = [0, 0]; this.driveUntil = 0;
      if (!leg.sample || !nv.sample) { nv.done.push(leg.id); nv.leg++; nv.wp = 0; return; }
      nv.state = "SAMPLING"; this.runCycle(this.cfg.auto_dose, leg.id).then(() => {
        if (nv.state !== "SAMPLING") return;
        if (this.cycle.state === "ABORTED") nv.skipped.push(leg.id); else nv.done.push(leg.id);
        nv.leg++; nv.wp = 0; nv.state = "DRIVING";
      });
      return;
    }
    const bearing = (Math.atan2(tx - this.x, ty - this.y) * 180 / Math.PI + 360) % 360;
    const err = ((bearing - this.h * 180 / Math.PI) % 360 + 540) % 360 - 180;
    let l, r;
    if (Math.abs(err) > 45) [l, r] = err > 0 ? [35, -35] : [-35, 35];
    else { let v = 40 * Math.max(0.35, 1 - Math.abs(err) / 60); if (nv.wp === path.length - 1 && dEnd < 1) v *= 0.6; const t = 0.9 * err; l = v + t; r = v - t; }
    this.drive = [Math.round(l), Math.round(r)]; this.driveUntil = Date.now() + 400;
  }
  readSoil() {
    const ins = this.probe > 60, m = ins ? this.moistAt(this.x, this.y) : 0;
    return { moisture: +(m + (Math.random() - .5) * .6).toFixed(1), soil_temp: +(17.5 + (Math.random() - .5) * .4).toFixed(1),
      ec: ins ? Math.round(600 + m * 18) : 0, ph: +(6.4 + 0.3 * Math.sin(this.x / 8)).toFixed(1), t: Date.now() / 1000 };
  }
  sleep(ms) { return new Promise((res) => setTimeout(res, ms)); }
  async until(fn, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (this.abort) throw new Error("aborted by operator"); if (fn()) return; await this.sleep(80); }
    throw new Error("timeout");
  }
  async wait(ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (this.abort) throw new Error("aborted by operator"); await this.sleep(80); } }
  set(st, step, p) { Object.assign(this.cycle, { state: st, step, progress: p }); this.note(`cycle ${st}: ${step}`); }
  async runCycle(auto, pointId) {
    this.abort = false;
    const rec = { id: this.samples.length + 1, ts: Date.now() / 1000, farm: this.farm && this.farm.id, point_id: pointId || null,
      x: +this.x.toFixed(2), y: +this.y.toFixed(2), status: "ok", dose_ml: 0, moisture_after: null };
    try {
      this.set("LOWERING", "Driving probe into soil", 10); this.act = 1; this.peak = 0; this.actEnd = "";
      await this.until(() => this.act === 0, 10000);
      this.set("SETTLING", "Letting soil settle around electrodes", 30); await this.wait(900);
      this.set("READING", "Reading moisture, temperature, EC, pH", 45); await this.wait(900);
      const s = this.readSoil(); Object.assign(rec, s); rec.soil_index = this.index(s)[0];
      const plan = this.water(s.moisture); rec.deficit_mm = plan.deficit_mm;
      if (auto && plan.needs_water) {
        this.set("DOSING", `Injecting ${plan.dose_ml_applied.toFixed(0)} ml at root zone`, 60);
        this.pumpUntil = Date.now() + 1800; await this.wait(1800);
        rec.dose_ml = plan.dose_ml_applied;
        const k = Math.round(this.x) + "," + Math.round(this.y); this.watered[k] = (this.watered[k] || 0) + plan.dose_ml_applied / 12;
        this.set("SOAKING", "Waiting for water to spread", 72); await this.wait(900);
        this.set("VERIFYING", "Re-reading moisture after dose", 80); await this.wait(700);
        rec.moisture_after = this.readSoil().moisture;
      }
      this.set("RAISING", "Retracting probe", 90); this.act = -1;
      await this.until(() => this.act === 0, 10000);
      this.set("DONE", "Sample stored", 100);
      setTimeout(() => { if (this.cycle.state === "DONE") Object.assign(this.cycle, { state: "IDLE", step: "", progress: 0 }); }, 2500);
    } catch (e) {
      this.act = 0; this.pumpUntil = 0; rec.status = "aborted: " + e.message; this.set("ABORTED", e.message, 0);
    }
    if (rec.moisture !== undefined) this.samples.unshift(rec);
    this.cycle.result = rec; this.live = rec;
  }
  // ---------------------------------------------------------------- API
  async get(path) {
    if (path.startsWith("api/samples")) return this.samples;
    if (path === "api/farms") return { farms: Object.values(this.farms).map((f) => ({ id: f.id, name: f.name, mode: f.mode, points: f.points.length })), active: this.farm && this.farm.id };
    if (path === "api/farm") return this.farm || {};
    const tt = Date.now() / 600000, w = { air_temp: +(16 + 1.5 * Math.sin(tt)).toFixed(1), rh: +(62 + 6 * Math.cos(tt)).toFixed(1), pressure: 1013.2 };
    const svp = 0.6108 * Math.exp(17.27 * w.air_temp / (w.air_temp + 237.3)), g = Math.log(w.rh / 100) + 17.62 * w.air_temp / (243.12 + w.air_temp);
    const soil = this.probe >= 99 && this.cycle.state === "IDLE" ? this.readSoil() : (this.live || this.samples[0]);
    const d = { vpd: +(svp * (1 - w.rh / 100)).toFixed(2), dew_point: +(243.12 * g / (17.62 - g)).toFixed(1) };
    if (soil) {
      const [idx, parts] = this.index(soil); d.soil_index = idx; d.index_parts = parts; d.water = this.water(soil.moisture);
      d.ec_class = soil.ec / 1000 < 2 ? "Non-saline" : "Slightly saline";
      d.ph_class = soil.ph < 5.5 ? "Strongly acidic" : soil.ph < 6.5 ? "Slightly acidic" : soil.ph <= 7.5 ? "Neutral" : "Alkaline";
    }
    const f = this.farm || {}, outdoor = f.mode !== "indoor";
    const gll = outdoor && f.origin ? window.Planner.toLL(this.x, this.y, f.origin) : [null, null];
    const nv = this.nav;
    return {
      sim: true, t: Date.now() / 1000, pico_online: true,
      pico: { fw: "PREVIEW", link: true, armed: true, fault: "", vbat: +this.vbat.toFixed(2), trk: this.trk, act: this.act, act_end: this.actEnd,
        amps: +this.amps.toFixed(2), peak: +this.peak.toFixed(2), lim_up: this.probe <= 0 ? 1 : 0, lim_dn: this.probe >= 100 ? 1 : 0,
        pump: Date.now() < this.pumpUntil ? 1 : 0, sonar: 9.9, ina: true, probe_mm: Math.round(this.probe), enc: [Math.round(this.x * 1000), Math.round(this.y * 1000)] },
      pico_events: [],
      gps: outdoor ? { lat: gll[0], lon: gll[1], sats: 22, hdop: 0.6, quality: 4, age: 1.0, course: (this.h * 180 / Math.PI + 360) % 360, t: Date.now() / 1000 } : {},
      pose: { x: +this.x.toFixed(2), y: +this.y.toFixed(2), heading: +((this.h * 180 / Math.PI % 360 + 360) % 360).toFixed(1), valid: this.pose.valid,
        source: outdoor ? "RTK fixed + odometry" : "odometry + IMU" },
      nav: { state: nv.state, reason: nv.reason, leg: nv.leg, legs: (f.route || []).length, target: (f.route || [])[nv.leg] ? f.route[nv.leg].id : null,
        done: nv.done, skipped: nv.skipped, elapsed: nv.started ? Math.round(Date.now() / 1000 - nv.started) : 0 },
      farm_id: f.id, farm_rev: this.farmRev, farm_mode: f.mode,
      weather: w, soil, derived: d, cycle: this.cycle, log: this.log.slice(-15), cfg: this.cfg,
      crop: this.CROPS[this.cfg.crop], crops: Object.fromEntries(Object.entries(this.CROPS).map(([k, v]) => [k, v.name])),
      devices: { pico: "PREVIEW", soil: "PREVIEW", soil_error: null, gps: "PREVIEW", bme280: true, imu: true, ntrip: { status: "simulated" } },
    };
  }
  async post(path, b) {
    const nv = this.nav;
    if (path === "api/drive") {
      if (["DRIVING", "SAMPLING"].includes(nv.state) && (b.l || b.r)) { nv.state = "PAUSED"; nv.reason = "manual drive"; }
      this.drive = [b.l, b.r]; this.driveUntil = Date.now() + 400;
    } else if (path === "api/stop") {
      if (["DRIVING", "SAMPLING"].includes(nv.state)) { nv.state = "PAUSED"; nv.reason = "operator STOP"; }
      this.abort = true; this.act = 0; this.pumpUntil = 0; this.drive = [0, 0]; this.note("operator STOP");
    } else if (path === "api/probe") {
      const a = b.action; if (a === "down" && this.probe < 100) { this.act = 1; this.peak = 0; } else if (a === "up" && this.probe > 0) this.act = -1; else this.act = 0;
    } else if (path === "api/pump") this.pumpUntil = Date.now() + 1200;
    else if (path === "api/config") Object.assign(this.cfg, b);
    else if (path === "api/ntrip") Object.assign(this.cfg.ntrip, b, { password: b.password ? "•••" : this.cfg.ntrip.password });
    else if (path === "api/farm") {
      const id = b.id || (b.name || "farm").toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + (Date.now() % 100000);
      const f = { ...b, id }; delete f.activate; this.farms[id] = f; if (b.activate !== false) this.activate(id); return { ok: true, id };
    } else if (path === "api/farm/activate") {
      if (["DRIVING", "SAMPLING"].includes(nv.state)) return { ok: false, msg: "cannot switch farm while a mission runs" };
      return { ok: this.activate(b.id) };
    } else if (path === "api/farm/delete") {
      if (this.farm && this.farm.id === b.id) return { ok: false, msg: "cannot delete the active farm" };
      delete this.farms[b.id];
    } else if (path === "api/pose") { this.x = b.x; this.y = b.y; this.h = b.heading * Math.PI / 180; this.pose.valid = true; }
    else if (path === "api/mission") {
      const a = b.action;
      if (a === "start" || a === "resume") {
        if (!this.farm || !(this.farm.route || []).length) return { ok: false, msg: "No route: draw one in the Farm tab and save" };
        if (!this.pose.valid) return { ok: false, msg: "Set the start position on the map first" };
        if (this.probe > 0) return { ok: false, msg: "Raise the probe first (Manual control)" };
        if (["DRIVING", "SAMPLING"].includes(nv.state)) return { ok: false, msg: "Mission already running" };
        if (nv.state !== "PAUSED") Object.assign(nv, { leg: 0, wp: 0, done: [], skipped: [], started: Date.now() / 1000 });
        nv.sample = b.sample !== false; nv.state = "DRIVING"; nv.reason = ""; this.abort = false;
        this.note("mission " + (a === "resume" ? "resumed" : "started")); return { ok: true };
      }
      if (a === "pause" && ["DRIVING", "SAMPLING"].includes(nv.state)) { if (nv.state === "SAMPLING") this.abort = true; nv.state = "PAUSED"; nv.reason = "operator"; this.drive = [0, 0]; }
      if (a === "abort" && ["DRIVING", "SAMPLING", "PAUSED"].includes(nv.state)) { this.abort = true; nv.state = "ABORTED"; nv.reason = "operator"; this.drive = [0, 0]; }
    } else if (path === "api/cycle") {
      if (b.abort) { this.abort = true; return { ok: true }; }
      if (!["IDLE", "DONE", "ABORTED"].includes(this.cycle.state)) return { ok: false, msg: "cycle already running" };
      if (this.probe > 0) return { ok: false, msg: "probe is not at the top: raise it first" };
      this.runCycle(b.auto_dose); return { ok: true };
    }
    return { ok: true };
  }
};
