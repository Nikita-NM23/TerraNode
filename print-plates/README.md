# TerraNode v3: print plates for Bambu Lab P1S / P2S

Made from `cad/TerraNode_Master_v3.step` on 16 Dec 2026. Plate size 256 x 256 mm, 3 mm edge margin, 3 mm gap between parts.

**30 plates, 336 printed pieces (86 different parts).** Approximate filament (solid volume x 0.85): PETG ~6.6 kg, ASA ~1.8 kg, TPU ~30 g. Real numbers come from Bambu Studio after slicing, and will be lower with normal infill.

## What's in this folder
- `plates/Pxx_*.3mf`: one file per plate, every part already oriented and placed. Open in Bambu Studio (File > Open or drag in). If Studio asks, answer **No** to "load as a single object with multiple parts". If parts land off the plate, press **A** (Arrange).
- `plates/Pxx_*.stl`: the same plate as one merged STL (for other slicers).
- `stl/<material>/<Part>_x<qty>.stl`: every part alone, in print orientation, with the quantity you need in the name. Use these to reprint a single broken part.
- `previews/` and `ALL_PLATES_overview.png`: pictures of each plate.
- `parts_list.csv`: every printed part, quantity, material, size, weight and which plate it is on.
- `buy_list.csv`: everything you can't print.

## Changes made to the model while preparing the plates
- **96 missing screw holes and nut pockets were cut in** (the v3 check found screws going into solid plastic in 23 parts). Each was cut using the screw or nut from the model, so holes are exactly nominal: M4 holes are 4.0 mm (the screw self-taps into PETG, or drill 4.3 mm for clearance), nut pockets are exactly 7.0 mm across flats (press the nut in with a hot soldering iron, or file lightly). Affected parts are marked `yes` in `parts_list.csv`.
- `Sensor_fork_clamp` is exported as **SEN0604_sleeve_clamp** and `Lower_guide_and_wiper_holder` as **Lower_rod_guide** (the v3 geometry, only the names in the STEP were old).
- No part needed splitting: every printed part in v3 already fits 256 mm (largest is Tower_crossmember 240 mm).

## Materials (why)
| Material | Used for | Why |
|---|---|---|
| **PETG** (Bambu PETG HF or Basic) | Hull, floor, frames, track links, sprockets, rollers, decks, trays, probe tower parts | Tough, a little flexible, fine outdoors under the shell. Prints easily on P1S/P2S. |
| **ASA** | Shells, roofs, side pods, tower shell and cap, nose skids, grips, small outside brackets | Parts in the sun: ASA keeps its shape and colour under UV and heat, PETG yellows and softens. Both printers are enclosed, so ASA works. |
| **TPU 95A** | Battery and tank straps, motor liners | Must flex and grip. |

If you want fewer materials, everything ASA can be printed in PETG (it will just age faster in the sun).

## Slicer settings (0.4 mm nozzle)
| | PETG | ASA | TPU 95A |
|---|---|---|---|
| Plate | Textured PEI (no glue). Smooth PEI: use glue stick as a release layer | Textured PEI, glue stick optional | Textured PEI |
| Profile | 0.20 mm Standard | 0.20 mm Standard | 0.20 mm Standard |
| Walls / top / bottom | 4 / 5 / 4 | 4 / 5 / 4 | 3 / 4 / 3 |
| Infill | 25% gyroid; **50% for track links, sprockets, rollers, track hangers, motor brackets, idler sliders** (use Bambu's per-object settings) | 20% gyroid | 20% gyroid |
| Supports | Tree (auto), threshold 30°, **on for P05, P06, P09, P10, P15** (hull pieces and roller hubs); off for flat plates | Tree (auto) for P22 to P28 (shell corner bosses, tower shell) | Off |
| Other | Brim on P07 to P09 (tall thin pillars and spacers) | Keep the door and lid closed, aux fan off, let the bed heat 10 min first | Feed from the external spool holder, not the AMS |

Track links (P01 to P04): print flat as placed (hinge holes horizontal). That orientation is the strong one. Check one link on the pin before printing all four plates.

## Plates
| Plate | File | Material | Pieces | Contents | Tallest (mm) | ~g |
|---|---|---|---|---|---|---|
| P01 | `P01_PETG_Track_links.3mf` | PETG | 36 | Tread_link x36 | 10 | 156 |
| P02 | `P02_PETG_Track_links.3mf` | PETG | 36 | Tread_link x36 | 10 | 156 |
| P03 | `P03_PETG_Track_links.3mf` | PETG | 36 | Tread_link x36 | 10 | 156 |
| P04 | `P04_PETG_Track_links.3mf` | PETG | 36 | Tread_link x36 | 10 | 156 |
| P05 | `P05_PETG_Lower_hull_Mid_L_Wet_bay_tray_4_small_parts.3mf` | PETG | 6 | Lower_hull_Mid_L, Wet_bay_tray, Tower_crossmember_13, Belly_splice x2, Roller_spacer | 120 | 450 |
| P06 | `P06_PETG_Lower_hull_Mid_R_Battery_bay_tray_4_small_parts.3mf` | PETG | 6 | Lower_hull_Mid_R, Battery_bay_tray, Tower_crossmember_107, Belly_splice x2, Roller_spacer | 120 | 449 |
| P07 | `P07_PETG_Floor_2_R_Dry_service_deck_8_small_parts.3mf` | PETG | 10 | Floor_2_R, Dry_service_deck, Lower_rod_guide, Motor_face_bracket, Idler_bearing_slider, Idler_adjuster_stop x4, Power_deck_pillar | 79 | 291 |
| P08 | `P08_PETG_Floor_2_L_Power_distribution_deck_11_small_parts.3mf` | PETG | 13 | Floor_2_L, Power_distribution_deck, Side_rail_2, Tower_lower_post x2, Track_hanger, Floor_splice, Roller_spacer x2, Power_deck_pillar x3, Upper_track_spacer | 79 | 401 |
| P09 | `P09_PETG_Lower_hull_Rear_L_Side_rail_2_22_small_parts.3mf` | PETG | 24 | Lower_hull_Rear_L, Side_rail_2, Side_rail_3 x2, Motor_face_bracket, Side_rail_1 x2, Guided_carriage, SEN0604_sleeve_clamp, Road_roller x2, Idler_bearing_slider, Belly_splice, Upper_track_spacer x7, Deck_standoff_16 x4 | 120 | 886 |
| P10 | `P10_PETG_Lower_hull_Rear_R_Road_roller_7_small_parts.3mf` | PETG | 16 | Lower_hull_Rear_R, Road_roller x8, Tower_lower_post, Tower_switch_post, Track_hanger x4, Floor_splice | 120 | 820 |
| P11 | `P11_PETG_Floor_1_R_Pocket_sprocket_20_8_small_parts.3mf` | PETG | 11 | Floor_1_R, Pocket_sprocket_20 x2, Track_hanger x3, Idler_bearing_slider x2, Motor_saddle_cap x2, GNSS_mount_pad | 20 | 332 |
| P12 | `P12_PETG_Floor_1_L_Pocket_sprocket_20_14_small_parts.3mf` | PETG | 17 | Floor_1_L, Pocket_sprocket_20 x2, Track_frame_splice x6, Floor_splice x2, Lower_switch_tab, Comparator_mount_pad, Roller_spacer x4 | 14 | 340 |
| P13 | `P13_PETG_Frame_1_in_R_Frame_1_out_R_24_small_parts.3mf` | PETG | 26 | Frame_1_in_R, Frame_1_out_R, Track_frame_splice x2, Floor_splice x5, Belly_splice x4, Upper_switch_tab, Roller_spacer x12 | 14 | 308 |
| P14 | `P14_PETG_Frame_1_in_L_Frame_1_out_L.3mf` | PETG | 2 | Frame_1_in_L, Frame_1_out_L | 7 | 239 |
| P15 | `P15_PETG_Lower_hull_Front_L_Lower_hull_Front_R.3mf` | PETG | 2 | Lower_hull_Front_L, Lower_hull_Front_R | 120 | 368 |
| P16 | `P16_PETG_Frame_0_in_R_Frame_0_out_R.3mf` | PETG | 2 | Frame_0_in_R, Frame_0_out_R | 7 | 202 |
| P17 | `P17_PETG_Frame_2_in_R_Frame_2_out_R.3mf` | PETG | 2 | Frame_2_in_R, Frame_2_out_R | 7 | 209 |
| P18 | `P18_PETG_Frame_0_in_L_Frame_0_out_L.3mf` | PETG | 2 | Frame_0_in_L, Frame_0_out_L | 7 | 202 |
| P19 | `P19_PETG_Frame_2_in_L_Frame_2_out_L.3mf` | PETG | 2 | Frame_2_in_L, Frame_2_out_L | 7 | 209 |
| P20 | `P20_PETG_Floor_3_R_Floor_3_L.3mf` | PETG | 2 | Floor_3_R, Floor_3_L | 5 | 167 |
| P21 | `P21_PETG_Probe_collar_Tower_upper_flange.3mf` | PETG | 2 | Probe_collar, Tower_upper_flange | 6 | 67 |
| P22 | `P22_ASA_Shell_2_R_Antenna_bridge_10_small_parts.3mf` | ASA | 12 | Shell_2_R, Antenna_bridge, Nose_skid x2, Carry_grip, Nose_sensor_shelf x2, Weather_bracket, Solar_edge_clip x4 | 28 | 229 |
| P23 | `P23_ASA_Shell_2_L_Side_pod_6_small_parts.3mf` | ASA | 10 | Shell_2_L, Side_pod x3, Carry_grip, E_stop_collar, Solar_edge_clip x4 | 28 | 234 |
| P24 | `P24_ASA_Shell_1_R_Side_pod_Side_pod_lid.3mf` | ASA | 6 | Shell_1_R, Side_pod, Side_pod_lid x4 | 140 | 225 |
| P25 | `P25_ASA_Shell_1_L.3mf` | ASA | 1 | Shell_1_L | 140 | 164 |
| P26 | `P26_ASA_Roof_2_R_Shell_3_R.3mf` | ASA | 2 | Roof_2_R, Shell_3_R | 140 | 215 |
| P27 | `P27_ASA_Roof_2_L_Shell_3_L.3mf` | ASA | 2 | Roof_2_L, Shell_3_L | 140 | 212 |
| P28 | `P28_ASA_Roof_1_R_Roof_3_R_Tower_upper_shell.3mf` | ASA | 3 | Roof_1_R, Roof_3_R, Tower_upper_shell | 136 | 339 |
| P29 | `P29_ASA_Roof_1_L_Roof_3_L_Tower_cap_and_clevis.3mf` | ASA | 3 | Roof_1_L, Roof_3_L, Tower_cap_and_clevis | 39 | 195 |
| P30 | `P30_TPU_Tank_restraint_strap_Battery_retaining_strap_4_small_parts.3mf` | TPU | 8 | Tank_restraint_strap x2, Battery_retaining_strap x2, Motor_liner_upper x2, Motor_liner_lower x2 | 18 | 27 |

Plates are grouped by material so you change filament as little as possible. P01 to P04 (tracks) and P11 to P13 (sprockets, rollers, frames) are the best place to start: they test fit, pins and bearings early.

## Things to check before printing everything
1. **SEN0604 prongs**: the clamp assumes 70 mm prongs and a 57 mm body. Check the real sensor before printing `SEN0604_sleeve_clamp` (P09).
2. **Gearmotor**: `Motor_face_bracket`, `Motor_saddle_cap` and the liners are drawn for a 37 mm gearmotor. Buy the motor first and check the screw pattern.
3. **Screw lengths** (from the v3 check): use M4x10 instead of M4x14 where screws reach the battery (2), the pump (2), the reservoir (3) and the tank strap (1); use M3x14 instead of M3x12 for the 2 antenna-bridge screws.
4. Floor and power deck have no cable pass-throughs: drill grommet holes after printing.

See `buy_list.csv` for the non-printed parts.
