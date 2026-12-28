# TerraNode CAD v2 -> v3 (mandatory changes only)

Source: TerraNode_Master_v2.step. Output: TerraNode_Master_v3.step (same coordinates, mm).
Everything not listed below is untouched. Interference check run with the probe at 0, 50 and 100 mm travel: no new collisions.

## Printed parts to reprint (or modify if already printed)
| Part | Change | If already printed |
|---|---|---|
| Sensor_fork_clamp -> **SEN0604_sleeve_clamp** | New part: sleeve around the real sensor body, 2 rod bosses, lance ear, 2 x M3 pinch holes | Reprint (new part) |
| Lower_guide_and_wiper_holder -> **Lower_rod_guide** | New plate: holes for 2 x 8x12 bushings, guide rods, lance, sensor cable; same M4 screw positions | Reprint (new part) |
| Guided_carriage | 2 x D8 blind holes, 17 mm deep, from the bottom at (48,-16) and (72,16) | Drill 8 mm holes |
| Roof_2_L | 16.2 mm hole for START button at (16, 90) | Drill 16 mm hole |
| Shell_1_L, Shell_1_R | 11 vent slots 4 x 34 mm each, beside motor drivers | Reprint, or cut slots |
| Shell_3_L, Shell_3_R | 7 vent slots 4 x 28 mm each, beside the Pi 5 | Reprint, or cut slots |

## Removed
Moisture_electrode_fork, Probe_carrier_rod (6 mm), Stainless_water_lance (4 mm), M3x3_carrier_set, M3x16_lance_set, Replaceable_wiper (printed, no longer needed) + its 2 x M2x8 screws, both GNSS_antenna_domes, Probe_feed_service_loop and Probe_sensor_lead (cosmetic cable/tube, routing changed; not redrawn).

## Added (bought)
- SEN0604 soil sensor: 127 x 45 x 15 mm overall. ASSUMED 70 mm prongs (3 in a row) and 57 mm body: CHECK on the DFRobot drawing.
- 2 x D8 x 153 mm steel carrier rods; 2 x 8x12 x 8 mm bushings in the lower guide
- Stainless lance D6 x 170 mm, 20-25 mm from the prongs, tip level with the prong tips
- Aluminium ground plate D150 x 2 mm + u-blox ANN-MB antenna (60 x 82 mm), centred over the probe. The 2 bridge screws now clamp the plate: use M3x14 instead of M3x12.
- BNO085 (front deck, X arrow forward), relay-coil MOSFET module and USB-RS485 adapter (front deck), INA219 (power deck), each on M2.5 x 6 standoffs (drill deck holes)
- START button 16 mm NO on the roof, next to E-stop and ARM

## Probe geometry
Retracted: prong tips 30 mm above ground. Extended (100 mm stroke): 70 mm prongs fully in the soil, sensor body touching the surface.
If the real prongs are longer than 70 mm, lower the sensor in the clamp or use a longer stroke.

## Moved (bought placeholders that sat on screws)
- GNSS_mount_pad + GNSS_receiver: 9 mm toward the rear (was sitting on a deck standoff screw head)
- Comparator_mount_pad + Digital_soil_comparator: 6 mm toward the right side (same reason)
- Pico_H + its 2 headers: 7 mm toward the left (a pin header sat on a carrier screw)
- BNO085 moved to the front-right corner of the front deck (to free space for the GNSS pad)

## Geometry check (whole v3 model)
All 1318 solids are valid (OpenCascade BRepCheck). All touching pairs (2607) were intersected; 123 overlaps > 2 mm3 remain, all from v2:
1. Screws going into solid plastic with no hole (96 spots in 23 printed parts): Side_pod (16), Track_hanger (12 nuts, no nut pocket), Power_deck_pillar (8), Tower_lower_post (6), Tower_upper_shell (6), Battery_bay_tray (4), Wet_bay_tray (4), Tower_crossmember_107 (4), Idler_bearing_slider (4), Idler_adjuster_stop (4), Tower_switch_post (4), Tower_upper_flange (4), Nose_sensor_shelf (4), Frame_2 in/out L/R (2 each), Probe_collar (2), Weather_bracket (2), Shell_1/3 L/R (1 nut each at the roof corners). Fix when assembling: drill pilot holes or use M3/M4 heat-set inserts.
2. Screws that reach into bought parts: M4x14 tips touch the battery pack (2) and peristaltic pump (2); M4x12/M4x14 reach the 1 L reservoir (3) and tank strap (1). Use shorter screws (M4x10) there. The battery one matters most.
3. Cosmetic cables/tubes drawn through solids: Motor_harness_L (through a gearmotor, the floor and the power deck), Control_USB (through the Pi USB stack), Pickup_tube (through the pump). Not printed parts, but the floor and power deck have no cable pass-throughs: plan grommet holes.
4. Roller_axle_M8 and Roller_axle_head overlap (x10): one bolt drawn as two pieces; not a real problem.
