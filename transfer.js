// Transfer box: send text, pictures and files from this computer to the Boox app.
// Writes ONLY inside its own Drive folder "DayNotes نقل" (scope drive.file). The sync file is never written.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SCOPE = "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";
  const FOLDER_NAME = "DayNotes نقل";
  const FOLDER_MIME = "application/vnd.google-apps.folder";
  const MAX = 200 * 1024 * 1024;
  const fmtTime = (t) => new Date(t).toLocaleString("ar-JO-u-nu-latn", { dateStyle: "medium", timeStyle: "short" });
  const fmtSize = (n) => !n ? "" : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB";
  const st = { token: null, at: 0, life: 0, folder: localStorage.getItem("dn.txFolder") || "", client: null, pending: null, busy: 0 };
  const say = (t, err) => { const s = $("txStatus"); s.textContent = t || ""; s.style.color = err ? "#d70015" : ""; };

  async function token() {
    if (st.token && Date.now() - st.at < (st.life - 120) * 1000) return st.token;
    const id = window.DN.clientId();
    if (!id) throw new Error("أدخل معرّف تطبيق Google في الإعدادات أولاً.");
    await window.DN.loadGis();
    return new Promise((res, rej) => {
      st.pending = { res, rej };
      if (!st.client) st.client = google.accounts.oauth2.initTokenClient({
        client_id: id, scope: SCOPE, include_granted_scopes: true,
        callback: (r) => {
          const p = st.pending; st.pending = null; if (!p) return;
          if (r.error) return p.rej(new Error("لم يكتمل الدخول: " + r.error));
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, "https://www.googleapis.com/auth/drive.file"))
            return p.rej(new Error("يحتاج صندوق النقل موافقتك على إنشاء ملفاته في Drive. حاول مرة أخرى وضع علامة على هذا الإذن."));
          st.token = r.access_token; st.at = Date.now(); st.life = +r.expires_in || 3600;
          localStorage.setItem("dn.txSigned", "1"); p.res(st.token);
        },
        error_callback: (e) => { const p = st.pending; st.pending = null; if (p) p.rej(new Error(e && e.type === "popup_closed" ? "أُغلقت نافذة Google قبل الموافقة." : "لم يكتمل الدخول بحساب Google.")); },
      });
      st.client.requestAccessToken({ prompt: localStorage.getItem("dn.txSigned") ? "" : "consent" });
    });
  }
  async function api(url, opt = {}) {
    const tok = await token();
    const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: "Bearer " + tok } });
    if (r.status === 401) { st.token = null; throw new Error("انتهت جلسة Google. حاول مرة أخرى."); }
    if (!r.ok) throw new Error("خطأ من Google Drive: " + r.status);
    return r;
  }
  const q = (s) => encodeURIComponent(s);
  async function folder() {
    if (st.folder) {
      try {
        const m = await (await api(`https://www.googleapis.com/drive/v3/files/${q(st.folder)}?fields=id,trashed,appProperties`)).json();
        if (!m.trashed && m.appProperties && m.appProperties.daynotes === "transfer") return st.folder;
      } catch (e) { }
    }
    const found = await (await api("https://www.googleapis.com/drive/v3/files?q=" +
      q(`mimeType = '${FOLDER_MIME}' and appProperties has { key='daynotes' and value='transfer' } and trashed = false`) +
      "&orderBy=createdTime&fields=files(id)")).json();
    let id = found.files && found.files[0] && found.files[0].id;
    if (!id) {
      const made = await (await api("https://www.googleapis.com/drive/v3/files?fields=id", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME, appProperties: { daynotes: "transfer" } }),
      })).json();
      id = made.id;
    }
    st.folder = id; localStorage.setItem("dn.txFolder", id);
    return id;
  }
  async function upload(blob, name, kind) {
    if (blob.size > MAX) throw new Error(`«${name}» أكبر من 200 MB.`);
    const meta = { name, parents: [await folder()], appProperties: { daynotes: "item", kind, from: "computer" } };
    const type = blob.type || "application/octet-stream";
    if (blob.size <= 5 * 1024 * 1024) {
      const b = "dn" + Math.random().toString(36).slice(2);
      const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`, blob, `\r\n--${b}--`]);
      await api("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${b}` }, body });
    } else {
      const r = await api("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id", {
        method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type, "X-Upload-Content-Length": String(blob.size) }, body: JSON.stringify(meta),
      });
      const loc = r.headers.get("Location"); if (!loc) throw new Error("تعذّر بدء رفع الملف الكبير.");
      const put = await fetch(loc, { method: "PUT", headers: { "Content-Type": type }, body: blob });
      if (!put.ok) throw new Error("تعذّر رفع الملف: " + put.status);
    }
  }
  const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };
  const kindOf = (f) => (/^image\//.test(f.type) ? "image" : "file");

  async function sendFiles(files) {
    files = [...files].filter((f) => f && f.size >= 0); if (!files.length) return;
    st.busy++;
    try {
      let i = 0;
      for (const f of files) {
        i++; say(`أرسل ${files.length > 1 ? `${i} من ${files.length}: ` : ""}${f.name || "صورة"}…`);
        const name = f.name && f.name !== "image.png" ? f.name : `صورة ${stamp()}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`;
        await upload(f, name, kindOf(f));
      }
      say(files.length > 1 ? `أُرسلت ${files.length} ملفات إلى الصندوق.` : "أُرسل إلى الصندوق.");
      await list();
    } catch (e) { say(e.message, true); } finally { st.busy--; }
  }
  async function sendText() {
    const t = $("txText").value; if (!t.trim()) { say("اكتب النص أولاً.", true); return; }
    st.busy++;
    try {
      say("أرسل النص…");
      const first = t.trim().split("\n")[0].replace(/[\\/:*?"<>|]/g, " ").slice(0, 40).trim();
      await upload(new Blob([t], { type: "text/plain;charset=utf-8" }), `نص ${stamp()} – ${first}.txt`, "text");
      $("txText").value = ""; say("أُرسل النص إلى الصندوق."); await list();
    } catch (e) { say(e.message, true); } finally { st.busy--; }
  }
  async function list() {
    const box = $("txList");
    const id = await folder();
    const j = await (await api("https://www.googleapis.com/drive/v3/files?q=" + q(`'${id}' in parents and trashed = false`) +
      "&orderBy=createdTime%20desc&pageSize=100&fields=files(id,name,mimeType,size,createdTime,appProperties)")).json();
    const files = j.files || []; box.textContent = "";
    if (!files.length) { box.appendChild(el("div", "note", "الصندوق فارغ.")); return; }
    for (const f of files) {
      const k = (f.appProperties && f.appProperties.kind) || (/^image\//.test(f.mimeType) ? "image" : /^text\//.test(f.mimeType) ? "text" : "file");
      const row = el("div", "it");
      row.appendChild(el("span", null, k === "text" ? "📝" : k === "image" ? "🖼" : "📄"));
      const nm = el("span", "nm", f.name); nm.title = f.name; row.appendChild(nm);
      row.appendChild(el("small", null, [fmtSize(+f.size), fmtTime(f.createdTime)].filter(Boolean).join(" · ")));
      if (f.appProperties && f.appProperties.daynotes === "item") {
        const del = el("button", null, "حذف"); del.title = "نقل إلى سلة المهملات في Drive";
        del.onclick = async () => {
          if (f.name === "daynotes-sync.zip") return;
          try { del.disabled = true; await api(`https://www.googleapis.com/drive/v3/files/${q(f.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) }); row.remove(); if (!box.children.length) box.appendChild(el("div", "note", "الصندوق فارغ.")); }
          catch (e) { del.disabled = false; say(e.message, true); }
        };
        row.appendChild(del);
      }
      box.appendChild(row);
    }
  }

  const dlg = $("tx");
  $("btnTx").onclick = async () => {
    if (!dlg.open) dlg.showModal();
    try { say("أفتح الصندوق…"); await list(); say(""); } catch (e) { say(e.message, true); }
  };
  $("txClose").onclick = () => dlg.close();
  $("txRefresh").onclick = async () => { try { await list(); say(""); } catch (e) { say(e.message, true); } };
  $("txSendText").onclick = sendText;
  $("txFiles").addEventListener("change", (e) => { sendFiles(e.target.files); e.target.value = ""; });
  const drop = $("txDrop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); sendFiles(e.dataTransfer.files); });
  document.addEventListener("paste", (e) => {
    if (!dlg.open) return;
    const files = [...(e.clipboardData && e.clipboardData.files || [])];
    if (files.length) { e.preventDefault(); sendFiles(files); return; }
    if (document.activeElement !== $("txText")) {
      const t = e.clipboardData && e.clipboardData.getData("text/plain");
      if (t) { e.preventDefault(); $("txText").value += t; $("txText").focus(); }
    }
  });
  window.addEventListener("beforeunload", (e) => { if (st.busy) { e.preventDefault(); e.returnValue = ""; } });
})();
