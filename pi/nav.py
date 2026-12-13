"""TerraNode Rev F - localisation and autonomous route following.

Frame: x = metres east, y = metres north of the farm origin; heading in degrees,
0 = north (indoor: 0 = the direction the rover faced at the start marker),
clockwise positive. The same code serves both site modes:

  outdoor  pose = wheel odometry + compass heading, pulled toward each GPS fix
           (gain depends on fix quality; an RTK fix is trusted almost fully)
  indoor   pose = wheel odometry + IMU heading only, from a start pose the
           operator sets on the map

The route itself (sample point order and detours around no-go zones) is
planned in the dashboard and stored with the farm; this module only follows it.
"""
import math
import threading
import time

EARTH_M_PER_DEG = 111320.0


def ll_to_xy(lat, lon, origin):
    lat0, lon0 = origin
    return ((lon - lon0) * EARTH_M_PER_DEG * math.cos(math.radians(lat0)),
            (lat - lat0) * EARTH_M_PER_DEG)


def xy_to_ll(x, y, origin):
    lat0, lon0 = origin
    return (lat0 + y / EARTH_M_PER_DEG,
            lon0 + x / (EARTH_M_PER_DEG * math.cos(math.radians(lat0))))


def wrap180(a):
    return (a + 180.0) % 360.0 - 180.0


def point_in_poly(x, y, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def dist_to_poly_edge(x, y, poly):
    best = 1e9
    n = len(poly)
    for i in range(n):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % n]
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        t = 0 if L == 0 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / L))
        best = min(best, math.hypot(x - (ax + t * dx), y - (ay + t * dy)))
    return best


# =================================================================== pose
class PoseEstimator:
    def __init__(self, robot):
        self.r = robot
        self.x = self.y = 0.0
        self.heading = 0.0
        self.valid = False            # becomes True after a GPS fix or a set start pose
        self.source = "none"
        self.last_enc = None
        self.imu_offset = 0.0         # indoor: maps relative IMU yaw to map heading
        self.last_gps_t = 0
        self.lock = threading.Lock()
        threading.Thread(target=self._run, daemon=True).start()

    def set_pose(self, x, y, heading):
        with self.lock:
            self.x, self.y, self.heading = float(x), float(y), float(heading)
            imu = self.r.imu.read() if self.r.imu else None
            if imu and imu.get("yaw_rel") is not None:
                self.imu_offset = wrap180(heading - imu["yaw_rel"])
            self.valid = True
            self.source = "manual"

    def _run(self):
        while True:
            time.sleep(0.05)
            try:
                self._step()
            except Exception as e:  # never let localisation die silently
                self.r.note(f"pose error {e}")
                time.sleep(1)

    def _step(self):
        cfg = self.r.cfg
        farm = self.r.farm
        mode = farm.get("mode", "outdoor") if farm else "outdoor"
        st = self.r.pico.status
        enc = st.get("enc")
        cpm = cfg.get("enc_counts_per_m", 1000.0)
        track = cfg.get("track_width_m", 0.36)
        imu = self.r.imu.read() if self.r.imu else None
        with self.lock:
            # ---- heading
            if imu:
                if mode == "indoor" and imu.get("yaw_rel") is not None:
                    self.heading = (imu["yaw_rel"] + self.imu_offset) % 360
                elif imu.get("yaw_abs") is not None:
                    self.heading = (imu["yaw_abs"] + cfg.get("compass_offset_deg", 0.0)) % 360
            # ---- odometry
            if enc is not None:
                if self.last_enc is not None:
                    dl = (enc[0] - self.last_enc[0]) / cpm
                    dr = (enc[1] - self.last_enc[1]) / cpm
                    if abs(dl) < 1 and abs(dr) < 1:          # ignore counter resets
                        if not imu:
                            self.heading = (self.heading + math.degrees((dl - dr) / track)) % 360
                        ds = (dl + dr) / 2
                        h = math.radians(self.heading)
                        self.x += ds * math.sin(h)
                        self.y += ds * math.cos(h)
                self.last_enc = list(enc)
            # ---- GPS correction (outdoor only)
            g = self.r.gps.fix if (self.r.gps and mode == "outdoor") else None
            origin = farm.get("origin") if farm else None
            if g and g.get("lat") and g.get("t", 0) > self.last_gps_t and origin:
                self.last_gps_t = g["t"]
                gx, gy = ll_to_xy(g["lat"], g["lon"], origin)
                q, hd = g.get("quality", 0), g.get("hdop") or 9
                k = 0.8 if q == 4 else 0.4 if q == 5 else (0.2 if hd < 1.5 else 0.08)
                if not self.valid or enc is None:
                    k = 1.0
                self.x += k * (gx - self.x)
                self.y += k * (gy - self.y)
                if not imu and g.get("course") is not None and (g.get("speed_ms") or 0) > 0.3:
                    self.heading = g["course"]
                self.valid = True
                self.source = {4: "RTK fixed", 5: "RTK float"}.get(q, "GPS") + (" + odometry" if enc is not None else "")
            elif mode == "indoor" and self.valid:
                self.source = "odometry + IMU" if imu else "odometry"

    def view(self):
        return {"x": round(self.x, 2), "y": round(self.y, 2), "heading": round(self.heading, 1),
                "valid": self.valid, "source": self.source}


# =================================================================== navigator
class Navigator:
    """States: IDLE, DRIVING, SAMPLING, PAUSED, DONE, ABORTED."""

    def __init__(self, robot):
        self.r = robot
        self.state = "IDLE"
        self.reason = ""
        self.leg = 0                  # index into route
        self.wp = 0                   # index into the leg's path
        self.done = []                # point ids visited
        self.skipped = []
        self.sample = True
        self.cmd = (0, 0)
        self.blocked_since = None
        self.gps_bad_since = None
        self.started = 0
        self._stop = threading.Event()
        self.thread = None

    # ---------- commands
    def start(self, sample=True):
        farm = self.r.farm
        if not farm or not farm.get("route"):
            return False, "No route: open the Farm panel, add points and press Plan route"
        if not self.r.pose.valid:
            return False, ("Set the start position on the map first" if farm.get("mode") == "indoor"
                           else "Waiting for GPS fix")
        st = self.r.pico.status
        if not self.r.pico.online:
            return False, "Pico not connected"
        if not st.get("armed"):
            return False, "Rover not armed: press the ARM button"
        if self.state in ("DRIVING", "SAMPLING"):
            return False, "Mission already running"
        if self.state != "PAUSED":
            self.leg, self.wp, self.done, self.skipped = 0, 0, [], []
            self.started = time.time()
        self.sample = sample
        self.state, self.reason = "DRIVING", ""
        self._stop.clear()
        if not self.thread or not self.thread.is_alive():
            self.thread = threading.Thread(target=self._run, daemon=True)
            self.thread.start()
        self.r.note("mission " + ("resumed" if self.leg or self.done else "started"))
        return True, "started"

    def pause(self, reason="operator"):
        if self.state in ("DRIVING", "SAMPLING"):
            if self.state == "SAMPLING":
                self.r.abort.set()
            self.state, self.reason = "PAUSED", reason
            self.r.pico.set_drive(0, 0, 0)
            self.r.note(f"mission paused: {reason}")

    def abort(self, reason="operator"):
        if self.state in ("DRIVING", "SAMPLING", "PAUSED"):
            self.r.abort.set()
            self.state, self.reason = "ABORTED", reason
            self.r.pico.set_drive(0, 0, 0)
            self.r.note(f"mission aborted: {reason}")

    # ---------- main loop
    def _run(self):
        while True:
            time.sleep(0.1)
            if self.state not in ("DRIVING", "SAMPLING"):
                if self.state in ("DONE", "ABORTED", "IDLE"):
                    return
                continue
            try:
                self._tick()
            except Exception as e:
                self.abort(f"navigator error: {e}")

    def _safety(self):
        r, cfg, farm = self.r, self.r.cfg, self.r.farm
        st = r.pico.status
        if st.get("fault"):
            return "fault: " + st["fault"]
        if not st.get("armed"):
            return "relay dropped (E-stop?)"
        if time.time() - r.last_client > cfg.get("client_timeout_s", 5):
            return "dashboard link lost"
        if (st.get("vbat") or 13) < cfg.get("mission_min_vbat", 10.6):
            return "battery low"
        if farm.get("mode") == "outdoor":
            g = r.gps.fix if r.gps else {}
            q = g.get("quality") or 0
            bad = (not q) or time.time() - g.get("t", 0) > 3 or (g.get("hdop") or 9) > 4
            if cfg.get("require_rtk", True) and q != 4:
                bad = True                 # following a drawn line needs a fixed RTK solution
            if bad:
                self.gps_bad_since = self.gps_bad_since or time.time()
                if time.time() - self.gps_bad_since > 2:
                    return ("waiting for RTK fix" if cfg.get("require_rtk", True) else "GPS quality lost")
            else:
                self.gps_bad_since = None
        b = farm.get("boundary") or []
        if len(b) >= 3:
            p = r.pose
            margin = cfg.get("geofence_margin_m", 2.0 if farm.get("mode") == "outdoor" else 0.3)
            if not point_in_poly(p.x, p.y, b) and dist_to_poly_edge(p.x, p.y, b) > margin:
                return "left the field boundary"
        return None

    def _tick(self):
        r, cfg, farm = self.r, self.r.cfg, self.r.farm
        why = self._safety()
        if why:
            if why == "left the field boundary":
                self.abort(why)
            else:
                self.pause(why)
            return
        if self.state == "SAMPLING":
            return
        route = farm["route"]
        if self.leg >= len(route):
            r.pico.set_drive(0, 0, 0)
            n = len([d for d in self.done if d != 'END'])
            self.state, self.reason = "DONE", f"{n} stops {'sampled' if self.sample else 'reached'}"
            r.note("mission complete")
            return
        leg = route[self.leg]
        path = leg["path"]
        indoor = farm.get("mode") == "indoor"
        rtk = (not indoor) and r.gps and r.gps.fix.get("quality") == 4
        if indoor:
            arrive, look = cfg.get("arrive_m_indoor", 0.25), cfg.get("lookahead_m_indoor", 0.5)
        elif rtk:
            arrive, look = cfg.get("arrive_m_rtk", 0.15), cfg.get("lookahead_m_rtk", 0.8)
        else:
            arrive, look = cfg.get("arrive_m", 1.5), cfg.get("lookahead_m", 1.5)
        p = r.pose
        # advance along the line; at a sharp corner the rover must reach the corner itself
        # (turning on the spot) instead of cutting across it
        while self.wp < len(path) - 1:
            gate = look
            if 0 < self.wp < len(path) - 1:
                a, b, c = path[self.wp - 1], path[self.wp], path[self.wp + 1]
                turn = abs(wrap180(math.degrees(math.atan2(c[0] - b[0], c[1] - b[1]) - math.atan2(b[0] - a[0], b[1] - a[1]))))
                if turn > 35:
                    gate = arrive
            if math.hypot(path[self.wp][0] - p.x, path[self.wp][1] - p.y) < gate:
                self.wp += 1
            else:
                break
        tx, ty = path[self.wp]
        d_end = math.hypot(path[-1][0] - p.x, path[-1][1] - p.y)
        if self.wp == len(path) - 1 and d_end < arrive:
            r.pico.set_drive(0, 0, 0)
            self._arrive(leg)
            return
        bearing = math.degrees(math.atan2(tx - p.x, ty - p.y)) % 360
        err = wrap180(bearing - p.heading)
        cruise = cfg.get("cruise_pct", 40)
        turn_pct = cfg.get("turn_pct", 35)
        if abs(err) > 45:
            l, rr = (turn_pct, -turn_pct) if err > 0 else (-turn_pct, turn_pct)
        else:
            v = cruise * max(0.35, 1 - abs(err) / 60)
            if self.wp == len(path) - 1 and d_end < 2 * arrive + 0.5:
                v *= 0.6                                   # slow down near the point
            t = cfg.get("steer_gain", 0.9) * err
            l, rr = v + t, v - t
        l, rr = int(max(-100, min(100, l))), int(max(-100, min(100, rr)))
        self.cmd = (l, rr)
        r.pico.set_drive(l, rr, hold_s=0.4)
        # obstacle: Pico refuses forward motion when sonar < 0.30 m
        son = r.pico.status.get("sonar")
        if l > 0 and rr > 0 and (son is None or son < 0.3):
            self.blocked_since = self.blocked_since or time.time()
            if time.time() - self.blocked_since > cfg.get("blocked_skip_s", 10):
                self.skipped.append(leg["id"])
                r.note(f"point {leg['id']} skipped: path blocked")
                self.blocked_since = None
                self.leg, self.wp = self.leg + 1, 0
        else:
            self.blocked_since = None

    def _arrive(self, leg):
        r = self.r
        if not self.sample or not leg.get("sample", True):
            self.done.append(leg["id"])
            self.leg, self.wp = self.leg + 1, 0
            return
        self.state = "SAMPLING"
        time.sleep(0.5)
        ok, msg = r.start_cycle(r.cfg["auto_dose"], meta={"point_id": leg["id"]})
        if not ok:
            self.pause("sampling refused: " + msg)
            return
        time.sleep(0.5)
        while r.cycle["state"] not in ("DONE", "ABORTED", "IDLE"):
            if self.state != "SAMPLING":
                return                         # paused/aborted meanwhile
            time.sleep(0.2)
        if self.state != "SAMPLING":
            return
        if r.cycle["state"] == "ABORTED":
            # probe must be up before driving on
            if not r.pico.status.get("lim_up"):
                self.pause("sample failed and probe is not up: " + r.cycle["step"])
                return
            self.skipped.append(leg["id"])
        else:
            self.done.append(leg["id"])
        self.leg, self.wp = self.leg + 1, 0
        self.state = "DRIVING"

    def view(self):
        farm = self.r.farm or {}
        route = farm.get("route") or []
        target = route[self.leg]["id"] if self.leg < len(route) else None
        return {"state": self.state, "reason": self.reason, "leg": self.leg, "legs": len(route),
                "target": target, "done": self.done, "skipped": self.skipped, "cmd": self.cmd,
                "elapsed": round(time.time() - self.started) if self.started else 0}
