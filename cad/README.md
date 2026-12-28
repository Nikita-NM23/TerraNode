# TerraNode CAD (v3)

`TerraNode_Master_v3.step` is the full rover assembly in millimetres. It opens in Fusion 360, FreeCAD, SolidWorks and Onshape. The body, hull and tracks are all 3D-printed; print-ready files are in [`../print-plates`](../print-plates).

| File | What it is |
|---|---|
| `TerraNode_Master_v3.step` | The complete model, printed and bought parts |
| `CHANGES_v2_to_v3.md` | What changed from v2, and the results of the geometry check |
| `renders/` | Views of the v3 model, including the probe up and down |
| `concept-renders/` | Rendered scenes for presentations, and the prompt for a concept video. These are not photos of a built rover. |

## Key dimensions

| | |
|---|---|
| Track centrelines | 360 mm apart (matches `track_width_m` in `pi/config.example.json`) |
| Tracks | 72 printed links per side, 16 mm pitch, 60 mm wide, 3 mm steel pins, 20-tooth sprockets |
| Ground contact | 452 mm |
| Probe | 100 mm stroke, tips 30 mm above ground when retracted, about 70 mm into the soil when extended |
| GNSS antenna | Directly above the probe, 60 mm ahead of the turning centre |

## Known differences from the print files

The print files have 96 screw holes and nut pockets that are missing from this STEP file. Print from `print-plates/`, not from parts exported out of the STEP. The STEP also still uses the old names `Sensor_fork_clamp` and `Lower_guide_and_wiper_holder` for `SEN0604_sleeve_clamp` and `Lower_rod_guide`.

## Still to check

- The SEN0604 prong length (70 mm) and body length (57 mm) are assumed. Measure the real sensor before printing its clamp.
- The antenna sits about 33 cm above the deck; `docs/HARDWARE.md` asks for at least 40 cm.
- The floor and power deck have no cable pass-throughs, so grommet holes need drilling.
