/* AeroPlus route cross-section (GRAMET style).
 *
 * Shared by AeroPlus Weather and AeroPlus Flightplan.
 *   Gramet.route(points, opts)   -> sample positions every few NM along the great circle
 *   Gramet.load(route, opts)     -> model data for every sample at the time the aircraft passes it
 *   Gramet.draw(canvas, data)    -> the picture
 *   Gramet.table(data)           -> HTML table with wind/temperature/groundspeed at the cruise level
 *
 * Data source
 *   Today: Open-Meteo, GFS model on pressure levels (demo; commercial use needs an Open-Meteo plan),
 *   and only airports and coordinates in the route.
 *   Later: two AeroPlusAPI functions on the Servoy server. Set Gramet.API to the AeroPlusAPI address
 *   (and Gramet.creds when the app has a login); nothing else changes.
 *
 *   POST {API}routeExpand   - turn a route string into points, using the AeroPlus waypoint database
 *   { "route":"EHAM NIK LFLB" }
 *   -> { "points":[ {"id":"EHAM","type":"AD","lat":52.3086,"lon":4.7639},
 *                   {"id":"NIK","type":"VOR","lat":51.16,"lon":4.18}, ... ],
 *        "unknown":[ ], "airac":"2613" }
 *   Same name in several places: take the one nearest to the previous point. Airways (e.g. UL607) may be expanded
 *   into their points when the entry and exit points are given.
 *
 *   POST {API}routeProfile  - GFS from our own GRIB files for points along the route
 *   { "points":[{"lat":52.31,"lon":4.76}, ...], "from":"2026-12-14T15:00Z", "to":"2026-12-14T21:00Z",
 *     "levels":[1000,975,...,150] }
 *   -> { "model":"GFS 2026121412", "times":["2026-12-14T15:00Z", ...],          // hourly
 *        "points":[ { "elev":-3,                                                // terrain, metres
 *                     "cape":[..per time..], "precip":[..mm/h per time..],
 *                     "levels":{ "850":{"z":[m..],"t":[°C..],"rh":[%..],"cc":[%..],"ws":[kt..],"wd":[°..]}, ... } },
 *                   ... ] }
 *   That is exactly the shape loadOpenMeteo() builds below.
 *   Both calls send the usual AeroPlusAPI body (username, password, device_token) when Gramet.creds is set.
 */
(function () {
  const G = {};
  G.API = null;                          // e.g. "https://www.aeroplus.nl/AeroPlus/servoy-service/rest_ws/AeroPlusAPI/"
  G.creds = null;                        // {username, password} when the app has a login
  G.LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150];
  const R = 3440.065, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

  /* ---------- geometry ---------- */
  function distNM(a, b) {
    const p1 = rad(a.lat), p2 = rad(b.lat), dp = p2 - p1, dl = rad(b.lon - a.lon);
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function course(a, b) {
    const p1 = rad(a.lat), p2 = rad(b.lat), dl = rad(b.lon - a.lon);
    return (deg(Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl))) + 360) % 360;
  }
  function interp(a, b, f) {
    const d = distNM(a, b) / R; if (d < 1e-9) return { lat: a.lat, lon: a.lon };
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const p1 = rad(a.lat), l1 = rad(a.lon), p2 = rad(b.lat), l2 = rad(b.lon);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    return { lat: deg(Math.atan2(z, Math.hypot(x, y))), lon: deg(Math.atan2(y, x)) };
  }
  G.distNM = distNM;

  /* Parse a route string. lookup(id) returns {lat,lon,name} for an airport or navaid, or null.
     Accepts ICAO codes, DCT, and coordinates like 5230N00445E or 52N005E. */
  G.parse = function (text, lookup) {
    const out = [], bad = [];
    text.toUpperCase().split(/[\s,;>\-–]+/).filter(Boolean).forEach(t => {
      if (t === "DCT") return;
      let m = t.match(/^(\d{2})(\d{2})?([NS])(\d{3})(\d{2})?([EW])$/);
      if (m) {
        let lat = +m[1] + (+m[2] || 0) / 60, lon = +m[4] + (+m[5] || 0) / 60;
        if (m[3] === "S") lat = -lat; if (m[6] === "W") lon = -lon;
        out.push({ id: t, lat, lon }); return;
      }
      const s = lookup(t); if (s) out.push({ id: t, lat: s.lat, lon: s.lon, name: s.name }); else bad.push(t);
    });
    return { points: out, bad };
  };

  /* Sample positions along the route: about 45-70 columns. */
  G.route = function (wps) {
    const legs = []; let total = 0;
    for (let i = 0; i < wps.length - 1; i++) { const d = distNM(wps[i], wps[i + 1]); legs.push(d); total += d; }
    const step = Math.max(4, total / 60);
    const pts = []; let acc = 0;
    for (let i = 0; i < legs.length; i++) {
      const n = Math.max(1, Math.round(legs[i] / step)), crs = course(wps[i], wps[i + 1]);
      for (let k = 0; k < n; k++) {
        const p = interp(wps[i], wps[i + 1], k / n);
        pts.push({ lat: p.lat, lon: p.lon, d: acc + legs[i] * k / n, crs, wp: k === 0 ? wps[i].id : null });
      }
      acc += legs[i];
    }
    const last = wps[wps.length - 1];
    pts.push({ lat: last.lat, lon: last.lon, d: total, crs: legs.length ? course(wps[wps.length - 2], last) : 0, wp: last.id });
    return { wps, pts, total };
  };

  /* ---------- data ---------- */
  const iso = d => d.toISOString().slice(0, 13) + ":00";
  const CACHE = new Map(); // same request again within 30 minutes: no new call
  G.LIMIT_MSG = "Open-Meteo's free hourly limit for this connection has been reached. Try again within the hour.";
  async function getJSON(u, opt) {
    const hit = !opt && CACHE.get(u); if (hit && Date.now() - hit.at < 30 * 60e3) return hit.j;
    let err; for (let i = 0; i < 2; i++) {
      try { const r = await fetch(u, opt);
        if (r.ok) { const j = await r.json(); if (!opt) CACHE.set(u, { at: Date.now(), j }); return j; }
        err = new Error("HTTP " + r.status); if (r.status === 429) { err.limit = true; err.message = G.LIMIT_MSG; throw err; }
      } catch (e) { if (e.limit) throw e; err = e; }
      await new Promise(r => setTimeout(r, 700));
    } throw err;
  }
  /* Open-Meteo counts every location (and every 10 variables) as a call, with an hourly limit per connection.
     So fetch at most MAX_FETCH points along the route and interpolate the samples in between. */
  G.MAX_FETCH = 16;
  async function loadOpenMeteo(all, from, to) {
    const n = all.length, m = Math.min(n, G.MAX_FETCH), idx = [];
    for (let k = 0; k < m; k++) { const i = Math.round(k * (n - 1) / Math.max(1, m - 1)); if (idx[idx.length - 1] !== i) idx.push(i); }
    const raw = await loadOpenMeteoAt(idx.map(i => all[i]), from, to);
    if (idx.length === n) return raw;
    const mixArr = (a, b, f) => a && b ? a.map((v, k) => v == null ? b[k] : b[k] == null ? v : v + (b[k] - v) * f) : (a || b);
    const points = all.map((p, i) => {
      let j = 0; while (j < idx.length - 2 && idx[j + 1] < i) j++;
      const ia = idx[j], ib = idx[Math.min(idx.length - 1, j + 1)], A = raw.points[j], B = raw.points[Math.min(idx.length - 1, j + 1)];
      const f = ib > ia ? (all[i].d - all[ia].d) / Math.max(1e-6, all[ib].d - all[ia].d) : 0;
      if (f <= 0) return A; if (f >= 1) return B;
      const L = {}; G.LEVELS.forEach(lv => { const a = A.levels[lv], b = B.levels[lv];
        L[lv] = { z: mixArr(a.z, b.z, f), t: mixArr(a.t, b.t, f), rh: mixArr(a.rh, b.rh, f), cc: mixArr(a.cc, b.cc, f), ws: mixArr(a.ws, b.ws, f), wd: f < .5 ? a.wd : b.wd }; });
      return { elev: A.elev + (B.elev - A.elev) * f, cape: mixArr(A.cape, B.cape, f), precip: mixArr(A.precip, B.precip, f), levels: L };
    });
    return { ...raw, points };
  }
  async function loadOpenMeteoAt(pts, from, to) {
    const P = G.LEVELS, vars = [];
    P.forEach(p => vars.push(`temperature_${p}hPa`, `relative_humidity_${p}hPa`, `cloud_cover_${p}hPa`,
      `geopotential_height_${p}hPa`, `wind_speed_${p}hPa`, `wind_direction_${p}hPa`));
    vars.push("cape", "precipitation");
    const lat = pts.map(p => p.lat.toFixed(2)).join(","), lon = pts.map(p => p.lon.toFixed(2)).join(",");
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&models=gfs_seamless` +
      `&hourly=${vars.join(",")}&wind_speed_unit=kn&timezone=GMT&start_hour=${iso(from)}&end_hour=${iso(to)}`;
    let j = await getJSON(url); if (!Array.isArray(j)) j = [j];
    const out = { model: "GFS via Open-Meteo", times: j[0].hourly.time.map(t => new Date(t + "Z")), points: [] };
    j.forEach(r => {
      const h = r.hourly, L = {};
      P.forEach(p => L[p] = { z: h[`geopotential_height_${p}hPa`], t: h[`temperature_${p}hPa`], rh: h[`relative_humidity_${p}hPa`],
        cc: h[`cloud_cover_${p}hPa`], ws: h[`wind_speed_${p}hPa`], wd: h[`wind_direction_${p}hPa`] });
      out.points.push({ elev: r.elevation || 0, cape: h.cape, precip: h.precipitation, levels: L });
    });
    return out;
  }
  function post(fn, body) {
    const h = { "Content-Type": "application/json" }; let b = body;
    if (G.creds) { b = Object.assign({ username: G.creds.username, password: G.creds.password, device_token: "" }, body);
      h.Authorization = "Basic " + btoa(unescape(encodeURIComponent(G.creds.username + ":" + G.creds.password))); }
    return getJSON(G.API + fn, { method: "POST", headers: h, body: JSON.stringify(b) });
  }
  async function loadServer(pts, from, to) {
    const j = await post("routeProfile", { points: pts.map(p => ({ lat: +p.lat.toFixed(3), lon: +p.lon.toFixed(3) })), from: iso(from) + "Z", to: iso(to) + "Z", levels: G.LEVELS });
    j.times = j.times.map(t => new Date(t)); return j;
  }
  /* Route string -> points. With the AeroPlus server: all IFR waypoints, navaids and airways.
     Without it (or when it fails): airports from lookup() and coordinates only. */
  G.expand = async function (text, lookup) {
    if (G.API) {
      try {
        const j = await post("routeExpand", { route: text.toUpperCase() });
        if (j && Array.isArray(j.points)) return { points: j.points.map(p => ({ id: p.id, lat: +p.lat, lon: +p.lon, type: p.type })), bad: j.unknown || [], airac: j.airac };
      } catch (e) { /* fall back to local lookup */ }
    }
    return G.parse(text, lookup);
  };

  /* value of one variable at a point for time t (linear between hours) */
  function atTime(arr, times, t) {
    if (!arr) return null; const ms = +t;
    if (ms <= +times[0]) return arr[0]; const n = times.length - 1; if (ms >= +times[n]) return arr[n];
    const i = Math.min(n - 1, Math.floor((ms - times[0]) / 3600e3)), f = (ms - times[i]) / (times[i + 1] - times[i]);
    const a = arr[i], b = arr[i + 1]; if (a == null) return b; if (b == null) return a; return a + (b - a) * f;
  }
  function angAt(arr, times, t) { // wind direction: interpolate as vector
    const i = Math.max(0, Math.min(times.length - 1, Math.round((t - times[0]) / 3600e3))); return arr ? arr[i] : null;
  }

  /* Build one vertical profile per sample: levels sorted by height (ft) at the passing time. */
  function column(P, times, t) {
    const lv = G.LEVELS.map(p => {
      const L = P.levels[p]; if (!L || !L.z) return null;
      const z = atTime(L.z, times, t); if (z == null) return null;
      return { p, z: z * 3.281, t: atTime(L.t, times, t), rh: atTime(L.rh, times, t), cc: atTime(L.cc, times, t) || 0,
        ws: atTime(L.ws, times, t), wd: angAt(L.wd, times, t) };
    }).filter(Boolean).sort((a, b) => a.z - b.z);
    return { lv, elev: (P.elev || 0) * 3.281, cape: atTime(P.cape, times, t) || 0, precip: atTime(P.precip, times, t) || 0 };
  }
  function valAt(col, z, k) {
    const L = col.lv; if (!L.length) return null;
    if (z <= L[0].z) return L[0][k]; if (z >= L[L.length - 1].z) return L[L.length - 1][k];
    for (let i = 0; i < L.length - 1; i++) if (z <= L[i + 1].z) { const f = (z - L[i].z) / (L[i + 1].z - L[i].z); return L[i][k] + (L[i + 1][k] - L[i][k]) * f; }
  }
  function windAt(col, z) {
    const L = col.lv; let best = L[0];
    L.forEach(x => { if (Math.abs(x.z - z) < Math.abs(best.z - z)) best = x; });
    const u = valAt(col, z, "ws"); return { ws: u, wd: best.wd };
  }
  G.valAt = valAt;

  /* opts: {dep: Date, tas: kt, fl: flight level} */
  G.load = async function (route, opts) {
    const est = route.total / Math.max(60, opts.tas) * 3600e3;
    const from = new Date(Math.floor(+opts.dep / 3600e3) * 3600e3 - 3600e3);
    const to = new Date(Math.ceil((+opts.dep + est * 1.6) / 3600e3) * 3600e3 + 3600e3);
    const raw = G.API ? await loadServer(route.pts, from, to) : await loadOpenMeteo(route.pts, from, to);
    // times: first pass on TAS, second pass with the wind at the cruise level
    const zfl = opts.fl * 100; let t = +opts.dep;
    const cols = route.pts.map((p, i) => ({ ...p, time: new Date(+opts.dep + p.d / opts.tas * 3600e3) }));
    for (let i = 0; i < cols.length; i++) {
      if (i) {
        const c0 = column(raw.points[i - 1], raw.times, new Date(t)), w = windAt(c0, zfl);
        const head = (w.ws || 0) * Math.cos(rad((w.wd || 0) - cols[i - 1].crs));
        const gs = Math.max(40, opts.tas - head); cols[i - 1].gs = gs; cols[i - 1].wind = w;
        t += (cols[i].d - cols[i - 1].d) / gs * 3600e3;
      }
      cols[i].time = new Date(t); cols[i].col = column(raw.points[i], raw.times, cols[i].time);
    }
    const lastc = cols[cols.length - 1]; lastc.wind = windAt(lastc.col, zfl); lastc.gs = cols.length > 1 ? cols[cols.length - 2].gs : opts.tas;
    return { ...opts, route, cols, model: raw.model, run: raw.run, made: new Date(), ete: t - +opts.dep };
  };

  /* ---------- drawing ---------- */
  function noise(x, y) { // cheap value noise for puffy clouds
    const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return s - Math.floor(s);
  }
  function smooth(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = noise(xi, yi), b = noise(xi + 1, yi), c = noise(xi, yi + 1), d = noise(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const pad = n => String(n).padStart(2, "0"), hhmm = d => pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());

  G.draw = function (cv, D, o) {
    o = o || {};
    const dpr = Math.min(3, window.devicePixelRatio || 1), W = cv.clientWidth || 640, H = cv.clientHeight || 340;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const L0 = 40, R0 = 40, T0 = 30, B0 = 34, PW = W - L0 - R0, PH = H - T0 - B0;
    const top = D.top || (D.fl > 140 ? 40000 : 25000);
    const cols = D.cols, n = cols.length, total = D.route.total || 1;
    const X = d => L0 + d / total * PW, Y = z => T0 + PH - Math.max(0, z) / top * PH;

    // column lookup for any x (linear between samples)
    const colAt = x => { const d = (x - L0) / PW * total; let i = 0; while (i < n - 2 && cols[i + 1].d < d) i++;
      const a = cols[i], b = cols[Math.min(n - 1, i + 1)], f = b.d > a.d ? Math.max(0, Math.min(1, (d - a.d) / (b.d - a.d))) : 0; return [a.col, b.col, f]; };
    const v2 = (A, B, f, z, k) => { const a = valAt(A, z, k), b = valAt(B, z, k); return a == null ? b : b == null ? a : a + (b - a) * f; };

    // sky
    const sky = g.createLinearGradient(0, T0, 0, T0 + PH);
    sky.addColorStop(0, "#14295e"); sky.addColorStop(.55, "#2e57a6"); sky.addColorStop(1, "#6f98d8");
    g.fillStyle = sky; g.fillRect(L0, T0, PW, PH);

    // Clouds are drawn on their own layer and softened (fluffy edges, lit from above, darker with CAPE);
    // icing and precipitation go on a second, sharper layer on top so they stay readable.
    const nx = Math.ceil(PW), ny = Math.ceil(PH);
    const img = g.createImageData(nx, ny), dat = img.data, img2 = g.createImageData(nx, ny), dat2 = img2.data;
    const terr = [];
    const fbm = (x, z) => smooth(x / 26, z / 1300) * .45 + smooth(x / 11, z / 520) * .35 + smooth(x / 5, z / 240) * .2;
    for (let ix = 0; ix < nx; ix++) {
      const x = L0 + ix + .5, [A, B, f] = colAt(x), elev = A.elev + (B.elev - A.elev) * f;
      const pr = A.precip + (B.precip - A.precip) * f, cape = A.cape + (B.cape - A.cape) * f; terr[ix] = elev;
      const dark = Math.max(0, Math.min(1, (cape - 300) / 1700));
      let base = null;
      for (let iy = ny - 1; iy >= 0; iy -= 2) {
        const z = (ny - iy - .5) / PH * top; if (z < elev) continue;
        if ((v2(A, B, f, z, "cc") || 0) > 55) { base = z; break; }
      }
      for (let iy = 0; iy < ny; iy++) {
        const z = (ny - iy - .5) / PH * top; if (z < elev) continue;
        const cc = v2(A, B, f, z, "cc") || 0; let t = null, rh = 0;
        const k = (iy * nx + ix) * 4;
        if (cc > 10) {
          const amt = Math.max(0, Math.min(1, (cc - 15) / 60)), nz = fbm(x, z);
          const alpha = Math.max(0, Math.min(1, (amt * 1.3 - (1 - nz) * .8) * 1.6));
          if (alpha > 0) {
            // lit from above: brighter where there is little cloud just above, grey towards the base
            const above = v2(A, B, f, z + 900, "cc") || 0, lit = 1 - Math.min(1, above / 100) * .55;
            const sh = (205 + 50 * lit * (.7 + nz * .3)) * (1 - dark * .42);
            dat[k] = sh; dat[k + 1] = sh; dat[k + 2] = Math.min(255, sh + 10 + dark * 6); dat[k + 3] = alpha * 250;
          }
        }
        if (cc > 35 || pr > .15) { t = v2(A, B, f, z, "t"); rh = v2(A, B, f, z, "rh") || 0; }
        let r = 0, gg = 0, b = 0, a = 0;
        // icing: cloud between 0 and -20 °C
        if (t != null && t <= 0 && t >= -20 && (cc > 40 || rh > 88)) {
          const sev = (t > -12 ? 1 : .6) * Math.min(1, (Math.max(cc, (rh - 80) * 5) - 30) / 50);
          if (sev > 0) { r = 120; gg = 215; b = 135; a = .5 * sev * Math.min(1, (dat[k + 3] || 0) / 160); }
        }
        // precipitation streaks below the cloud base
        if (pr > .15 && base != null && z < base && (ix % 4 < 1)) {
          const pa = Math.min(.55, pr / 3 + .2), cold = t != null && t < 1;
          r = cold ? 255 : 160; gg = cold ? 255 : 195; b = 255; a = Math.max(a, pa);
        }
        if (a > 0) { dat2[k] = r; dat2[k + 1] = gg; dat2[k + 2] = b; dat2[k + 3] = a * 255; }
      }
    }
    // soften: shrink and enlarge again (works on every browser, unlike ctx.filter on older iOS)
    const soft = (im, div) => { const a = document.createElement("canvas"); a.width = nx; a.height = ny; a.getContext("2d").putImageData(im, 0, 0);
      const b = document.createElement("canvas"); b.width = Math.max(1, Math.round(nx / div)); b.height = Math.max(1, Math.round(ny / div));
      const bg = b.getContext("2d"); bg.imageSmoothingEnabled = true; bg.imageSmoothingQuality = "high"; bg.drawImage(a, 0, 0, b.width, b.height); return [a, b]; };
    const [cSharp, cSoft] = soft(img, 4), [, iSoft] = soft(img2, 3);
    g.save(); g.beginPath(); g.rect(L0, T0, PW, PH); g.clip();
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    g.globalAlpha = .9; g.drawImage(cSoft, L0, T0, PW, PH);    // soft, fluffy body and edges
    g.globalAlpha = .4; g.drawImage(cSharp, L0, T0, PW, PH);   // a little texture inside
    g.globalAlpha = 1; g.drawImage(iSoft, L0, T0, PW, PH);     // icing and precipitation
    g.restore();

    // CB / thunderstorm marks where CAPE is high and the column is cloudy
    g.font = "bold 13px -apple-system,sans-serif"; g.textAlign = "center";
    let lastCb = -99;
    cols.forEach((c, i) => {
      if (c.col.cape < 400) return; const x = X(c.d); if (x - lastCb < 34) return;
      let topz = 0; c.col.lv.forEach(l => { if (l.cc > 50) topz = Math.max(topz, l.z); }); if (!topz) return;
      lastCb = x; const y = Y(Math.min(topz, top * .95));
      g.fillStyle = "#e5484d"; g.fillText("⚡", x, y + 4); g.font = "bold 10px -apple-system,sans-serif"; g.fillText("CB", x, y + 16); g.font = "bold 13px -apple-system,sans-serif";
    });

    // isotherms 0 °C and -20 °C: icing is most likely in cloud between them
    const iso = (T, color, dash, label) => {
      g.strokeStyle = color; g.lineWidth = 1.8; g.setLineDash(dash); g.beginPath(); let started = false, lx = 0, ly = 0;
      for (let x = L0; x <= L0 + PW; x += 3) {
        const [A, B, f] = colAt(x); let zf = null;
        for (let z = 0; z < top; z += 100) { const t = v2(A, B, f, z, "t"); if (t != null && t <= T) { zf = z; break; } }
        if (zf == null) { started = false; continue; }
        const y = Y(zf); if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y); lx = x; ly = y;
      }
      g.stroke(); g.setLineDash([]);
      return [lx, ly];
    };
    const z0 = iso(0, "#ff4d4f", [6, 4]);
    iso(-20, "#ff9ff3", [6, 4]);
    // labels near the middle (−20 °C a little to the right so the two never sit on top of each other)
    [[0, "0°C", "#ff4d4f", .5], [-20, "−20°C", "#ff9ff3", .68]].forEach(([T, lab, col, fx]) => {
      const x = L0 + PW * fx, [A, B, f] = colAt(x);
      for (let z = 0; z < top; z += 100) { const t = v2(A, B, f, z, "t"); if (t != null && t <= T) { tag(g, x, Y(z), lab, col, T ? "#16181d" : "#fff"); break; } } });

    // tropopause (lapse rate below 2 °C/1000 m above 500 hPa)
    g.strokeStyle = "#c9b458"; g.setLineDash([3, 3]); g.lineWidth = 1.4; g.beginPath(); let tst = false, tropY = null;
    cols.forEach(c => {
      const L = c.col.lv; let zt = null;
      for (let i = 0; i < L.length - 1; i++) { if (L[i].p > 500) continue; const lap = (L[i].t - L[i + 1].t) / ((L[i + 1].z - L[i].z) / 3281); if (lap < 2) { zt = L[i].z; break; } }
      if (zt == null || zt > top) { tst = false; return; } const x = X(c.d), y = Y(zt); if (!tst) { g.moveTo(x, y); tst = true; } else g.lineTo(x, y); tropY = tropY == null ? [x, y] : tropY;
    });
    g.stroke(); g.setLineDash([]); if (tropY) tag(g, tropY[0] + 24, tropY[1], "Trop", "#c9b458");

    // terrain
    const tg = g.createLinearGradient(0, T0 + PH * .6, 0, T0 + PH); tg.addColorStop(0, "#d8cf8f"); tg.addColorStop(1, "#a39a5e");
    g.fillStyle = tg; g.beginPath(); g.moveTo(L0, T0 + PH);
    terr.forEach((e, ix) => g.lineTo(L0 + ix + .5, Y(e))); g.lineTo(L0 + PW, T0 + PH); g.closePath(); g.fill();
    g.strokeStyle = "#857b45"; g.lineWidth = 1; g.beginPath(); terr.forEach((e, ix) => ix ? g.lineTo(L0 + ix + .5, Y(e)) : g.moveTo(L0, Y(e))); g.stroke();

    // cruise level
    const yfl = Y(D.fl * 100); g.strokeStyle = "#ffd60a"; g.lineWidth = 2; g.beginPath(); g.moveTo(L0, yfl); g.lineTo(L0 + PW, yfl); g.stroke();
    tag(g, L0 + 30, yfl, "FL" + String(D.fl).padStart(3, "0"), "#ffd60a", "#16181d");

    // axes
    g.fillStyle = "#16181d"; g.font = "11px -apple-system,sans-serif"; g.textAlign = "right";
    const stepZ = top > 30000 ? 5000 : 5000;
    for (let z = 0; z <= top; z += stepZ) {
      const y = Y(z); g.fillText(z ? "FL" + String(z / 100).padStart(3, "0") : "SFC", L0 - 4, y + 4);
      if (z) { g.strokeStyle = "rgba(255,255,255,.18)"; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(L0, y); g.lineTo(L0 + PW, y); g.stroke(); g.setLineDash([]); }
    }
    g.textAlign = "left";
    for (let z = 0; z <= top; z += stepZ) g.fillText(z ? String(z / 100).padStart(3, "0") : "SFC", L0 + PW + 4, Y(z) + 4);
    // times on top, waypoints at the bottom
    g.textAlign = "center"; g.font = "11px -apple-system,sans-serif";
    const tickEvery = Math.max(1, Math.round(n / Math.max(3, Math.floor(PW / 70))));
    cols.forEach((c, i) => { if (i % tickEvery && i !== n - 1) return; const x = X(c.d);
      g.fillStyle = "#16181d"; g.fillText(hhmm(c.time), Math.max(L0 + 14, Math.min(L0 + PW - 14, x)), T0 - 8);
      g.strokeStyle = "rgba(255,255,255,.25)"; g.beginPath(); g.moveTo(x, T0); g.lineTo(x, T0 + 5); g.stroke(); });
    g.font = "bold 11px -apple-system,sans-serif";
    let lastWp = -99;
    cols.forEach(c => { if (!c.wp) return; const x = X(c.d); if (x - lastWp < 34 && c !== cols[n - 1]) return; lastWp = x;
      g.fillStyle = "#16181d"; g.fillText(c.wp, Math.max(L0 + 14, Math.min(L0 + PW - 14, x)), T0 + PH + 15);
      g.strokeStyle = "#16181d"; g.beginPath(); g.moveTo(x, T0 + PH); g.lineTo(x, T0 + PH + 4); g.stroke(); });
    g.font = "10px -apple-system,sans-serif"; g.fillStyle = "#6a7596";
    g.fillText(Math.round(total) + " NM · ETE " + Math.floor(D.ete / 3600e3) + ":" + pad(Math.round(D.ete / 60e3) % 60), L0 + PW / 2, T0 + PH + 29);
    g.strokeStyle = "#9aa8c2"; g.lineWidth = 1; g.strokeRect(L0, T0, PW, PH);
  };
  function tag(g, x, y, text, bg, fg) {
    g.font = "bold 10px -apple-system,sans-serif"; const w = g.measureText(text).width + 8;
    g.fillStyle = bg; g.beginPath(); g.roundRect ? g.roundRect(x - w / 2, y - 7, w, 14, 3) : g.rect(x - w / 2, y - 7, w, 14); g.fill();
    g.fillStyle = fg || "#fff"; g.textAlign = "center"; g.fillText(text, x, y + 3.5);
  }

  /* table along the route at the cruise level */
  G.table = function (D) {
    const n = D.cols.length, k = Math.min(9, n), idx = [];
    for (let i = 0; i < k; i++) idx.push(Math.round(i * (n - 1) / (k - 1)));
    const z = D.fl * 100, rows = idx.map(i => {
      const c = D.cols[i], w = windAt(c.col, z), t = valAt(c.col, z, "t"), cc = valAt(c.col, z, "cc"), rh = valAt(c.col, z, "rh");
      const ice = t != null && t <= 0 && t >= -20 && (cc > 40 || rh > 88);
      return { c, w, t, cc, ice };
    });
    const pad3 = v => String(Math.round(v)).padStart(3, "0");
    const cell = f => rows.map(f).map(v => `<td>${v}</td>`).join("");
    return `<table class="gtab"><tr><th>UTC</th>${cell(r => hhmm(r.c.time))}</tr>
      <tr><th>Pos</th>${cell(r => r.c.wp || Math.round(r.c.d) + "nm")}</tr>
      <tr><th>Wind</th>${cell(r => r.w.ws == null ? "–" : pad3(Math.round(r.w.wd / 10) * 10 || 360) + "/" + Math.round(r.w.ws))}</tr>
      <tr><th>Temp</th>${cell(r => r.t == null ? "–" : Math.round(r.t) + "°")}</tr>
      <tr><th>GS</th>${cell(r => Math.round(r.c.gs || D.tas))}</tr>
      <tr><th>Cloud</th>${cell(r => r.cc == null ? "–" : r.cc >= 80 ? "IMC" : r.cc >= 40 ? "BKN" : r.cc >= 15 ? "SCT" : "CLR")}</tr>
      <tr><th>Icing</th>${cell(r => r.ice ? '<b style="color:#1f9d57">Yes</b>' : "–")}</tr></table>`;
  };

  window.Gramet = G;
})();
