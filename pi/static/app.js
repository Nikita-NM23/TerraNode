/* TerraNode web app (round 2 design).
   Talks to server.py over /api. If no server answers (the page opened as a
   stand-alone preview) it uses MockBackend and shows the simulation banner. */
(() => {
  const $ = (id) => document.getElementById(id);
  const P = window.Planner;
  let backend = null, S = null, samples = [];
  let farm = blankFarm("outdoor"), dirty = false, seenFarmRev = -1, farms = [];
  let map = null, mini = null, miniBox = null, mapMode = null, G = {}, rover = null, trail = [], follow = true;
  let tool = null, draft = [], homeA = null, layer = "moisture", lastSampleId = null, ptSig = "", view = "mission";
  let sdChoice = "latest", userMoved = false;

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
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 3200);
  }
  const fmt = (v, d = 1, u = "") => (v === null || v === undefined || Number.isNaN(+v)) ? "--" : (+v).toFixed(d) + u;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const mmss = (s) => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : `${Math.round(s / 60)} min`;
  const indoor = () => farm.mode === "indoor";
  const farmSamples = () => samples.filter((s) => s.farm && s.farm === farm.id);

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
  const TILE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
  function buildMap(mode) {
    if (map && mapMode === mode) return;
    if (map) { map.remove(); map = null; }
    if (mini) { mini.remove(); mini = null; }
    mapMode = mode;
    document.querySelector(".mapbox").classList.toggle("indoor", mode === "indoor");
    if (mode === "indoor") {
      map = L.map("map", { crs: L.CRS.Simple, minZoom: -2, maxZoom: 6, zoomSnap: 0.25, zoomControl: false, attributionControl: false }).setView([3, 4], 5);
      $("map").style.background = "#E6ECE0";
    } else {
      map = L.map("map", { maxZoom: 21, zoomControl: false }).setView([41.3275, 19.8187], 18);
      L.tileLayer(TILE, { maxZoom: 21, maxNativeZoom: 19, attribution: "Imagery © Esri" }).addTo(map);
      L.control.scale({ imperial: false, position: "bottomright" }).addTo(map);
      $("map").style.background = "";
    }
    G = {};
    ["grid", "field", "route", "trail", "points", "callouts", "edit", "rover"].forEach((k) => (G[k] = L.layerGroup().addTo(map)));
    rover = L.marker([0, 0], { icon: roverIcon(), zIndexOffset: 2000, interactive: false });
    trail = [];
    map.on("click", onMapClick);
    map.on("mousemove", onMapMove);
    map.on("dragstart", () => { follow = false; userMoved = true; });
    map.on("zoomstart", (e) => { if (e && e.originalEvent) userMoved = true; });
    map.on("moveend zoomend", updateMini);
    buildMini();
    drawFarm(); fitFarm();
    setTimeout(() => { map.invalidateSize(); fitFarm(); }, 150);
  }
  function buildMini() {
    const el = $("minimap");
    if (getComputedStyle(el).display === "none") return;
    const opts = { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false };
    if (mapMode === "indoor") { mini = L.map(el, { ...opts, crs: L.CRS.Simple, minZoom: -4 }); el.style.background = "#E6ECE0"; }
    else { mini = L.map(el, opts); L.tileLayer(TILE, { maxZoom: 19 }).addTo(mini); el.style.background = ""; }
    mini.setView(map.getCenter(), Math.max(map.getZoom() - 4, mapMode === "indoor" ? 1 : 14));
    miniBox = L.rectangle(map.getBounds(), { color: "#fff", weight: 2, fill: false, interactive: false }).addTo(mini);
    mini._field = L.layerGroup().addTo(mini);
  }
  function updateMini() {
    if (!mini || !map) return;
    miniBox.setBounds(map.getBounds());
    const pts = [...farm.boundary, ...farm.path];
    if (pts.length >= 2) mini.fitBounds(L.latLngBounds(pts.map((q) => ll(q[0], q[1]))).pad(0.35), { animate: false });
  }
  function roverIcon() {
    return L.divIcon({ className: "rovermk", iconSize: [40, 40], iconAnchor: [20, 20],
      html: '<svg id="rov" viewBox="0 0 40 40" width="40" height="40"><circle cx="20" cy="20" r="19" fill="rgba(255,255,255,.35)"/><circle cx="20" cy="20" r="13" fill="#181A1C" stroke="#fff" stroke-width="3"/><path d="M20 11 25.5 26 20 22.5 14.5 26z" fill="#fff"/></svg>' });
  }
  const phone = () => window.innerWidth <= 860;
  function fitFarm() {
    if (!map) return;
    const pts = [...farm.boundary, ...farm.path];
    // on a phone the header and the bottom sheet cover part of the map: fit the field into what is left
    let pad = { padding: [40, 40] };
    if (phone()) {
      const H = $("map").clientHeight, top = document.body.classList.contains("sim") ? 160 : 140, bottom = sheetSnaps().peek + 110;
      const room = H - top - bottom;   // never squeeze the field into less than 160 px
      pad = room >= 160 ? { paddingTopLeft: [24, top], paddingBottomRight: [24, bottom] } : { paddingTopLeft: [24, top], paddingBottomRight: [24, Math.max(40, H - top - 160)] };
    }
    if (pts.length >= 2) map.fitBounds(L.latLngBounds(pts.map((q) => ll(q[0], q[1]))), pad);
    else if (mapMode === "indoor") map.setView([3, 4], 5);
  }
  function drawGrid() {
    G.grid.clearLayers();
    if (mapMode !== "indoor") return;
    const b = farm.boundary.length ? farm.boundary : [[0, 0], [8, 5]];
    const xs = b.map((q) => q[0]), ys = b.map((q) => q[1]);
    const x0 = Math.floor(Math.min(...xs)) - 3, x1 = Math.ceil(Math.max(...xs)) + 3, y0 = Math.floor(Math.min(...ys)) - 3, y1 = Math.ceil(Math.max(...ys)) + 3;
    const st = (v) => ({ color: v % 5 === 0 ? "#9AA897" : "#C9D3C4", weight: v % 5 === 0 ? 1.4 : 0.8, interactive: false });
    for (let x = x0; x <= x1; x++) L.polyline([[y0, x], [y1, x]], st(x)).addTo(G.grid);
    for (let y = y0; y <= y1; y++) L.polyline([[y, x0], [y, x1]], st(y)).addTo(G.grid);
  }

  function colorFor(v, kind) {
    if (v === null || v === undefined) return "rgba(255,255,255,.35)";
    let t;
    if (kind === "moisture") t = (v - 10) / 35; else if (kind === "ph") t = 1 - Math.abs(v - 6.5) / 2;
    else if (kind === "ec") t = 1 - v / 3000; else t = v / 100;
    t = Math.max(0, Math.min(1, t));
    const ramp = kind === "moisture" ? [[201, 138, 60], [217, 180, 92], [75, 155, 214]] : [[229, 72, 77], [240, 166, 48], [78, 154, 58]];
    const [a, b, k] = t < 0.5 ? [ramp[0], ramp[1], t * 2] : [ramp[1], ramp[2], (t - 0.5) * 2];
    return `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * k)).join(",")})`;
  }
  function updateRamp() {
    const stops = [0, 0.5, 1].map((t) => colorFor(layer === "moisture" ? 10 + t * 35 : layer === "ph" ? 4.5 + t * 2 : layer === "ec" ? 3000 * (1 - t) : t * 100, layer));
    $("ramp").style.background = `linear-gradient(90deg,${stops.join(",")})`;
    $("ramp-lo").textContent = { moisture: "Dry", ph: "Off range", ec: "Salty", index: "Poor" }[layer];
    $("ramp-hi").textContent = { moisture: "Wet", ph: "Ideal", ec: "Low", index: "Good" }[layer];
  }
  function latestByPoint() {
    const m = {};
    farmSamples().forEach((s) => { if (s.point_id && !m[s.point_id]) m[s.point_id] = s; });
    return m;
  }

  function drawFarm() {
    if (!map) return;
    drawGrid();
    G.field.clearLayers(); G.route.clearLayers(); mini && mini._field.clearLayers();
    const inD = mapMode === "indoor";
    if (farm.boundary.length >= 3) {
      const pts = farm.boundary.map((q) => ll(q[0], q[1]));
      L.polygon(pts, { color: inD ? "#4E7A33" : "#E6F6EE", weight: 3, fillColor: inD ? "#9DCB6E" : "#E6F6EE", fillOpacity: inD ? 0.18 : 0.06, interactive: false }).addTo(G.field);
      mini && L.polygon(pts, { color: "#fff", weight: 1.5, fill: false, interactive: false }).addTo(mini._field);
    }
    farm.nogo.forEach((z) => L.polygon(z.map((q) => ll(q[0], q[1])), { color: "#FF8A8E", weight: 2.5, dashArray: "8 6", fillColor: "#E5484D", fillOpacity: 0.3, interactive: false }).addTo(G.field));
    if (farm.home) {
      const [hx, hy, hh] = farm.home;
      L.marker(ll(hx, hy), { interactive: false, icon: L.divIcon({ className: "", iconSize: [34, 34], iconAnchor: [17, 17],
        html: `<svg viewBox="0 0 34 34" width="34" height="34" style="transform:rotate(${hh}deg)"><circle cx="17" cy="17" r="14" fill="none" stroke="#fff" stroke-width="2.5" stroke-dasharray="4 3"/><path d="M17 7 22 19H12z" fill="#fff"/></svg>` }) }).addTo(G.field);
    }
    if (farm.path.length >= 2) {
      const pts = farm.path.map((q) => ll(q[0], q[1]));
      L.polyline(pts, { color: inD ? "#181A1C" : "#fff", weight: 7, opacity: inD ? 0.15 : 0.35, interactive: false }).addTo(G.route);
      L.polyline(pts, { color: inD ? "#181A1C" : "#fff", weight: 3.5, opacity: 0.95, interactive: false }).addTo(G.route);
      mini && L.polyline(pts, { color: "#fff", weight: 1.5, interactive: false }).addTo(mini._field);
    }
    ptSig = ""; drawPoints(); drawEdit(); farmStats(); updateMini();
  }

  function drawPoints() {
    if (!map) return;
    const nv = (S && S.nav) || {}, skip = new Set(nv.skipped || []);
    const lp = latestByPoint();
    const key = { moisture: "moisture", ph: "ph", ec: "ec", index: "soil_index" }[layer];
    const running = ["DRIVING", "SAMPLING"].includes(nv.state);
    const sig = JSON.stringify([farm.points.length, farm.id, [...skip], nv.target, running, layer, samples.length && samples[0].id, !!tool, mapMode]);
    if (sig === ptSig) return; ptSig = sig;
    G.points.clearLayers(); G.callouts.clearLayers();
    const order = {}; [...farm.points].sort((a, b) => a.s - b.s).forEach((p, i) => (order[p.id] = i + 1));
    const crop = S && S.crop, dry = [];
    farm.points.forEach((p) => {
      const s = lp[p.id], v = s ? s[key] : null, target = running && nv.target === p.id;
      if (s && crop && s.moisture < crop.moist[0] && !(s.moisture_after >= crop.moist[0])) dry.push(p);
      const cls = ["stopmk", s ? "done" : "", skip.has(p.id) ? "skip" : "", target ? "target" : ""].join(" ");
      const sz = 22, label = order[p.id] || "";
      const m = L.marker(ll(p.x, p.y), { interactive: !tool, icon: L.divIcon({ className: "", iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2],
        html: `<div class="${cls}" style="width:${sz}px;height:${sz}px;${s ? "background:" + colorFor(v, layer) : ""}">${label}</div>` }) });
      m.bindPopup(s ? `<b>Stop ${esc(p.id)}</b><br>${new Date(s.ts * 1000).toLocaleString()}<br>Moisture <b>${fmt(s.moisture)} %</b>${s.moisture_after ? " → " + fmt(s.moisture_after) + " %" : ""}<br>pH ${fmt(s.ph)} · EC ${fmt(s.ec, 0)} µS/cm · ${fmt(s.soil_temp)} °C<br>Soil Index ${esc(s.soil_index ?? "--")} · dose ${fmt(s.dose_ml, 0)} ml`
        : `<b>Stop ${esc(p.id)}</b><br>Not sampled yet`);
      m.on("click", () => { sdChoice = s ? String(s.id) : "latest"; if (s) setView("soil"); });
      m.addTo(G.points);
    });
    if (dry.length) {
      // sit above the field's top edge so the label never covers a stop
      const b = farm.boundary.length ? farm.boundary : dry.map((p) => [p.x, p.y]);
      const xs = b.map((q) => q[0]), ys = b.map((q) => q[1]);
      const c = [(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys)];
      L.tooltip({ permanent: true, direction: "top", className: "callout" + (mapMode === "indoor" ? " light" : ""), offset: [0, -6] })
        .setLatLng(ll(c[0], c[1])).setContent(`${dry.length} stop${dry.length > 1 ? "s" : ""} need${dry.length > 1 ? "" : "s"} water`).addTo(G.callouts);
    }
    if (farm.home && !running) {
      L.marker(ll(farm.home[0], farm.home[1]), { interactive: false, icon: L.divIcon({ className: "", iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="glowdot" style="background:#2FAE6F;--glow:rgba(47,174,111,.75)"></div>' }) }).addTo(G.callouts);
      L.tooltip({ permanent: true, direction: "bottom", className: "callout" + (mapMode === "indoor" ? " light" : ""), offset: [0, 14] })
        .setLatLng(ll(farm.home[0], farm.home[1])).setContent("Start point").addTo(G.callouts);
    }
  }

  function drawEdit() {
    G.edit.clearLayers();
    if (!draft.length) return;
    const pts = draft.map((q) => ll(q[0], q[1]));
    const col = tool === "nogo" ? "#E5484D" : tool === "route" ? "#fff" : "#2FAE6F";
    L.polyline(pts, { color: col, weight: tool === "route" ? 4 : 3, interactive: false }).addTo(G.edit);
    pts.forEach((p, i) => L.circleMarker(p, { radius: i ? 5 : 7, color: "#181A1C", fillColor: "#fff", fillOpacity: 1, weight: 2.5, interactive: false }).addTo(G.edit));
  }

  // ------------------------------------------------------------ editing
  const HINTS = {
    boundary: "Tap each corner of the field, then Finish",
    nogo: "Tap the corners of the no-go zone, then Finish. Tap inside a zone to delete it",
    route: "Tap along the path the rover should drive, in order",
    stop: "Tap the route line to add a stop; tap a stop to remove it",
    home: "Tap where the rover starts",
  };
  function setTool(t) {
    if (tool === t) t = null;
    tool = t; draft = []; homeA = null;
    document.querySelectorAll("#toolbar button[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === tool));
    $("edit-hint").classList.toggle("hidden", !tool);
    $("edit-finish").classList.toggle("hidden", !["boundary", "nogo", "route"].includes(tool));
    const tb = tool && document.querySelector(`#toolbar button[data-tool="${tool}"]`);
    $("tb-cur-t").textContent = tb ? tb.textContent : "Edit map";
    $("toolbar").classList.toggle("editing", !!tool); openToolbar(false);
    if (tool) { $("edit-hint-txt").textContent = HINTS[tool]; if (phone()) setSheet("peek"); }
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
      farm.points = P.renumber(farm.points); markDirty();
    } else if (tool === "home") {
      if (!homeA) { homeA = q; $("edit-hint-txt").textContent = "Now tap the direction the rover faces"; farm.home = [q[0], q[1], farm.home ? farm.home[2] : 0]; markDirty(); }
      else {
        const h = (Math.atan2(q[0] - homeA[0], q[1] - homeA[1]) * 180 / Math.PI + 360) % 360;
        farm.home = [homeA[0], homeA[1], Math.round(h)]; markDirty(); setTool(null); toast("Start point set");
      }
    }
  }
  function onMapMove(e) {
    if (!["boundary", "nogo", "route"].includes(tool) || !draft.length) return;
    drawEdit();
    const last = draft[draft.length - 1];
    L.polyline([ll(last[0], last[1]), e.latlng], { color: "#fff", weight: 2, dashArray: "4 4", interactive: false }).addTo(G.edit);
  }
  function finishShape() {
    if (tool === "route") {
      if (draft.length < 2) return toast("Tap at least 2 points along the route");
      farm.path = draft; farm.points = []; draft = []; markDirty(); setTool(null);
      return toast("Route drawn. Next: place sample stops on it");
    }
    if (draft.length < 3) return toast("Need at least 3 corners");
    if (tool === "boundary") farm.boundary = draft; else farm.nogo.push(draft);
    const t = tool; draft = []; markDirty(); setTool(null);
    toast(t === "boundary" ? "Field outline set. Next: draw the route or fill it with rows" : "No-go zone added");
  }

  // ------------------------------------------------------------ farm view
  function farmStats() {
    if (document.activeElement !== $("f-name")) $("f-name").value = farm.name;
    $("f-mode").value = farm.mode;
    const a = farm.boundary.length >= 3 ? Math.abs(P.area(farm.boundary)) : 0;
    $("f-area").textContent = a ? (a > 5000 ? (a / 10000).toFixed(2) + " ha" : a.toFixed(0) + " m²") : "--";
    $("f-npts").textContent = farm.points.length;
    $("f-len").textContent = farm.path.length >= 2 ? fmt(farm.routeLength, indoor() ? 1 : 0, " m") : "--";
    const speed = 0.5 * ((S && S.cfg && S.cfg.cruise_pct) || 40) / 100 * 0.8;
    const eta = farm.path.length >= 2 ? farm.routeLength / speed + farm.points.length * ($("m-sample").checked ? 55 : 2) : 0;
    $("f-eta").textContent = eta ? mmss(eta) : "--";
    $("farm-dirty").textContent = dirty ? "unsaved changes" : farm.id ? "saved" : "";
    $("indoor-rect").classList.toggle("hidden", !indoor());
    $("drop").classList.toggle("hidden", indoor());
    $("indoor-pose").classList.toggle("hidden", !indoor());
    $("s-space").value = farm.stopSpacing; $("s-space-v").textContent = farm.stopSpacing;
    $("z-space").value = farm.rowSpacing; $("z-space-v").textContent = farm.rowSpacing;
    $("z-angle").value = farm.rowAngle;
    const warn = [];
    if (farm.path.length >= 2 && P.crossesNogo(farm.path, farm.nogo)) warn.push("The route crosses a no-go zone.");
    if (farm.path.length >= 2 && P.leavesField(farm.path, farm.boundary)) warn.push("The route leaves the field outline; the rover will stop there.");
    $("route-warn").textContent = warn.join(" ");
    $("route-warn").classList.toggle("hidden", !warn.length);
    $("farm-name").textContent = farm.name || "New farm";
  }
  function loadFarm(d) {
    farm = Object.assign(blankFarm(d.mode || "outdoor"), JSON.parse(JSON.stringify(d)));
    dirty = false; trail = []; userMoved = false;
    if (mapMode !== farm.mode) buildMap(farm.mode); else { drawFarm(); fitFarm(); setTimeout(() => { map.invalidateSize(); fitFarm(); }, 150); }
  }
  async function refreshFarms() {
    try {
      const r = await get("api/farms"); farms = r.farms || [];
      const sel = $("farm-select");
      sel.innerHTML = (r.active ? "" : '<option value="">No farm selected</option>') +
        farms.map((f) => `<option value="${esc(f.id)}" data-sub="${f.mode === "indoor" ? "Indoor · grid" : "Outdoor · RTK"}">${esc(f.name)}</option>`).join("");
      sel.value = r.active || "";
      $("farm-list").innerHTML = farms.map((f) => `<div class="farm-item ${f.id === r.active ? "on" : ""}">
        <b>${esc(f.name)}</b><span class="fi-meta"><span class="tag ${f.mode === "indoor" ? "in" : ""}">${f.mode === "indoor" ? "Indoor" : "Outdoor"}</span><span class="note">${esc(f.points)} stops</span>${f.id === r.active ? '<span class="note">· in use</span>' : ""}</span>
        <span class="fi-act">${f.id === r.active ? "" : `<button class="btn soft sm" data-act="${esc(f.id)}">Use</button><button class="btn soft sm" data-del="${esc(f.id)}">Delete</button>`}</span></div>`).join("") ||
        '<p class="note">No saved farms yet.</p>';
    } catch (e) { /* server not ready */ }
  }
  let discardArmed = 0;
  function confirmDiscard() {
    if (Date.now() - discardArmed < 4000) return true;
    discardArmed = Date.now(); toast("Unsaved farm changes. Tap again to discard them"); return false;
  }
  async function activate(id) {
    if (dirty && !confirmDiscard()) { $("farm-select").value = farm.id || ""; return; }
    const r = await post("api/farm/activate", { id });
    if (!r.ok) return toast(r.msg || "Could not switch farm");
    dirty = false; seenFarmRev = -1; await refreshFarms();
  }
  async function importFile(file) {
    try {
      const r = P.importMap(await file.text(), file.name);
      farm = Object.assign(blankFarm("outdoor"), { name: r.name || "Imported farm", origin: r.origin, boundary: r.boundary, nogo: r.nogo, path: r.path, points: r.points });
      buildMap("outdoor"); markDirty(); fitFarm();
      toast(`Imported: ${r.boundary.length ? "outline, " : ""}${r.nogo.length} no-go zone(s), ${r.path.length ? "route line, " : "no route line, "}${r.points.length} stop(s)`);
    } catch (e) { toast(e.message); }
  }
  function initFarmView() {
    $("f-name").oninput = (e) => { farm.name = e.target.value; dirty = true; farmStats(); };
    $("f-mode").onchange = (e) => {
      if (farm.boundary.length) toast("Site type changed: outline and route cleared");
      const name = farm.name; farm = blankFarm(e.target.value); farm.name = name; dirty = true;
      buildMap(farm.mode); drawFarm();
    };
    $("f-file").onchange = () => $("f-file").files[0] && importFile($("f-file").files[0]);
    const drop = $("drop");
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); e.dataTransfer.files[0] && importFile(e.dataTransfer.files[0]); });
    $("r-make").onclick = () => {
      const w = +$("r-w").value, l = +$("r-l").value;
      if (!(w > 0 && l > 0)) return toast("Enter width and length in metres");
      farm.boundary = [[0, 0], [w, 0], [w, l], [0, l]]; farm.points = []; farm.nogo = []; farm.path = [];
      farm.home = [0.4, 0.4, 0]; markDirty(); fitFarm();
      toast("Rectangle made. The start point is in the bottom-left corner, facing up");
    };
    $("z-space").oninput = (e) => ($("z-space-v").textContent = e.target.value);
    $("s-space").oninput = (e) => ($("s-space-v").textContent = e.target.value);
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
      if (farm.boundary.length < 3) return toast("A farm needs a field outline: it is the rover’s safety fence");
      if (farm.path.length < 2) return toast("Draw the route line first");
      if (!farm.name) farm.name = indoor() ? "Indoor course" : "New farm";
      farm.route = P.buildLegs(farm.path, farm.points); farm.routeLength = P.length(farm.path);
      if (indoor() && !farm.home) farm.home = [farm.boundary[0][0] + 0.4, farm.boundary[0][1] + 0.4, 0];
      const r = await post("api/farm", { ...farm, activate: true });
      if (!r.ok) return toast(r.msg || "Save failed");
      farm.id = r.id; dirty = false; seenFarmRev = -1; await refreshFarms(); farmStats();
      toast("Farm saved and active");
    };
    $("f-new").onclick = () => {
      if (dirty && !confirmDiscard()) return;
      farm = blankFarm(farm.mode); dirty = true; drawFarm(); fitFarm();
      toast("New farm: draw the outline or import a map file");
    };
    $("f-export").onclick = () => {
      if (farm.boundary.length < 3) return toast("Nothing to export yet");
      if (backend) return toast("Export saves a file when the app runs on the rover");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([P.exportGeoJSON(farm)], { type: "application/geo+json" }));
      a.download = (farm.name || "farm").replace(/[^\w-]+/g, "_") + ".geojson"; a.click();
    };
    $("pose-set").onclick = async () => {
      if (!farm.home) return toast("Set the start point first");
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
    document.querySelectorAll("#toolbar button[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
    $("edit-finish").onclick = finishShape;
    $("edit-cancel").onclick = () => setTool(null);
  }

  // ------------------------------------------------------------ render
  function status(id, txt, cls) { const c = $(id); c.className = "status " + (cls || "") + (c.classList.contains("hide-sm") ? " hide-sm" : ""); c.lastElementChild.textContent = txt; }
  const ORDER = ["LOWERING", "SETTLING", "READING", "DOSING", "SOAKING", "VERIFYING", "RAISING", "DONE"];
  function badge(id, txt, cls) { const b = $(id); b.className = "badge " + (cls || ""); b.lastChild.textContent = txt; }

  function render(s) {
    S = s;
    $("simbanner").classList.toggle("hidden", !s.sim);
    const p = s.pico || {}, nv = s.nav || {}, pose = s.pose || {}, g = s.gps || {};
    if (s.farm_rev !== seenFarmRev) {
      seenFarmRev = s.farm_rev;
      if (!dirty) get("api/farm").then((d) => { if (d && d.id) loadFarm(d); else if (!map) buildMap("outdoor"); }).catch(() => {});
      refreshFarms();
    }
    // header
    document.body.classList.toggle("sim", !!s.sim);
    if (indoor()) status("c-pos", pose.valid ? "Odometry" : "Set start", pose.valid ? "ok" : "warn");
    else status("c-pos", g.quality === 4 ? (phone() ? "RTK" : `RTK fixed · ${g.sats} sats`) : g.quality === 5 ? "RTK float" : g.quality ? "GPS only" : "No GPS", g.quality === 4 ? "ok" : g.quality ? "warn" : "bad");
    status("c-arm", !s.pico_online ? "Link down" : p.fault ? "Fault" : p.armed ? "Armed" : "Disarmed", !s.pico_online || p.fault ? "bad" : p.armed ? "ok" : "warn");
    const pct = p.vbat ? Math.max(0, Math.min(100, (p.vbat - 9.9) / (12.6 - 9.9) * 100)) : null;
    status("c-bat", pct === null ? "Battery" : `Battery ${pct.toFixed(0)} %`, pct === null ? "" : pct > 30 ? "ok" : pct > 12 ? "warn" : "bad");
    const fault = !s.pico_online ? "Rover link lost: motors are stopped" : p.fault ? `Fault: ${p.fault}. Fix it, then press ARM on the rover.` : nv.state === "ABORTED" && /boundary/.test(nv.reason) ? "Mission stopped: the rover left the field outline" : "";
    $("fault-banner").textContent = fault; $("fault-banner").classList.toggle("hidden", !fault);

    // rover on map
    if (map) {
      let pos = null;
      if (pose.valid && s.farm_id && s.farm_id === farm.id) pos = ll(pose.x, pose.y);
      else if (mapMode === "outdoor" && g.lat) pos = [g.lat, g.lon];
      if (pos) {
        if (!G.rover.hasLayer(rover)) {
          rover.addTo(G.rover);
          rover.bindTooltip("", { permanent: true, direction: "right", className: "callout" + (mapMode === "indoor" ? " light" : ""), offset: [18, 0] });
        }
        rover.setLatLng(pos);
        const el = document.getElementById("rov"); if (el) el.style.transform = `rotate(${pose.heading || 0}deg)`;
        const so = s.soil, running = ["DRIVING", "SAMPLING"].includes(nv.state);
        rover.setTooltipContent(running ? `Rover · ${nv.state === "SAMPLING" ? "sampling " + nv.target : "to " + (nv.target === "END" ? "end" : nv.target)}${so && so.moisture != null && nv.state === "SAMPLING" ? " · " + fmt(so.moisture) + " %" : ""}` : "Rover");
        const last = trail[trail.length - 1];
        if (!last || map.distance(last, pos) > (mapMode === "indoor" ? 0.1 : 0.5)) {
          trail.push(pos); if (trail.length > 800) trail.shift();
          G.trail.clearLayers(); L.polyline(trail, { color: "#FFD54A", weight: 2.5, opacity: 0.7, interactive: false }).addTo(G.trail);
        }
        if (follow && running) map.panTo(pos, { animate: true });
      }
    }
    drawPoints();
    renderMission(s); renderSoil(s); renderSystem(s); fillNtrip(s);
    const c = s.cycle || {};
    if (c.result && c.result.id && c.result.id !== lastSampleId) { lastSampleId = c.result.id; loadSamples(); }
  }

  function renderMission(s) {
    const p = s.pico || {}, nv = s.nav || {}, c = s.cycle || {};
    const running = ["DRIVING", "SAMPLING"].includes(nv.state);
    const done = (nv.done || []).filter((d) => d !== "END").length, skipped = (nv.skipped || []).length;
    $("m-done").textContent = done;
    $("m-left").textContent = Math.max(0, farm.points.length - done - skipped);
    const sb = $("m-start");
    sb.textContent = running ? "Pause mission" : nv.state === "PAUSED" ? "Resume mission" : "Start mission";
    sb.className = "btn " + (running ? "warn" : "dark");
    $("m-abort").disabled = !(running || nv.state === "PAUSED");
    const label = { IDLE: "Ready", DRIVING: `Driving to ${nv.target === "END" ? "the end of the route" : "stop " + nv.target}`, SAMPLING: `Sampling stop ${nv.target}`, PAUSED: "Paused", DONE: "Mission complete", ABORTED: "Mission stopped" }[nv.state] || nv.state;
    $("m-state").textContent = label;
    $("m-reason").textContent = (nv.reason ? "· " + nv.reason : "") + (nv.elapsed ? ` · ${mmss(nv.elapsed)} elapsed` : "") + (!farm.path.length ? "· draw a route in Farm first" : "");
    $("s-route").textContent = farm.path.length >= 2 ? fmt(farm.routeLength, indoor() ? 1 : 0) : "--";
    const pct = p.vbat ? Math.max(0, Math.min(100, (p.vbat - 9.9) / (12.6 - 9.9) * 100)) : null;
    $("s-bat").textContent = pct === null ? "--" : pct.toFixed(0);
    const a = farm.boundary.length >= 3 ? Math.abs(P.area(farm.boundary)) : 0;
    $("s-area").textContent = a ? (a > 5000 ? (a / 10000).toFixed(2) : a.toFixed(0)) : "--";
    $("s-area-u").textContent = a > 5000 ? "ha" : "m²";
    const water = farmSamples().reduce((t, x) => t + (x.dose_ml || 0), 0);
    $("s-water").textContent = water.toFixed(0);
    // cycle
    const at = ORDER.indexOf(c.state);
    document.querySelectorAll("#steps li").forEach((li) => {
      const i = ORDER.indexOf(li.dataset.s), now = li.dataset.s === c.state || (c.state === "SOAKING" && li.dataset.s === "VERIFYING");
      li.className = now ? "now" : (at > i || c.state === "DONE") ? "done" : "";
    });
    $("step-txt").textContent = c.state === "IDLE" ? "Ready" : c.step || c.state;
    $("cycle-where").textContent = nv.state === "SAMPLING" ? `at stop ${nv.target}` : "manual";
    const cyRun = !["IDLE", "DONE", "ABORTED"].includes(c.state);
    $("btn-cycle").textContent = cyRun ? "Abort sampling" : "Sample here once";
    // activity tiles
    if (c.state === "DOSING") badge("act-dose-b", "Dosing", "run"); else badge("act-dose-b", water > 0 ? "Done" : "Waiting", water > 0 ? "ok" : "");
    $("act-dose-s").textContent = `${water.toFixed(0)} ml so far`;
    if (cyRun) badge("act-sample-b", "In progress", "run"); else badge("act-sample-b", done ? "Done" : "Waiting", done ? "ok" : "");
    const last = farmSamples()[0];
    $("act-sample-s").textContent = cyRun ? (c.step || "") : last ? `last: ${last.point_id || "manual"} · ${fmt(last.moisture)} %` : "no stop yet";
    const rb = { DRIVING: ["Driving", "run"], SAMPLING: ["Running", "run"], PAUSED: ["Paused", "run"], DONE: ["Complete", "ok"], ABORTED: ["Stopped", "bad"] }[nv.state] || ["Waiting", ""];
    badge("act-route-b", rb[0], rb[1]);
    $("act-route-s").textContent = farm.path.length >= 2 ? `${done} of ${farm.points.length} stops` : "no route yet";
    // telemetry
    const pose = s.pose || {};
    $("t-head").textContent = pose.valid ? fmt(pose.heading, 0, "°") : "--";
    $("t-trk").textContent = p.trk ? `${p.trk[0]} / ${p.trk[1]}` : "--";
    $("t-sonar").textContent = p.sonar === null || p.sonar === undefined ? "sensor?" : p.sonar >= 9 ? "clear" : fmt(p.sonar, 2, " m");
    $("t-amps").textContent = fmt(p.amps, 2, " A");
    const posn = p.probe_mm !== undefined ? p.probe_mm / 100 : p.lim_dn ? 1 : p.lim_up ? 0 : 0.5;
    $("probe").style.top = (posn * 70) + "px";
    // hero + climate + index
    const so = s.soil, d = s.derived || {}, crop = s.crop;
    if (so && so.moisture != null) {
      $("hero-where").textContent = (so.point_id ? `stop ${so.point_id}` : "last reading") + (s.cycle && s.cycle.state === "READING" ? " · live" : "");
      const set = (k, w, txt) => { $("hb-" + k).style.width = Math.max(0, Math.min(100, w)) + "%"; $("hv-" + k).textContent = txt; };
      set("moist", so.moisture / 50 * 100, fmt(so.moisture, 1, " %"));
      set("ph", (so.ph - 3) / 6 * 100, fmt(so.ph, 1));
      set("ec", so.ec / 3000 * 100, fmt(so.ec / 1000, 2, " mS/cm"));
      set("temp", so.soil_temp / 40 * 100, fmt(so.soil_temp, 1, " °C"));
    }
    if (crop) {
      Object.assign($("hb-moist-band").style, { left: crop.moist[0] * 2 + "%", width: (crop.moist[1] - crop.moist[0]) * 2 + "%" });
      Object.assign($("hb-ph-band").style, { left: (crop.ph[0] - 3) / 6 * 100 + "%", width: (crop.ph[1] - crop.ph[0]) / 6 * 100 + "%" });
    }
    const w = s.weather || {};
    $("e-t").textContent = fmt(w.air_temp, 1, "°");
    $("e-rh").textContent = fmt(w.rh, 0, " %"); $("e-dp").textContent = fmt(d.dew_point, 1, "°"); $("e-vpd").textContent = fmt(d.vpd, 2);
    $("e-mark").style.left = Math.max(2, Math.min(98, (w.air_temp || 0) / 40 * 100)) + "%";
    $("e-warm").style.left = (25 / 40 * 100) + "%";
    const idx = d.soil_index;
    $("idx").textContent = idx ?? "--";
    $("ring-fg").style.strokeDashoffset = 251 - (idx || 0) / 100 * 251;
    $("ring-fg").style.stroke = idx == null ? "var(--green)" : idx >= 75 ? "var(--green)" : idx >= 50 ? "var(--amber)" : "var(--coral)";
    const parts = d.index_parts || {};
    const worst = Object.entries(parts).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1])[0];
    $("idx-note").textContent = idx == null ? "Run a sampling cycle to score the soil." :
      worst && worst[1] < 90 ? `${crop ? crop.name : "Crop"} profile. ${{ moisture: "Moisture", ph: "pH", ec: "Salinity", temp: "Soil temperature" }[worst[0]]} pulls it down.` : `${crop ? crop.name : "Crop"} profile. All four readings in range.`;
  }

  function renderSoil(s) {
    const d = s.derived || {}, crop = s.crop;
    // stop picker
    const fs = farmSamples(), all = fs.length ? fs : samples;
    const sig = all.map((x) => x.id).join(",");
    if ($("sd-pick").dataset.sig !== sig) {
      $("sd-pick").dataset.sig = sig;
      $("sd-pick").innerHTML = '<option value="latest">Latest reading</option>' + all.map((x) => `<option value="${x.id}">${esc(x.point_id || "Manual")} · ${new Date(x.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${fmt(x.moisture)} %</option>`).join("");
    }
    if (document.activeElement !== $("sd-pick")) $("sd-pick").value = all.some((x) => String(x.id) === sdChoice) ? sdChoice : "latest";
    const sel = sdChoice !== "latest" && all.find((x) => String(x.id) === sdChoice);
    const so = sel || s.soil;
    const live = !sel && s.cycle && !["IDLE", "DONE", "ABORTED"].includes(s.cycle.state);
    $("sd-live").classList.toggle("hidden", !live);
    if (so && so.moisture != null) {
      $("sd-title").textContent = so.point_id ? `Stop ${so.point_id}` : "Manual reading";
      $("sd-meta").textContent = `${crop ? crop.name : ""}${so.ts || so.t ? " · " + new Date((so.ts || so.t) * 1000).toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }) : ""}${so.status && so.status !== "ok" ? " · " + so.status : ""}`;
      $("sd-moist").textContent = fmt(so.moisture, 1, " %");
      const [lo, hi] = crop ? crop.moist : [0, 100];
      const mn = $("sd-moist-n");
      mn.textContent = so.moisture < lo ? `below target ${lo}–${hi} %` : so.moisture > hi ? `above target ${lo}–${hi} %` : `in target ${lo}–${hi} %`;
      mn.className = so.moisture < lo ? "low" : so.moisture > hi ? "high" : "good";
      const idx = so.soil_index ?? d.soil_index;
      $("sd-idx").textContent = idx ?? "--";
      const inn = $("sd-idx-n"); inn.textContent = idx == null ? "" : idx >= 75 ? `good for ${crop ? crop.name.toLowerCase() : "this crop"}` : idx >= 50 ? "fair" : "poor"; inn.className = idx >= 75 ? "good" : idx >= 50 ? "low" : "high";
      $("sd-ph").textContent = fmt(so.ph, 1);
      $("sd-ph-n").textContent = crop ? (so.ph < crop.ph[0] ? "too acidic" : so.ph > crop.ph[1] ? "too alkaline" : "in range") : "";
      $("sd-ec").textContent = fmt(so.ec, 0);
      $("sd-ec-n").textContent = so.ec / 1000 < 2 ? "non-saline" : "saline";
      $("sd-temp").textContent = fmt(so.soil_temp, 1, " °C");
      const plan = d.water, dose = so.dose_ml != null ? so.dose_ml : null;
      const need = sel ? (dose || 0) : plan ? (plan.needs_water ? plan.dose_ml_applied : 0) : 0;
      $("sd-dose-t").textContent = dose != null ? `${fmt(dose, 0)} ml injected` : need ? `${fmt(need, 0)} ml recommended` : "none needed";
      $("sd-dose-bar").style.width = dose != null && need ? "100%" : dose ? "100%" : "0";
      $("sd-delta").textContent = so.moisture_after != null ? `+${fmt(so.moisture_after - so.moisture, 1)} points after dosing` : "";
    }
    // bars along the route
    const lp = latestByPoint(), order = [...farm.points].sort((a, b) => a.s - b.s);
    const lo = crop ? crop.moist[0] : 25, curId = so && so.point_id;
    let bars = order.length ? order.map((p) => ({ name: p.id, s: lp[p.id] })) : samples.slice(0, 12).reverse().map((x) => ({ name: x.point_id || "#" + x.id, s: x }));
    if (bars.length > 16) { const i = Math.max(0, bars.findIndex((b) => b.name === curId)); const st = Math.max(0, Math.min(bars.length - 12, i - 6)); bars = bars.slice(st, st + 12); }
    $("sd-bars").innerHTML = bars.map((b) => pillHtml(b.name, b.s, lo, b.name === curId)).join("") || '<p class="note">No stops yet.</p>';
    // crop plan
    const sel2 = $("crop");
    if (!sel2.options.length) Object.entries(s.crops).forEach(([k, n]) => sel2.add(new Option(n, k)));
    if (document.activeElement !== sel2) sel2.value = s.cfg.crop;
    if (d.water) {
      $("w-target").textContent = fmt(d.water.target_pct, 0, " %"); $("w-def").textContent = fmt(d.water.deficit_mm, 1, " mm");
      $("w-dose").textContent = d.water.needs_water ? fmt(d.water.dose_ml_applied, 0, " ml") + (d.water.capped ? " (max)" : "") : "none";
    }
    if (crop) $("how-assume").textContent = `Current assumptions: ${crop.name}, target ${crop.moist[0]}–${crop.moist[1]} % moisture, pH ${crop.ph[0]}–${crop.ph[1]}, EC up to ${crop.ec_max} µS/cm, root depth ${crop.root_mm} mm, wetted area ${s.cfg.wetted_area_m2} m², max dose ${s.cfg.max_dose_ml} ml.`;
  }
  function pillHtml(name, s, lo, cur) {
    const v = s ? s.moisture : null, after = s ? s.moisture_after : null;
    const h = (x) => Math.max(4, Math.min(100, x / 50 * 100));
    const cls = cur ? "cur" : v != null && v < lo && !(after >= lo) ? "dry" : "";
    return `<div class="pill" title="${esc(name)}: ${v == null ? "not sampled" : fmt(v) + " %"}"><div class="bar">${after != null ? `<div class="after" style="height:${h(after)}%"></div>` : ""}${v != null ? `<div class="val ${cls}" style="height:${h(v)}%"></div>` : ""}</div><span class="${cur ? "cur" : ""}">${esc(name)}</span></div>`;
  }

  function renderSystem(s) {
    const dv = s.devices || {}, p = s.pico || {}, g = s.gps || {}, pose = s.pose || {};
    const row = (n, ok, v) => `<li><span><i class="dot ${ok ? "ok" : ""}"></i>${esc(n)}</span><span class="v">${esc(v ?? "")}</span></li>`;
    $("sys").innerHTML =
      row("Pico H controller", s.pico_online, p.fw || dv.pico) +
      row("Soil probe SEN0604", !dv.soil_error && dv.soil, dv.soil_error || dv.soil) +
      row("RTK GNSS (ZED-F9P)", g.quality === 4, g.quality ? `${{ 4: "RTK fixed", 5: "RTK float", 2: "DGPS" }[g.quality] || "GPS"} · ${g.sats} sats` : dv.gps || "not found") +
      row("RTK corrections", dv.ntrip && ["connected", "simulated"].includes(dv.ntrip.status), dv.ntrip ? dv.ntrip.status + (dv.ntrip.age_s != null ? ` · ${dv.ntrip.age_s} s ago` : "") : "--") +
      row("Compass BNO085", dv.imu, dv.imu ? "ok" : "missing") +
      row("Wheel encoders", Array.isArray(p.enc), Array.isArray(p.enc) ? `${p.enc[0]} / ${p.enc[1]}` : "no data") +
      row("Weather BME280", dv.bme280, dv.bme280 ? "I2C 0x76" : "missing") +
      row("Current sensor", p.ina, p.ina ? "INA219" : "missing") +
      row("Obstacle sonar", p.sonar !== null && p.sonar !== undefined, p.sonar === null ? "no echo" : "ok") +
      row("Position", pose.valid, pose.valid ? `${pose.source} · x ${fmt(pose.x)} y ${fmt(pose.y)} m` : "not set");
    if (view === "system") {
      const lines = [...(s.pico_events || []).map((e) => ({ t: e.t, msg: "[pico] " + e.msg })), ...(s.log || [])].sort((a, b) => b.t - a.t).slice(0, 30);
      $("log").innerHTML = lines.map((l) => `${new Date(l.t * 1000).toLocaleTimeString()}  ${esc(l.msg)}`).join("<br>");
    }
  }
  let ntripFilled = false;
  function fillNtrip(s) {
    const n = (s.cfg && s.cfg.ntrip) || {}, dv = s.devices || {};
    $("ntrip-status").textContent = dv.ntrip ? dv.ntrip.status : "--";
    if (ntripFilled) return; ntripFilled = true;
    $("n-host").value = n.host || ""; $("n-port").value = n.port || 2101; $("n-mount").value = n.mount || ""; $("n-user").value = n.user || "";
  }

  async function loadSamples() {
    try { samples = await get("api/samples"); } catch (e) { return; }
    $("rows").innerHTML = samples.map((s) => `<tr><td>${s.id}</td><td>${esc(s.point_id || "manual")}</td><td>${new Date(s.ts * 1000).toLocaleTimeString()}</td>
      <td class="r">${fmt(s.moisture)}</td><td class="r">${fmt(s.ph)}</td><td class="r">${fmt(s.ec, 0)}</td><td class="r">${fmt(s.soil_temp)}</td>
      <td class="r">${esc(s.soil_index ?? "--")}</td><td class="r">${fmt(s.dose_ml, 0)}</td><td class="r">${fmt(s.moisture_after)}</td><td>${esc(s.status)}</td></tr>`).join("") ||
      '<tr><td colspan="11">No samples yet.</td></tr>';
    const lo = S && S.crop ? S.crop.moist[0] : 25;
    $("data-bars").innerHTML = samples.slice(0, 20).reverse().map((x) => pillHtml(x.point_id || "#" + x.id, x, lo, false)).join("") || '<p class="note">No samples yet.</p>';
    ptSig = ""; drawPoints();
  }

  // ------------------------------------------------------------ joystick
  function initJoy() {
    const cv = $("joy"), g = cv.getContext("2d"), R = 84;
    let active = false, jx = 0, jy = 0, timer = null;
    function draw() {
      g.clearRect(0, 0, 168, 168); g.strokeStyle = "#E3E6EA"; g.lineWidth = 1.5;
      [28, 56].forEach((r) => { g.beginPath(); g.arc(R, R, r, 0, 7); g.stroke(); });
      g.fillStyle = active ? "#181A1C" : "#9AA0A6"; g.beginPath(); g.arc(R + jx * 56, R + jy * 56, 26, 0, 7); g.fill();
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
    draw();
  }

  // ------------------------------------------------------------ wiring
  function setView(v) {
    view = v;
    document.querySelectorAll(".rail button").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
    document.querySelectorAll(".view").forEach((el) => el.classList.toggle("hidden", el.id !== "view-" + v));
    $("toolbar").classList.toggle("hidden", v !== "farm");
    if (v !== "farm") setTool(null);
    $("panel-scroll").scrollTop = 0;
    if (phone() && sheet === "peek") setSheet("half");
    try { localStorage.setItem("tn-view", v); } catch (e) {}
    if (S) render(S);
  }
  // ------------------------------------------------------------ layer pill (map colour)
  const LAYER_NAMES = { moisture: "Moisture", ph: "pH", ec: "Salinity", index: "Soil Index" };
  function initLayerPill() {
    const box = $("layer-pick"), cur = $("lp-cur");
    const mark = () => {
      $("lp-cur-t").textContent = LAYER_NAMES[layer];
      box.querySelectorAll(".lp-opts button").forEach((b) => b.classList.toggle("cur", b.dataset.l === layer));
    };
    const open = (o) => { if (o) closeExpanders(box); box.classList.toggle("open", o); cur.setAttribute("aria-expanded", o); };
    box._close = () => open(false);
    cur.onclick = () => open(!box.classList.contains("open"));
    box.querySelectorAll(".lp-opts button").forEach((b) => (b.onclick = () => {
      layer = b.dataset.l; mark(); open(false); ptSig = ""; drawPoints(); updateRamp();
    }));
    mark();
  }


  // ------------------------------------------------------------ slide-open pickers
  // Every <select> becomes a button that IS the panel: tap it and the other
  // choices slide out underneath; tap it again to slide them back. The hidden
  // native <select> stays the source of truth, so .value / onchange keep working.
  function closeExpanders(except) {
    document.querySelectorAll(".dd.open, .layer-pick.open, .toolbar.open").forEach((el) => {
      if (except && except.nodeType && el.contains(except)) return;
      if (el === except) return;
      el._close && el._close();
    });
  }
  function openToolbar(o) {
    const t = $("toolbar");
    if (o) { closeExpanders(t); if (phone() && sheet !== "peek") setSheet("peek"); }   // keep the list clear of the sheet
    t.classList.toggle("open", o); $("tb-cur").setAttribute("aria-expanded", o);
  }
  const CHECK = '<svg class="dd-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  function enhanceSelect(sel) {
    if (sel._dd) return;
    const dd = document.createElement("div");
    dd.className = "dd" + (sel.dataset.dd ? " " + sel.dataset.dd : "");
    dd.innerHTML = '<button type="button" class="dd-cur" aria-haspopup="listbox" aria-expanded="false"><span class="dd-t"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button><div class="dd-opts"><div class="dd-in" role="listbox"></div></div>';
    sel.after(dd); sel.classList.add("dd-native"); sel._dd = dd;
    const cur = dd.querySelector(".dd-cur"), inner = dd.querySelector(".dd-in");
    const sync = () => {
      const o = sel.options[sel.selectedIndex];
      dd.querySelector(".dd-t").textContent = o ? o.textContent : "";
      const html = [...sel.options].map((x) => `<button type="button" role="option" data-v="${esc(x.value)}" aria-selected="${x.selected}" class="${x.selected ? "cur" : ""}"><span>${esc(x.textContent)}${x.dataset.sub ? `<small>${esc(x.dataset.sub)}</small>` : ""}</span>${x.selected ? CHECK : ""}</button>`).join("");
      if (inner.innerHTML !== html) inner.innerHTML = html;   // no churn while the list is open
      dd.classList.toggle("single", sel.options.length < 2);
    };
    const open = (o) => {
      if (o && sel.options.length < 2) o = false;
      if (o) closeExpanders(dd);
      dd.classList.toggle("open", o); cur.setAttribute("aria-expanded", o);
      if (o && phone() && dd.closest("#panel")) {
        if (sheet !== "full") setSheet("full");
        setTimeout(() => dd.scrollIntoView({ block: "nearest", behavior: "smooth" }), 330);
      }
    };
    dd._close = () => open(false);
    cur.onclick = () => open(!dd.classList.contains("open"));
    inner.onclick = (e) => {
      const b = e.target.closest("button[data-v]"); if (!b) return;
      open(false);
      if (b.dataset.v === sel.value) return;
      sel.value = b.dataset.v;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    };
    // keep the button in step when code sets .value or rewrites the options
    const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    Object.defineProperty(sel, "value", { configurable: true, get() { return d.get.call(this); }, set(v) { d.set.call(this, v); sync(); } });
    new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true });
    sync();
  }

  // ------------------------------------------------------------ bottom sheet (phone)
  // Three resting heights: peek (mission buttons only), half, full. Drag the
  // top bar, or anywhere on the sheet while it is not full; tap the bar to toggle.
  let sheet = "peek";
  function sheetSnaps() {
    const vh = window.innerHeight, topBar = document.body.classList.contains("sim") ? 120 : 96;
    return { peek: 188, half: Math.round(vh * 0.5), full: Math.max(300, vh - topBar - 96) };
  }
  function setSheet(name) {
    if (!phone()) return;
    sheet = name;
    const p = $("panel");
    p.style.setProperty("--sheet-h", sheetSnaps()[name] + "px");
    p.classList.toggle("full", name === "full");
    document.body.classList.toggle("sheet-full", name === "full");
    if (name !== "full") closeExpanders();
    if (name !== "full") $("panel-scroll").scrollTop = 0;
  }
  function initSheet() {
    const p = $("panel");
    let startY = 0, startH = 0, lastY = 0, lastT = 0, vel = 0, dragging = false, armed = false, fromHandle = false;
    const skip = (t) => t.closest("input, select, textarea, canvas, .acts, label.tog, .dd");
    p.addEventListener("pointerdown", (e) => {
      if (!phone()) return;
      fromHandle = !!e.target.closest(".sheet-top");
      if (!fromHandle && (sheet === "full" || skip(e.target))) return;
      armed = true; dragging = false;
      startY = lastY = e.clientY; lastT = e.timeStamp; startH = p.getBoundingClientRect().height; vel = 0;
    });
    window.addEventListener("pointermove", (e) => {
      if (!armed) return;
      const dy = e.clientY - startY;
      if (!dragging && Math.abs(dy) > 8) { dragging = true; p.classList.add("dragging"); try { p.setPointerCapture(e.pointerId); } catch (x) {} }
      if (!dragging) return;
      const sn = sheetSnaps();
      const h = Math.max(sn.peek - 40, Math.min(sn.full + 20, startH - dy));
      p.style.setProperty("--sheet-h", h + "px");
      vel = (e.clientY - lastY) / Math.max(1, e.timeStamp - lastT); lastY = e.clientY; lastT = e.timeStamp;
    });
    const end = () => {
      if (!armed) return;
      armed = false;
      if (!dragging) { if (fromHandle) setSheet(sheet === "peek" ? "half" : "peek"); return; }
      dragging = false; p.classList.remove("dragging");
      const h = p.getBoundingClientRect().height, sn = sheetSnaps();
      let target = Object.entries(sn).sort((a, b) => Math.abs(a[1] - h) - Math.abs(b[1] - h))[0][0];
      if (vel < -0.5) target = h < sn.half ? "half" : "full";       // quick flick up
      if (vel > 0.5) target = h > sn.half ? "half" : "peek";        // quick flick down
      setSheet(target);
      const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      p.addEventListener("click", stop, { capture: true, once: true }); // a drag is not a tap
      setTimeout(() => p.removeEventListener("click", stop, true), 300);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("resize", () => setSheet(phone() ? sheet : "peek"));
  }

  function initUI() {
    document.querySelectorAll(".rail button").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
    $("btn-stop").onclick = () => { post("api/stop"); toast("STOP sent. The red E-stop on the rover cuts motor power"); };
    $("m-start").onclick = async () => {
      const st = S && S.nav && S.nav.state;
      if (["DRIVING", "SAMPLING"].includes(st)) return post("api/mission", { action: "pause" });
      if (dirty) return toast("Save the farm first (Farm view)");
      const r = await post("api/mission", { action: st === "PAUSED" ? "resume" : "start", sample: $("m-sample").checked });
      toast(r.ok ? (st === "PAUSED" ? "Mission resumed" : "Mission started") : r.msg);
    };
    $("m-abort").onclick = () => post("api/mission", { action: "abort" });
    $("btn-cycle").onclick = async () => {
      const c = S && S.cycle, run = c && !["IDLE", "DONE", "ABORTED"].includes(c.state);
      if (run) return post("api/cycle", { abort: true });
      const r = await post("api/cycle", { auto_dose: $("autodose").checked });
      toast(r.ok ? "Sampling started" : "Not started: " + r.msg);
    };
    $("p-up").onclick = () => post("api/probe", { action: "up" });
    $("p-down").onclick = () => post("api/probe", { action: "down" });
    $("p-stop").onclick = () => post("api/probe", { action: "stop" });
    $("pump-10").onclick = () => { post("api/pump", { ml: 10 }); toast("Dosing 10 ml"); };
    $("crop").onchange = (e) => post("api/config", { crop: e.target.value });
    $("autodose").onchange = (e) => post("api/config", { auto_dose: e.target.checked });
    $("m-sample").onchange = farmStats;
    $("sd-pick").onchange = (e) => { sdChoice = e.target.value; if (S) renderSoil(S); };
    initLayerPill();
    document.querySelectorAll("select").forEach(enhanceSelect);
    $("tb-cur").onclick = () => openToolbar(!$("toolbar").classList.contains("open"));
    $("toolbar")._close = () => openToolbar(false);
    document.addEventListener("pointerdown", (e) => closeExpanders(e.target), true);
    $("map-max").onclick = () => { document.querySelector(".work").classList.toggle("maxmap"); setTimeout(() => map && map.invalidateSize(), 50); };
    $("zoom-in").onclick = () => map && map.zoomIn();
    $("zoom-out").onclick = () => map && map.zoomOut();
    $("map-center").onclick = () => { follow = true; if (map && G.rover && G.rover.hasLayer(rover)) map.panTo(rover.getLatLng()); else fitFarm(); };
    initSheet();
    $("n-save").onclick = async () => {
      await post("api/ntrip", { host: $("n-host").value, port: +$("n-port").value || 2101, mount: $("n-mount").value, user: $("n-user").value, password: $("n-pass").value });
      $("n-pass").value = ""; toast("RTK correction settings saved");
    };
    document.querySelectorAll(".act").forEach((el) => {   // real photos: put dosing.jpg / sampling.jpg / route.jpg in static/photos/
      const img = new Image(); img.onload = () => { el.style.backgroundImage = `url(${img.src})`; };
      img.src = `photos/${el.dataset.photo}.jpg`;
    });
    updateRamp();
    try { const v = localStorage.getItem("tn-view"); if (v && $("view-" + v)) setView(v); } catch (e) {}
    if ("serviceWorker" in navigator && window.isSecureContext && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  async function boot() {
    initUI(); initJoy(); initFarmView();
    try { await get("api/state"); }
    catch (e) {
      backend = new window.MockBackend();
      $("csv").removeAttribute("href");
      $("csv").onclick = (ev) => { ev.preventDefault(); toast("CSV export works on the rover"); };
    }
    if (!map) buildMap("outdoor");
    if (phone()) setSheet("peek");
    // refit the field whenever the map area changes size, until the user moves the map
    new ResizeObserver(() => { if (!map) return; map.invalidateSize(); if (!userMoved) fitFarm(); }).observe($("map"));
    const tick = async () => { try { render(await get("api/state")); } catch (e) { console.error("render", e); status("c-arm", "Server down", "bad"); } setTimeout(tick, 300); };
    tick(); loadSamples(); setInterval(loadSamples, 5000);
  }
  window.addEventListener("load", boot);
})();
