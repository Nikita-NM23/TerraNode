/* TerraNode Mission Control (Rev F).
   Talks to server.py. If no server answers (the page opened as a stand-alone
   preview) it uses MockBackend and shows the SIMULATION banner. */
(() => {
  const $ = (id) => document.getElementById(id);
  const P = window.Planner;
  let backend = null, S = null, samples = [];
  let farm = blankFarm("outdoor"), dirty = false, seenFarmRev = -1, farms = [];
  let map = null, mapMode = null, G = {}, rover = null, trail = [], follow = true;
  let tool = null, draft = [], homeA = null, layer = "moisture", lastSampleId = null, ptSig = "";

  function blankFarm(mode) {
    return { id: null, name: "", mode, origin: null, boundary: [], nogo: [], path: [], points: [], route: [], home: null,
      stopSpacing: mode === "indoor" ? 1.5 : 10, rowSpacing: mode === "indoor" ? 1 : 6, rowAngle: 0, routeLength: 0 };
  }

  // ------------------------------------------------------------ transport
  async function get(path) {
    if (backend) return backend.get(path);
    const r = await fetch(path, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }
  async function post(path, body = {}) {
    if (backend) return backend.post(path, body);
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return r.json();
  }
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 3000);
  }
  const fmt = (v, d = 1, u = "") => (v === null || v === undefined || Number.isNaN(+v)) ? "--" : (+v).toFixed(d) + u;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const indoor = () => farm.mode === "indoor";

  // ------------------------------------------------------------ coordinates
  function ll(x, y) {
    if (mapMode === "indoor") return [y, x];
    return farm.origin ? P.toLL(x, y, farm.origin) : [41.3275, 19.8187];
  }
  function xy(latlng) {
    if (mapMode === "indoor") return [+latlng.lng.toFixed(2), +latlng.lat.toFixed(2)];
    if (!farm.origin) farm.origin = [latlng.lat, latlng.lng];
    return P.toXY(latlng.lat, latlng.lng, farm.origin).map((v) => +v.toFixed(2));
  }

  // ------------------------------------------------------------ map
  function buildMap(mode) {
    if (map && mapMode === mode) return;
    if (map) { map.remove(); map = null; }
    mapMode = mode;
    if (mode === "indoor") {
      map = L.map("map", { crs: L.CRS.Simple, minZoom: -2, maxZoom: 6, zoomSnap: 0.25, attributionControl: false, zoomControl: false }).setView([3, 4], 5);
    } else {
      map = L.map("map", { maxZoom: 21, zoomControl: false }).setView([41.3275, 19.8187], 18);
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 21, maxNativeZoom: 19, attribution: "Imagery © Esri" }).addTo(map);
      L.control.scale({ imperial: false, position: "bottomright" }).addTo(map);
    }
    L.control.zoom({ position: "bottomright" }).addTo(map);
    G = {};
    ["grid", "field", "route", "trail", "points", "edit", "rover"].forEach((k) => (G[k] = L.layerGroup().addTo(map)));
    rover = L.marker([0, 0], { icon: roverIcon(), zIndexOffset: 2000, interactive: false });
    trail = [];
    map.on("click", onMapClick);
    map.on("mousemove", onMapMove);
    map.on("dragstart", () => { follow = false; });
    drawFarm(); fitFarm();
    setTimeout(() => { map.invalidateSize(); fitFarm(); }, 150);
  }
  function roverIcon() {
    return L.divIcon({ className: "rover", iconSize: [36, 36], iconAnchor: [18, 18],
      html: '<svg id="rov" viewBox="0 0 36 36" width="36" height="36"><circle cx="18" cy="18" r="16" fill="#0b62c4" stroke="#fff" stroke-width="3"/><path d="M18 7 25 26 18 22 11 26z" fill="#fff"/></svg>' });
  }
  function fitFarm() {
    if (!map) return;
    const pts = [...farm.boundary, ...farm.path];
    if (pts.length >= 2) map.fitBounds(L.latLngBounds(pts.map((q) => ll(q[0], q[1]))).pad(0.12));
    else if (mapMode === "indoor") map.setView([3, 4], 5);
  }
  function drawGrid() {
    G.grid.clearLayers();
    if (mapMode !== "indoor") return;
    const b = farm.boundary.length ? farm.boundary : [[0, 0], [8, 5]];
    const xs = b.map((q) => q[0]), ys = b.map((q) => q[1]);
    const x0 = Math.floor(Math.min(...xs)) - 3, x1 = Math.ceil(Math.max(...xs)) + 3, y0 = Math.floor(Math.min(...ys)) - 3, y1 = Math.ceil(Math.max(...ys)) + 3;
    const style = (v) => ({ color: v % 5 === 0 ? "#7a8a80" : "#b9c4bc", weight: v % 5 === 0 ? 1.4 : 0.7, interactive: false });
    for (let x = x0; x <= x1; x++) L.polyline([[y0, x], [y1, x]], style(x)).addTo(G.grid);
    for (let y = y0; y <= y1; y++) L.polyline([[y, x0], [y, x1]], style(y)).addTo(G.grid);
    L.circleMarker([0, 0], { radius: 3, color: "#0f1a12", interactive: false }).addTo(G.grid);
  }

  function colorFor(v, kind) {
    if (v === null || v === undefined) return "#8a978f";
    let t;
    if (kind === "moisture") t = (v - 10) / 35; else if (kind === "ph") t = 1 - Math.abs(v - 6.5) / 2;
    else if (kind === "ec") t = 1 - v / 3000; else t = v / 100;
    t = Math.max(0, Math.min(1, t));
    const ramp = kind === "moisture" ? [[176, 106, 46], [222, 184, 92], [32, 128, 220]] : [[198, 40, 40], [236, 160, 30], [11, 122, 62]];
    const [a, b, k] = t < 0.5 ? [ramp[0], ramp[1], t * 2] : [ramp[1], ramp[2], (t - 0.5) * 2];
    return `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * k)).join(",")})`;
  }
  function updateRamp() {
    const kind = layer, stops = [0, 0.5, 1].map((t) => {
      const v = kind === "moisture" ? 10 + t * 35 : kind === "ph" ? 4.5 + t * 2 : kind === "ec" ? 3000 * (1 - t) : t * 100;
      return colorFor(v, kind);
    });
    $("ramp").style.background = `linear-gradient(90deg,${stops.join(",")})`;
    $("ramp-lo").textContent = { moisture: "Dry", ph: "Off-range", ec: "Salty", index: "Poor" }[kind];
    $("ramp-hi").textContent = { moisture: "Wet", ph: "Ideal", ec: "Low", index: "Good" }[kind];
  }

  function latestByPoint() {
    const m = {};
    samples.forEach((s) => { if (s.farm === farm.id && s.point_id && !m[s.point_id]) m[s.point_id] = s; });
    return m;
  }

  function drawFarm() {
    if (!map) return;
    drawGrid();
    G.field.clearLayers(); G.route.clearLayers();
    if (farm.boundary.length >= 3)
      L.polygon(farm.boundary.map((q) => ll(q[0], q[1])), { color: "#0b7a3e", weight: 3, fillColor: "#3ddc84", fillOpacity: mapMode === "indoor" ? 0.08 : 0.12, interactive: false }).addTo(G.field);
    farm.nogo.forEach((z) => L.polygon(z.map((q) => ll(q[0], q[1])), { color: "#c62828", weight: 2, dashArray: "6 4", fillColor: "#c62828", fillOpacity: 0.28, interactive: false }).addTo(G.field));
    if (farm.home) {
      const [hx, hy, hh] = farm.home;
      L.marker(ll(hx, hy), { interactive: false, icon: L.divIcon({ className: "", iconSize: [34, 34], iconAnchor: [17, 17],
        html: `<svg viewBox="0 0 34 34" width="34" height="34" style="transform:rotate(${hh}deg)"><rect x="3" y="3" width="28" height="28" rx="6" fill="none" stroke="#0b62c4" stroke-width="3" stroke-dasharray="4 3"/><path d="M17 7 23 20H11z" fill="#0b62c4"/></svg>` }) }).addTo(G.field);
    }
    if (farm.path.length >= 2) {
      const pts = farm.path.map((q) => ll(q[0], q[1]));
      L.polyline(pts, { color: "#ffffff", weight: 7, opacity: 0.8, interactive: false }).addTo(G.route);
      L.polyline(pts, { color: "#0b62c4", weight: 4, interactive: false }).addTo(G.route);
      // direction chevrons every few segments + start/end flags
      for (let i = 1; i < farm.path.length; i++) {
        const a = farm.path[i - 1], b = farm.path[i], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const h = Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI;
        L.marker(ll(m[0], m[1]), { interactive: false, icon: L.divIcon({ className: "", iconSize: [16, 16], iconAnchor: [8, 8],
          html: `<svg viewBox="0 0 16 16" width="16" height="16" style="transform:rotate(${h}deg)"><path d="M3 11 8 5l5 6" fill="none" stroke="#fff" stroke-width="3"/><path d="M3 11 8 5l5 6" fill="none" stroke="#0b62c4" stroke-width="1.6"/></svg>` }) }).addTo(G.route);
      }
      const flag = (q, txt, bg) => L.marker(ll(q[0], q[1]), { interactive: false, icon: L.divIcon({ className: "", iconSize: [44, 20], iconAnchor: [22, 26],
        html: `<div style="background:${bg};color:#fff;font:700 11px system-ui;border-radius:6px;padding:3px 0;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.4)">${txt}</div>` }) }).addTo(G.route);
      flag(farm.path[0], "START", "#0b7a3e"); flag(farm.path[farm.path.length - 1], "END", "#55645a");
    }
    ptSig = ""; drawPoints();
    drawEdit();
    farmStats();
  }

  function drawPoints() {
    if (!map) return;
    const nv = (S && S.nav) || {}, done = new Set(nv.done || []), skip = new Set(nv.skipped || []);
    const lp = latestByPoint();
    const key = { moisture: "moisture", ph: "ph", ec: "ec", index: "soil_index" }[layer];
    const sig = JSON.stringify([farm.points.length, farm.id, [...done], [...skip], nv.target, layer, Object.keys(lp).length, samples[0] && samples[0].id, !!tool, mapMode]);
    if (sig === ptSig) return; ptSig = sig;
    G.points.clearLayers();
    const order = {}; [...farm.points].sort((a, b) => a.s - b.s).forEach((p, i) => (order[p.id] = i + 1));
    farm.points.forEach((p) => {
      const s = lp[p.id], v = s ? s[key] : null;
      const cls = ["ptlabel", s ? "done" : "", skip.has(p.id) ? "skip" : "", nv.target === p.id && ["DRIVING", "SAMPLING"].includes(nv.state) ? "target" : ""].join(" ");
      const sz = mapMode === "indoor" ? 26 : 24;
      const label = order[p.id] || p.id.replace(/^\D+/, "");
      const m = L.marker(ll(p.x, p.y), { interactive: !tool, icon: L.divIcon({ className: "", iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2],
        html: `<div class="${cls}" style="width:${sz}px;height:${sz}px;${s ? "background:" + colorFor(v, layer) : ""}">${esc(label)}</div>` }) });
      m.bindPopup(s ? `<b>Point ${esc(p.id)}</b> · stop ${esc(label)}<br>${new Date(s.ts * 1000).toLocaleString()}<br>
        Moisture <b>${fmt(s.moisture)} %</b>${s.moisture_after ? " → " + fmt(s.moisture_after) + " %" : ""}<br>
        pH ${fmt(s.ph)} · EC ${fmt(s.ec, 0)} µS/cm · ${fmt(s.soil_temp)} °C<br>Soil Index ${esc(s.soil_index ?? "--")} · dose ${fmt(s.dose_ml, 0)} ml`
        : `<b>Point ${esc(p.id)}</b> · stop ${esc(label)}<br>Not sampled yet`);
      m.addTo(G.points);
    });
  }

  function drawEdit() {
    G.edit.clearLayers();
    if (!draft.length) return;
    const pts = draft.map((q) => ll(q[0], q[1]));
    const col = tool === "nogo" ? "#c62828" : tool === "route" ? "#0b62c4" : "#0b7a3e";
    L.polyline(pts, { color: col, weight: tool === "route" ? 4 : 3, interactive: false }).addTo(G.edit);
    pts.forEach((p, i) => L.circleMarker(p, { radius: i ? 5 : 7, color: col, fillColor: "#fff", fillOpacity: 1, weight: 3, interactive: false }).addTo(G.edit));
  }

  // ------------------------------------------------------------ editing
  const HINTS = {
    boundary: "Tap each corner of the field, then Finish",
    nogo: "Tap the corners of the no-go zone, then Finish. Tap inside a zone to delete it",
    route: "Tap along the path the rover should drive, in order, then Finish",
    stop: "Tap on the route line to add a stop; tap a stop to remove it",
    home: "Tap where the rover starts",
  };
  function setTool(t) {
    if (tool === t) t = null;
    tool = t; draft = []; homeA = null;
    document.querySelectorAll("#toolbar button").forEach((b) => b.classList.toggle("on", b.dataset.tool === tool));
    $("edit-hint").classList.toggle("hidden", !tool);
    $("edit-finish").classList.toggle("hidden", !["boundary", "nogo", "route"].includes(tool));
    if (tool) $("edit-hint-txt").textContent = HINTS[tool];
    map && map.getContainer().style.setProperty("cursor", tool ? "crosshair" : "");
    ptSig = ""; drawPoints(); drawEdit();
  }
  function markDirty() {
    dirty = true;
    farm.route = farm.path.length >= 2 ? P.buildLegs(farm.path, farm.points) : [];
    farm.routeLength = farm.path.length >= 2 ? P.length(farm.path) : 0;
    drawFarm();
  }
  function onMapClick(e) {
    if (!tool) return;
    const q = xy(e.latlng);
    if (tool === "boundary" || tool === "nogo") {
      if (tool === "nogo" && !draft.length) {
        const i = farm.nogo.findIndex((z) => P.inPoly(q[0], q[1], z));
        if (i >= 0) { farm.nogo.splice(i, 1); markDirty(); toast("No-go zone removed"); return; }
      }
      if (draft.length >= 3 && Math.hypot(q[0] - draft[0][0], q[1] - draft[0][1]) < (indoor() ? 0.25 : 2)) return finishShape();
      draft.push(q); drawEdit();
    } else if (tool === "route") {
      if (!draft.length && farm.path.length) toast("Drawing a new route replaces the old one");
      draft.push(q); drawEdit();
    } else if (tool === "stop") {
      if (farm.path.length < 2) return toast("Draw the route line first");
      const r = indoor() ? 0.35 : 2;
      const i = farm.points.findIndex((p) => Math.hypot(p.x - q[0], p.y - q[1]) < r);
      if (i >= 0) farm.points.splice(i, 1);
      else {
        const sn = P.snap(farm.path, q[0], q[1]);
        if (sn.d > (indoor() ? 0.6 : 4)) return toast("Tap on the route line");
        farm.points.push({ id: "", x: +sn.x.toFixed(2), y: +sn.y.toFixed(2), s: +sn.s.toFixed(2) });
      }
      farm.points = P.renumber(farm.points);
      markDirty();
    } else if (tool === "home") {
      if (!homeA) { homeA = q; $("edit-hint-txt").textContent = "Now tap the direction the rover faces"; farm.home = [q[0], q[1], farm.home ? farm.home[2] : 0]; markDirty(); }
      else {
        const h = (Math.atan2(q[0] - homeA[0], q[1] - homeA[1]) * 180 / Math.PI + 360) % 360;
        farm.home = [homeA[0], homeA[1], Math.round(h)]; markDirty(); setTool(null); toast("Start position set");
      }
    }
  }
  function onMapMove(e) {
    if (!["boundary", "nogo", "route"].includes(tool) || !draft.length) return;
    drawEdit();
    const last = draft[draft.length - 1];
    L.polyline([ll(last[0], last[1]), e.latlng], { color: "#55645a", weight: 2, dashArray: "4 4", interactive: false }).addTo(G.edit);
  }
  function finishShape() {
    if (tool === "route") {
      if (draft.length < 2) return toast("Tap at least 2 points along the route");
      farm.path = draft; farm.points = [];
      draft = []; markDirty(); setTool(null);
      return toast("Route drawn. Next: place sample stops on it");
    }
    if (draft.length < 3) return toast("Need at least 3 corners");
    if (tool === "boundary") farm.boundary = draft; else farm.nogo.push(draft);
    const t = tool; draft = []; markDirty(); setTool(null);
    toast(t === "boundary" ? "Field outline set. Next: draw the route or fill it with rows" : "No-go zone added");
  }

  // ------------------------------------------------------------ farm panel
  function polyArea(p) { return Math.abs(P.area(p)); }
  function farmStats() {
    $("f-name").value !== farm.name && document.activeElement !== $("f-name") && ($("f-name").value = farm.name);
    $("f-mode").value = farm.mode;
    const a = farm.boundary.length >= 3 ? polyArea(farm.boundary) : 0;
    $("f-area").textContent = a ? (a > 5000 ? (a / 10000).toFixed(2) + " ha" : a.toFixed(0) + " m²") : "—";
    $("f-npts").textContent = farm.points.length;
    $("f-len").textContent = farm.path.length >= 2 ? fmt(farm.routeLength, indoor() ? 1 : 0, " m") : "not drawn";
    const speed = 0.5 * ((S && S.cfg && S.cfg.cruise_pct) || 40) / 100 * 0.8;
    const eta = farm.path.length >= 2 ? farm.routeLength / speed + farm.points.length * ($("m-sample").checked ? 55 : 2) : 0;
    $("f-eta").textContent = eta ? mmss(eta) : "—";
    $("farm-dirty").textContent = dirty ? "unsaved changes" : farm.id ? "saved" : "";
    $("indoor-rect").classList.toggle("hidden", !indoor());
    $("drop").classList.toggle("hidden", indoor());
    $("indoor-pose").classList.toggle("hidden", !indoor());
    $("s-space").value = farm.stopSpacing; $("z-space").value = farm.rowSpacing; $("z-angle").value = farm.rowAngle;
    const warn = [];
    if (farm.path.length >= 2 && P.crossesNogo(farm.path, farm.nogo)) warn.push("⚠ The route crosses a no-go zone.");
    if (farm.path.length >= 2 && P.leavesField(farm.path, farm.boundary)) warn.push("⚠ The route leaves the field outline; the rover will stop there.");
    $("route-warn").textContent = warn.join(" ");
    $("route-warn").style.color = warn.length ? "var(--bad)" : "";
  }
  function loadFarm(d) {
    farm = Object.assign(blankFarm(d.mode || "outdoor"), JSON.parse(JSON.stringify(d)));
    dirty = false; trail = [];
    if (mapMode !== farm.mode) buildMap(farm.mode); else { drawFarm(); fitFarm(); setTimeout(() => { map.invalidateSize(); fitFarm(); }, 150); }
  }
  async function refreshFarms() {
    try {
      const r = await get("api/farms"); farms = r.farms || [];
      const sel = $("farm-select");
      sel.innerHTML = (r.active ? "" : '<option value="">No farm selected</option>') +
        farms.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("");
      sel.value = r.active || "";
      $("farm-list").innerHTML = farms.map((f) => `<div class="farm-item ${f.id === r.active ? "on" : ""}">
        <b>${esc(f.name)}</b><span class="pill ${f.mode === "indoor" ? "indoor" : ""}">${f.mode === "indoor" ? "Indoor" : "Outdoor"}</span>
        <span class="muted">${esc(f.points)} pts</span>
        ${f.id === r.active ? "" : `<button class="btn" data-act="${esc(f.id)}">Use</button><button class="btn danger" data-del="${esc(f.id)}">Delete</button>`}</div>`).join("") ||
        '<p class="muted" style="margin:0">No saved farms yet.</p>';
    } catch (e) { /* server not ready */ }
  }
  async function activate(id) {
    if (dirty && !confirmDiscard()) return;
    const r = await post("api/farm/activate", { id });
    if (!r.ok) return toast(r.msg || "Could not switch farm");
    seenFarmRev = -1; await refreshFarms();
  }
  let discardArmed = 0;
  function confirmDiscard() {          // two taps within 4 s, since dialogs are not always available
    if (Date.now() - discardArmed < 4000) return true;
    discardArmed = Date.now(); toast("Unsaved farm changes. Tap again to discard them"); return false;
  }

  function initFarmPanel() {
    $("f-name").oninput = (e) => { farm.name = e.target.value; dirty = true; farmStats(); };
    $("f-mode").onchange = (e) => {
      const m = e.target.value;
      if (farm.boundary.length) toast("Site type changed: outline and points cleared");
      const name = farm.name; farm = blankFarm(m); farm.name = name; dirty = true;
      buildMap(m); drawFarm();
    };
    const fileIn = $("f-file");
    fileIn.onchange = () => fileIn.files[0] && importFile(fileIn.files[0]);
    const drop = $("drop");
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); e.dataTransfer.files[0] && importFile(e.dataTransfer.files[0]); });
    $("r-make").onclick = () => {
      const w = +$("r-w").value, l = +$("r-l").value;
      if (!(w > 0 && l > 0)) return toast("Enter width and length in metres");
      farm.boundary = [[0, 0], [w, 0], [w, l], [0, l]]; farm.points = []; farm.nogo = []; farm.path = [];
      farm.home = [0.4, 0.4, 0]; markDirty(); fitFarm();
      toast("Rectangle made. Start mark is in the bottom-left corner, facing up");
    };
    $("z-make").onclick = () => {
      if (farm.boundary.length < 3) return toast("Draw or import the field outline first");
      farm.rowSpacing = +$("z-space").value; farm.rowAngle = +$("z-angle").value;
      const path = P.zigzag(farm.boundary, farm.rowSpacing, farm.rowAngle, indoor() ? 0.4 : 1.5);
      if (path.length < 2) return toast("No rows fit: try a smaller spacing");
      farm.path = path; farm.points = []; markDirty();
      toast(`${path.length / 2} rows, ${fmt(P.length(path), 0)} m. Next: place stops`);
    };
    $("route-clear").onclick = () => { farm.path = []; farm.points = []; markDirty(); };
    $("s-make").onclick = () => {
      if (farm.path.length < 2) return toast("Draw the route line first");
      farm.stopSpacing = +$("s-space").value;
      farm.points = P.stopsEvery(farm.path, farm.stopSpacing); markDirty();
      toast(`${farm.points.length} stops placed along the route`);
    };
    $("s-clear").onclick = () => { farm.points = []; markDirty(); };
    $("f-save").onclick = async () => {
      if (farm.boundary.length < 3) return toast("A farm needs a field outline (it is the rover’s safety fence)");
      if (!farm.name) { farm.name = indoor() ? "Indoor course" : "New farm"; }
      if (farm.path.length < 2) return toast("Draw the route line first");
      farm.route = P.buildLegs(farm.path, farm.points); farm.routeLength = P.length(farm.path);
      if (indoor() && !farm.home) farm.home = [farm.boundary[0][0] + 0.4, farm.boundary[0][1] + 0.4, 0];
      const r = await post("api/farm", { ...farm, activate: true });
      if (!r.ok) return toast(r.msg || "Save failed");
      farm.id = r.id; dirty = false; seenFarmRev = -1; await refreshFarms(); farmStats();
      toast("Farm saved and active");
    };
    $("f-new").onclick = () => {
      if (dirty && !confirmDiscard()) return;
      const m = farm.mode; farm = blankFarm(m); dirty = true; drawFarm(); fitFarm();
      toast("New farm: draw the outline or import a map file");
    };
    $("f-export").onclick = () => {
      if (farm.boundary.length < 3) return toast("Nothing to export yet");
      if (backend) return toast("Export saves a file when the app runs on the rover");
      try {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([P.exportGeoJSON(farm)], { type: "application/geo+json" }));
        a.download = (farm.name || "farm").replace(/[^\w-]+/g, "_") + ".geojson"; a.click();
      } catch (e) { toast("Download not available here"); }
    };
    $("pose-set").onclick = async () => {
      if (!farm.home) return toast("Set the start position first");
      if (dirty) return toast("Save the farm first");
      await post("api/pose", { x: farm.home[0], y: farm.home[1], heading: farm.home[2] });
      toast("Position set. The rover now tracks itself from the start mark");
    };
    $("farm-list").onclick = async (e) => {
      const a = e.target.dataset.act, d = e.target.dataset.del;
      if (a) activate(a);
      if (d) { await post("api/farm/delete", { id: d }); refreshFarms(); }
    };
    $("farm-select").onchange = (e) => e.target.value && activate(e.target.value);
    document.querySelectorAll("#toolbar button").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
    $("edit-finish").onclick = finishShape;
    $("edit-cancel").onclick = () => setTool(null);
  }
  async function importFile(file) {
    try {
      const text = await file.text();
      const r = P.importMap(text, file.name);
      farm = Object.assign(blankFarm("outdoor"), { name: r.name || "Imported farm", origin: r.origin, boundary: r.boundary, nogo: r.nogo, path: r.path, points: r.points });
      buildMap("outdoor"); markDirty(); fitFarm();
      toast(`Imported: ${r.boundary.length ? "outline, " : ""}${r.nogo.length} no-go zone(s), ${r.path.length ? "route line, " : "no route line, "}${r.points.length} stop(s)`);
    } catch (e) { toast(e.message); }
  }

  // ------------------------------------------------------------ render
  function chip(id, txt, cls) { const c = $(id); c.textContent = txt; c.className = "chip " + (cls || ""); }
  const order = ["LOWERING", "SETTLING", "READING", "DOSING", "SOAKING", "VERIFYING", "RAISING", "DONE"];

  function render(s) {
    S = s;
    $("simbanner").classList.toggle("hidden", !s.sim);
    const p = s.pico || {}, nv = s.nav || {}, pose = s.pose || {}, g = s.gps || {};
    // farm sync
    if (s.farm_rev !== seenFarmRev) {
      seenFarmRev = s.farm_rev;
      if (!dirty) get("api/farm").then((d) => { if (d && d.id) loadFarm(d); else if (!map) buildMap("outdoor"); }).catch(() => {});
      refreshFarms();
    }
    // chips
    chip("c-link", s.pico_online ? "Link OK" : "Link down", s.pico_online ? "ok" : "bad");
    chip("c-arm", p.fault ? "Fault" : p.armed ? "Armed" : "Disarmed", p.fault ? "bad" : p.armed ? "ok" : "warn");
    if (indoor()) chip("c-pos", pose.valid ? "Odometry" : "Set start", pose.valid ? "ok" : "warn");
    else chip("c-pos", g.quality === 4 ? "RTK fixed" : g.quality === 5 ? "RTK float" : g.quality ? "GPS only, no RTK" : "No GPS", g.quality === 4 ? "ok" : g.quality ? "warn" : "bad");
    const pct = p.vbat ? Math.max(0, Math.min(100, (p.vbat - 9.9) / (12.6 - 9.9) * 100)) : null;
    chip("c-bat", pct === null ? "Battery --" : `Battery ${pct.toFixed(0)}%`, pct === null ? "" : pct > 30 ? "ok" : pct > 12 ? "warn" : "bad");
    $("mode-pill").textContent = indoor() ? "INDOOR" : "OUTDOOR";
    $("mode-pill").className = "pill " + (indoor() ? "indoor" : "");
    $("m-farm-pill").textContent = farm.name || "no farm";

    // rover on map
    if (map) {
      let pos = null;
      if (pose.valid && s.farm_id && s.farm_id === farm.id) pos = ll(pose.x, pose.y);
      else if (mapMode === "outdoor" && g.lat) pos = [g.lat, g.lon];
      if (pos) {
        if (!G.rover.hasLayer(rover)) rover.addTo(G.rover);
        rover.setLatLng(pos);
        const el = document.getElementById("rov"); if (el) el.style.transform = `rotate(${pose.heading || 0}deg)`;
        const last = trail[trail.length - 1];
        if (!last || map.distance(last, pos) > (mapMode === "indoor" ? 0.1 : 0.5)) {
          trail.push(pos); if (trail.length > 800) trail.shift();
          G.trail.clearLayers(); L.polyline(trail, { color: "#0b62c4", weight: 2, opacity: 0.45, interactive: false }).addTo(G.trail);
        }
        if (follow && ["DRIVING", "SAMPLING"].includes(nv.state)) map.panTo(pos, { animate: true });
      }
    }
    drawPoints();

    // HUD + mission
    const running = ["DRIVING", "SAMPLING"].includes(nv.state);
    const label = { IDLE: "Ready", DRIVING: "Driving", SAMPLING: "Sampling", PAUSED: "Paused", DONE: "Mission complete", ABORTED: "Mission stopped" }[nv.state] || nv.state;
    $("hud-state").textContent = label;
    $("hud-dot").className = running ? "run" : nv.state === "PAUSED" ? "pause" : nv.state === "ABORTED" ? "bad" : "";
    const ndone = (nv.done || []).length + (nv.skipped || []).length;
    const stopName = (id) => id === "END" ? "end of route" : `stop ${id}`;
    $("hud-sub").textContent = running ? `To ${stopName(nv.target)} · ${ndone}/${nv.legs} legs` : nv.reason || (farm.path.length >= 2 ? `${farm.points.length} stops on a ${fmt(farm.routeLength, 0)} m route` : "Draw a route in the Farm tab");
    $("hud-prog").style.width = nv.legs ? (ndone / nv.legs * 100) + "%" : "0";
    $("m-state").textContent = label;
    $("m-reason").textContent = nv.reason || "";
    $("m-points").textContent = `${(nv.done || []).filter((d) => d !== "END").length}/${farm.points.length}`;
    $("m-target").textContent = running || nv.state === "PAUSED" ? nv.target || "—" : "—";
    $("m-elapsed").textContent = nv.elapsed ? mmss(nv.elapsed) : "0:00";
    const sb = $("m-start");
    sb.textContent = running ? "❚❚ Pause" : nv.state === "PAUSED" ? "▶ Resume" : "▶ Start mission";
    sb.className = "btn big " + (running ? "warn" : "primary");
    $("m-abort").disabled = !(running || nv.state === "PAUSED");

    // cycle
    const c = s.cycle || {};
    const at = order.indexOf(c.state);
    document.querySelectorAll("#steps li").forEach((li) => {
      const i = order.indexOf(li.dataset.s), now = li.dataset.s === c.state || (c.state === "SOAKING" && li.dataset.s === "VERIFYING");
      li.className = now ? "now" : (at > i || c.state === "DONE") ? "done" : "";
    });
    $("step-txt").textContent = c.state === "IDLE" ? "Ready" : `${c.state}: ${c.step}`;
    $("cycle-where").textContent = nv.state === "SAMPLING" ? `at point ${nv.target}` : "manual";
    const cyRun = !["IDLE", "DONE", "ABORTED"].includes(c.state);
    $("btn-cycle").textContent = cyRun ? "Abort sampling cycle" : "Run one sampling cycle here";

    // telemetry
    $("t-head").textContent = pose.valid ? fmt(pose.heading, 0, "°") : "--";
    $("t-trk").textContent = p.trk ? `${p.trk[0]} / ${p.trk[1]}` : "--";
    $("t-sonar").textContent = p.sonar === null || p.sonar === undefined ? "sensor?" : p.sonar >= 9 ? "clear" : fmt(p.sonar, 2, " m");
    $("t-amps").textContent = fmt(p.amps, 2, " A");
    const posn = p.probe_mm !== undefined ? p.probe_mm / 100 : p.lim_dn ? 1 : p.lim_up ? 0 : 0.5;
    $("probe").style.top = (posn * 70) + "px";

    renderSoil(s);
    renderSystem(s);
    fillNtrip(s);
    if (c.result && c.result.id && c.result.id !== lastSampleId) { lastSampleId = c.result.id; loadSamples(); }
  }

  function renderSoil(s) {
    const so = s.soil, d = s.derived || {}, crop = s.crop;
    if (so && so.moisture !== undefined && so.moisture !== null) {
      $("m-moist").textContent = fmt(so.moisture, 1, " %"); $("m-ph").textContent = fmt(so.ph, 1);
      $("m-ec").textContent = fmt(so.ec, 0); $("m-st").textContent = fmt(so.soil_temp, 1, " °C");
      $("m-moist-s").textContent = d.water ? (d.water.needs_water ? "below target" : "in range") : "";
      $("m-ph-s").textContent = d.ph_class || ""; $("m-ec-s").textContent = d.ec_class || "";
      $("b-moist").style.width = Math.min(100, so.moisture / 50 * 100) + "%";
      $("b-ph").style.width = Math.min(100, Math.max(0, (so.ph - 3) / 6 * 100)) + "%";
      $("b-ec").style.width = Math.min(100, so.ec / 3000 * 100) + "%";
      $("b-st").style.width = Math.min(100, so.soil_temp / 40 * 100) + "%";
      $("soil-age").textContent = so.ts || so.t ? "read " + new Date((so.t || so.ts) * 1000).toLocaleTimeString() : "";
    }
    if (crop) {
      const [lo, hi] = crop.moist; Object.assign($("b-moist-band").style, { left: lo * 2 + "%", width: (hi - lo) * 2 + "%" });
      const [plo, phi] = crop.ph; Object.assign($("b-ph-band").style, { left: (plo - 3) / 6 * 100 + "%", width: (phi - plo) / 6 * 100 + "%" });
      $("how-assume").textContent = `Current assumptions: ${crop.name}, target ${lo}–${hi} % moisture, pH ${plo}–${phi}, EC ≤ ${crop.ec_max} µS/cm, root depth ${crop.root_mm} mm, wetted area ${s.cfg.wetted_area_m2} m², max dose ${s.cfg.max_dose_ml} ml.`;
    }
    const idx = d.soil_index;
    $("idx").textContent = idx ?? "--";
    $("ring-fg").style.strokeDashoffset = 314 - (idx || 0) / 100 * 314;
    $("ring-fg").style.stroke = idx == null ? "var(--acc)" : idx >= 75 ? "var(--acc)" : idx >= 50 ? "var(--warn)" : "var(--bad)";
    if (d.water) {
      $("w-target").textContent = fmt(d.water.target_pct, 0, " %"); $("w-def").textContent = fmt(d.water.deficit_mm, 1, " mm");
      $("w-dose").textContent = d.water.needs_water ? fmt(d.water.dose_ml_applied, 0, " ml") + (d.water.capped ? " (max)" : "") : "none";
    }
    const sel = $("crop");
    if (!sel.options.length) Object.entries(s.crops).forEach(([k, n]) => sel.add(new Option(n, k)));
    if (document.activeElement !== sel) sel.value = s.cfg.crop;
    const w = s.weather || {}, p = s.pico || {};
    $("e-t").textContent = fmt(w.air_temp, 1, " °C"); $("e-rh").textContent = fmt(w.rh, 0, " %");
    $("e-p").textContent = fmt(w.pressure, 0, " hPa"); $("e-vpd").textContent = fmt(d.vpd, 2, " kPa");
    $("e-dp").textContent = fmt(d.dew_point, 1, " °C"); $("e-bat").textContent = fmt(p.vbat, 2, " V");
  }

  function renderSystem(s) {
    const dv = s.devices || {}, p = s.pico || {}, g = s.gps || {}, pose = s.pose || {};
    const row = (n, ok, v) => `<li><span><i class="dot ${ok ? "ok" : "bad"}"></i>${esc(n)}</span><span class="muted">${esc(v ?? "")}</span></li>`;
    $("sys").innerHTML =
      row("Pico H controller", s.pico_online, p.fw || dv.pico) +
      row("Soil probe SEN0604", !dv.soil_error && dv.soil, dv.soil_error || dv.soil) +
      row("RTK GNSS (ZED-F9P)", g.quality === 4, g.quality ? `${{ 4: "RTK fixed", 5: "RTK float", 2: "DGPS" }[g.quality] || "GPS"} · ${g.sats} sats` : dv.gps || "not found") +
      row("RTK corrections", dv.ntrip && ["connected", "simulated"].includes(dv.ntrip.status), dv.ntrip ? dv.ntrip.status + (dv.ntrip.age_s != null ? ` · ${dv.ntrip.age_s}s ago` : "") : "—") +
      row("Compass BNO085", dv.imu, dv.imu ? "ok" : "missing") +
      row("Wheel encoders", Array.isArray(p.enc), Array.isArray(p.enc) ? `${p.enc[0]} / ${p.enc[1]}` : "no data") +
      row("BME280 weather", dv.bme280, dv.bme280 ? "I2C 0x76" : "missing") +
      row("Current sensor", p.ina, p.ina ? "INA219" : "missing") +
      row("Obstacle sonar", p.sonar !== null && p.sonar !== undefined, p.sonar === null ? "no echo" : "ok") +
      row("Position", pose.valid, pose.valid ? `${pose.source} · x ${fmt(pose.x)} y ${fmt(pose.y)} m` : "not set");
    const lines = [...(s.pico_events || []).map((e) => ({ t: e.t, msg: "[pico] " + e.msg })), ...(s.log || [])].sort((a, b) => b.t - a.t).slice(0, 25);
    $("log").innerHTML = lines.map((l) => `${new Date(l.t * 1000).toLocaleTimeString()} ${esc(l.msg)}`).join("<br>");
  }

  function initNtrip() {
    $("n-save").onclick = async () => {
      await post("api/ntrip", { host: $("n-host").value, port: +$("n-port").value || 2101, mount: $("n-mount").value, user: $("n-user").value, password: $("n-pass").value });
      $("n-pass").value = ""; toast("RTK correction settings saved");
    };
  }
  let ntripFilled = false;
  function fillNtrip(s) {
    const n = (s.cfg && s.cfg.ntrip) || {}, dv = s.devices || {};
    $("ntrip-status").textContent = dv.ntrip ? dv.ntrip.status : "—";
    if (ntripFilled) return; ntripFilled = true;
    $("n-host").value = n.host || ""; $("n-port").value = n.port || 2101; $("n-mount").value = n.mount || ""; $("n-user").value = n.user || "";
  }

  async function loadSamples() {
    try { samples = await get("api/samples"); } catch (e) { return; }
    $("rows").innerHTML = samples.map((s) => `<tr><td>${s.id}</td><td>${esc(s.point_id || "manual")}</td><td>${new Date(s.ts * 1000).toLocaleTimeString()}</td>
      <td class="r">${fmt(s.moisture)}</td><td class="r">${fmt(s.ph)}</td><td class="r">${fmt(s.ec, 0)}</td><td class="r">${fmt(s.soil_temp)}</td>
      <td class="r">${esc(s.soil_index ?? "--")}</td><td class="r">${fmt(s.dose_ml, 0)}</td><td class="r">${fmt(s.moisture_after)}</td><td>${esc(s.status)}</td></tr>`).join("") ||
      '<tr><td colspan="11" class="muted">No samples yet.</td></tr>';
    ptSig = ""; drawPoints(); spark();
  }
  function spark() {
    const cv = $("spark"); if (!cv.clientWidth) return;
    const g = cv.getContext("2d"), dpr = devicePixelRatio || 1, W = cv.clientWidth, H = 64;
    cv.width = W * dpr; cv.height = H * dpr; g.scale(dpr, dpr); g.clearRect(0, 0, W, H);
    const y = (v) => H - 6 - (v / 50) * (H - 12);
    if (S && S.crop) { const [lo, hi] = S.crop.moist; g.fillStyle = "rgba(11,122,62,.15)"; g.fillRect(0, y(hi), W, y(lo) - y(hi)); }
    const pts = samples.slice(0, 20).reverse().map((s) => s.moisture);
    if (pts.length < 2) return;
    g.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--blue"); g.lineWidth = 2.5; g.beginPath();
    pts.forEach((v, i) => { const x = i / (pts.length - 1) * (W - 8) + 4; i ? g.lineTo(x, y(v)) : g.moveTo(x, y(v)); });
    g.stroke();
  }

  // ------------------------------------------------------------ joystick
  function initJoy() {
    const cv = $("joy"), g = cv.getContext("2d"), R = 84;
    let active = false, jx = 0, jy = 0, timer = null;
    const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v);
    function draw() {
      g.clearRect(0, 0, 168, 168); g.strokeStyle = css("--line"); g.lineWidth = 1;
      [28, 56].forEach((r) => { g.beginPath(); g.arc(R, R, r, 0, 7); g.stroke(); });
      g.beginPath(); g.moveTo(R, 10); g.lineTo(R, 158); g.moveTo(10, R); g.lineTo(158, R); g.stroke();
      g.fillStyle = active ? css("--acc") : css("--mut"); g.beginPath(); g.arc(R + jx * 56, R + jy * 56, 26, 0, 7); g.fill();
    }
    function pos(e) {
      const b = cv.getBoundingClientRect();
      let x = (e.clientX - b.left - b.width / 2) / (b.width / 2 - 28), y = (e.clientY - b.top - b.height / 2) / (b.height / 2 - 28);
      const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; } jx = x; jy = y; draw();
    }
    const send = () => { const f = -jy * 100, t = jx * 70; post("api/drive", { l: Math.round(Math.max(-100, Math.min(100, f + t))), r: Math.round(Math.max(-100, Math.min(100, f - t))) }); };
    cv.addEventListener("pointerdown", (e) => { active = true; cv.setPointerCapture(e.pointerId); pos(e); send(); timer = setInterval(send, 120); });
    cv.addEventListener("pointermove", (e) => active && pos(e));
    const end = () => { if (!active) return; active = false; jx = jy = 0; draw(); clearInterval(timer); post("api/drive", { l: 0, r: 0 }); };
    ["pointerup", "pointercancel", "lostpointercapture"].forEach((ev) => cv.addEventListener(ev, end));
    draw(); initJoy.redraw = draw;
  }

  // ------------------------------------------------------------ wiring
  function initUI() {
    $("btn-stop").onclick = () => { post("api/stop"); toast("STOP sent. The red E-stop on the rover cuts motor power"); };
    $("m-start").onclick = async () => {
      const st = S && S.nav && S.nav.state;
      if (["DRIVING", "SAMPLING"].includes(st)) return post("api/mission", { action: "pause" });
      if (dirty) return toast("Save the farm first (Farm tab)");
      const r = await post("api/mission", { action: st === "PAUSED" ? "resume" : "start", sample: $("m-sample").checked });
      toast(r.ok ? (st === "PAUSED" ? "Mission resumed" : "Mission started") : r.msg);
    };
    $("m-abort").onclick = () => post("api/mission", { action: "abort" });
    $("btn-cycle").onclick = async () => {
      const c = S && S.cycle, run = c && !["IDLE", "DONE", "ABORTED"].includes(c.state);
      if (run) return post("api/cycle", { abort: true });
      const r = await post("api/cycle", { auto_dose: $("autodose").checked });
      toast(r.ok ? "Sampling cycle started" : "Not started: " + r.msg);
    };
    $("p-up").onclick = () => post("api/probe", { action: "up" });
    $("p-down").onclick = () => post("api/probe", { action: "down" });
    $("p-stop").onclick = () => post("api/probe", { action: "stop" });
    $("pump-10").onclick = () => { post("api/pump", { ml: 10 }); toast("Dosing 10 ml"); };
    $("crop").onchange = (e) => post("api/config", { crop: e.target.value });
    $("autodose").onchange = (e) => post("api/config", { auto_dose: e.target.checked });
    $("m-sample").onchange = farmStats;
    document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
      document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== "tab-" + b.dataset.tab));
      $("toolbar").classList.toggle("hidden", b.dataset.tab !== "farm");
      if (b.dataset.tab !== "farm") setTool(null);
      if (b.dataset.tab === "data") spark();
      try { localStorage.setItem("tn-tab", b.dataset.tab); } catch (e) {}
    }));
    document.querySelectorAll("#map-layer button").forEach((b) => (b.onclick = () => {
      document.querySelectorAll("#map-layer button").forEach((x) => x.classList.toggle("on", x === b));
      layer = b.dataset.l; ptSig = ""; drawPoints(); updateRamp();
    }));
    $("theme").onclick = () => {
      const d = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = d; initJoy.redraw && initJoy.redraw(); spark();
      try { localStorage.setItem("tn-theme", d); } catch (e) {}
    };
    try {
      const t = localStorage.getItem("tn-theme"); if (t) document.documentElement.dataset.theme = t;
      const tab = localStorage.getItem("tn-tab"); if (tab) document.querySelector(`.tabs button[data-tab="${tab}"]`)?.click();
    } catch (e) {}
    updateRamp();
  }

  async function boot() {
    initUI(); initJoy(); initFarmPanel(); initNtrip();
    try { await get("api/state"); }
    catch (e) {
      backend = new window.MockBackend();
      $("csv").removeAttribute("href");
      $("csv").onclick = (ev) => { ev.preventDefault(); toast("CSV export works on the rover"); };
    }
    if (!map) buildMap("outdoor");
    const tick = async () => { try { render(await get("api/state")); } catch (e) { console.error("render", e); chip("c-link", "Server down", "bad"); } setTimeout(tick, 300); };
    tick(); loadSamples(); setInterval(loadSamples, 5000);
  }
  window.addEventListener("load", boot);
})();
