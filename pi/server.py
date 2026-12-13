#!/usr/bin/env python3
"""TerraNode Rev F - Raspberry Pi control service and web dashboard.

Run on the rover:     python3 server.py
Run on a laptop demo: python3 server.py --sim      (everything simulated, banner shown)
Open:                 http://<pi-address>:8080
"""
import argparse
import math
import mimetypes
import csv
import io
import json
import os
import sqlite3
import threading
import time

from flask import Flask, Response, jsonify, request, send_from_directory

import agronomy as ag
import hw
import nav

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("font/woff2", ".woff2")
HERE = os.path.dirname(os.path.abspath(__file__))
CFG_PATH = os.path.join(HERE, "config.json")
DB_PATH = os.path.join(HERE, "data", "terranode.db")
FARM_DIR = os.path.join(HERE, "data", "farms")

DEFAULT_CFG = {
    "crop": "tomato",
    "wetted_area_m2": 0.01,       # soil area one dose is meant to wet
    "max_dose_ml": 60,
    "pump_ml_per_s": 1.6,         # CALIBRATE with a measuring cylinder
    "auto_dose": True,
    "reread_after_dose": True,
    "soak_s": 20,
    "settle_s": 4,
    "probe_speed_pct": 70,
    "idle_amps": 0.6,             # actuator free-running current, measure it
    "ph_cal": {"raw1": None, "true1": 4.01, "raw2": None, "true2": 6.86},
    "ports": {"pico": None, "rs485": None, "gps": None},
    # RTK corrections over the internet (NTRIP), e.g. Albania's ALBCORS service from ASIG.
    # Leave host empty when using your own base station with a radio link.
    "ntrip": {"host": "", "port": 2101, "mount": "", "user": "", "password": ""},
    "soil_address": 1,
    "field_origin": None,          # [lat, lon]; set from first GPS fix if None
    # --- autonomy (calibrate on the real rover)
    "active_farm": None,
    "enc_counts_per_m": 1000.0,    # drive a taped 5 m line, counts / 5
    "track_width_m": 0.36,         # centre-to-centre of the tracks
    "compass_offset_deg": 0.0,     # point the rover north, set so heading reads 0
    "cruise_pct": 40,
    "turn_pct": 35,
    "steer_gain": 0.9,
    "require_rtk": True,           # outdoor missions drive only with an RTK fixed solution
    "arrive_m_rtk": 0.15,
    "lookahead_m_rtk": 0.8,
    "arrive_m": 1.5,               # outdoor without RTK (require_rtk false)
    "arrive_m_indoor": 0.25,
    "lookahead_m": 1.5,
    "lookahead_m_indoor": 0.5,
    "geofence_margin_m": 2.0,
    "client_timeout_s": 5,
    "mission_min_vbat": 10.6,
    "blocked_skip_s": 10,
}


def load_cfg():
    cfg = json.loads(json.dumps(DEFAULT_CFG))
    if os.path.exists(CFG_PATH):
        with open(CFG_PATH) as f:
            user = json.load(f)
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    return cfg


def save_cfg(cfg):
    with open(CFG_PATH, "w") as f:
        json.dump(cfg, f, indent=2)


# ---------------------------------------------------------------- database
def db():
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    return con


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    with db() as con:
        con.execute("""CREATE TABLE IF NOT EXISTS samples (
            id INTEGER PRIMARY KEY, ts REAL, sim INTEGER, crop TEXT,
            lat REAL, lon REAL, sats INTEGER, hdop REAL,
            moisture REAL, soil_temp REAL, ec REAL, ph REAL,
            air_temp REAL, rh REAL, pressure REAL, vpd REAL,
            insertion REAL, end_reason TEXT, soil_index INTEGER,
            deficit_mm REAL, dose_ml REAL, moisture_after REAL, status TEXT)""")
        for col in ("x REAL", "y REAL", "farm TEXT", "point_id TEXT"):
            try:
                con.execute(f"ALTER TABLE samples ADD COLUMN {col}")
            except sqlite3.OperationalError:
                pass
    os.makedirs(FARM_DIR, exist_ok=True)


# ---------------------------------------------------------------- robot
class Robot:
    def __init__(self, sim):
        self.sim = sim
        self.cfg = load_cfg()
        self.log = []
        if sim:
            w = hw.SimWorld()
            self.world = w
            self.pico, self.soil, self.gps, self.bme = hw.SimPico(w), hw.SimSoil(w), hw.SimGPS(w), hw.SimBME()
            self.imu = hw.SimIMU(w)
        else:
            p = self.cfg["ports"]
            pico_port = hw.find_port(p["pico"], hw.VID_PICO)
            gps_port = hw.find_port(p["gps"], hw.VID_UBLOX)
            rs_port = hw.find_port(p["rs485"], None, exclude=(pico_port, gps_port))
            self.pico = hw.PicoLink(pico_port)
            self.soil = hw.SoilProbe(rs_port, self.cfg["soil_address"])
            self.gps = hw.GPS(gps_port) if gps_port else None
            self.bme = hw.BME280()
            self.imu = hw.IMU()
            if not self.imu.ok:
                self.imu = None
            self.note(f"imu={'BNO085' if self.imu else 'missing'}")
            self.note(f"ports pico={pico_port} rs485={rs_port} gps={gps_port} bme280={'ok' if self.bme.ok else 'missing'}")
        self.ntrip = None
        self.start_ntrip()
        self.weather = None
        self.live_soil = None
        self.cycle = {"state": "IDLE", "step": "", "progress": 0, "result": None}
        self.abort = threading.Event()
        self.plan = []                 # planned sample points [{lat, lon, label}]
        self.last_client = 0           # last dashboard poll (mission watchdog)
        self.farm = None
        self.farm_rev = 0
        self.pose = nav.PoseEstimator(self)
        self.nav = nav.Navigator(self)
        if self.cfg.get("active_farm"):
            self.activate_farm(self.cfg["active_farm"])
        threading.Thread(target=self._poll_env, daemon=True).start()

    def start_ntrip(self):
        if self.ntrip:
            self.ntrip.stop()
            self.ntrip = None
        n = self.cfg.get("ntrip") or {}
        if not self.sim and self.gps and n.get("host") and n.get("mount"):
            self.ntrip = hw.NTRIPClient(self.gps, n)
            self.note(f"NTRIP corrections from {n['host']}/{n['mount']}")

    # ---------------- farms
    @staticmethod
    def _farm_path(fid):
        safe = "".join(c for c in fid if c.isalnum() or c in "-_")[:60]
        return os.path.join(FARM_DIR, safe + ".json")

    def list_farms(self):
        out = []
        for f in sorted(os.listdir(FARM_DIR)):
            if f.endswith(".json"):
                try:
                    with open(os.path.join(FARM_DIR, f)) as fh:
                        d = json.load(fh)
                    out.append({"id": d["id"], "name": d.get("name", d["id"]), "mode": d.get("mode", "outdoor"),
                                "points": len(d.get("points", []))})
                except Exception:
                    pass
        return out

    def save_farm(self, d):
        if not d.get("id"):
            base = "".join(c if c.isalnum() else "-" for c in d.get("name", "farm").lower()).strip("-") or "farm"
            d["id"] = f"{base}-{int(time.time()) % 100000}"
        d["saved"] = time.time()
        with open(self._farm_path(d["id"]), "w") as fh:
            json.dump(d, fh)
        if self.farm and self.farm.get("id") == d["id"]:
            self.farm = d
            self.farm_rev += 1
        return d["id"]

    def activate_farm(self, fid):
        try:
            with open(self._farm_path(fid)) as fh:
                d = json.load(fh)
        except Exception:
            return False
        if self.nav.state in ("DRIVING", "SAMPLING"):
            return False
        self.farm = d
        self.farm_rev += 1
        self.cfg["active_farm"] = fid
        save_cfg(self.cfg)
        self.pose.valid = False
        if self.sim:
            # simulator only: put the virtual rover at the farm's home position
            w = self.world
            if d.get("origin"):
                w.lat0, w.lon0 = d["origin"]
            hx, hy, hh = (d.get("home") or [0, 0, 0])
            w.x, w.y, w.heading = hx, hy, math.radians(hh)
            if d.get("mode") == "indoor":
                self.pose.set_pose(hx, hy, hh)
        self.note(f"farm active: {d.get('name')}")
        return True

    def set_pose(self, x, y, heading):
        if self.sim:
            w = self.world
            w.x, w.y, w.heading = x, y, math.radians(heading)
        self.pose.set_pose(x, y, heading)

    def note(self, msg):
        self.log.append({"t": time.time(), "msg": msg})
        self.log = self.log[-60:]

    # ---------------- background sensors
    def _poll_env(self):
        n = 0
        while True:
            try:
                if self.bme.ok:
                    self.weather = self.bme.read()
            except Exception as e:
                self.note(f"BME280 error {e}")
            # live soil only while the probe is in the ground and no cycle is reading
            st = self.pico.status
            if st.get("lim_dn") and self.cycle["state"] == "IDLE":
                r = self.soil.read()
                if r:
                    self.live_soil = self._soil_view(r)
            if self.gps and self.cfg.get("field_origin") is None:
                f = self.gps.fix
                if f.get("lat"):
                    self.cfg["field_origin"] = [f["lat"], f["lon"]]
            # START button on the rover starts a sampling cycle
            s = st.get("start")
            if s is not None:
                if n and s > n and self.cycle["state"] == "IDLE" and self.nav.state not in ("DRIVING", "SAMPLING", "PAUSED"):
                    self.start_cycle(self.cfg["auto_dose"])
                n = s
            time.sleep(2)

    def _soil_view(self, r):
        v = dict(r)
        v["ph"] = ag.ph_corrected(r.get("ph_raw"), self.cfg["ph_cal"])
        return v

    # ---------------- sampling cycle
    def start_cycle(self, auto_dose, meta=None):
        if self.cycle["state"] not in ("IDLE", "DONE", "ABORTED"):
            return False, "cycle already running"
        st = self.pico.status
        if not self.pico.online:
            return False, "Pico not connected"
        if not st.get("armed"):
            return False, "Rover not armed: press the ARM button"
        if st.get("fault"):
            return False, "Fault: " + st["fault"]
        self.abort.clear()
        threading.Thread(target=self._cycle, args=(auto_dose, meta or {}), daemon=True).start()
        return True, "started"

    def _set(self, state, step, progress):
        self.cycle.update(state=state, step=step, progress=progress)
        self.note(f"cycle {state}: {step}")

    def _wait(self, cond, timeout):
        t0 = time.time()
        while time.time() - t0 < timeout:
            if self.abort.is_set():
                raise RuntimeError("aborted by operator")
            st = self.pico.status
            if st.get("fault"):
                raise RuntimeError("fault: " + st["fault"])
            if not st.get("armed"):
                raise RuntimeError("relay dropped (E-stop?)")
            if cond(st):
                return st
            time.sleep(0.1)
        raise RuntimeError("timeout")

    def _read_avg(self, n=3):
        vals = []
        for _ in range(n):
            if self.abort.is_set():
                raise RuntimeError("aborted by operator")
            r = self.soil.read()
            if r:
                vals.append(r)
            time.sleep(0.5)
        if not vals:
            raise RuntimeError("soil probe not responding: " + str(getattr(self.soil, "error", "")))
        avg = {k: round(sum(v[k] for v in vals) / len(vals), 2) for k in ("moisture", "soil_temp", "ec", "ph_raw")}
        return self._soil_view(avg)

    def _cycle(self, auto_dose, meta):
        cfg = self.cfg
        rec = {"ts": time.time(), "sim": int(self.sim), "crop": cfg["crop"], "status": "ok",
               "x": round(self.pose.x, 2), "y": round(self.pose.y, 2),
               "farm": (self.farm or {}).get("id"), "point_id": meta.get("point_id")}
        try:
            self.pico.send("STOP")
            fix = self.gps.fix if self.gps else {}
            rec.update(lat=fix.get("lat"), lon=fix.get("lon"), sats=fix.get("sats"), hdop=fix.get("hdop"))
            w = self.weather or {}
            rec.update(air_temp=w.get("air_temp"), rh=w.get("rh"), pressure=w.get("pressure"),
                       vpd=ag.vpd_kpa(w.get("air_temp"), w.get("rh")))

            if not self.pico.status.get("lim_up"):
                raise RuntimeError("probe is not at the top: raise it first")
            self._set("LOWERING", "Driving probe into soil", 10)
            self.pico.send(f"ACT DOWN {cfg['probe_speed_pct']}")
            self._wait(lambda s: s.get("act") == 1, 3)          # command accepted
            st = self._wait(lambda s: s.get("act") == 0 and s.get("act_end"), 30)
            rec["end_reason"] = st.get("act_end")
            rec["insertion"] = ag.insertion_index(st.get("peak"), cfg["idle_amps"])
            if st.get("act_end") not in ("lower limit", "stall (hard soil)"):
                raise RuntimeError("probe stopped: " + str(st.get("act_end")))

            self._set("SETTLING", "Letting soil settle around electrodes", 30)
            t0 = time.time()
            while time.time() - t0 < cfg["settle_s"]:
                if self.abort.is_set():
                    raise RuntimeError("aborted by operator")
                time.sleep(0.1)

            self._set("READING", "Reading moisture, temperature, EC, pH", 45)
            s = self._read_avg(3)
            rec.update(moisture=s["moisture"], soil_temp=s["soil_temp"], ec=s["ec"], ph=s["ph"])
            idx, _ = ag.soil_index(s, cfg["crop"])
            rec["soil_index"] = idx
            plan = ag.water_plan(s["moisture"], cfg["crop"], cfg["wetted_area_m2"], cfg["max_dose_ml"])
            rec["deficit_mm"] = plan["deficit_mm"]
            rec["dose_ml"] = 0.0

            if auto_dose and plan["needs_water"] and plan["dose_ml_applied"] > 0:
                ms = int(plan["dose_ml_applied"] / cfg["pump_ml_per_s"] * 1000)
                self._set("DOSING", f"Injecting {plan['dose_ml_applied']:.0f} ml at root zone", 60)
                self.pico.send(f"PUMP {ms}")
                time.sleep(0.5)
                self._wait(lambda s: not s.get("pump"), ms / 1000 + 5)
                rec["dose_ml"] = plan["dose_ml_applied"]
                if cfg["reread_after_dose"]:
                    self._set("SOAKING", "Waiting for water to spread", 72)
                    t0 = time.time()
                    while time.time() - t0 < cfg["soak_s"]:
                        if self.abort.is_set():
                            raise RuntimeError("aborted by operator")
                        time.sleep(0.2)
                    self._set("VERIFYING", "Re-reading moisture after dose", 80)
                    rec["moisture_after"] = self._read_avg(2)["moisture"]

            self._set("RAISING", "Retracting probe", 90)
            self.pico.send(f"ACT UP {cfg['probe_speed_pct']}")
            self._wait(lambda s: s.get("act") == 0 and s.get("lim_up"), 30)
            self._set("DONE", "Sample stored", 100)
        except RuntimeError as e:
            self.pico.send("PUMPSTOP")
            self.pico.send("ACT STOP")
            rec["status"] = "aborted: " + str(e)
            self._set("ABORTED", str(e), 0)
        finally:
            if rec.get("moisture") is not None:
                cols = ",".join(rec.keys())
                q = ",".join("?" * len(rec))
                with db() as con:
                    cur = con.execute(f"INSERT INTO samples ({cols}) VALUES ({q})", list(rec.values()))
                    rec["id"] = cur.lastrowid
            self.cycle["result"] = rec
            if self.cycle["state"] == "DONE":
                threading.Timer(4, lambda: self.cycle.update(state="IDLE", step="", progress=0)).start()

    # ---------------- snapshot for the dashboard
    def snapshot(self):
        st = dict(self.pico.status)
        fix = dict(self.gps.fix) if self.gps else {}
        w = self.weather or {}
        cfg = self.cfg
        soil = self.live_soil or (self.cycle.get("result") or None)
        if not soil or soil.get("moisture") is None:
            with db() as con:
                row = con.execute("SELECT * FROM samples ORDER BY id DESC LIMIT 1").fetchone()
            soil = dict(row) if row else None
        derived = {
            "vpd": ag.vpd_kpa(w.get("air_temp"), w.get("rh")),
            "dew_point": ag.dew_point_c(w.get("air_temp"), w.get("rh")),
        }
        if soil and soil.get("moisture") is not None:
            idx, parts = ag.soil_index(soil, cfg["crop"])
            derived.update(soil_index=idx, index_parts=parts,
                           water=ag.water_plan(soil["moisture"], cfg["crop"], cfg["wetted_area_m2"], cfg["max_dose_ml"]),
                           ec_class=ag.ec_class(soil.get("ec")), ph_class=ag.ph_class(soil.get("ph")))
        return {
            "sim": self.sim, "t": time.time(),
            "pico": st, "pico_online": self.pico.online,
            "pico_events": [{"t": t, "msg": m} for t, m in self.pico.events[-10:]],
            "gps": fix, "weather": w, "soil": soil, "derived": derived,
            "cycle": self.cycle, "log": self.log[-15:],
            "cfg": {**cfg, "ntrip": {**(cfg.get("ntrip") or {}), "password": "•••" if (cfg.get("ntrip") or {}).get("password") else ""}},
            "crop": ag.CROPS[cfg["crop"]], "crops": {k: v["name"] for k, v in ag.CROPS.items()},
            "pose": self.pose.view(), "nav": self.nav.view(),
            "farm_id": (self.farm or {}).get("id"), "farm_rev": self.farm_rev,
            "farm_mode": (self.farm or {}).get("mode"),
            "devices": {
                "imu": bool(self.imu),
                "ntrip": self.ntrip.view() if self.ntrip else ({"status": "simulated"} if self.sim else {"status": "not configured"}),
                "pico": getattr(self.pico, "port_name", None),
                "soil": getattr(self.soil, "port_name", None), "soil_error": getattr(self.soil, "error", None),
                "gps": getattr(self.gps, "port_name", None) if self.gps else None,
                "bme280": bool(self.bme.ok),
            },
        }


# ---------------------------------------------------------------- web app
app = Flask(__name__, static_folder=os.path.join(HERE, "static"), static_url_path="")
robot = None


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/state")
def state():
    robot.last_client = time.time()
    return jsonify(robot.snapshot())


@app.post("/api/drive")
def drive():
    j = request.get_json(force=True)
    if robot.nav.state in ("DRIVING", "SAMPLING") and (j.get("l") or j.get("r")):
        robot.nav.pause("manual drive")
    robot.pico.set_drive(j.get("l", 0), j.get("r", 0))
    return jsonify(ok=True)


@app.post("/api/stop")
def stop():
    robot.nav.pause("operator STOP")
    robot.abort.set()
    robot.pico.set_drive(0, 0, 0)
    robot.pico.send("STOP")
    robot.note("operator STOP")
    return jsonify(ok=True)


@app.post("/api/reset")
def reset():
    robot.pico.send("RESET")
    robot.cycle.update(state="IDLE", step="", progress=0)
    return jsonify(ok=True)


@app.post("/api/probe")
def probe():
    a = request.get_json(force=True).get("action", "stop").upper()
    if a in ("UP", "DOWN"):
        robot.pico.send(f"ACT {a} {robot.cfg['probe_speed_pct']}")
    else:
        robot.pico.send("ACT STOP")
    return jsonify(ok=True)


@app.post("/api/pump")
def pump():
    ml = float(request.get_json(force=True).get("ml", 0))
    ml = max(0.0, min(ml, robot.cfg["max_dose_ml"]))
    robot.pico.send(f"PUMP {int(ml / robot.cfg['pump_ml_per_s'] * 1000)}")
    robot.note(f"manual dose {ml:.0f} ml")
    return jsonify(ok=True)


@app.post("/api/cycle")
def cycle():
    j = request.get_json(force=True)
    if j.get("abort"):
        robot.abort.set()
        return jsonify(ok=True)
    ok, msg = robot.start_cycle(bool(j.get("auto_dose", robot.cfg["auto_dose"])))
    return jsonify(ok=ok, msg=msg)


@app.post("/api/config")
def config():
    j = request.get_json(force=True)
    for k in ("crop", "auto_dose", "max_dose_ml", "wetted_area_m2", "pump_ml_per_s", "cruise_pct"):
        if k in j:
            robot.cfg[k] = j[k]
    if robot.cfg["crop"] not in ag.CROPS:
        robot.cfg["crop"] = "tomato"
    save_cfg(robot.cfg)
    return jsonify(ok=True)


@app.get("/api/farms")
def farms():
    return jsonify(farms=robot.list_farms(), active=(robot.farm or {}).get("id"))


@app.get("/api/farm")
def farm_get():
    return jsonify(robot.farm or {})


@app.post("/api/farm")
def farm_save():
    d = request.get_json(force=True)
    if not isinstance(d.get("boundary"), list):
        return jsonify(ok=False, msg="farm needs a boundary"), 400
    fid = robot.save_farm(d)
    if d.get("activate", True):
        robot.activate_farm(fid)
    return jsonify(ok=True, id=fid)


@app.post("/api/farm/activate")
def farm_activate():
    ok = robot.activate_farm(request.get_json(force=True).get("id", ""))
    return jsonify(ok=ok, msg="" if ok else "cannot switch farm while a mission runs")


@app.post("/api/farm/delete")
def farm_delete():
    fid = request.get_json(force=True).get("id", "")
    if robot.farm and robot.farm.get("id") == fid:
        return jsonify(ok=False, msg="cannot delete the active farm")
    try:
        os.remove(robot._farm_path(fid))
    except OSError:
        pass
    return jsonify(ok=True)


@app.post("/api/ntrip")
def ntrip():
    j = request.get_json(force=True)
    n = robot.cfg.setdefault("ntrip", {})
    for k in ("host", "port", "mount", "user", "password"):
        if k in j and (k != "password" or j[k]):        # empty password field keeps the stored one
            n[k] = int(j[k]) if k == "port" else str(j[k]).strip()
    save_cfg(robot.cfg)
    robot.start_ntrip()
    return jsonify(ok=True)


@app.post("/api/pose")
def pose():
    j = request.get_json(force=True)
    robot.set_pose(float(j["x"]), float(j["y"]), float(j.get("heading", 0)))
    return jsonify(ok=True)


@app.post("/api/mission")
def mission():
    a = request.get_json(force=True)
    act = a.get("action")
    if act in ("start", "resume"):
        ok, msg = robot.nav.start(bool(a.get("sample", True)))
        return jsonify(ok=ok, msg=msg)
    if act == "pause":
        robot.nav.pause("operator")
    elif act == "abort":
        robot.nav.abort("operator")
    elif act == "reset":
        if robot.nav.state not in ("DRIVING", "SAMPLING"):
            robot.nav.state = "IDLE"
    return jsonify(ok=True)


@app.get("/api/samples")
def samples():
    with db() as con:
        rows = [dict(r) for r in con.execute("SELECT * FROM samples ORDER BY id DESC LIMIT 500")]
    return jsonify(rows)


@app.get("/api/samples.csv")
def samples_csv():
    with db() as con:
        rows = con.execute("SELECT * FROM samples ORDER BY id").fetchall()
    out = io.StringIO()
    wr = csv.writer(out)
    if rows:
        wr.writerow(rows[0].keys())
        wr.writerows([tuple(r) for r in rows])
    return Response(out.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=terranode_samples.csv"})


@app.post("/api/samples/clear")
def samples_clear():
    with db() as con:
        con.execute("DELETE FROM samples")
    return jsonify(ok=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--sim", action="store_true", help="run with simulated hardware")
    ap.add_argument("--port", type=int, default=8080)
    a = ap.parse_args()
    if a.sim:
        DB_PATH = os.path.join(HERE, "data", "terranode_sim.db")
    init_db()
    robot = Robot(a.sim)
    app.run(host="0.0.0.0", port=a.port, threaded=True)
