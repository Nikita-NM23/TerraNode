/* TerraNode route tools (browser side; the rover follows the result).
   Geometry in metres: x east, y north of the farm origin.

   A farm route is a LINE the operator draws (or imports, or generates as a
   zig-zag over the field). Sample stops sit on that line. The rover follows
   the line exactly (RTK) and runs a sampling cycle at each stop.

   importMap(text, filename) -> {origin, boundary, nogo, path, points}
   zigzag(boundary, spacing, angleDeg, margin) -> path
   stopsEvery(path, spacing, offset) -> points
   snap(path, x, y) -> {s, x, y, d}       nearest point on the line
   buildLegs(path, points) -> route legs for the rover (densified)
*/
window.Planner = (() => {
  const M = 111320;
  const toXY = (lat, lon, o) => [(lon - o[1]) * M * Math.cos(o[0] * Math.PI / 180), (lat - o[0]) * M];
  const toLL = (x, y, o) => [o[0] + y / M, o[1] + x / (M * Math.cos(o[0] * Math.PI / 180))];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const area = (p) => p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0) / 2;
  const r2 = (v) => Math.round(v * 100) / 100;

  function inPoly(x, y, p) {
    let ins = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i], [xj, yj] = p[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  }
  function cross(a, b, c, d) {
    const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  }

  // ---------------------------------------------------------------- line tools
  function length(path) { let s = 0; for (let i = 1; i < path.length; i++) s += dist(path[i - 1], path[i]); return s; }
  function snap(path, x, y) {
    let best = { d: Infinity }, acc = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
      const t = L2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)) : 0;
      const px = a[0] + t * dx, py = a[1] + t * dy, d = Math.hypot(x - px, y - py);
      if (d < best.d) best = { d, s: acc + t * L, x: px, y: py };
      acc += L;
    }
    return best;
  }
  function pointAt(path, s) {
    let acc = 0;
    for (let i = 1; i < path.length; i++) {
      const L = dist(path[i - 1], path[i]);
      if (acc + L >= s) { const t = L ? (s - acc) / L : 0; return [path[i - 1][0] + t * (path[i][0] - path[i - 1][0]), path[i - 1][1] + t * (path[i][1] - path[i - 1][1])]; }
      acc += L;
    }
    return path[path.length - 1];
  }
  function stopsEvery(path, spacing, offset = spacing) {
    const L = length(path), out = [];
    for (let s = Math.min(offset, L), n = 1; s <= L + 1e-6; s += spacing, n++) {
      const [x, y] = pointAt(path, s); out.push({ id: "S" + n, x: r2(x), y: r2(y), s: r2(s) });
    }
    return out;
  }
  function renumber(points) { return points.sort((a, b) => a.s - b.s).map((p, i) => ({ ...p, id: "S" + (i + 1) })); }

  // vertices every `step` metres, each with its distance along the line
  function densify(path, step = 0.25) {
    const out = [[path[0][0], path[0][1], 0]]; let acc = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], L = dist(a, b), n = Math.max(1, Math.ceil(L / step));
      for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, acc + L * k / n]);
      acc += L;
    }
    return out;
  }
  // split the line into legs that end at each stop; the last leg runs to the end of the line
  function buildLegs(path, points) {
    if (path.length < 2) return [];
    const D = densify(path, 0.25), stops = [...points].sort((a, b) => a.s - b.s), legs = [];
    let k = 1, prevS = 0;
    stops.forEach((p) => {
      const leg = [];
      while (k < D.length && D[k][2] < p.s - 0.05) { if (D[k][2] > prevS + 0.05) leg.push([r2(D[k][0]), r2(D[k][1])]); k++; }
      leg.push([p.x, p.y]); legs.push({ id: p.id, path: leg, sample: true }); prevS = p.s;
    });
    const tail = D.slice(k).filter((q) => q[2] > prevS + 0.05).map((q) => [r2(q[0]), r2(q[1])]);
    if (tail.length) legs.push({ id: "END", path: tail, sample: false });
    return legs;
  }
  function crossesNogo(path, nogo) {
    for (const z of nogo) {
      if (path.some((q) => inPoly(q[0], q[1], z))) return true;
      for (let i = 1; i < path.length; i++) for (let j = 0; j < z.length; j++) if (cross(path[i - 1], path[i], z[j], z[(j + 1) % z.length])) return true;
    }
    return false;
  }
  function leavesField(path, boundary) {
    if (boundary.length < 3) return false;
    return densify(path, 0.5).some((q) => !inPoly(q[0], q[1], boundary));
  }

  // ---------------------------------------------------------------- zig-zag rows
  // Parallel rows across the field at `spacing` metres, rows running at angleDeg
  // (0 = rows run north-south), joined end to end like a tractor pass.
  function zigzag(boundary, spacing, angleDeg, margin) {
    const a = angleDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const rot = (q) => [q[0] * c - q[1] * s, q[0] * s + q[1] * c];
    const back = (q) => [q[0] * c + q[1] * s, -q[0] * s + q[1] * c];
    const P = boundary.map(rot);                    // in this frame rows run along y
    const xs = P.map((q) => q[0]), x0 = Math.min(...xs) + margin, x1 = Math.max(...xs) - margin;
    const rows = [];
    for (let x = x0; x <= x1 + 1e-6; x += spacing) {
      const ys = [];
      for (let i = 0; i < P.length; i++) {
        const p = P[i], q = P[(i + 1) % P.length];
        if ((p[0] <= x) !== (q[0] <= x)) ys.push(p[1] + (x - p[0]) / (q[0] - p[0]) * (q[1] - p[1]));
      }
      ys.sort((u, v) => u - v);
      if (ys.length >= 2 && ys[ys.length - 1] - ys[0] > 2 * margin) rows.push([x, ys[0] + margin, ys[ys.length - 1] - margin]);
    }
    const path = [];
    rows.forEach(([x, ya, yb], i) => { const pair = i % 2 ? [[x, yb], [x, ya]] : [[x, ya], [x, yb]]; path.push(...pair); });
    return path.map(back).map((q) => [r2(q[0]), r2(q[1])]);
  }

  // ---------------------------------------------------------------- import / export
  function parseCoords(str) {
    return str.trim().split(/\s+/).map((t) => t.split(",").map(Number)).filter((c) => c.length >= 2 && !isNaN(c[0]) && !isNaN(c[1]));
  }
  function importMap(text, filename = "") {
    const polys = [], lines = [], pts = [];
    const isKml = /\.kml$/i.test(filename) || /<kml/i.test(text);
    if (isKml) {
      const doc = new DOMParser().parseFromString(text, "application/xml");
      if (doc.querySelector("parsererror")) throw new Error("Could not read the KML file");
      doc.querySelectorAll("Placemark").forEach((pm) => {
        const name = (pm.querySelector("name")?.textContent || "").trim();
        pm.querySelectorAll("Polygon").forEach((pg) => {
          const outer = pg.querySelector("outerBoundaryIs coordinates");
          if (outer) polys.push({ name, ring: parseCoords(outer.textContent) });
          pg.querySelectorAll("innerBoundaryIs coordinates").forEach((c) => polys.push({ name: "hole", ring: parseCoords(c.textContent), hole: true }));
        });
        pm.querySelectorAll("LineString coordinates").forEach((c) => lines.push({ name, line: parseCoords(c.textContent) }));
        pm.querySelectorAll("Point coordinates").forEach((c) => { const q = parseCoords(c.textContent)[0]; if (q) pts.push({ name, c: q }); });
      });
    } else {
      let g;
      try { g = JSON.parse(text); } catch (e) { throw new Error("File is neither GeoJSON nor KML"); }
      const feats = g.type === "FeatureCollection" ? g.features : g.type === "Feature" ? [g] : [{ type: "Feature", geometry: g, properties: {} }];
      feats.forEach((f) => {
        const geom = f.geometry || {}, pr = f.properties || {}, name = pr.name || pr.role || "";
        const addPoly = (rings) => rings.forEach((r, i) => polys.push({ name: i ? "hole" : name, role: pr.role, ring: r, hole: i > 0 }));
        if (geom.type === "Polygon") addPoly(geom.coordinates);
        else if (geom.type === "MultiPolygon") geom.coordinates.forEach(addPoly);
        else if (geom.type === "LineString") lines.push({ name, line: geom.coordinates });
        else if (geom.type === "MultiLineString") geom.coordinates.forEach((l) => lines.push({ name, line: l }));
        else if (geom.type === "Point") pts.push({ name, c: geom.coordinates });
      });
    }
    if (!polys.length && !lines.length) throw new Error("No field outline or route line found in the file");
    const big = polys.filter((p) => !p.hole && p.role !== "nogo").reduce((a, b) => (!a || Math.abs(area(b.ring)) > Math.abs(area(a.ring)) ? b : a), null);
    const first = big ? big.ring[0] : lines[0].line[0];
    const origin = [first[1], first[0]];
    const conv = (r) => r.map((c) => toXY(c[1], c[0], origin).map(r2));
    let boundary = big ? conv(big.ring) : [];
    if (boundary.length > 2 && dist(boundary[0], boundary[boundary.length - 1]) < 0.01) boundary.pop();
    const nogo = polys.filter((p) => p !== big).map((p) => { const r = conv(p.ring); if (dist(r[0], r[r.length - 1]) < 0.01) r.pop(); return r; }).filter((r) => r.length >= 3);
    const path = lines.length ? conv(lines.reduce((a, b) => (length(conv(b.line)) > length(conv(a.line)) ? b : a)).line) : [];
    let points = [];
    if (path.length >= 2) points = renumber(pts.map((p) => { const [x, y] = toXY(p.c[1], p.c[0], origin); const sn = snap(path, x, y); return { id: "", x: r2(sn.x), y: r2(sn.y), s: r2(sn.s) }; }));
    return { origin, boundary, nogo, path, points, name: (big && big.name) || filename.replace(/\.[^.]+$/, "") };
  }
  function exportGeoJSON(farm) {
    const ll = (q) => farm.origin ? toLL(q[0], q[1], farm.origin).reverse() : [q[0], q[1]];
    const f = [];
    if (farm.boundary.length >= 3) f.push({ type: "Feature", properties: { name: farm.name, role: "boundary" }, geometry: { type: "Polygon", coordinates: [[...farm.boundary.map(ll), ll(farm.boundary[0])]] } });
    (farm.nogo || []).forEach((p, i) => f.push({ type: "Feature", properties: { name: "No-go " + (i + 1), role: "nogo" }, geometry: { type: "Polygon", coordinates: [[...p.map(ll), ll(p[0])]] } }));
    if ((farm.path || []).length >= 2) f.push({ type: "Feature", properties: { name: "Route", role: "route" }, geometry: { type: "LineString", coordinates: farm.path.map(ll) } });
    (farm.points || []).forEach((p) => f.push({ type: "Feature", properties: { name: p.id, role: "stop" }, geometry: { type: "Point", coordinates: ll([p.x, p.y]) } }));
    return JSON.stringify({ type: "FeatureCollection", features: f }, null, 1);
  }

  return { importMap, exportGeoJSON, zigzag, stopsEvery, snap, renumber, buildLegs, length, crossesNogo, leavesField, toXY, toLL, inPoly, area };
})();
