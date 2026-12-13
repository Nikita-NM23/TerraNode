# TerraNode Rev F - Raspberry Pi Pico H real-time controller (MicroPython)
#
# Role: the ONLY thing that drives motors, actuator, pump and the relay permit.
# The Raspberry Pi sends commands over USB serial; this board enforces every
# safety rule itself, so a frozen Pi or a lost Wi-Fi link stops the robot.
#
# Protocol (one line per message, ASCII, newline terminated):
#   Pi -> Pico
#     HB                     heartbeat, must arrive at least every 300 ms
#     DRV <left> <right>     track speed -100..100 (percent, + = forward)
#     ACT DOWN <pct>         lower probe at pct speed
#     ACT UP <pct>           raise probe
#     ACT STOP
#     PUMP <ms>              run pump for ms (capped)
#     PUMPSTOP
#     STOP                   stop everything (does not latch)
#     RESET                  clear a latched fault (only when everything is stopped)
#   Pico -> Pi (10 Hz)
#     S {json status}
#     E <text>               error / event message
#
# Hardware hold: the hardwired E-stop + ARM button + relay remain the primary stop.
# This firmware only GRANTS permission (GP7); it can never close the relay alone.

import sys, select, time, json
from machine import Pin, PWM, ADC, I2C, time_pulse_us

FW = "TN-RevF-1.1"

# ------------------------------------------------------------------ pin map
# Same GPIO as interface PCB B1 (GP0-GP7, GP12-GP14) + Rev F additions.
P_L_PWM, P_L_DIR = 0, 1
P_R_PWM, P_R_DIR = 2, 3
P_A_PWM, P_A_DIR = 4, 5
P_PUMP = 6
P_PERMIT = 7
P_LIM_UP = 12      # NC switch to GND; HIGH = at top (or wire open)
P_LIM_DN = 13      # NC switch to GND; HIGH = at bottom (or wire open)
P_START = 14       # NO button to GND (PCB J33, was soil DO); LOW = pressed
P_I2C_SDA, P_I2C_SCL = 16, 17   # INA219 actuator current sensor
P_SONAR_TRIG, P_SONAR_ECHO = 18, 19   # HC-SR04P (3.3 V version) front
P_ACT_SENSE = 22   # ACT+ bus via 33k/10k divider: HIGH = relay closed (armed)
P_VBAT = 26        # ADC0, VBAT via 33k/10k divider
P_ENC_LA, P_ENC_LB = 8, 9     # left track motor encoder A/B (10k/15k dividers if 5 V)
P_ENC_RA, P_ENC_RB = 10, 11   # right track motor encoder A/B

# ------------------------------------------------------------------ limits
LINK_TIMEOUT_MS = 300
PWM_FREQ = 20000
RAMP_PER_TICK = 6          # % per 20 ms tick (0 -> 100 in ~0.35 s)
DRIVE_MAX = 60             # % cap for demo safety; raise after testing
ACT_MAX_RUN_MS = 25000     # actuator never runs longer than this per command
PUMP_MAX_MS = 60000
STALL_A = 2.5              # actuator current that ends an insertion
STALL_HOLD_MS = 120
SONAR_STOP_M = 0.30
VBAT_DIV = (33.0 + 10.0) / 10.0
VBAT_CAL = 1.000           # trim with a multimeter
VBAT_WARN, VBAT_CUTOFF = 10.6, 9.9   # 3S Li-ion

# ------------------------------------------------------------------ outputs (LOW first)
def _pwm(pin):
    p = PWM(Pin(pin))
    p.freq(PWM_FREQ)
    p.duty_u16(0)
    return p

pwm_l, pwm_r, pwm_a = _pwm(P_L_PWM), _pwm(P_R_PWM), _pwm(P_A_PWM)
dir_l = Pin(P_L_DIR, Pin.OUT, value=0)
dir_r = Pin(P_R_DIR, Pin.OUT, value=0)
dir_a = Pin(P_A_DIR, Pin.OUT, value=0)
pump = Pin(P_PUMP, Pin.OUT, value=0)
permit = Pin(P_PERMIT, Pin.OUT, value=0)

# inputs: external 10k pull-ups on PCB for GP12-14, so internal pulls off
lim_up = Pin(P_LIM_UP, Pin.IN)
lim_dn = Pin(P_LIM_DN, Pin.IN)
btn_start = Pin(P_START, Pin.IN)
act_sense = Pin(P_ACT_SENSE, Pin.IN)
vbat_adc = ADC(P_VBAT)
trig = Pin(P_SONAR_TRIG, Pin.OUT, value=0)
echo = Pin(P_SONAR_ECHO, Pin.IN)

# ------------------------------------------------------------------ INA219
class INA219:
    ADDR = 0x40
    def __init__(self, i2c, shunt_ohm=0.1):
        self.i2c, self.r = i2c, shunt_ohm
        self.ok = False
        try:
            # 32 V range, +/-320 mV shunt, 12-bit, continuous
            self.i2c.writeto_mem(self.ADDR, 0x00, b'\x39\x9f')
            self.ok = True
        except OSError:
            self.ok = False
    def amps(self):
        if not self.ok:
            return None
        try:
            b = self.i2c.readfrom_mem(self.ADDR, 0x01, 2)
        except OSError:
            self.ok = False
            return None
        v = (b[0] << 8) | b[1]
        if v & 0x8000:
            v -= 0x10000
        return abs(v * 10e-6 / self.r)   # 10 uV per LSB

ina = INA219(I2C(0, sda=Pin(P_I2C_SDA), scl=Pin(P_I2C_SCL), freq=400000))

# ------------------------------------------------------------------ wheel encoders
# Counts A-channel rising edges; B sets direction. The Pi converts counts to metres
# (counts per metre is calibrated by driving a measured 5 m line).
enc = [0, 0]
enc_la, enc_lb = Pin(P_ENC_LA, Pin.IN, Pin.PULL_UP), Pin(P_ENC_LB, Pin.IN, Pin.PULL_UP)
enc_ra, enc_rb = Pin(P_ENC_RA, Pin.IN, Pin.PULL_UP), Pin(P_ENC_RB, Pin.IN, Pin.PULL_UP)

def _enc_l(p):
    enc[0] += -1 if enc_lb.value() else 1

def _enc_r(p):
    enc[1] += -1 if enc_rb.value() else 1

enc_la.irq(trigger=Pin.IRQ_RISING, handler=_enc_l)
enc_ra.irq(trigger=Pin.IRQ_RISING, handler=_enc_r)

# ------------------------------------------------------------------ state
now = time.ticks_ms
last_hb = None
link_ok = False
fault = ""            # latched fault text; "" = none
events = []

cmd_l = cmd_r = 0     # commanded track %
out_l = out_r = 0     # ramped output %
act_dir = 0           # -1 up, +1 down, 0 stop
act_pct = 0
act_t0 = 0
act_peak = 0.0
act_end = ""          # why the last actuator move ended
stall_t0 = None
pump_until = 0
sonar_m = None        # None = sensor fault, 9.9 = nothing in range
sonar_t = 0
start_prev = 1
start_presses = 0
vbat = 0.0
act_amps = None

def ev(msg):
    events.append(msg)
    if len(events) > 8:
        events.pop(0)
    sys.stdout.write("E " + msg + "\n")

def set_motor(p, d, pct):
    d.value(1 if pct < 0 else 0)
    p.duty_u16(int(min(100, abs(pct)) * 655.35))

def all_stop(reason=None):
    global cmd_l, cmd_r, out_l, out_r, act_dir, pump_until
    cmd_l = cmd_r = out_l = out_r = 0
    set_motor(pwm_l, dir_l, 0)
    set_motor(pwm_r, dir_r, 0)
    stop_act(reason or "stop")
    pump.value(0)
    pump_until = 0
    if reason:
        ev("STOP " + reason)

def stop_act(why):
    global act_dir, act_end, stall_t0
    if act_dir != 0:
        act_end = why
    act_dir = 0
    stall_t0 = None
    pwm_a.duty_u16(0)

def latch(why):
    global fault
    if not fault:
        fault = why
        ev("FAULT " + why)
    all_stop()
    permit.value(0)

def read_sonar():
    trig.value(1)
    time.sleep_us(10)
    trig.value(0)
    t = time_pulse_us(echo, 1, 26000)
    if t == -2:
        return None          # echo never started: sensor missing/broken -> unknown
    if t == -1:
        return 9.9           # echo held the full time: nothing within ~4 m
    return t * 0.0001715     # us -> m (343 m/s, round trip)

def read_vbat():
    return vbat_adc.read_u16() * 3.3 / 65535 * VBAT_DIV * VBAT_CAL

# ------------------------------------------------------------------ commands
buf = ""
poll = select.poll()
poll.register(sys.stdin, select.POLLIN)

def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v

def handle(line):
    global last_hb, cmd_l, cmd_r, act_dir, act_pct, act_t0, act_peak, act_end
    global pump_until, fault, stall_t0
    p = line.split()
    if not p:
        return
    c = p[0].upper()
    last_hb = now()
    if c == "HB":
        return
    if c == "STOP":
        all_stop("host")
        return
    if c == "RESET":
        if act_dir == 0 and out_l == 0 and out_r == 0 and pump.value() == 0:
            fault = ""
            ev("RESET ok")
        return
    if fault:
        return                                  # no motion while latched
    try:
        if c == "DRV" and len(p) == 3:
            cmd_l = clamp(int(p[1]), -DRIVE_MAX, DRIVE_MAX)
            cmd_r = clamp(int(p[2]), -DRIVE_MAX, DRIVE_MAX)
        elif c == "ACT" and len(p) >= 2:
            a = p[1].upper()
            pct = clamp(int(p[2]), 0, 100) if len(p) > 2 else 60
            if a == "STOP":
                stop_act("host")
            elif a in ("DOWN", "UP"):
                d = 1 if a == "DOWN" else -1
                if d == 1 and lim_dn.value():
                    ev("ACT refused: at lower limit")
                    return
                if d == -1 and lim_up.value():
                    ev("ACT refused: at upper limit")
                    return
                act_dir, act_pct, act_t0 = d, pct, now()
                act_peak, act_end, stall_t0 = 0.0, "", None
        elif c == "PUMP" and len(p) == 2:
            ms = clamp(int(p[1]), 0, PUMP_MAX_MS)
            pump_until = time.ticks_add(now(), ms)
            pump.value(1 if ms > 0 else 0)
        elif c == "PUMPSTOP":
            pump.value(0)
            pump_until = 0
    except ValueError:
        ev("bad cmd " + line)

# ------------------------------------------------------------------ main loop
ev("BOOT " + FW)
t_status = now()
t_tick = now()

while True:
    # ---- read host lines (non-blocking)
    while poll.poll(0):
        ch = sys.stdin.read(1)
        if ch in ("\n", "\r"):
            if buf:
                handle(buf.strip())
            buf = ""
        else:
            buf += ch
            if len(buf) > 80:
                buf = ""

    t = now()
    if time.ticks_diff(t, t_tick) < 20:
        continue
    t_tick = t

    # ---- link watchdog
    ok = last_hb is not None and time.ticks_diff(t, last_hb) < LINK_TIMEOUT_MS
    if link_ok and not ok:
        all_stop("link lost")
    link_ok = ok

    # ---- sensors
    vbat = read_vbat()
    if 3.0 < vbat < VBAT_CUTOFF:
        latch("battery %.1fV" % vbat)
    up, dn = lim_up.value(), lim_dn.value()
    if up and dn:
        latch("both limits open - check wiring")
    armed = act_sense.value() == 1
    act_amps = ina.amps()
    if time.ticks_diff(t, sonar_t) >= 100:
        sonar_t = t
        sonar_m = read_sonar()
    s = btn_start.value()
    if start_prev == 1 and s == 0:
        start_presses += 1
        ev("START pressed")
    start_prev = s

    # ---- permit: only with live link and no latched fault
    permit.value(1 if (link_ok and not fault) else 0)

    # ---- tracks with ramp + obstacle stop
    tl, tr = (cmd_l, cmd_r) if (link_ok and armed and not fault) else (0, 0)
    if tl > 0 and tr > 0 and (sonar_m is None or sonar_m < SONAR_STOP_M):
        tl = tr = 0                              # forward blocked
    out_l += clamp(tl - out_l, -RAMP_PER_TICK, RAMP_PER_TICK)
    out_r += clamp(tr - out_r, -RAMP_PER_TICK, RAMP_PER_TICK)
    set_motor(pwm_l, dir_l, out_l)
    set_motor(pwm_r, dir_r, out_r)

    # ---- actuator
    if act_dir != 0:
        if not link_ok or not armed or fault:
            stop_act("not armed/link")
        elif act_dir == 1 and dn:
            stop_act("lower limit")
        elif act_dir == -1 and up:
            stop_act("upper limit")
        elif time.ticks_diff(t, act_t0) > ACT_MAX_RUN_MS:
            stop_act("timeout")
        else:
            if act_amps is not None:
                if act_amps > act_peak:
                    act_peak = act_amps
                if act_dir == 1 and time.ticks_diff(t, act_t0) > 400 and act_amps > STALL_A:
                    if stall_t0 is None:
                        stall_t0 = t
                    elif time.ticks_diff(t, stall_t0) > STALL_HOLD_MS:
                        stop_act("stall (hard soil)")
                else:
                    stall_t0 = None
            if act_dir != 0:
                dir_a.value(1 if act_dir == 1 else 0)
                pwm_a.duty_u16(int(act_pct * 655.35))

    # ---- pump
    if pump.value():
        if not link_ok or not armed or fault or time.ticks_diff(t, pump_until) >= 0:
            pump.value(0)

    # ---- status 10 Hz
    if time.ticks_diff(t, t_status) >= 100:
        t_status = t
        st = {
            "fw": FW, "link": link_ok, "armed": armed, "fault": fault,
            "vbat": round(vbat, 2), "trk": [out_l, out_r],
            "act": act_dir, "act_end": act_end,
            "amps": None if act_amps is None else round(act_amps, 2),
            "peak": round(act_peak, 2), "lim_up": up, "lim_dn": dn,
            "pump": pump.value(), "sonar": None if sonar_m is None else round(sonar_m, 2),
            "start": start_presses, "ina": ina.ok, "enc": [enc[0], enc[1]],
        }
        sys.stdout.write("S " + json.dumps(st) + "\n")
