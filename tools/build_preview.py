import re, sys
d = sys.argv[1]
h = open(f"{d}/index.html").read()
css = open(f"{d}/style.css").read(); js = "\n".join(open(f"{d}/{n}").read() for n in ("planner.js", "mock.js", "app.js"))
h = re.sub(r"<!--LEAFLET-->.*?<!--/LEAFLET-->",
  lambda m: "<style>" + open(f"{d}/vendor/leaflet.css").read() + "</style><script>" + open(f"{d}/vendor/leaflet.js").read() + "</script>", h, flags=re.S)
h = re.sub(r"<!--STYLE-->.*?<!--/STYLE-->", lambda m: "<style>" + css + "</style>", h, flags=re.S)
h = re.sub(r"<!--SCRIPTS-->.*?<!--/SCRIPTS-->", lambda m: "<script>" + js + "</script>", h, flags=re.S)
h = h.replace("<title>TerraNode Mission Control</title>", "<title>TerraNode Mission Control (preview)</title>")
open(sys.argv[2], "w").write(h)
