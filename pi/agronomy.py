"""TerraNode Rev F - field calculations shown on the dashboard.

Every number here is computed from a real sensor reading plus a stated
assumption (crop profile, root depth, wetted area). The assumptions are shown
in the dashboard so judges can see exactly how each result is produced.
"""
import math

# Crop profiles: target volumetric moisture band (%), pH band, EC ceiling (uS/cm),
# effective root depth (mm). Values are typical published ranges for loam soils;
# adjust for your soil in config.json.
CROPS = {
    "tomato":  {"name": "Tomato",  "moist": (25, 35), "ph": (6.0, 6.8), "ec_max": 2500, "root_mm": 300},
    "lettuce": {"name": "Lettuce", "moist": (28, 38), "ph": (6.0, 7.0), "ec_max": 1300, "root_mm": 200},
    "pepper":  {"name": "Pepper",  "moist": (25, 35), "ph": (6.0, 6.8), "ec_max": 1700, "root_mm": 300},
    "olive":   {"name": "Olive",   "moist": (15, 25), "ph": (6.5, 8.0), "ec_max": 4000, "root_mm": 600},
    "grape":   {"name": "Grape",   "moist": (18, 28), "ph": (5.5, 7.0), "ec_max": 2500, "root_mm": 500},
    "wheat":   {"name": "Wheat",   "moist": (20, 30), "ph": (6.0, 7.5), "ec_max": 6000, "root_mm": 400},
}


def svp_kpa(t_c):
    """Saturation vapour pressure (Tetens / FAO-56 eq. 11)."""
    return 0.6108 * math.exp(17.27 * t_c / (t_c + 237.3))


def vpd_kpa(t_c, rh):
    """Vapour pressure deficit of the air."""
    if t_c is None or rh is None:
        return None
    return round(svp_kpa(t_c) * (1 - rh / 100.0), 2)


def dew_point_c(t_c, rh):
    """Magnus formula dew point."""
    if t_c is None or rh is None or rh <= 0:
        return None
    a, b = 17.62, 243.12
    g = math.log(rh / 100.0) + a * t_c / (b + t_c)
    return round(b * g / (a - g), 1)


def ec_class(ec):
    """FAO salinity classes, converting the probe's bulk EC (uS/cm) approximately."""
    if ec is None:
        return None
    ds = ec / 1000.0
    if ds < 2:
        return "Non-saline"
    if ds < 4:
        return "Slightly saline"
    if ds < 8:
        return "Moderately saline"
    return "Strongly saline"


def ph_class(ph):
    if ph is None:
        return None
    if ph < 5.5:
        return "Strongly acidic"
    if ph < 6.5:
        return "Slightly acidic"
    if ph <= 7.5:
        return "Neutral"
    if ph <= 8.5:
        return "Alkaline"
    return "Strongly alkaline"


def water_plan(moisture, crop, wetted_area_m2, max_dose_ml):
    """Water deficit to bring the root zone back to the middle of the target band.

    deficit_mm = (target% - measured%) / 100 * root depth (mm)
    1 mm of water over 1 m^2 = 1 litre, so dose_ml = deficit_mm * area_m2 * 1000.
    """
    c = CROPS[crop]
    lo, hi = c["moist"]
    target = (lo + hi) / 2.0
    if moisture is None:
        return None
    deficit_mm = max(0.0, (target - moisture) / 100.0 * c["root_mm"])
    dose_ml = deficit_mm * wetted_area_m2 * 1000.0
    capped = min(dose_ml, max_dose_ml)
    return {
        "target_pct": round(target, 1),
        "deficit_mm": round(deficit_mm, 1),
        "dose_ml": round(dose_ml, 1),
        "dose_ml_applied": round(capped, 1),
        "capped": dose_ml > max_dose_ml,
        "needs_water": moisture < lo,
    }


def soil_index(s, crop):
    """TerraNode Soil Index 0-100: equal-weight score of moisture, pH, EC and
    soil temperature against the crop profile. 100 = all inside target bands.
    Each factor loses score linearly outside its band."""
    c = CROPS[crop]
    parts = {}

    def band(v, lo, hi, width):
        if v is None:
            return None
        if lo <= v <= hi:
            return 100.0
        d = (lo - v) if v < lo else (v - hi)
        return max(0.0, 100.0 - d / width * 100.0)

    parts["moisture"] = band(s.get("moisture"), *c["moist"], width=15)
    parts["ph"] = band(s.get("ph"), *c["ph"], width=1.5)
    ec = s.get("ec")
    parts["ec"] = None if ec is None else (100.0 if ec <= c["ec_max"] else max(0.0, 100 - (ec - c["ec_max"]) / c["ec_max"] * 100))
    parts["temp"] = band(s.get("soil_temp"), 12, 28, 12)
    vals = [v for v in parts.values() if v is not None]
    if not vals:
        return None, parts
    return round(sum(vals) / len(vals)), {k: (None if v is None else round(v)) for k, v in parts.items()}


def ph_corrected(raw, cal):
    """Two-point pH calibration from buffer readings stored in config.json."""
    if raw is None:
        return None
    r1, t1, r2, t2 = cal.get("raw1"), cal.get("true1"), cal.get("raw2"), cal.get("true2")
    if None in (r1, t1, r2, t2) or r1 == r2:
        return raw
    slope = (t2 - t1) / (r2 - r1)
    return round(t1 + (raw - r1) * slope, 2)


def insertion_index(peak_amps, idle_amps):
    """Probe insertion resistance: actuator current above free-running current.
    Relative index only (not a calibrated penetrometer)."""
    if peak_amps is None:
        return None
    return round(max(0.0, peak_amps - (idle_amps or 0.0)), 2)
