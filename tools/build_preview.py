"""Build a single-file, self-contained preview of the web app (simulated data).

    python3 tools/build_preview.py pi/static out/TerraNode_Preview.html

Fonts, Leaflet, styles and scripts are inlined; the PWA links are dropped
because a single file cannot carry them.
"""
import base64
import re
import sys

d, out = sys.argv[1], sys.argv[2]
h = open(f"{d}/index.html").read()
css = open(f"{d}/style.css").read()


def font(m):
    data = base64.b64encode(open(f"{d}/{m.group(1)}", "rb").read()).decode()
    return f"url(data:font/woff2;base64,{data})"


css = re.sub(r"url\((vendor/fonts/[^)]+\.woff2)\)", font, css)
js = "\n".join(open(f"{d}/{n}").read() for n in ("planner.js", "mock.js", "app.js"))
h = re.sub(r"<!--PWA-->.*?<!--/PWA-->", "", h, flags=re.S)
h = re.sub(r"<!--LEAFLET-->.*?<!--/LEAFLET-->",
           lambda m: "<style>" + open(f"{d}/vendor/leaflet.css").read() + "</style><script>" + open(f"{d}/vendor/leaflet.js").read() + "</script>", h, flags=re.S)
h = re.sub(r"<!--STYLE-->.*?<!--/STYLE-->", lambda m: "<style>" + css + "</style>", h, flags=re.S)
h = re.sub(r"<!--SCRIPTS-->.*?<!--/SCRIPTS-->", lambda m: "<script>" + js + "</script>", h, flags=re.S)
h = h.replace("<title>TerraNode</title>", "<title>TerraNode Mission Control (preview)</title>\n"
              '<meta name="claude:search" content="A mission control web app for an autonomous soil-sampling rover, running on simulated data. '
              'A white app window on a green background with an icon rail, soil health cards and a large field map with frosted labels on the stops. '
              'Draw a field, a route line and sampling stops, start a mission and watch the rover sample the soil.">', 1)
open(out, "w").write(h)
print("wrote", out, len(h) // 1024, "KB")
