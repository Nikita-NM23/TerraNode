"""TerraNode Rev F - hardware drivers for the Raspberry Pi side.

Real drivers:  Pico link (USB serial), SEN0604 soil probe (RS485 Modbus RTU via
USB adapter), USB GPS (NMEA), BME280 weather (I2C bus 1).
Simulators:    used only with --sim. The dashboard shows a SIMULATION banner
               whenever any simulator is active.
"""
import glob
import json
import math
import random
import struct
import threading
import time

try:
    import serial
    from serial.tools import list_ports
except ImportError:          # allows --sim on a laptop without pyserial
    serial = None
    list_ports = None


def find_port(cfg_value, vid=None, exclude=()):
    """Return a serial port: config value if set, else first USB port with vid."""
    if cfg_value:
        return cfg_value
    if list_ports is None:
        return None
    for p in list_ports.comports():
        if p.device in exclude:
            continue
        if vid is None or p.vid == vid:
            return p.device
    return None


VID_PICO = 0x2E8A
VID_UBLOX = 0x1546


# =================================================================== Pico link
class PicoLink:
    """Sends heartbeat + commands at 10 Hz, parses status lines."""

    def __init__(self, port):
        self.port_name = port
        self.ser = None
        self.status = {}
        self.events = []
        self.last_rx = 0
        self.lock = threading.Lock()
        self.drive = (0, 0)
        self.drive_until = 0
        self.pending = []
        self.start_seen = None
        threading.Thread(target=self._run, daemon=True).start()

    @property
    def online(self):
        return time.time() - self.last_rx < 1.0

    def send(self, line):
        with self.lock:
            self.pending.append(line)

    def set_drive(self, l, r, hold_s=0.4):
        # dead-man: the browser must keep re-sending while the stick is held
        self.drive = (int(l), int(r))
        self.drive_until = time.time() + hold_s

    def _open(self):
        try:
            self.ser = serial.Serial(self.port_name, 115200, timeout=0.05)
            self.ser.write(b"\r\nSTOP\n")
        except Exception:
            self.ser = None

    def _run(self):
        buf = b""
        while True:
            if self.ser is None:
                self._open()
                if self.ser is None:
                    time.sleep(1)
                    continue
            try:
                l, r = self.drive if time.time() < self.drive_until else (0, 0)
                with self.lock:
                    out = ["HB", f"DRV {l} {r}"] + self.pending
                    self.pending = []
                self.ser.write(("\n".join(out) + "\n").encode())
                t_end = time.time() + 0.1
                while time.time() < t_end:
                    buf += self.ser.read(512)
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        self._line(line.decode(errors="ignore").strip())
            except Exception:
                try:
                    self.ser.close()
                except Exception:
                    pass
                self.ser = None

    def _line(self, line):
        if line.startswith("S "):
            try:
                self.status = json.loads(line[2:])
                self.last_rx = time.time()
            except ValueError:
                pass
        elif line.startswith("E "):
            self.events.append((time.time(), line[2:]))
            self.events = self.events[-30:]


# =================================================================== Soil probe
def crc16_modbus(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


class SoilProbe:
    """DFRobot SEN0604: registers 0x0000 moisture x10, 0x0001 temp x10 (signed),
    0x0002 EC uS/cm, 0x0003 pH x10. Default address 1, 9600 8N1."""

    def __init__(self, port, address=1):
        self.port_name, self.addr = port, address
        self.last = None
        self.error = None

    def read(self):
        req = bytes([self.addr, 0x03, 0x00, 0x00, 0x00, 0x04])
        c = crc16_modbus(req)
        req += bytes([c & 0xFF, c >> 8])
        try:
            with serial.Serial(self.port_name, 9600, timeout=1.0) as s:
                s.reset_input_buffer()
                s.write(req)
                rep = s.read(13)
        except Exception as e:
            self.error = str(e)
            return None
        if len(rep) != 13 or rep[1] != 0x03 or rep[2] != 8:
            self.error = "bad reply " + rep.hex()
            return None
        if crc16_modbus(rep[:-2]) != (rep[-2] | rep[-1] << 8):
            self.error = "CRC"
            return None
        m, t, ec, ph = struct.unpack(">HhHH", rep[3:11])
        self.error = None
        self.last = {"moisture": m / 10, "soil_temp": t / 10, "ec": ec, "ph_raw": ph / 10, "t": time.time()}
        return self.last


# =================================================================== GPS / RTK
class GPS:
    """Reads NMEA GGA/RMC from a USB GNSS receiver. Works the same for a plain
    GPS module and for an RTK board (u-blox ZED-F9P, e.g. ArduSimple
    simpleRTK2B): GGA quality 4 = RTK fixed (~1-2 cm), 5 = RTK float.
    RTK corrections (RTCM) are written back into the same port by NTRIPClient."""

    def __init__(self, port):
        self.port_name = port
        self.ser = None
        self.wlock = threading.Lock()
        self.last_gga = None
        self.fix = {"lat": None, "lon": None, "sats": 0, "hdop": None, "quality": 0,
                    "speed_ms": None, "course": None, "t": 0, "age": None}
        threading.Thread(target=self._run, daemon=True).start()

    def write(self, data):
        with self.wlock:
            if self.ser:
                try:
                    self.ser.write(data)
                except Exception:
                    pass

    @staticmethod
    def _deg(v, h):
        if not v:
            return None
        n = 2 if h in "NS" else 3
        x = float(v[:n]) + float(v[n:]) / 60
        return -x if h in "SW" else x

    def _run(self):
        while True:
            try:
                self.ser = serial.Serial(self.port_name, 115200, timeout=1)
                while True:
                    line = self.ser.readline().decode(errors="ignore").strip()
                    f = line.split(",")
                    if line[3:6] == "GGA" and len(f) > 8:
                        self.last_gga = line
                        q = int(f[6] or 0)
                        self.fix.update(quality=q, sats=int(f[7] or 0), hdop=float(f[8]) if f[8] else None,
                                        age=float(f[13]) if len(f) > 13 and f[13] else None)
                        if q > 0:
                            self.fix.update(lat=self._deg(f[2], f[3]), lon=self._deg(f[4], f[5]), t=time.time())
                    elif line[3:6] == "RMC" and len(f) > 8 and f[2] == "A":
                        self.fix.update(speed_ms=float(f[7] or 0) * 0.5144,
                                        course=float(f[8]) if f[8] else None)
            except Exception:
                self.ser = None
                time.sleep(2)


class NTRIPClient:
    """Streams RTK corrections from an NTRIP caster (e.g. ALBCORS) into the GPS.
    Uses NTRIP v1 (plain stream, works with almost every caster) and sends the
    rover's GGA every 10 s, which network-RTK services need."""

    def __init__(self, gps, cfg):
        self.gps, self.cfg = gps, dict(cfg)
        self.status, self.bytes, self.last_rx = "starting", 0, 0
        self._stop = threading.Event()
        threading.Thread(target=self._run, daemon=True).start()

    def stop(self):
        self._stop.set()

    def view(self):
        return {"status": self.status, "kbytes": round(self.bytes / 1024, 1),
                "age_s": round(time.time() - self.last_rx, 1) if self.last_rx else None,
                "mount": self.cfg.get("mount")}

    def _run(self):
        import base64
        import socket
        c = self.cfg
        while not self._stop.is_set():
            sock = None
            try:
                self.status = "connecting"
                sock = socket.create_connection((c["host"], int(c.get("port", 2101))), timeout=10)
                auth = base64.b64encode(f"{c.get('user', '')}:{c.get('password', '')}".encode()).decode()
                req = (f"GET /{c['mount']} HTTP/1.0\r\nUser-Agent: NTRIP TerraNode/1.0\r\n"
                       f"Authorization: Basic {auth}\r\n\r\n")
                sock.sendall(req.encode())
                head = sock.recv(1024)
                if b"200" not in head.split(b"\r\n")[0]:
                    self.status = "refused: " + head.split(b"\r\n")[0].decode(errors="ignore")[:60]
                    raise ConnectionError(self.status)
                self.status = "connected"
                body = head.split(b"\r\n\r\n", 1)[1] if b"\r\n\r\n" in head else b""
                if body:
                    self.gps.write(body)
                sock.settimeout(1)
                t_gga = 0
                while not self._stop.is_set():
                    if time.time() - t_gga > 10 and self.gps.last_gga:
                        sock.sendall((self.gps.last_gga + "\r\n").encode())
                        t_gga = time.time()
                    try:
                        data = sock.recv(4096)
                    except socket.timeout:
                        if time.time() - self.last_rx > 15:
                            raise ConnectionError("no corrections for 15 s")
                        continue
                    if not data:
                        raise ConnectionError("caster closed the connection")
                    self.gps.write(data)
                    self.bytes += len(data)
                    self.last_rx = time.time()
            except Exception as e:
                if not self.status.startswith("refused"):
                    self.status = f"error: {e}"[:80]
                time.sleep(5)
            finally:
                if sock:
                    try:
                        sock.close()
                    except Exception:
                        pass


# =================================================================== BME280
class BME280:
    """Minimal Bosch BME280 driver (forced mode) using the datasheet formulas."""

    def __init__(self, bus=1, addr=0x76):
        self.addr = addr
        self.ok = False
        self.last = None
        try:
            from smbus2 import SMBus
            self.bus = SMBus(bus)
            if self.bus.read_byte_data(addr, 0xD0) != 0x60:
                return
            c = bytes(self.bus.read_i2c_block_data(addr, 0x88, 26))
            h = bytes(self.bus.read_i2c_block_data(addr, 0xE1, 7))
            self.T = struct.unpack("<Hhh", c[0:6])
            self.P = struct.unpack("<Hhhhhhhhh", c[6:24])
            self.H1 = c[25]
            self.H2 = struct.unpack("<h", h[0:2])[0]
            self.H3 = h[2]
            self.H4 = (h[3] << 4) | (h[4] & 0x0F)
            self.H5 = (h[5] << 4) | (h[4] >> 4)
            self.H6 = struct.unpack("<b", h[6:7])[0]
            self.ok = True
        except Exception:
            self.ok = False

    def read(self):
        if not self.ok:
            return None
        b, a = self.bus, self.addr
        b.write_byte_data(a, 0xF2, 0x01)          # humidity x1
        b.write_byte_data(a, 0xF4, 0x25)          # temp x1, press x1, forced
        time.sleep(0.02)
        d = b.read_i2c_block_data(a, 0xF7, 8)
        adc_p = (d[0] << 12) | (d[1] << 4) | (d[2] >> 4)
        adc_t = (d[3] << 12) | (d[4] << 4) | (d[5] >> 4)
        adc_h = (d[6] << 8) | d[7]
        T1, T2, T3 = self.T
        v1 = (adc_t / 16384.0 - T1 / 1024.0) * T2
        v2 = ((adc_t / 131072.0 - T1 / 8192.0) ** 2) * T3
        tf = v1 + v2
        temp = tf / 5120.0
        P1, P2, P3, P4, P5, P6, P7, P8, P9 = self.P
        v1 = tf / 2.0 - 64000.0
        v2 = v1 * v1 * P6 / 32768.0 + v1 * P5 * 2.0
        v2 = v2 / 4.0 + P4 * 65536.0
        v1 = (P3 * v1 * v1 / 524288.0 + P2 * v1) / 524288.0
        v1 = (1.0 + v1 / 32768.0) * P1
        press = None
        if v1:
            p = 1048576.0 - adc_p
            p = (p - v2 / 4096.0) * 6250.0 / v1
            v1 = P9 * p * p / 2147483648.0
            v2 = p * P8 / 32768.0
            press = (p + (v1 + v2 + P7) / 16.0) / 100.0
        h = tf - 76800.0
        h = (adc_h - (self.H4 * 64.0 + self.H5 / 16384.0 * h)) * (
            self.H2 / 65536.0 * (1.0 + self.H6 / 67108864.0 * h * (1.0 + self.H3 / 67108864.0 * h)))
        h = h * (1.0 - self.H1 * h / 524288.0)
        hum = max(0.0, min(100.0, h))
        self.last = {"air_temp": round(temp, 1), "rh": round(hum, 1),
                     "pressure": round(press, 1) if press else None, "t": time.time()}
        return self.last



# =================================================================== IMU (BNO085)
class IMU:
    """BNO085 on the Pi I2C bus (address 0x4A) via Adafruit's driver
    (pip install adafruit-circuitpython-bno08x). Gives:
      yaw_abs  compass heading using the magnetometer (outdoor)
      yaw_rel  gyro-only heading, no magnetic drift indoors (indoor)
    Both in degrees, clockwise from the sensor's reference."""

    def __init__(self):
        self.ok = False
        self.last = None
        self._t = 0
        try:
            import board, busio
            from adafruit_bno08x import BNO_REPORT_ROTATION_VECTOR, BNO_REPORT_GAME_ROTATION_VECTOR
            from adafruit_bno08x.i2c import BNO08X_I2C
            self.dev = BNO08X_I2C(busio.I2C(board.SCL, board.SDA, frequency=400000))
            self.dev.enable_feature(BNO_REPORT_ROTATION_VECTOR)
            self.dev.enable_feature(BNO_REPORT_GAME_ROTATION_VECTOR)
            self.ok = True
        except Exception:
            self.ok = False

    @staticmethod
    def _yaw(q):
        i, j, k, w = q
        yaw = math.degrees(math.atan2(2 * (w * k + i * j), 1 - 2 * (j * j + k * k)))
        return (-yaw) % 360          # sensor yaw is counter-clockwise; map heading is clockwise

    def read(self):
        if not self.ok:
            return None
        if time.time() - self._t < 0.04 and self.last:
            return self.last
        try:
            self.last = {"yaw_abs": self._yaw(self.dev.quaternion),
                         "yaw_rel": self._yaw(self.dev.game_quaternion), "t": time.time()}
            self._t = time.time()
        except Exception:
            pass
        return self.last

# =================================================================== Simulation
class SimWorld:
    """Physics-lite stand-in for the robot so the software can be developed and
    demonstrated on a laptop. Everything it produces is labelled SIMULATION."""

    def __init__(self, lat0=41.3275, lon0=19.8187):
        self.lat0, self.lon0 = lat0, lon0
        self.x = self.y = 0.0          # metres east/north of origin
        self.heading = 0.0             # rad, 0 = north
        self.probe = 0.0               # 0 = up, 100 = fully down (mm)
        self.watered = {}              # cell -> added moisture
        self.t = time.time()

    def moisture_at(self, x, y):
        base = 22 + 8 * math.sin(x / 6.0) + 6 * math.cos(y / 5.0) + 3 * math.sin((x + y) / 3.0)
        return max(5.0, min(48.0, base + self.watered.get((round(x), round(y)), 0)))

    obstacles = []                     # [(x, y, r)] e.g. a bucket placed on the course

    def sonar(self):
        best = 9.9
        h = self.heading
        for ox, oy, r in self.obstacles:
            dx, dy = ox - self.x, oy - self.y
            along = dx * math.sin(h) + dy * math.cos(h)
            side = dx * math.cos(h) - dy * math.sin(h)
            if along > 0 and abs(side) < r + 0.2:
                best = min(best, max(0.02, along - r))
        return round(best, 2)

    def obstacle_ahead(self):
        return self.sonar() < 0.30

    def latlon(self):
        lat = self.lat0 + self.y / 111320.0
        lon = self.lon0 + self.x / (111320.0 * math.cos(math.radians(self.lat0)))
        return lat, lon


class SimPico:
    def __init__(self, world):
        self.w = world
        self.status = {}
        self.events = []
        self.drive = (0, 0)
        self.drive_until = 0
        self.act = 0
        self.act_end = ""
        self.peak = 0.0
        self.pump_until = 0
        self.armed = True
        self.fault = ""
        self.vbat = 12.4
        self.start = 0
        self.port_name = "SIM"
        self.enc = [0.0, 0.0]
        threading.Thread(target=self._run, daemon=True).start()

    online = property(lambda self: True)

    def set_drive(self, l, r, hold_s=0.4):
        self.drive = (int(l), int(r))
        self.drive_until = time.time() + hold_s

    def send(self, line):
        p = line.split()
        c = p[0].upper()
        if c == "STOP":
            self.drive, self.act, self.pump_until = (0, 0), 0, 0
            self.act_end = "host"
        elif c == "ACT":
            a = p[1].upper()
            if a == "STOP":
                self.act, self.act_end = 0, "host"
            else:
                self.act = 1 if a == "DOWN" else -1
                self.peak, self.act_end = 0.0, ""
        elif c == "PUMP":
            self.pump_until = time.time() + int(p[1]) / 1000
        elif c == "PUMPSTOP":
            self.pump_until = 0
        elif c == "RESET":
            self.fault = ""

    def _run(self):
        w = self.w
        last = time.time()
        while True:
            time.sleep(0.05)
            now = time.time()
            dt, last = now - last, now
            l, r = self.drive if now < self.drive_until else (0, 0)
            if w.probe > 1:
                l = r = 0
            if l > 0 and r > 0 and w.obstacle_ahead():
                l = r = 0                      # same rule as the Pico firmware
            vl, vr = l / 100.0 * 0.5, r / 100.0 * 0.5      # m/s at 100 %
            self.enc[0] += vl * dt * 1000                    # 1000 counts per metre
            self.enc[1] += vr * dt * 1000
            v = (vl + vr) / 2
            w.heading += (vl - vr) / 0.36 * dt
            w.x += v * math.sin(w.heading) * dt
            w.y += v * math.cos(w.heading) * dt
            amps = 0.4
            if self.act:
                w.probe += self.act * 9.0 * dt
                if w.probe > 30:
                    amps = 0.6 + (w.probe - 30) / 70 * 1.6 + random.uniform(-0.1, 0.1)
                self.peak = max(self.peak, amps)
                if w.probe >= 100:
                    w.probe, self.act, self.act_end = 100, 0, "lower limit"
                elif w.probe <= 0:
                    w.probe, self.act, self.act_end = 0, 0, "upper limit"
            else:
                amps = 0.0
            pump = now < self.pump_until
            if pump and w.probe > 50:
                k = (round(w.x), round(w.y))
                w.watered[k] = w.watered.get(k, 0) + 0.25 * dt
            self.vbat = max(10.8, self.vbat - 0.00002 * (abs(l) + abs(r) + 5) * dt)
            self.status = {
                "fw": "SIM", "link": True, "armed": self.armed, "fault": self.fault,
                "vbat": round(self.vbat, 2), "trk": [l, r], "act": self.act,
                "act_end": self.act_end, "amps": round(amps, 2), "peak": round(self.peak, 2),
                "lim_up": int(w.probe <= 0), "lim_dn": int(w.probe >= 100),
                "pump": int(pump), "sonar": w.sonar(), "start": self.start, "ina": True,
                "probe_mm": round(w.probe), "enc": [int(self.enc[0]), int(self.enc[1])],
            }


class SimSoil:
    port_name = "SIM"
    error = None

    def __init__(self, world):
        self.w = world
        self.last = None

    def read(self):
        time.sleep(0.3)
        w = self.w
        inserted = w.probe > 60
        m = w.moisture_at(w.x, w.y) if inserted else 0.0
        self.last = {"moisture": round(m + random.uniform(-0.4, 0.4), 1),
                     "soil_temp": round(17.5 + random.uniform(-0.3, 0.3), 1),
                     "ec": int(600 + m * 18 + random.uniform(-20, 20)) if inserted else 0,
                     "ph_raw": round(6.4 + 0.3 * math.sin(w.x / 8) + random.uniform(-0.05, 0.05), 1),
                     "t": time.time()}
        return self.last


class SimGPS:
    port_name = "SIM"

    def __init__(self, world):
        self.w = world

    @property
    def fix(self):
        lat, lon = self.w.latlon()
        n = 1.2e-7                                   # ~1 cm: simulated RTK fixed solution
        return {"lat": lat + random.uniform(-n, n), "lon": lon + random.uniform(-n, n),
                "sats": 22, "hdop": 0.6, "quality": 4, "speed_ms": None, "age": 1.0,
                "course": math.degrees(self.w.heading) % 360, "t": time.time()}


class SimBME:
    ok = True

    def __init__(self):
        self.last = None

    def read(self):
        tt = time.time() / 600
        self.last = {"air_temp": round(16.0 + 1.5 * math.sin(tt), 1),
                     "rh": round(62 + 6 * math.cos(tt), 1), "pressure": 1013.2, "t": time.time()}
        return self.last


class SimIMU:
    ok = True

    def __init__(self, world):
        self.w = world

    def read(self):
        h = math.degrees(self.w.heading) % 360
        return {"yaw_abs": (h + random.uniform(-1.5, 1.5)) % 360, "yaw_rel": h, "t": time.time()}
