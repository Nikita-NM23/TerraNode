# TerraNode Rev F: hardware handoff for CAD and electronics

> **Update, 14 Dec 2026:** the bought metal tank chassis has been replaced by the fully 3D-printed body and tracks in [`cad/`](../cad). Where this file describes the bought chassis (D1, the ~46 × 40 cm footprint, the aluminium deck and the chassis checks), follow the CAD model instead. The electronics, pin map and power sections still apply. The parts to buy for the printed body are in [`print-plates/buy_list.csv`](../print-plates/buy_list.csv).

Everything needed to draw the mechanical CAD and the electrical schematic for TerraNode Rev F. It matches the firmware (`pico/main.py`) and the Pi software in this repo, so if you change a pin, a sensor or a dimension here, the code has to change too.

Status: design only. Nothing in Rev F has been built or bench-tested yet; prices are planning estimates; items marked **CHECK** must be confirmed against the real part or datasheet before you finalise the drawing.

---

## 1. What the rover does (one paragraph for context)

A tracked rover follows a route line drawn for each farm in the app. At each stop it lowers a 4-in-1 soil probe into the ground, reads moisture, temperature, EC and pH, calculates the water deficit, injects the dose through a separate lance with a pump, re-reads, and lifts the probe. Outdoors it steers by RTK GPS (±2–3 cm), indoors by wheel encoders and a compass on a measured grid. An operator with the E-stop stays nearby.

## 2. System blocks

| Block | Parts | Talks to |
|---|---|---|
| Brain | Raspberry Pi 5 | Web app, navigation, logging; USB to Pico, RTK, RS485, 4G; I2C to BME280 + BNO085 |
| Real-time controller | Raspberry Pi Pico H | Every motor, actuator, pump, relay permit and all safety rules; USB serial to the Pi |
| Drive | Tank chassis + Cytron MDD10A | Pico GP0–GP3, encoders on GP8–GP11 |
| Probe | Linear actuator + Cytron MD10C + 2 limit switches + INA219 | Pico GP4/GP5, GP12/GP13, I2C0 (GP16/17) |
| Water | 12 V peristaltic pump + MOSFET module | Pico GP6 |
| Soil sensor | DFRobot SEN0604 + USB-RS485 adapter | Pi USB (Modbus RTU) |
| Position | ArduSimple simpleRTK2B Budget (ZED-F9P) + multiband antenna | Pi USB; corrections via 4G dongle |
| Heading / weather | BNO085 (0x4A), BME280 (0x76) | Pi I2C (40-pin header) |
| Obstacle | HC-SR04P (3.3 V version) | Pico GP18/GP19 |
| Power + safety | 3S Li-ion, isolator, E-stop, ARM, relay, fuses, 5 V buck | See section 6 |

## 3. Parts list (BOM)

Ref designators are the ones used on the schematic and in this file. About USD 1,065 total before shipping.

| Ref | Qty | Part | Key requirement | Est. USD |
|---|---|---|---|---|
| C1 | 1 | Raspberry Pi 5 4 GB + Active Cooler + 64 GB card | Already owned | 0 |
| C2 | 1 | Raspberry Pi Pico H (RP2040) | Original Pico, headers fitted, in a socket | 5 |
| D1 | 1 | Metal tank chassis with encoder motors | Rubber tracks, ≥10 kg payload, 12 V geared motors with Hall encoders, ~46 × 40 cm | 240 |
| D2 | 1 | Cytron MDD10A dual motor driver | 2 × 10 A, PWM/DIR, 3.3 V logic | 25 |
| D3 | 1 | Cytron MD10C R3 | Actuator channel, PWM/DIR | 15 |
| A1 | 1 | 12 V linear actuator, 100 mm stroke | ≥150 N, 8–15 mm/s, internal end limits, stall ≤3 A | 40 |
| A2 | 2 | Lever microswitch, NC contact used | Upper and lower probe limits | 3 |
| A3 | 1 set | Probe carriage: 2 guide rods + 2 linear bearings + plate | Actuator takes no side load | 25 |
| N1 | 1 | ArduSimple simpleRTK2B Budget (u-blox ZED-F9P) | USB to Pi | 190 |
| N2 | 1 | Multiband GNSS antenna (u-blox ANN-MB-00 class) + metal ground plate | L1/L2, top of mast | 75 |
| N3 | 1 | BNO085 IMU breakout, I2C 0x4A | ≥15 cm from motors and battery cables | 25 |
| N4 | 1 | USB 4G dongle + data SIM | NTRIP corrections (phone hotspot also works) | 35 |
| S1 | 1 | DFRobot SEN0604 4-in-1 soil sensor | RS485 Modbus, 5–30 V | 69 |
| S2 | 1 | USB-RS485 adapter | A/B/GND screw terminals | 10 |
| S4 | 1 | BME280 breakout, I2C 0x76 | Shaded, ventilated | 8 |
| S5 | 1 | INA219 breakout, 0.1 Ω shunt | In series with actuator supply | 5 |
| S6 | 1 | HC-SR04P ultrasonic (3.3 V version) | Front obstacle stop | 3 |
| S7 | 1 | Panel pushbutton, NO | START sampling | 3 |
| W1 | 1 | 12 V peristaltic pump, ~100 ml/min | Food-safe tube | 20 |
| W2 | 1 set | 1 L bottle, tubing, 6–8 mm stainless lance, check valve | Lance separate from sensor prongs | 20 |
| P1 | 1 | Factory 3S Li-ion pack, 11.1 V nominal (12.6 V full), ~6 Ah | BMS ≥20 A, keyed connector (XT60) | 65 |
| P2 | 1 | Matching 12.6 V charger | From pack vendor | 20 |
| P3 | 1 | Pololu D24V50F5 5 V 5 A buck | Pi supply | 33 |
| P4 | 1 | 12 V DPST-NO power relay + socket | Main pole ≥20 A DC, second pole for hold-in | 22 |
| P5 | 1 set | Latching NC E-stop (red mushroom), NO ARM button, DC isolator | Isolator ≥25 A DC | 18 |
| P6 | 2 | MOSFET switch modules (AO3400 class) | Pump and relay coil, 3.3 V gate | 6 |
| P7 | 1 set | Fuse holders (blade), fuses, terminal blocks | Values in section 6.3 | 20 |
| M1 | 1 set | Aluminium deck plate, antenna mast, brackets, fasteners | Antenna ≥40 cm above deck | 25 |
| M2 | 1 set | Wire, XT60, locking connectors (JST-XH / Dupont-with-latch), ferrules, heatshrink | 14/16/18/22 AWG | 30 |
| M3 | 1 | Printed electronics cover (PETG) | Non-structural, vented | 10 |
| — | — | Resistors 33 kΩ ×2, 10 kΩ ×2 (+ 10 kΩ/15 kΩ ×4 pairs if encoders are 5 V), 100 nF ×2, SS34 diode ×2 | Workshop stock | 0 |
| Option | 1 set | Own RTK base: second simpleRTK2B + antenna + radio pair | Only if the venue has no internet | ≈350–400 |

## 4. Mechanical / CAD requirements

### 4.1 Layout and dimensions

- **Chassis:** bought tank chassis, about 46 × 40 cm footprint (**CHECK** exact listing). Draw the deck to the chassis's real mounting holes.
- **Track width:** the software assumes **0.36 m** between track centrelines (`track_width_m` in `config.json`). Measure it on the real chassis and tell me the number.
- **Deck:** one flat aluminium plate on the chassis; everything mounts to it. No decorative panels, fascia or side skins (dropped in Rev F).
- **Electronics cover:** one printed PETG cover over the Pi, Pico, perfboard, drivers and fuses. Non-structural, with vents for the Pi Active Cooler and the motor drivers. Leave cable exits with grommets.
- **Mass budget:** keep the total under the chassis payload (≈10 kg). The battery and the full 1 L water bottle are the heaviest loads: put both low and near the centre between the tracks.

### 4.2 Probe mechanism (the critical part)

- Vertical linear actuator, 100 mm stroke, driving a carriage on **two guide rods with linear bearings**, so the actuator never takes side load when the probe hits a stone.
- The **SEN0604 probe** mounts on the carriage, prongs pointing down. **CHECK** prong length and body size on the DFRobot datasheet and size the stroke so the prongs go fully into the soil at the lowest position with the deck at its real ride height.
- At the top position the prong tips must clear the ground and obstacles while driving (aim for ≥30 mm clearance).
- **Injection lance:** 6–8 mm stainless tube on the same carriage, beside the probe, **not touching the sensor prongs** (a few cm apart), with its tip at about the same depth as the prongs. Check valve in the line so the tube doesn't drain while driving.
- **Limit switches:** upper and lower lever microswitches, wired NC (open = at the limit or a broken wire). Mount them so the carriage presses them just before the actuator's own internal end stops.
- Make the probe opening in the deck large enough to see the prongs from above (useful for the demo and for cleaning).
- **Probe position vs. antenna:** the software treats the GNSS antenna position as the place being sampled. Put the mast **directly above the probe** if you can. If not, measure the forward/sideways offset from the antenna to the probe and give it to me, and I'll add it to the software.
- Best place for the probe: on the centreline, close to the point the tank turns around (midway between the tracks), so turning on the spot doesn't move it much.

### 4.3 Other mounts

| Item | Where | Notes |
|---|---|---|
| GNSS antenna (N2) | Top of a mast, ≥40 cm above the deck, the highest thing on the rover | Needs the metal ground plate under it; clear sky view; keep the 4G dongle and Pi away from it |
| simpleRTK2B (N1) | Under the cover, near the mast base | Short antenna cable run; USB to the Pi |
| BNO085 (N3) | ≥15 cm from motors, battery and high-current cables; rigid, flat, aligned with the rover's forward axis | Note which way its X arrow points; the compass offset is calibrated in software |
| HC-SR04P (S6) | Front, facing forward, roughly 10–20 cm above ground, nothing in front of it | Beam is about a 15° cone: keep tracks, bumper and probe out of it |
| BME280 (S4) | Outside the cover, shaded and ventilated (small louvred housing) | Away from the Pi and drivers, which heat the air |
| E-stop (P5) | Top of the rover, easy to hit from any side | Red mushroom, latching |
| ARM + START buttons (P5, S7) | Small panel next to the E-stop | Label them |
| DC isolator (P5) | Reachable without removing the cover | |
| Battery (P1) | Low, central, strapped down; keyed XT60 reachable for charging | |
| Water bottle + pump (W1, W2) | Low, central; **below or away from electronics** | Drip tray or barrier between water and electronics; refillable from the top |
| 4G dongle (N4) | On a short USB extension, away from the GNSS antenna | |
| Pi 5 (C1) | Under the cover with airflow over the Active Cooler | A metal cover over the Pi weakens its Wi-Fi hotspot: keep the cover plastic or leave a window |

## 5. Pico H pin map (must match `pico/main.py`)

GP0–GP7 and GP12–GP14 go through **interface PCB B1** exactly as milled. The Rev F additions go on a **small perfboard** next to it. Put the Pico in a socket on that perfboard, and use locking connectors for every harness.

| Pico GPIO | Physical pin | Via | Function | Connects to |
|---|---|---|---|---|
| GP0 | 1 | PCB J21 | Left track PWM (20 kHz) | MDD10A PWM1 |
| GP1 | 2 | PCB J22 | Left track DIR | MDD10A DIR1 |
| GP2 | 4 | PCB J23 | Right track PWM | MDD10A PWM2 |
| GP3 | 5 | PCB J24 | Right track DIR | MDD10A DIR2 |
| GP4 | 6 | PCB J25 | Actuator PWM | MD10C PWM |
| GP5 | 7 | PCB J26 | Actuator DIR | MD10C DIR |
| GP6 | 9 | PCB J27 | Pump ON | Pump MOSFET module IN |
| GP7 | 10 | PCB J28 | Relay permit | Relay-coil MOSFET module IN |
| GP8 | 11 | Perfboard | Left encoder A | Left motor encoder A (divider if 5 V) |
| GP9 | 12 | Perfboard | Left encoder B | Left motor encoder B (divider if 5 V) |
| GP10 | 14 | Perfboard | Right encoder A | Right motor encoder A (divider if 5 V) |
| GP11 | 15 | Perfboard | Right encoder B | Right motor encoder B (divider if 5 V) |
| GP12 | 16 | PCB J31 | Upper limit: NC switch to GND, HIGH = at top (or wire broken) | Upper microswitch COM/NC |
| GP13 | 17 | PCB J32 | Lower limit: NC switch to GND, HIGH = at bottom (or wire broken) | Lower microswitch COM/NC |
| GP14 | 19 | PCB J33 pins 1–2 | START button, LOW = pressed | NO pushbutton to GND |
| GP16 | 21 | Perfboard | I2C0 SDA | INA219 SDA |
| GP17 | 22 | Perfboard | I2C0 SCL | INA219 SCL |
| GP18 | 24 | Perfboard | Sonar TRIG | HC-SR04P TRIG |
| GP19 | 25 | Perfboard | Sonar ECHO (3.3 V) | HC-SR04P ECHO |
| GP22 | 29 | Perfboard divider | Relay closed sense, HIGH = armed | ACT+ bus |
| GP26 / ADC0 | 31 | Perfboard divider | Battery voltage | VBAT |
| AGND | 33 | Perfboard | Analog ground for the GP26 divider | |
| 3V3(OUT) | 36 | PCB J40-1 + perfboard | Logic supply | INA219 VCC, HC-SR04P VCC |
| GND | 38 | PCB J40-2 + perfboard | Logic ground | All signal grounds |
| USB | — | — | Power + serial | Raspberry Pi 5 USB |

GP12, GP13 and GP14 use the **external 10 kΩ pull-ups already on PCB B1** (the firmware turns the internal pulls off). GP15, GP20, GP21, GP27, GP28 are free.

### 5.1 Perfboard circuits

**Battery voltage (GP26):** VBAT → 33 kΩ → node → 10 kΩ → AGND, with 100 nF from node to AGND. Node → GP26. At 12.6 V the pin sees 2.93 V (safe under 3.3 V). Firmware warns at 10.6 V and cuts off at 9.9 V; `VBAT_CAL` trims it against a multimeter.

**Relay sense (GP22):** ACT+ bus → 33 kΩ → node → 10 kΩ → GND, with 100 nF from node to GND. Node → GP22. HIGH only when the relay's main pole is closed.

**Encoders (GP8–GP11):** **CHECK** the encoder supply voltage on the chassis listing.
- Encoder runs at 3.3 V: wire A/B straight to the pins.
- Encoder runs at 5 V: each signal through a divider, 10 kΩ from the encoder output to the pin, 15 kΩ from the pin to GND (5 V → 3.0 V).
- Most Hall encoders need a pull-up on A/B; **CHECK** whether the chassis board already has one.
- Encoder power: from the 5 V buck rail or Pico 3V3, depending on the encoder rating. Encoder GND to logic GND.

**INA219:** VCC to Pico 3V3, GND, SDA GP16, SCL GP17 (I2C address 0x40 default). Power side: VIN+ from the F7 actuator fuse, VIN− to MD10C power + (it measures actuator current in series).

### 5.2 Raspberry Pi 5 connections

| Port | Device |
|---|---|
| USB | Pico H (power + serial) |
| USB | USB-RS485 adapter → SEN0604 |
| USB | simpleRTK2B (use its native USB port, marked for the ZED-F9P) |
| USB | 4G dongle (on a short extension) |
| Header pin 1 (3V3) | BME280 VCC, BNO085 VIN |
| Header pin 3 (GPIO2, SDA1) | BME280 SDA, BNO085 SDA |
| Header pin 5 (GPIO3, SCL1) | BME280 SCL, BNO085 SCL |
| Header pin 6 (GND) | BME280 GND, BNO085 GND |
| Power | 5 V from the D24V50F5 buck (see 6.1) |

I2C addresses on the Pi bus: BME280 **0x76**, BNO085 **0x4A**. If a breakout comes strapped to 0x77 or 0x4B, either move the solder jumper or tell me.

### 5.3 SEN0604 soil sensor wiring

| Wire | To |
|---|---|
| Brown (power) | VBAT through fuse F4 (0.5 A); sensor accepts 5–30 V |
| Black | GND |
| Yellow | RS485 adapter **A** |
| Blue | RS485 adapter **B** |

Modbus RTU, address 1, 9600 baud, 8N1. Registers the software reads: 0x0000 moisture ×10, 0x0001 temperature ×10 (signed), 0x0002 EC µS/cm, 0x0003 pH ×10. **CHECK** on the first bench read that moisture rises when the probe goes from air into wet soil.

## 6. Power and safety circuit

Principle: **the Pi, Pico and sensors are always powered; tracks, actuator and pump sit behind one relay.** The relay only closes when the E-stop is pulled out, the operator presses ARM, *and* the Pico grants permission on GP7. Releasing the E-stop never re-arms by itself.

### 6.1 Power tree

```
P1 3S Li-ion (12.6 V full) ── XT60 ── F0 20 A ── DC isolator ──► VBAT bus
                                                                  │
   always on ─────────────────────────────────────────────────────┤
     ├─ F1 5 A ──► D24V50F5 buck 5 V ──► Pi 5 (5 V) ──USB──► Pico, RTK, RS485, 4G
     ├─ F4 0.5 A ──► SEN0604 brown wire
     ├─ 33k/10k divider ──► Pico GP26 (battery voltage)
     └─ FCTL 0.5 A ──► relay control chain (6.2)
                                                                  │
   switched (relay main pole) ── VBAT ── main contact ──► ACT+ bus
     ├─ F5 15 A ──► MDD10A power ──► left + right track motors
     ├─ F7 5 A ──► INA219 VIN+ → VIN− ──► MD10C power ──► actuator
     ├─ F8 1.5 A ──► pump (+) ; pump (−) ──► MOSFET module (GP6) ──► GND
     └─ 33k/10k divider ──► Pico GP22 (relay closed sense)
```

**Pi 5 supply note:** feeding 5 V into the 40-pin header (pins 2/4 = 5 V, 6 = GND) works but skips the USB-C power negotiation, so the Pi limits its USB ports to 600 mA total. With RTK, 4G and RS485 on USB, add `usb_max_current_enable=1` to `/boot/firmware/config.txt`, or feed the buck into the Pi's USB-C port through a USB-C pigtail instead. Use short 18 AWG leads either way; the Pi 5 browns out easily.

### 6.2 Relay latch (E-stop / ARM / Pico permit)

```
VBAT ─ FCTL 0.5 A ─ E-stop (NC, latching) ─┬─ ARM button (NO) ─────┬─► relay coil (+)
                                           └─ relay pole 2 (NO) ──┘    (hold-in)
relay coil (−) ─► MOSFET module drain ; module source ─► GND ; module IN ◄─ Pico GP7
SS34 flyback diode across the coil (cathode to coil +)
```

- Press ARM: the coil energises (only if GP7 is HIGH), pole 2 closes and holds the coil on after ARM is released, and pole 1 (main) connects ACT+.
- Any one of these drops the relay: the E-stop is pressed, the Pico drops GP7 (no heartbeat for 300 ms, a fault, low battery), or the isolator is opened. After that the operator must press ARM again.
- The Pico can **never** close the relay by itself; it can only allow it.

### 6.3 Fuses

Starting values. Confirm F5 against the motor stall current printed on the chassis listing.

| Fuse | Circuit | Value |
|---|---|---|
| F0 | Battery main | 20 A |
| F1 | 5 V buck input | 5 A |
| F4 | Soil sensor | 0.5 A |
| F5 | Track driver (MDD10A) | 15 A |
| F7 | Actuator (via INA219 → MD10C) | 5 A |
| F8 | Pump | 1.5 A |
| FCTL | Relay coil chain | 0.5 A |

(F2, F3, F6 are not used in Rev F; the numbering is kept from earlier revisions.)

### 6.4 Wire, diodes, grounding

| Circuit | Gauge |
|---|---|
| Battery, isolator, VBAT bus, ACT+ bus | 14 AWG |
| Track motors | 16 AWG |
| Actuator, pump, buck output to Pi | 18 AWG |
| Signals, I2C, encoders, switches, buttons | 22–24 AWG |

- SS34 flyback diode across the **pump** and across the **relay coil**. The motor drivers have their own protection.
- One star ground point near the battery negative. Run the heavy motor return separately from the logic ground and join them only at the star point.
- Twist each motor pair and each I2C/encoder bundle; keep signal wires away from the motor and battery cables.
- Ferrules on every screw terminal, heatshrink on every joint, strain relief where harnesses leave the cover.

## 7. Connector list (suggested)

| Harness | Connector | Pins |
|---|---|---|
| Battery | XT60 (keyed) | 2 |
| Left / right motor power | XT30 or 2-pin locking | 2 each |
| Left / right encoder | JST-XH 4-pin (VCC, GND, A, B) | 4 each |
| Actuator power | 2-pin locking | 2 |
| Limit switches | JST-XH 2-pin each | 2 each |
| Pump | 2-pin locking | 2 |
| Panel (E-stop, ARM, START) | JST-XH or screw terminals | as needed |
| Sonar | JST-XH 4-pin (VCC, TRIG, ECHO, GND) | 4 |
| SEN0604 | 4-pin locking (VBAT, GND, A, B) | 4 |
| Pi I2C sensors | JST-XH 4-pin, daisy-chained | 4 |

## 8. Numbers the software needs from the hardware

Measure these on the built rover and they go into `config.json` (or tell me and I'll set them):

| Setting | What to measure | Current placeholder |
|---|---|---|
| `track_width_m` | Distance between track centrelines | 0.36 m |
| `enc_counts_per_m` | Drive a taped 5 m line, read the encoder counts, divide by 5 | 1000 |
| `compass_offset_deg` | Point the rover north outdoors, read the heading | 0 |
| Pump flow (ml/s) | Run the pump 30 s through the lance into a measuring jug | — |
| `STALL_A` (firmware) and idle amps | Actuator current free-running and when pushing into hard soil | 2.5 A |
| `VBAT_CAL` (firmware) | Multimeter vs. reported battery voltage | 1.000 |
| pH calibration | Probe in 4.01 and 6.86 buffers | — |
| Antenna → probe offset | Forward and sideways distance, if the mast isn't above the probe | assumed 0 |

## 9. Open items before drawing the final version

- Pick the exact chassis listing: motor voltage, stall current, payload, encoder voltage and counts per revolution, mounting holes.
- Pick the actuator: check its closed length fits under/through the deck with 100 mm stroke and the probe length.
- Get the SEN0604 drawing (prong length, body diameter, cable exit) for the carriage design.
- Confirm whether a bought chassis is allowed by the competition rules.
- Indoors or outdoors, and is there mobile internet at the venue (decides whether the RTK mast and 4G dongle matter for the demo).
- Measure the physical connector positions on interface PCB B1 (J21–J28, J31–J33, J40) for the cover and harness layout.
