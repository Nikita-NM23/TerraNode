# TerraNode project summary (as of 13 Dec 2026)

> **Update, 14 Dec 2026:** the bought metal tank chassis has been replaced by the fully 3D-printed body and tracks in [`cad/`](../cad). The drivetrain decision and the chassis questions below are out of date. The parts to buy for the printed body are in [`print-plates/buy_list.csv`](../print-plates/buy_list.csv).

Competition prototype: an autonomous tracked rover that drives a route line drawn for each farm, stops at sample points, pushes a soil probe in, measures moisture, temperature, EC and pH, calculates the water deficit, injects the dose at root depth, re-measures, and logs everything with position.

## Decisions (Rev F baseline)
- Controller: Raspberry Pi 5 (app, navigation, logging) + Raspberry Pi Pico H (all motors and safety). No ESP32.
- Interface PCB B1 reused unchanged; J33 is now the START button. Extras on a small perfboard: INA219 (GP16/17), front HC-SR04P sonar (GP18/19), relay sense (GP22), battery divider (GP26), wheel encoders (GP8–GP11).
- Soil sensor: DFRobot SEN0604 4-in-1 (moisture, temp, EC, pH) over RS485 Modbus via USB adapter. No NPK sensor, so the app never shows NPK.
- Load cell removed; actuator current (INA219) gives stall stop and an insertion index.
- Drivetrain: bought metal tank chassis with encoder motors, about 10 kg payload. Custom CAD tracks and cosmetic panels dropped.
- Position: RTK GPS, ArduSimple simpleRTK2B Budget (u-blox ZED-F9P) + multiband antenna. Corrections from Albania's ALBCORS network (ASIG) over NTRIP, via a 4G dongle or phone hotspot. Fallback: own base station.
- Heading: BNO085 IMU. Weather: BME280.
- Safety: hardwired E-stop + ARM relay; Pico drops everything after 0.3 s without heartbeat, obstacle stop at 0.30 m, battery cut-off; Pi pauses on lost phone link (5 s), lost RTK fix (2 s), low battery; aborts when leaving the field outline.
- Budget: about USD 1,065 before shipping (over the original USD 1,000, accepted for RTK).

## Software (TerraNode_RevF_Software.zip)
- pico/main.py: MicroPython firmware.
- pi/: Flask server, navigation (pose estimate + route following), drivers incl. NTRIP client, agronomy calculations, web app.
- Farms: outline, no-go zones, route line (drawn, imported GeoJSON/KML, or zig-zag rows), stops along the line. Outdoor (RTK) and indoor (encoders + compass on a metre grid) modes.
- Tested in simulation only: indoor route followed within 0.14 m; watchdog, geofence and NTRIP client tested.

## Interface direction
- Chosen: round 2 concept on the canvas "TerraNode app concepts". White app window on a soft green background, left icon rail, bento cards, one green Soil health card (moisture, pH, EC, soil temp), large aerial map with frosted labels on the field, mission cards with real rover photos. Phone: full-screen map with frosted panels and a floating bottom bar; stop-detail screen with before/after dosing chart.
- Rules: STOP always red; labels at least 11 px and readable in sunlight; one green highlight card per screen; real data only.
- Next step: rebuild the real app in this style, keeping all current features.

## Still open
- Is the competition indoors or outdoors, and is there mobile internet there?
- ALBCORS account and price (register with ASIG).
- Is a bought chassis allowed by the competition rules?
- Exact chassis listing with encoder motors; actuator choice.
- Calibration on the real rover: encoder counts per metre, compass offset, pump flow, stall current, pH buffers.
