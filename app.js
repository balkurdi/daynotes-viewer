/* DayNotes viewer: reads the app's sync file (daynotes-sync.zip) and draws each day as it was written.
 * Read only. It asks Google for the drive.readonly permission, which cannot change or delete anything, and it
 * never sends the notes anywhere. Nothing of the notes is stored: they live in this tab until it is closed. */
(() => {
  "use strict";
  const W = 1000, PANEL_W = 400, FIRST_HOUR = 6, LAST_HOUR = 23, HOUR_COL = 120, CORNELL_SPLIT = 300;
  const MEET = [[0, "الموضوع"], [1, "الحضور"], [3, "النقاط والنقاش"], [13, "القرارات"], [19, "المهام والمسؤول"]];
  const MEET_TASKS = 19, OWNER_COL = 230;
  const MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
  const WEEK = ["السبت", "الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة"];
  const WD_BY_JS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
  const FONT = '"Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif';
  const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
  const SYNC_NAME = "daynotes-sync.zip";

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  const state = {
    days: new Map(),      // "yyyy-mm-dd" -> page
    images: new Map(),    // name -> zip entry
    imgCache: new Map(),  // name -> HTMLImageElement
    reminders: [],
    sel: null,
    month: null,          // {y, m} shown in the calendar
    personal: false,
    tab: "days",
    source: null,         // "drive" | "file"
    token: null, tokenAt: 0, tokenLife: 0,
    fileId: localStorage.getItem("dn.fileId") || "",
    loadedAt: 0,
  };

  // ---------- dates ----------
  const pad = (n) => String(n).padStart(2, "0");
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dateOf = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d, 12); };
  const todayKey = () => keyOf(new Date());
  const longDate = (k) => { const d = dateOf(k); return `${WD_BY_JS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
  let hijriFmt = null;
  try { hijriFmt = new Intl.DateTimeFormat("ar-SA-u-ca-islamic-umalqura-nu-latn", { day: "numeric", month: "long", year: "numeric" }); } catch (e) { }
  const hijri = (k) => { try { return hijriFmt ? hijriFmt.format(dateOf(k)).replace(/\s*هـ$/, "") : ""; } catch (e) { return ""; } };
  const shortDate = (k) => { const d = dateOf(k); return `${d.getDate()}/${d.getMonth() + 1}`; };

  // ---------- zip ----------
  function unzip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("الملف ليس ملف مزامنة صالحاً (zip)");
    const count = dv.getUint16(e + 10, true);
    let p = dv.getUint32(e + 16, true);
    const td = new TextDecoder(), out = new Map();
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const lo = dv.getUint32(p + 42, true);
      const name = td.decode(u8.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + xl + cl;
      const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      out.set(name, { method, data: u8.subarray(start, start + csize) });
    }
    return out;
  }
  async function inflate(entry) {
    if (entry.method === 0) return entry.data;
    if (entry.method !== 8) throw new Error("طريقة ضغط غير معروفة");
    const s = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  const asText = async (entry) => new TextDecoder().decode(await inflate(entry));

  // ---------- the day's page ----------
  function parseDay(o) {
    const line = +o.line || 50;
    const pg = { tpl: o.tpl | 0, line, h: +o.h || 2000, text: o.text || "", u: +o.u || 0, strokes: [], boxes: [], labels: [], images: [], tags: [] };
    for (const so of o.strokes || []) {
      const raw = so.p || ""; if (!raw) continue;
      const parts = raw.split(","); const n = parts.length - (parts.length % 2); if (n < 2) continue;
      const pts = new Float32Array(n);
      for (let i = 0; i < n; i++) pts[i] = (parseInt(parts[i], 10) || 0) / 10;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i + 1 < n; i += 2) { const x = pts[i], y = pts[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const w = +so.w || 3, c = (so.c == null ? -16777216 : so.c) >>> 0;
      pg.strokes.push({ pts, w, c, pv: !!so.pv, b: { l: x0 - w, t: y0 - w, r: x1 + w, bt: y1 + w }, hl: ((c >>> 24) & 255) < 255 });
    }
    for (const b of o.boxes || []) pg.boxes.push({ x: +b.x, y: +b.y, k: !!b.k, m: !!b.m, p: b.p | 0, d: b.d || "", s: !!b.s, pv: !!b.pv });
    for (const l of o.lbl || []) { const t = (l.t || "").trim(); if (t) pg.labels.push({ x: +l.x, y: +l.y, t, pv: !!l.pv }); }
    for (const im of o.img || []) { const f = im.f || ""; if (f && !f.includes("/")) pg.images.push({ f, x: +im.x, y: +im.y, w: +im.w || 300, h: +im.h || 200 }); }
    for (const t of o.tags || []) if (String(t).trim()) pg.tags.push(String(t).trim());
    // Writing on a personal task's line in the panel is personal too, as in the app.
    for (const b of pg.boxes) if (b.pv) for (const st of pg.strokes) {
      const cx = (st.b.l + st.b.r) / 2, cy = (st.b.t + st.b.bt) / 2;
      if (cx < PANEL_W && Math.abs(cy - b.y) < line * 0.6) st.pv = true;
    }
    pg.allTags = [...new Set([...pg.tags, ...[...pg.text.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]), ...pg.labels.map((l) => l.t.replace(/ /g, "_"))])];
    return pg;
  }

  /** What shows: personal writing only while «شخصي» is on, and then the work writing under the panel is set aside. */
  function shown(pg, personal) {
    const inPanel = (x) => x < PANEL_W;
    const keep = (pv, x) => personal ? (pv || !inPanel(x)) : !pv;
    return {
      strokes: pg.strokes.filter((s) => keep(s.pv, (s.b.l + s.b.r) / 2)),
      boxes: pg.boxes.filter((b) => keep(b.pv, b.x)),
      labels: pg.labels.filter((l) => keep(l.pv, l.x - pg.line)),
    };
  }

  const top = (line) => line * 2;
  const hoursEnd = (line) => top(line) + (LAST_HOUR - FIRST_HOUR + 1) * 2 * line;
  function pageHeight(pg) {
    let b = 0;
    for (const s of pg.strokes) b = Math.max(b, s.b.bt);
    for (const t of pg.boxes) b = Math.max(b, t.y + pg.line);
    for (const i of pg.images) b = Math.max(b, i.y + i.h);
    for (const l of pg.labels) b = Math.max(b, l.y + pg.line);
    let min = top(pg.line) + 10 * pg.line;
    if (pg.tpl === 2) min = hoursEnd(pg.line) + 2 * pg.line;
    if (pg.tpl === 3) min = top(pg.line) + (MEET_TASKS + 6) * pg.line;
    return Math.max(b + 2 * pg.line, min);
  }

  const argb = (c) => `rgba(${(c >>> 16) & 255},${(c >>> 8) & 255},${c & 255},${(((c >>> 24) & 255) / 255).toFixed(3)})`;

  function drawTemplate(c, pg, key, H) {
    const line = pg.line, t = top(line);
    const thin = "#8DB0D8", bold = "#3F6FA8", margin = "#E08A8A", label = "#3F6FA8";
    c.fillStyle = "#fff"; c.fillRect(0, 0, W, H);
    c.direction = "rtl"; c.textAlign = "right"; c.fillStyle = "#0040dd"; c.font = `bold 30px ${FONT}`;
    const hj = hijri(key);
    c.fillText(longDate(key) + (hj ? "   ·   " + hj : ""), W - 20, t - line * 0.55);
    const hEnd = hoursEnd(line);
    for (let k = 0, y = t; y <= H; k++, y += line) {
      let isBold = k === 0;
      if (pg.tpl === 1) isBold = k === 0 || k === 3;
      else if (pg.tpl === 2) isBold = k % 2 === 0 && y <= hEnd + 1;
      else if (pg.tpl === 3) isBold = k === 0 || MEET.some((m) => m[0] === k && k > 1);
      else if (pg.tpl === 4) isBold = k === 0 || k === 4;
      c.strokeStyle = isBold ? bold : thin; c.lineWidth = isBold ? 2.6 : 1.6;
      c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke();
    }
    const vline = (x, y0, y1, col, w) => { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y1); c.stroke(); };
    c.font = `17px ${FONT}`; c.fillStyle = label;
    if (pg.tpl === 0 || pg.tpl === 4) vline(W - 50, t, H, margin, 1.4);
    if (pg.tpl === 4) { c.textAlign = "right"; c.fillText("أهم 3 مهام اليوم", W - 60, t + 20); c.fillText("الملاحظات", W - 60, t + 4 * line + 20); }
    if (pg.tpl === 1) {
      const split = t + 3 * line; vline(CORNELL_SPLIT, split, H, bold, 2.6);
      c.textAlign = "right"; c.fillText("الملخص", W - 12, t + 20); c.fillText("الملاحظات", W - 12, split + 20);
      c.textAlign = "left"; c.fillText("أسئلة ومهام", 12, split + 20);
    }
    if (pg.tpl === 3) {
      c.textAlign = "right"; for (const [k0, name] of MEET) c.fillText(name, W - 12, t + k0 * line + 20);
      const ty = t + MEET_TASKS * line; vline(OWNER_COL, ty, H, margin, 1.4);
      c.textAlign = "left"; c.fillText("المسؤول", 12, ty + 20);
    }
    if (pg.tpl === 2) {
      vline(W - HOUR_COL, t, hEnd, bold, 2.6);
      c.font = `24px ${FONT}`; c.fillStyle = "#3F6FA8"; c.textAlign = "right"; c.direction = "ltr";
      for (let h = FIRST_HOUR; h <= LAST_HOUR; h++) c.fillText(`${pad(h)}:00`, W - 14, t + (h - FIRST_HOUR) * 2 * line + line * 0.72);
      c.direction = "rtl";
    }
  }

  function drawPanel(c, pg, H) {
    c.fillStyle = "#F3EFF8"; c.fillRect(0, 0, PANEL_W, H);
    const t = top(pg.line);
    c.strokeStyle = "#C9C2D3"; c.lineWidth = 1.2;
    for (let y = t + pg.line; y <= H; y += pg.line) { c.beginPath(); c.moveTo(pg.line * 0.3, y); c.lineTo(PANEL_W - pg.line * 0.3, y); c.stroke(); }
    c.strokeStyle = "#8944AB"; c.lineWidth = 2.5; c.beginPath(); c.moveTo(PANEL_W, 0); c.lineTo(PANEL_W, H); c.stroke();
    c.fillStyle = "#8944AB"; c.textAlign = "center"; c.font = `bold ${pg.line * 0.55}px ${FONT}`; c.fillText("مهام شخصية", PANEL_W / 2, t * 0.6);
  }

  function drawStroke(c, st) {
    const a = st.pts;
    c.strokeStyle = argb(st.c); c.fillStyle = argb(st.c); c.lineWidth = st.w;
    if (a.length === 2) { c.beginPath(); c.arc(a[0], a[1], st.w / 2, 0, Math.PI * 2); c.fill(); return; }
    c.beginPath(); c.moveTo(a[0], a[1]);
    let i = 2;
    for (; i + 3 < a.length; i += 2) c.quadraticCurveTo(a[i], a[i + 1], (a[i] + a[i + 2]) / 2, (a[i + 1] + a[i + 3]) / 2);
    c.lineTo(a[a.length - 2], a[a.length - 1]);
    c.stroke();
  }

  function drawBox(c, b, line) {
    const sz = line * 0.62, l = b.x - sz / 2, t = b.y - sz / 2;
    c.strokeStyle = "#000"; c.lineWidth = 2.6; c.strokeRect(l, t, sz, sz);
    c.lineWidth = 4; c.beginPath();
    if (b.m && !b.k) { c.moveTo(l + sz * 0.68, t + sz * 0.2); c.lineTo(l + sz * 0.3, t + sz * 0.5); c.lineTo(l + sz * 0.68, t + sz * 0.8); c.stroke(); }
    else if (b.k) { c.moveTo(l + sz * 0.2, t + sz * 0.55); c.lineTo(l + sz * 0.42, t + sz * 0.78); c.lineTo(l + sz * 0.84, t + sz * 0.2); c.stroke(); }
    if (b.p > 0 || b.d) {
      let tag = b.p > 0 ? "!".repeat(Math.min(3, b.p)) : "";
      if (b.d) { tag += (tag ? " " : "") + shortDate(b.d); }
      const late = !b.k && !b.m && b.d && b.d < todayKey();
      c.font = `${late || b.p === 3 ? "bold " : ""}${line * 0.26}px ${FONT}`;
      c.fillStyle = late || b.p === 3 ? "#d70015" : "#000"; c.textAlign = "right"; c.direction = "ltr";
      c.fillText(tag, l + sz, t - line * 0.06); c.direction = "rtl";
    }
  }

  function drawLabel(c, l, line) {
    const size = line * 0.55; c.font = `bold ${size}px ${FONT}`;
    const txt = "#" + l.t, w = c.measureText(txt).width + size * 0.9;
    const x0 = l.x - w, y0 = l.y - size * 0.8, h = size * 1.6, r = h / 2;
    c.strokeStyle = "#0040dd"; c.lineWidth = 2.2;
    c.beginPath(); c.roundRect ? c.roundRect(x0, y0, w, h, r) : c.rect(x0, y0, w, h); c.stroke();
    c.fillStyle = "#0040dd"; c.textAlign = "center"; c.textBaseline = "middle";
    c.direction = /[\u0600-\u06FF]/.test(l.t) ? "rtl" : "ltr";
    c.fillText(txt, x0 + w / 2, l.y); c.textBaseline = "alphabetic"; c.direction = "rtl";
  }

  function imageFor(name, onReady) {
    if (state.imgCache.has(name)) { const im = state.imgCache.get(name); return im.complete && im.naturalWidth ? im : null; }
    const entry = state.images.get(name); if (!entry) return null;
    const im = new Image(); state.imgCache.set(name, im);
    inflate(entry).then((bytes) => { im.onload = onReady; im.src = URL.createObjectURL(new Blob([bytes])); }).catch(() => { });
    return null;
  }

  /** Draws the part of the day between heights y0 and y1 (page units). */
  function paint(c, pg, key, H, personal, y0 = 0, y1 = H, redraw) {
    drawTemplate(c, pg, key, H);
    for (const im of pg.images) { if (im.y + im.h < y0 || im.y > y1) continue; const img = imageFor(im.f, redraw); if (img) c.drawImage(img, im.x, im.y, im.w, im.h); }
    if (personal) drawPanel(c, pg, H);
    const s = shown(pg, personal);
    c.lineCap = "round"; c.lineJoin = "round";
    for (const pass of [true, false]) for (const st of s.strokes) { if (st.hl !== pass || st.b.bt < y0 || st.b.t > y1) continue; drawStroke(c, st); }
    for (const b of s.boxes) if (!(b.y + pg.line < y0 || b.y - pg.line > y1)) drawBox(c, b, pg.line);
    for (const l of s.labels) if (!(l.y + pg.line < y0 || l.y - pg.line > y1)) drawLabel(c, l, pg.line);
  }

  // ---------- views ----------
  function showDay(key, push = true) {
    if (!state.days.size) return;
    state.sel = key; state.view = "day";
    const d = dateOf(key); state.month = { y: d.getFullYear(), m: d.getMonth() };
    if (push && location.hash !== "#" + key) history.pushState(null, "", "#" + key);
    renderCalendar();
    const v = $("view"); v.textContent = "";
    const bar = el("div", "daybar");
    const prev = el("button", null, "اليوم السابق ‹"), next = el("button", null, "› اليوم التالي");
    const h = el("h2", null, longDate(key) + " "); h.appendChild(el("span", "hijri", hijri(key)));
    const keys = [...state.days.keys()].sort();
    const before = keys.filter((k) => k < key).pop(), after = keys.find((k) => k > key);
    prev.disabled = !before; next.disabled = !after;
    prev.title = "آخر يوم مكتوب قبل هذا"; next.title = "أول يوم مكتوب بعد هذا";
    prev.onclick = () => before && showDay(before); next.onclick = () => after && showDay(after);
    bar.append(prev, h, next); v.appendChild(bar);
    const pg = state.days.get(key);
    const rems = state.reminders.filter((r) => keyOf(new Date(r.at)) === key || r.day === key);
    if (!pg) {
      v.appendChild(el("div", "empty card", "لا شيء مكتوب في هذا اليوم."));
      if (rems.length) v.appendChild(remChips(rems));
      return;
    }
    if (pg.allTags.length || rems.length) {
      const chips = el("div", "chips");
      for (const t of pg.allTags) chips.appendChild(el("span", "chip", "#" + t));
      for (const r of rems) chips.appendChild(el("span", "chip rem", "⏰ " + timeOf(r.at) + " " + r.title));
      v.appendChild(chips);
    }
    if (pg.text.trim()) v.appendChild(el("div", "typed", pg.text));
    const box = el("div", "page"), cv = el("canvas"); box.appendChild(cv); v.appendChild(box);
    const draw = () => {
      const cssW = box.clientWidth || 900, s = cssW / W, H = pageHeight(pg);
      let dpr = window.devicePixelRatio || 1;
      if (H * s * dpr > 30000) dpr = 30000 / (H * s);
      cv.width = Math.round(cssW * dpr); cv.height = Math.round(H * s * dpr); cv.style.height = (H * s) + "px";
      const c = cv.getContext("2d"); c.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
      paint(c, pg, key, H, state.personal, 0, H, () => draw());
    };
    draw(); state.redraw = draw;
    const u = pg.u ? new Date(pg.u) : null;
    if (u) v.appendChild(el("div", "note", "آخر تعديل على هذه الصفحة: " + u.toLocaleString("ar-JO-u-nu-latn")));
  }

  const timeOf = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function remChips(rems) { const chips = el("div", "chips"); for (const r of rems) chips.appendChild(el("span", "chip rem", "⏰ " + timeOf(r.at) + " " + r.title)); return chips; }

  function renderCalendar() {
    const { y, m } = state.month;
    $("mTitle").textContent = `${MONTHS[m]} ${y}`;
    const cal = $("cal"); cal.textContent = "";
    for (const w of WEEK) cal.appendChild(el("div", "wd", w.slice(0, 3) === "الا" ? "اثن" : w.replace("ال", "").slice(0, 3)));
    const first = new Date(y, m, 1), lead = (first.getDay() + 1) % 7, n = new Date(y, m + 1, 0).getDate();
    for (let i = 0; i < lead; i++) cal.appendChild(el("div"));
    const today = todayKey();
    for (let d = 1; d <= n; d++) {
      const k = `${y}-${pad(m + 1)}-${pad(d)}`, cell = el("div", "d", String(d));
      if (state.days.has(k)) { cell.classList.add("has"); cell.onclick = () => showDay(k); cell.title = "افتح هذا اليوم"; }
      if (k === state.sel) cell.classList.add("sel");
      if (k === today) cell.classList.add("today");
      cal.appendChild(cell);
    }
  }

  function renderList() {
    const list = $("list"); list.textContent = "";
    const q = $("q").value.trim().toLowerCase();
    if (state.tab === "days" || q) {
      let keys = [...state.days.keys()].sort().reverse();
      if (q) keys = keys.filter((k) => { const p = state.days.get(k); return p.text.toLowerCase().includes(q) || p.allTags.some((t) => t.toLowerCase().includes(q)) || longDate(k).includes(q); });
      if (!keys.length) list.appendChild(el("div", "note", q ? "لا نتائج. البحث يشمل النص المكتوب بلوحة المفاتيح والوسوم، لا خط اليد." : "لا أيام."));
      for (const k of keys.slice(0, 400)) {
        const p = state.days.get(k), it = el("div", "item", longDate(k));
        const open = shown(p, state.personal).boxes.filter((b) => !b.k && !b.m).length;
        const bits = [];
        if (open) bits.push(open === 1 ? "مهمة مفتوحة" : open === 2 ? "مهمتان مفتوحتان" : open <= 10 ? `${open} مهام مفتوحة` : `${open} مهمة مفتوحة`);
        if (p.allTags.length) bits.push(p.allTags.map((t) => "#" + t).join(" "));
        if (p.text.trim()) bits.push(p.text.trim().slice(0, 60));
        if (bits.length) it.appendChild(el("small", null, bits.join(" · ")));
        it.onclick = () => showDay(k);
        list.appendChild(it);
      }
      if (q) {
        const rs = state.reminders.filter((r) => r.title.toLowerCase().includes(q));
        for (const r of rs) { const it = el("div", "item", "⏰ " + r.title); it.appendChild(el("small", null, longDate(keyOf(new Date(r.at))) + " " + timeOf(r.at))); it.onclick = () => showDay(keyOf(new Date(r.at))); list.appendChild(it); }
      }
      return;
    }
    if (state.tab === "tasks") { list.appendChild(el("div", "note", "المهام المفتوحة من كل الأيام معروضة في الصفحة.")); return; }
    if (state.tab === "rem") {
      const now = Date.now(), soon = state.reminders.filter((r) => r.at >= now).sort((a, b) => a.at - b.at);
      const past = state.reminders.filter((r) => r.at < now && r.at > now - 14 * 864e5).sort((a, b) => b.at - a.at);
      if (!soon.length && !past.length) list.appendChild(el("div", "note", "لا تنبيهات."));
      const add = (title, arr) => { if (!arr.length) return; list.appendChild(el("div", "note", title)); for (const r of arr) { const k = keyOf(new Date(r.at)); const it = el("div", "item", r.title); it.appendChild(el("small", null, longDate(k) + " " + timeOf(r.at))); it.onclick = () => showDay(k); list.appendChild(it); } };
      add("القادمة", soon); add("آخر أسبوعين", past);
    }
  }

  function showTasks() {
    state.sel = null; state.view = "tasks"; renderCalendar();
    if (location.hash !== "#tasks") history.pushState(null, "", "#tasks");
    const v = $("view"); v.textContent = "";
    const bar = el("div", "daybar"); bar.appendChild(el("h2", null, "المهام المفتوحة")); v.appendChild(bar);
    const today = todayKey(), all = [];
    for (const [k, p] of state.days) for (const b of shown(p, state.personal).boxes) if (!b.k && !b.m) all.push({ k, p, b });
    all.sort((a, b) => {
      const da = a.b.d || "9999", db = b.b.d || "9999";
      if (da !== db) return da < db ? -1 : 1;
      if (a.b.p !== b.b.p) return b.b.p - a.b.p;
      return a.k < b.k ? 1 : a.k > b.k ? -1 : a.b.y - b.b.y;
    });
    if (!all.length) { v.appendChild(el("div", "empty card", "لا مهام مفتوحة.")); return; }
    v.appendChild(el("div", "note", `${all.length} مهمة لم تُؤشَّر ولم تُنقل. المستحقة أولاً، ثم الأحدث. اضغط مهمة لفتح يومها.`));
    for (const { k, p, b } of all.slice(0, 300)) {
      const row = el("div", "task"), meta = el("div", "meta");
      meta.appendChild(el("div", null, longDate(k).split(" ").slice(1).join(" ")));
      if (b.d) { const late = b.d < today; meta.appendChild(el("div", late ? "late" : null, (late ? "متأخرة، " : "مستحقة ") + shortDate(b.d))); }
      if (b.p) meta.appendChild(el("div", b.p === 3 ? "late" : null, ["", "أولوية منخفضة", "أولوية متوسطة", "أولوية عالية"][b.p]));
      if (b.pv) meta.appendChild(el("div", null, "شخصية"));
      const cv = thumb(k, p, b);
      row.append(meta, cv); row.onclick = () => showDay(k);
      v.appendChild(row);
    }
  }

  /** A picture of the task's line: its box and the writing beside it. */
  function thumb(k, p, b) {
    const line = p.line, sz = line * 0.62, y0 = b.y - line * 0.62, y1 = b.y + line * 0.62;
    const right = Math.min(W, b.x + sz), left = 0;
    const cv = el("canvas"), dpr = window.devicePixelRatio || 1;
    const w = right - left, h = y1 - y0, s = dpr * 0.9;
    cv.width = Math.round(w * s); cv.height = Math.round(h * s);
    cv.style.aspectRatio = `${w} / ${h}`;
    const c = cv.getContext("2d");
    c.setTransform(s, 0, 0, s, -left * s, -y0 * s);
    const draw = () => {
      c.fillStyle = "#fff"; c.fillRect(left, y0, w, h);
      const sh = shown(p, state.personal);
      c.lineCap = "round"; c.lineJoin = "round";
      for (const pass of [true, false]) for (const st of sh.strokes) { if (st.hl !== pass || st.b.bt < y0 || st.b.t > y1) continue; drawStroke(c, st); }
      for (const l of sh.labels) if (Math.abs(l.y - b.y) < line) drawLabel(c, l, line);
      drawBox(c, { ...b, d: "", p: 0 }, line);
    };
    draw();
    return cv;
  }

  function refresh(keepView = true) {
    $("side").hidden = !state.days.size;
    if (!state.days.size) return;
    renderList();
    const hash = location.hash.slice(1);
    if (keepView && state.view === "tasks") { showTasks(); return; }
    if (keepView && state.sel) { showDay(state.sel, false); return; }
    if (/^\d{4}-\d{2}-\d{2}$/.test(hash)) { showDay(hash, false); return; }
    const t = todayKey();
    showDay(state.days.has(t) ? t : [...state.days.keys()].sort().pop(), false);
  }

  // ---------- loading ----------
  async function load(buf, label) {
    const entries = unzip(buf), days = new Map(), images = new Map();
    let reminders = [];
    for (const [name, e] of entries) {
      const m = /^days\/(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
      if (m) { try { const pg = parseDay(JSON.parse(await asText(e))); days.set(m[1], pg); } catch (x) { } continue; }
      if (name.startsWith("images/")) { const f = name.slice(7); if (/^[\w.\-]+$/.test(f)) images.set(f, e); continue; }
      if (name === "reminders.json") { try { reminders = JSON.parse(await asText(e)).filter((r) => r && r.title && r.at); } catch (x) { } }
    }
    if (!days.size) throw new Error("لم أجد أياماً في الملف. هل هو ملف daynotes-sync.zip؟");
    for (const im of state.imgCache.values()) if (im.src) URL.revokeObjectURL(im.src);
    state.days = days; state.images = images; state.imgCache = new Map(); state.reminders = reminders;
    state.loadedAt = Date.now();
    $("welcome") && ($("welcome").hidden = true);
    status(`${days.size} يوماً · ${label}`);
    refresh(true);
  }

  function status(t, err) { const s = $("status"); s.textContent = t; s.style.color = err ? "#d70015" : ""; }

  $("pick").addEventListener("change", async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try { status("أقرأ الملف…"); state.source = "file"; await load(await f.arrayBuffer(), `من الملف ${f.name}، تعديله ${new Date(f.lastModified).toLocaleString("ar-JO-u-nu-latn")}`); $("btnReload").hidden = true; }
    catch (e) { status(e.message, true); }
    ev.target.value = "";
  });

  // ---------- Google Drive (read only) ----------
  const clientId = () => (localStorage.getItem("dn.cid") || (window.DAYNOTES_CONFIG && window.DAYNOTES_CONFIG.clientId) || "").trim();
  let gisReady = null, tokenClient = null, pendingToken = null;
  function loadGis() {
    if (gisReady) return gisReady;
    gisReady = new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true; s.onload = res; s.onerror = () => { gisReady = null; rej(new Error("تعذّر تحميل تسجيل الدخول من Google")); }; document.head.appendChild(s); });
    return gisReady;
  }
  async function getToken(interactive) {
    if (state.token && Date.now() - state.tokenAt < (state.tokenLife - 120) * 1000) return state.token;
    const id = clientId();
    if (!id) { openSettings(); throw new Error("أدخل معرّف تطبيق Google في الإعدادات أولاً."); }
    await loadGis();
    return new Promise((res, rej) => {
      pendingToken = { res, rej };
      if (!tokenClient) tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: id, scope: SCOPE,
        callback: (r) => {
          const p = pendingToken; pendingToken = null; if (!p) return;
          if (r.error) { p.rej(new Error("لم يكتمل الدخول: " + r.error)); return; }
          state.token = r.access_token; state.tokenAt = Date.now(); state.tokenLife = +r.expires_in || 3600;
          localStorage.setItem("dn.signed", "1"); p.res(state.token);
        },
        error_callback: (e) => { const p = pendingToken; pendingToken = null; if (p) p.rej(new Error(e && e.type === "popup_closed" ? "أُغلقت نافذة Google قبل الموافقة." : "لم يكتمل الدخول بحساب Google.")); },
      });
      tokenClient.requestAccessToken({ prompt: interactive && !localStorage.getItem("dn.signed") ? "consent" : "" });
    });
  }
  async function drive(path, asBuffer) {
    const tok = await getToken(true);
    const r = await fetch("https://www.googleapis.com/drive/v3/" + path, { headers: { Authorization: "Bearer " + tok } });
    if (r.status === 401) { state.token = null; throw new Error("انتهت جلسة Google. اضغط «تحديث» مرة أخرى."); }
    if (r.status === 403) { const t = await r.text(); throw new Error(/accessNotConfigured|has not been used|disabled/.test(t) ? "خدمة Google Drive API غير مفعّلة في مشروع Google Cloud بعد." : "رفضت Google قراءة الملف (403)."); }
    if (r.status === 404) { throw new Error("لم أجد الملف. اختر ملف المزامنة من الإعدادات."); }
    if (!r.ok) throw new Error("خطأ من Google Drive: " + r.status);
    return asBuffer ? r.arrayBuffer() : r.json();
  }
  async function listSyncFiles() {
    const q = encodeURIComponent(`name = '${SYNC_NAME}' and trashed = false`);
    const j = await drive(`files?q=${q}&orderBy=modifiedTime desc&pageSize=20&fields=files(id,name,modifiedTime,size)`);
    return j.files || [];
  }
  async function fromDrive() {
    try {
      status("أتصل بـ Google Drive…");
      let files = null;
      if (!state.fileId) {
        files = await listSyncFiles();
        if (!files.length) throw new Error("لم أجد ملف daynotes-sync.zip في Drive.");
        state.fileId = files[0].id; localStorage.setItem("dn.fileId", state.fileId);
      }
      const meta = await drive(`files/${encodeURIComponent(state.fileId)}?fields=id,name,modifiedTime,size,trashed`);
      if (meta.trashed) { state.fileId = ""; localStorage.removeItem("dn.fileId"); return fromDrive(); }
      status("أنزّل ملف المزامنة…");
      const buf = await drive(`files/${encodeURIComponent(state.fileId)}?alt=media`, true);
      state.source = "drive";
      await load(buf, "من Drive، آخر مزامنة " + new Date(meta.modifiedTime).toLocaleString("ar-JO-u-nu-latn"));
      $("btnReload").hidden = false; $("btnGoogle").hidden = true;
      if (files && files.length > 1) status($("status").textContent + ` · يوجد ${files.length} ملفات بالاسم نفسه، اخترت الأحدث (⚙ لتغييره)`);
    } catch (e) { status(e.message, true); }
  }
  $("btnGoogle").onclick = fromDrive;
  $("btnReload").onclick = fromDrive;
  // Coming back to the tab after a while: read the newest copy, if signed in.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.source === "drive" && state.token && Date.now() - state.loadedAt > 120000 &&
        Date.now() - state.tokenAt < (state.tokenLife - 120) * 1000) fromDrive();
  });

  // ---------- settings ----------
  async function openSettings() {
    $("cid").value = clientId();
    const dlg = $("dlg"); if (!dlg.open) dlg.showModal();
    $("filesRow").hidden = true;
    if (state.token) {
      try {
        const files = await listSyncFiles(), box = $("files"); box.textContent = "";
        for (const f of files) {
          const d = el("div", "f" + (f.id === state.fileId ? " sel" : ""), `${f.name} · آخر تعديل ${new Date(f.modifiedTime).toLocaleString("ar-JO-u-nu-latn")} · ${Math.round((+f.size || 0) / 1024)} KB`);
          d.onclick = () => { state.fileId = f.id; localStorage.setItem("dn.fileId", f.id); [...box.children].forEach((c) => c.classList.remove("sel")); d.classList.add("sel"); };
          box.appendChild(d);
        }
        $("filesRow").hidden = !files.length;
      } catch (e) { }
    }
  }
  $("btnSettings").onclick = openSettings;
  $("dlgClose").onclick = () => $("dlg").close();
  $("dlgSave").onclick = () => {
    const v = $("cid").value.trim();
    if (v !== clientId()) { if (v) localStorage.setItem("dn.cid", v); else localStorage.removeItem("dn.cid"); tokenClient = null; state.token = null; localStorage.removeItem("dn.signed"); }
    $("dlg").close();
    if (state.source === "drive") fromDrive();
  };

  // ---------- controls ----------
  $("btnPersonal").onclick = () => { state.personal = !state.personal; $("btnPersonal").classList.toggle("on", state.personal); refresh(true); };
  $("mPrev").onclick = () => { let { y, m } = state.month; m--; if (m < 0) { m = 11; y--; } state.month = { y, m }; renderCalendar(); };
  $("mNext").onclick = () => { let { y, m } = state.month; m++; if (m > 11) { m = 0; y++; } state.month = { y, m }; renderCalendar(); };
  $("btnToday").onclick = () => showDay(todayKey());
  $("btnLatest").onclick = () => showDay([...state.days.keys()].sort().pop());
  for (const b of document.querySelectorAll(".tabs button")) b.onclick = () => {
    state.tab = b.dataset.tab;
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("act", x === b));
    renderList();
    if (state.tab === "tasks") showTasks();
  };
  $("q").addEventListener("input", renderList);
  window.addEventListener("popstate", () => {
    const h = location.hash.slice(1);
    if (h === "tasks") showTasks(); else if (/^\d{4}-\d{2}-\d{2}$/.test(h)) showDay(h, false);
  });
  let rt = 0;
  window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (state.sel && state.redraw) state.redraw(); }, 150); });
  document.addEventListener("keydown", (e) => {
    if (!state.sel || e.target.tagName === "INPUT") return;
    const keys = [...state.days.keys()].sort();
    if (e.key === "ArrowLeft") { const n = keys.find((k) => k > state.sel); if (n) showDay(n); }
    if (e.key === "ArrowRight") { const p = keys.filter((k) => k < state.sel).pop(); if (p) showDay(p); }
  });
  window.DN = { clientId, loadGis };
  if (!window.DecompressionStream) status("هذا المتصفح قديم. افتح الصفحة في Chrome حديث.", true);
})();
