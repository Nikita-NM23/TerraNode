# TerraNode Rev F

Software, CAD, print files and hardware notes for the TerraNode soil-care rover.

## Live preview (no rover needed)

**Open: https://nikita-nm23.github.io/TerraNode/** on a computer or a phone. It is the real dashboard running on simulated data, so you can start a mission, draw a farm, switch farms and look at the soil readings. Nothing is saved between visits.

| Desktop | Phone |
|---|---|
| <img src="docs/screenshots/desktop-mission.png" width="520"> | <img src="docs/screenshots/phone-mission.png" width="200"> <img src="docs/screenshots/phone-soil.png" width="200"> |

To refresh the preview after changing the app: `python3 tools/build_preview.py pi/static docs/index.html`, then commit `docs/index.html`.

## The rover

<img src="cad/renders/iso.png" width="520" alt="TerraNode v3 CAD model">

## What is in this repo

| Folder | Runs on | What it does |
|---|---|---|
| `pico/main.py` | Raspberry Pi Pico H (MicroPython) | Drives tracks, probe and pump; counts wheel encoders; enforces every safety rule itself (300 ms heartbeat, limit switches, stall stop, obstacle stop, timeouts, low battery). |
| `pi/` | Raspberry Pi 5 | Web app, autonomous route following, sampling cycle, RTK GPS + NTRIP corrections, compass, soil probe, weather, data log. |
| `cad/` | — | The v3 CAD model (STEP), its change notes and renders. See [`cad/README.md`](cad/README.md). |
| `print-plates/` | Bambu Lab P1S / P2S | 30 print plates, single-part STLs, the parts list and the list of parts to buy. See [`print-plates/README.md`](print-plates/README.md). |
| `docs/` | — | [Hardware handoff](docs/HARDWARE.md) (wiring, pins, fuses, BOM), [project summary](docs/PROJECT_SUMMARY.md) and the live preview. |
| `examples/` | — | Example farm files to try the Import button (GeoJSON and KML). |

## Try it without hardware

```
cd pi
pip install flask pyserial smbus2
python3 server.py --sim
```
Open http://localhost:8080. The yellow SIMULATION banner shows that the rover and sensors are simulated.

## How a farm works

1. **Farm tab → site type**: *Outdoor (GPS)* uses the RTK receiver; *Indoor (no GPS)* uses wheel encoders + compass on a metre grid (for halls).
2. **Field outline**: draw it with *Field boundary*, or import a file. It is the rover's fence: if the rover leaves it, the mission stops.
3. **No-go zones**: trees, ditches, buildings. Tap inside one with the tool to delete it.
4. **Route line**: the rover follows this line. Draw it with *Draw route* (tap points in order, then Finish), import it, or press *Fill field with zig-zag rows*.
5. **Stops**: *Place stops* every N metres, or tap the line with *Add / remove stop*. The rover samples at each stop.
6. **Save & use this farm**, then **Mission → Start mission**.

Import formats: **GeoJSON** (`.geojson`/`.json`) and **KML** (`.kml`, from Google Earth or Google My Maps). The largest polygon becomes the field outline, other polygons become no-go zones, the longest line becomes the route, and points become stops. *Export GeoJSON* saves the farm back to a file.

## Install on the rover

### Pico
Flash MicroPython (RP2040), copy `pico/main.py` to the Pico as `main.py`.

### Raspberry Pi 5 (Raspberry Pi OS Bookworm)
```
sudo raspi-config nonint do_i2c 0
sudo apt install -y python3-flask python3-serial python3-smbus2 python3-pip
pip install --break-system-packages adafruit-blinka adafruit-circuitpython-bno08x
sudo usermod -aG dialout $USER            # then log out and back in
```
Copy `pi/` to `/home/pi/terranode`, test with `python3 server.py`, then start at boot:
```
sudo cp terranode.service /etc/systemd/system/ && sudo systemctl enable --now terranode
```

### Wi-Fi hotspot
```
sudo nmcli dev wifi hotspot ifname wlan0 ssid TerraNode password terranode2026
sudo nmcli connection modify Hotspot connection.autoconnect yes
```
Phone: join **TerraNode**, open **http://10.42.0.1:8080**. For RTK over the internet the Pi also needs internet: plug in a USB 4G dongle or join a phone hotspot with a second Wi-Fi adapter.

## Install on a phone

Open the app on the phone (join the **TerraNode** Wi-Fi, go to http://10.42.0.1:8080), then:

- **iPhone (Safari):** Share → *Add to Home Screen*. It opens full-screen like a normal app.
- **Android (Chrome):** menu → *Add to Home screen*. Over plain `http://` Android adds a shortcut that opens in Chrome; full app mode needs HTTPS, which can be added later.

Real photos of your rover on the Mission view: put `dosing.jpg`, `sampling.jpg` and `route.jpg` in `pi/static/photos/`.

## RTK GPS

The RTK board (ArduSimple simpleRTK2B Budget, u-blox ZED-F9P) plugs into the Pi by USB and is found automatically. It needs correction data, from one of two sources:

**A. ALBCORS network (internet).** Register with ASIG (the State Authority for Geospatial Information) for an RTK account. In the app go to **System → RTK corrections**, enter the server, port, mount point, user and password, and press *Save and connect*. The status should change to *connected* and the header chip to **RTK fixed** within about a minute outdoors.

**B. Own base station (no internet).** A second ZED-F9P board on a tripod plus a radio pair (e.g. ArduSimple XBee-style radios on both boards' UART2). Configure the base with u-center ("survey-in", RTCM output on UART2). Leave the NTRIP server empty in the app.

Outdoor missions only drive with **RTK fixed** (`require_rtk` in `config.json`). If the fix drops for more than 2 s the mission pauses and resumes when you press Resume.

## Calibrate before the competition

Settings live in `pi/config.json` (created on first save; template: `config.example.json`).

| Setting | How |
|---|---|
| `enc_counts_per_m` | Drive a taped 5 m line; encoder counts (System tab) ÷ 5. |
| `track_width_m` | Centre-to-centre distance of the tracks. |
| `compass_offset_deg` | Outdoors, point the rover north; set so Heading reads 0°. |
| `pump_ml_per_s` | Dose 10 ml into a measuring cylinder; real ml ÷ seconds. |
| `idle_amps`, `STALL_A` (pico) | Actuator current running in air, and a little above a normal insertion. |
| `ph_cal` | Probe in pH 4.01 and 6.86 buffers; enter the raw readings. |
| `cruise_pct`, `steer_gain` | Start at 40 / 0.9; lower the gain if the rover wobbles on straight lines. |

## Safety layers

1. Red E-stop cuts motor power in hardware; releasing it does not restart anything.
2. Pico stops all motors if the Pi goes silent for 0.3 s, blocks forward drive at an obstacle under 0.30 m, and cuts out at low battery.
3. Pi pauses a mission if the phone dashboard is closed for 5 s, RTK fix is lost, the relay drops, or the battery is low; it aborts if the rover leaves the field outline.
4. Any joystick input pauses the mission (manual takes over).

## Commissioning order

1. Pico on USB only: dashboard shows Link OK; limit switches and START react; encoder counts change when tracks are turned by hand.
2. Pull the USB cable: permit drops within 0.3 s.
3. E-stop / ARM relay test.
4. Tracks lifted: low-speed drive each way.
5. Probe in air; pump into a cylinder; full sampling cycle in a soil tray.
6. Indoor: 2 m straight route on a taped line, then a square. Tune `enc_counts_per_m` and `steer_gain`.
7. Outdoor: confirm RTK fixed, then a 10 m straight route at walking pace with someone at the E-stop.
