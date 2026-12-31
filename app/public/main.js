"use strict";
// Prisma Arcade: interfaz de la biblioteca. Un solo listado de juegos (Lutris, Linux, Windows o ROM): kind solo
// decide cómo se lanza, nunca dónde aparece. Los textos están en inglés y pasan por t() (i18n.js).

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const token = new URLSearchParams(location.hash.slice(1)).get("t") || "";

async function api(path, data) {
  const opts = { headers: { "X-Prisma-Token": token } };
  if (data !== undefined) {
    opts.method = "POST";
    opts.body = new URLSearchParams(data);
  }
  const r = await fetch(path, opts);
  const type = r.headers.get("content-type") || "";
  const body = type.includes("json") ? await r.json() : await r.text();
  if (!r.ok) {
    // Los mensajes del servidor vienen en inglés: se traducen aquí, también los que llevan una ruta o un código.
    const err = new Error(t((body && body.error) || (typeof body === "string" && body) || `Error ${r.status}`));
    err.log = body && body.log;
    throw err;
  }
  return body;
}

let games = [];
let copies = [];
let cats = [];                // categorías propias: [{ id, name }]
const starting = new Set();   // juegos pidiendo arrancar: su botón sale azul, "STARTING…", y no se puede pulsar
const catIds = (g) => (g.cats ? String(g.cats).split(",").map(Number) : []);
let meta = { platforms: [], emulators: [], known: [] };
let view = { name: "home" };
const back = [], fwd = [];
let sortBy = localStorage.getItem("prismaSort") || "name";
let collapsed = JSON.parse(localStorage.getItem("prismaCollapsed") || "{}");
let lastError = {};
let bust = 0;   // cambia al volver a bajar imágenes, para que WebKit no enseñe las de caché
let copyStatus = false;   // la barra de estado muestra una copia en curso

// ── Utilidades de presentación ──
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
function phStyle(g) { const h = hue(g.name); return `background:linear-gradient(160deg,hsl(${h},55%,38%),hsl(${(h + 50) % 360},60%,16%))`; }
function initials(n) { return String(n).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase(); }
function hours(h) {
  if (!h) return "0 h";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  return `${h.toLocaleString(LOCALE, { maximumFractionDigits: 1 })} h`;
}
function when(ts) {
  if (!ts) return t("Never");
  const d = new Date(ts * 1000), now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days <= 0) return t("Today");
  if (days === 1) return t("Yesterday");
  if (days < 7) return t("This week");
  if (days < 14) return t("1 week ago");
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(LOCALE, { month: "long" }).replace(/^./, (c) => c.toUpperCase());
  return String(d.getFullYear());
}
function launcher(g) {
  if (g.kind === "lutris") return "Lutris";
  if (g.kind === "windows") return meta.os === "windows" ? t("Native") : "Wine / Proton";
  if (g.kind === "native") return meta.os === "windows" ? "WSL" : t("Native");
  return g.emulator_name || t("Automatic emulator");
}
const byId = (id) => games.find((g) => g.id === id);
const running = () => games.filter((g) => g.running);

function size(b) {
  if (b == null || b < 0) return "?";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toLocaleString(LOCALE, { maximumFractionDigits: i > 2 ? 1 : 0 })} ${u[i]}`;
}

// Diálogo de confirmación propio (con casilla opcional): resuelve {ok, checked}.
function ask({ title, text, ok = t("OK"), danger = false, check = "" }) {
  const d = $("#ask-dialog");
  $("#ask-title").textContent = title;
  $("#ask-text").textContent = text;
  $("#ask-ok").textContent = ok;
  $("#ask-ok").className = "btn " + (danger ? "danger primary" : "primary");
  $("#ask-check-row").hidden = !check;
  $("#ask-check").checked = false;
  $("#ask-check-label").textContent = check;
  d.showModal();
  return new Promise((resolve) => {
    $("#ask-cancel").onclick = () => { d.close(); resolve({ ok: false }); };
    d.querySelector("form").onsubmit = (e) => { e.preventDefault(); d.close(); resolve({ ok: true, checked: $("#ask-check").checked }); };
    d.oncancel = () => resolve({ ok: false });
  });
}

// Las copias son de juegos (kind "game") o de emuladores ("emu"); en los botones van como "kind:id".
const copyUrl = (c) => `/api/${c.kind === "emu" ? "emulators" : "games"}/${c.id}`;
const copyOf = (key) => copies.find((x) => `${x.kind}:${x.id}` === key);

// Aviso de una copia: en curso (con progreso), lista (el original se puede borrar) o fallida.
function noticeHTML(c, cls = "") {
  const name = esc(c.name);
  if (c.copy_state === "queued" || c.copy_state === "copying") {
    const pct = c.copy_total ? Math.min(100, Math.round((c.copied / c.copy_total) * 100)) : 0;
    const head = c.to_disc ? (c.copy_state === "queued" ? t("Queued to copy <b>{name}</b> to the disc…", { name })
      : t("Copying <b>{name}</b> to the disc… {pct} %", { name, pct }))
      : c.copy_state === "queued" ? t("Queued to copy <b>{name}</b> to the library…", { name })
      : t("Copying <b>{name}</b> to the library… {pct} %", { name, pct });
    return `<div class="notice ${cls}"><span class="ic">⧉</span><div class="txt">${head}
      <small>${esc(c.copy_from)} → ${esc(c.copy_dest)} · ${size(c.copy_total)}</small><div class="progress"><i style="width:${pct}%"></i></div></div></div>`;
  }
  if (c.copy_state === "error") {
    return `<div class="notice err ${cls}"><span class="ic">⚠</span><div class="txt">${t("Couldn't copy <b>{name}</b>. The original is still used.", { name })}
      <small>${esc(c.copy_from)}</small></div><button class="btn" data-retry="${c.kind}:${c.id}">${t("Retry")}</button><button class="btn" data-keep="${c.kind}:${c.id}">${t("Dismiss")}</button></div>`;
  }
  if (!c.original_exists) return "";
  const doneText = c.to_disc ? t("<b>{name}</b> is on the disc: the original is no longer needed ({size}).", { name, size: size(c.copy_total) })
    : t("<b>{name}</b> is already copied to the library: the original is no longer needed ({size}).", { name, size: size(c.copy_total) });
  return `<div class="notice warn ${cls}"><span class="ic">🗑</span><div class="txt">${doneText}
    <small>${esc(c.copy_from)}</small></div><button class="btn primary" data-trash="${c.kind}:${c.id}">${t("Move original to trash")}</button>
    <button class="btn" data-keep="${c.kind}:${c.id}">${t("Keep it")}</button></div>`;
}

function toast(msg, err = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.className = err ? "err" : "";
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), err ? 6000 : 2600);
}

function capHTML(g, { title = true } = {}) {
  const art = g.has_cover
    ? `<img src="/art/${g.id}/cover?v=${bust}" alt="" loading="lazy">`
    : `<div class="ph" style="${phStyle(g)}"><b>${esc(g.name)}</b></div>`;
  return `<div class="col"><div class="cap" data-id="${g.id}">${art}
    <span class="badge">${esc(g.platform)}</span>${g.running ? `<span class="playing">${t("PLAYING")}</span>` : ""}${g.favorite ? '<span class="fav">★</span>' : ""}
    ${starting.has(g.id) ? `<button class="quick starting" disabled aria-label="${t("Starting")}">…</button>`
      : `<button class="quick" data-play="${g.id}" title="${t("Play")}" aria-label="${esc(t("Play {name}", { name: g.name }))}">▶</button>`}</div>
    ${title ? `<div class="cap-title">${esc(g.name)}</div>` : ""}</div>`;
}

function wideHTML(g) {
  const art = g.has_hero ? `<img src="/art/${g.id}/hero?v=${bust}" alt="">` : g.has_cover
    ? `<img src="/art/${g.id}/cover?v=${bust}" alt="" style="object-position:center 25%">` : `<div class="ph" style="${phStyle(g)}"><b>${esc(g.name)}</b></div>`;
  return `<div class="col"><div class="cap wide" data-id="${g.id}"><div class="art">${art}${g.has_hero && g.has_logo ? `<img class="wide-logo" src="/art/${g.id}/logo?v=${bust}" alt="">` : ""}<span class="badge">${esc(g.platform)}</span></div>
    <div class="stat">${starting.has(g.id) ? `<button class="big-play starting" disabled aria-label="${t("Starting")}">…</button>` : `<button class="big-play" data-play="${g.id}" aria-label="${t("Play")}">${g.running ? "■" : "▶"}</button>`}
    <div class="lines"><b>${t("PLAYTIME")}</b>${esc(t("Last session: {when}", { when: when(g.lastplayed) }))}<br>${esc(t("Total: {time}", { time: hours(g.playtime) }))}</div></div></div></div>`;
}

// ── Lateral ──
function filtered() {
  const q = $("#search").value.trim().toLowerCase();
  const f = $("#filter").value;
  return games.filter((g) => (!q || g.name.toLowerCase().includes(q))
    && (f === "all" || (f === "fav" && g.favorite) || (f === "run" && g.running) || f === "p:" + g.platform || (f.startsWith("c:") && catIds(g).includes(+f.slice(2)))));
}

function renderFilter() {
  const sel = $("#filter"), cur = sel.value || "all";
  const plats = [...new Set(games.map((g) => g.platform))].sort();
  sel.innerHTML = `<option value="all">${t("All games")}</option><option value="fav">${t("Favorites")}</option><option value="run">${t("Running")}</option>`
    + (cats.length ? `<optgroup label="${t("Categories")}">${cats.map((c) => `<option value="c:${c.id}">${esc(c.name)}</option>`).join("")}</optgroup>` : "")
    + `<optgroup label="${t("Platforms")}">${plats.map((p) => `<option value="p:${esc(p)}">${esc(p)}</option>`).join("")}</optgroup>`;
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : "all";
}

function renderSide() {
  const list = filtered();
  const groups = [];
  const fav = list.filter((g) => g.favorite);
  if (fav.length) groups.push(["fav", t("FAVORITES"), fav]);
  for (const c of cats) {
    const gs = list.filter((g) => catIds(g).includes(c.id));
    if (gs.length) groups.push(["c:" + c.id, c.name.toUpperCase(), gs]);
  }
  groups.push(["all", t("ALL GAMES"), list]);
  const cur = view.name === "game" ? view.id : null;
  $("#side-list").innerHTML = groups.map(([key, name, gs]) => `
    <div class="group" data-group="${esc(key)}"><span class="tw">${collapsed[key] ? "+" : "–"}</span>${esc(name)} <span class="n">(${gs.length})</span></div>
    ${collapsed[key] ? "" : gs.map((g) => `<button class="item${g.id === cur ? " sel" : ""}${g.running ? " running" : ""}" data-id="${g.id}">
      ${g.has_icon ? `<img class="ic" src="/art/${g.id}/icon" alt="">` : g.has_cover ? `<img class="ic" src="/art/${g.id}/cover?v=${bust}" alt="">`
        : `<span class="ic" style="${phStyle(g)}">${esc(initials(g.name))}</span>`}
      <span class="nm">${esc(g.name)}</span>${g.running ? '<span class="run-dot"></span>' : ""}</button>`).join("")}`).join("");
}

// ── Inicio ──
const SORTS = { name: "Alphabetical", category: "Category", last: "Last played", time: "Playtime", added: "Recently added", platform: "Platform" };
function sorted(list) {
  const a = [...list];
  const byName = (x, y) => x.name.localeCompare(y.name, LOCALE);
  const cmp = { name: byName, last: (x, y) => y.lastplayed - x.lastplayed, time: (x, y) => y.playtime - x.playtime,
    added: (x, y) => y.added - x.added, category: byName, platform: (x, y) => x.platform.localeCompare(y.platform) || byName(x, y) }[sortBy];
  return a.sort(cmp);
}

// "Sort by: Category": una sección por categoría (un juego en varias sale en cada una) y al final los que no tienen.
function byCategoryHTML(list) {
  const secs = cats.map((c) => [c.name, list.filter((g) => catIds(g).includes(c.id))]);
  secs.push([t("Uncategorized"), list.filter((g) => !catIds(g).length)]);
  return secs.filter(([, gs]) => gs.length).map(([name, gs]) => `<h3 class="cat-head">${esc(name)} <span class="n">(${gs.length})</span></h3>
    <div class="grid">${sorted(gs).map((g) => capHTML(g)).join("")}</div>`).join("");
}

function renderHome() {
  const el = $("#view-home");
  if (!games.length) {
    el.innerHTML = `<div class="empty"><h2>${t("Your library is empty")}</h2>
      <p>${t("Games installed in Lutris show up here on their own. You can also add Linux programs, Windows .exe files or console ROMs (with their emulator, be it a binary, an AppImage or a Flatpak).")}</p>
      <p><button class="btn primary" data-act="add">＋ ${t("Add a game")}</button></p></div>`;
    return;
  }
  const list = filtered();
  const notes = copies.map((c) => noticeHTML(c)).filter(Boolean);
  const done = copies.filter((c) => c.copy_state === "done" && c.original_exists);
  const recent = [...games].filter((g) => g.lastplayed).sort((a, b) => b.lastplayed - a.lastplayed).slice(0, 10);
  let html = "";
  if (notes.length) {
    html += `<div class="notices-head">${t("LIBRARY")} ${done.length > 1 ? `<button class="btn" data-trash-all="1">${esc(t("Move the {n} originals to trash ({size})", { n: done.length, size: size(done.reduce((s, c) => s + c.copy_total, 0)) }))}</button>` : ""}</div>${notes.join("")}`;
  }
  if (recent.length) {
    let prev = null;
    const cols = recent.map((g, i) => {
      const w = when(g.lastplayed);
      const label = w !== prev ? w : "";
      prev = w;
      return `<div class="col"><div class="when">${esc(label)}</div>${i === 0 ? wideHTML(g) : capHTML(g, { title: false })}</div>`;
    }).join("");
    html += `<div class="shelf-wrap"><div class="shelf-head"><h2>${t("Recent games")}</h2><div class="rule"></div>
      <div class="arrows"><button data-scroll="-1" aria-label="${t("Previous")}">‹</button><button data-scroll="1" aria-label="${t("Next")}">›</button></div></div>
      <div class="shelf" id="recent-shelf">${cols}</div></div>`;
  }
  const favs = games.filter((g) => g.favorite);
  if (favs.length) {
    html += `<div class="shelf-wrap"><div class="shelf-head"><h2>${t("Favorites")} <span class="n">(${favs.length})</span></h2><div class="rule"></div></div>
      <div class="shelf">${favs.map((g) => capHTML(g)).join("")}</div></div>`;
  }
  html += `<div class="shelf-wrap"><div class="shelf-head"><h2>${esc($("#filter").selectedOptions[0]?.text || t("All games"))} <span class="n">(${list.length})</span></h2>
    <span class="lbl">${t("SORT BY")}</span><select id="sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${k === sortBy ? " selected" : ""}>${t(v)}</option>`).join("")}</select>
    <div class="rule"></div></div>${sortBy === "category" ? byCategoryHTML(list) : `<div class="grid">${sorted(list).map((g) => capHTML(g)).join("")}</div>`}</div><div style="height:30px"></div>`;
  const top = el.scrollTop;
  el.innerHTML = html;
  el.scrollTop = top;
}

// ── Página de un juego ──
function renderGame(id) {
  const g = byId(id);
  const el = $("#view-game");
  if (!g) { go({ name: "home" }, false); return; }
  const bg = g.has_hero ? `<div class="bg" style="background-image:url('/art/${g.id}/hero?v=${bust}')"></div>`
    : g.has_cover ? `<div class="bg blur" style="background-image:url('/art/${g.id}/cover?v=${bust}')"></div>` : `<div class="bg" style="${phStyle(g)}"></div>`;
  const facts = [[t("Platform"), g.platform], [t("Launched with"), launcher(g)]];
  if (g.kind !== "lutris") facts.push([g.kind === "rom" ? "ROM" : t("Executable"), g.exe]);
  if (g.args) facts.push([t("Arguments"), g.args]);
  if (g.prefix) facts.push([t("Wine prefix"), g.prefix]);
  if (g.kind === "lutris") facts.push([t("Lutris identifier"), g.lutris_slug]);
  facts.push([t("Added"), new Date(g.added * 1000).toLocaleDateString(LOCALE, { day: "numeric", month: "long", year: "numeric" })]);
  const err = lastError[g.id];
  const top = el.scrollTop;
  el.innerHTML = `<div class="hero">${bg}<div class="shade"></div>
      ${!g.has_hero && g.has_cover ? `<img class="mini-cap" src="/art/${g.id}/cover?v=${bust}" alt="">` : ""}
      ${g.has_logo ? `<img class="logo${!g.has_hero && g.has_cover ? " beside" : ""}" src="/art/${g.id}/logo?v=${bust}" alt="${esc(g.name)}">` : `<h1>${esc(g.name)}</h1>`}</div>
    <div class="bar">
      ${starting.has(g.id) ? `<button class="play starting" disabled aria-busy="true">${t("STARTING…")}</button>`
        : g.running ? `<button class="play stop" data-stop="${g.id}">■ ${t("STOP")}</button>` : `<button class="play" data-play="${g.id}">▶ ${t("PLAY")}</button>`}
      <div class="kv">${t("LAST SESSION")}<b>${esc(when(g.lastplayed))}</b></div>
      <div class="kv">${t("PLAYTIME")}<b>${esc(hours(g.playtime))}</b></div>
      <div class="kv">${t("PLATFORM")}<b>${esc(g.platform)}</b></div>
      <div class="spacer"></div>
      <button class="icon-btn${g.favorite ? " on" : ""}" data-fav="${g.id}" title="${t("Favorite")}" aria-label="${t("Favorite")}">★</button>
      <button class="icon-btn" data-menu="${g.id}" title="${t("Options")}" aria-label="${t("Options")}">⚙</button>
    </div>
    ${(() => { const c = copies.find((x) => x.kind === "game" && x.id === g.id); return c ? noticeHTML(c, "game-notice") : ""; })()}
    <div class="game-body">
      <div class="panel"><h3>${t("DETAILS")}</h3><dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl></div>
      <div class="panel"><h3>${t("ACTIVITY")}</h3>
        ${g.running ? `<p>${t("Running right now.")}</p>` : `<p class="muted">${esc(t("Last session: {when}", { when: when(g.lastplayed) }))}<br>${esc(t("Total time: {time}", { time: hours(g.playtime) }))}</p>`}
        <div id="console-save"></div>
        ${err ? `<h3 style="margin-top:16px">${t("LAST ERROR")}</h3><p>${esc(err.message)}</p>${err.log ? `<pre class="log">${esc(err.log)}</pre>` : ""}` : ""}
      </div>
    </div>`;
  el.scrollTop = top;
  if (g.platform === "Nintendo 3DS") renderConsoleSave(g);
}

// ── Partidas de la consola (console.lux) ──
const CONSOLE_STATE = {
  no_id: "This ROM can't be matched with the console: it's encrypted or has no title ID.",
  no_emulator: "Only Azahar's saves can be synced with the console.",
  none: "No save yet, here or on the console.",
  empty: "There is a save from the console. Open the game once so that the emulator creates its own, then choose which one to keep.",
  new: "Not stored for the console yet.",
  same: "In step with the console's last upload.",
  changed: "Played here since the last sync.",
  newer: "Played on the console since the last sync.",
  conflict: "This save and the console's are different. Choose which one to keep: the other one stays stored as an older version.",
};
async function renderConsoleSave(g) {
  const r = await api(`/api/games/${g.id}/console`).catch(() => ({ state: "off" }));
  const el = $("#console-save");
  if (!el || view.name !== "game" || view.id !== g.id || !CONSOLE_STATE[r.state]) return;
  const b = (side, label) => `<button class="btn" data-console="${g.id}" data-side="${side}">${esc(t(label))}</button> `;
  el.innerHTML = `<h3 style="margin-top:16px">${t("CONSOLE SAVE")}</h3><p>${esc(t(CONSOLE_STATE[r.state]))}</p>`
    + (g.running ? "" : r.state === "conflict" ? b("here", "Keep this computer's") + b("console", "Keep the console's")
      : ["new", "changed", "newer"].includes(r.state) ? b("", "Sync now") : "");
}
// "Gestionar archivos de guardado": el QR que lee la cámara de la consola. Mientras está abierto se pregunta cada 2 s.
const LINKED = {
  same: "The console has read the code: both have the same save.",
  up: "The console's save was newer: it has been brought here.",
  down: "This computer's save was newer: the console has it now.",
  choose: "Both were played and there is no telling which is newer: choose on the console.",
};
function drawQR(canvas, text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  // Grande y con su margen blanco: la cámara de la 3DS es de 0,3 megapíxeles.
  const n = qr.getModuleCount(), quiet = 4, cell = Math.floor(340 / (n + quiet * 2)), c = canvas.getContext("2d");
  canvas.width = canvas.height = (n + quiet * 2) * cell;
  c.fillStyle = "#fff";
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = "#000";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) c.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell);
}
async function openSaves(g) {
  const d = $("#saves-dialog"), canvas = $("#saves-qr"), how = $("#saves-how"), state = $("#saves-state"), actions = $("#saves-actions");
  const buttons = (list) => {
    actions.innerHTML = [...list, ["Close", () => d.close()]].map(([label], i) => `<button type="button" class="btn" data-b="${i}">${esc(t(label))}</button>`).join("");
    actions.querySelectorAll("button").forEach((b, i) => (b.onclick = [...list, ["Close", () => d.close()]][i][1]));
  };
  const keep = async (side) => {
    await api(`/api/games/${g.id}/console`, { keep: side }).catch((e) => toast(e.message, true));
  };
  $("#saves-title").textContent = t("Save files of {name}", { name: g.name });
  canvas.hidden = true;
  how.textContent = state.textContent = "";
  buttons([]);
  d.showModal();
  const on = await api("/api/console").then((r) => r.on, () => false);
  if (!on) {
    how.textContent = t("Links a console on the same Wi-Fi: whichever save is newer replaces the other. While Prisma Arcade is open, it will listen on your home network.");
    const yes = await new Promise((resolve) => {
      buttons([["Link a console", () => resolve(true)]]);
      d.addEventListener("close", () => resolve(false), { once: true });
    });
    if (!yes) return;
    buttons([]);
    try { await api("/api/console", { on: "1" }); } catch (e) { state.textContent = e.message; return; }
    $("#console-on").checked = true;
  }
  let code = "", first = null, shown = "", late = 0;
  while (d.open) {
    let r;
    try { r = await api(`/api/games/${g.id}/link`, {}); } catch (e) { r = { state: "", error: e.message }; }
    if (!d.open) break;
    if (r.code && r.code !== code) drawQR(canvas, (code = r.code));
    canvas.hidden = !r.code;
    how.textContent = r.code ? t("On the 3DS, open SaveSync, pick this game and point the camera at the code. If it can't connect, allow TCP port {port} in this computer's firewall.", { port: r.port }) : "";
    if (r.linked_at !== undefined && first === null) first = r.linked_at;
    const linked = r.linked_at > first ? t(LINKED[r.linked] || "") : "";
    const text = r.error ? t(r.error) : r.state === "running" ? t("Close the game first.")
      : r.state === "starting" ? (++late < 6 ? t("Starting") + "…" : t("Not listening yet. If this doesn't change, another program is using port {port}.", { port: r.port }))
      : ["empty", "conflict"].includes(r.state) || !linked ? t(CONSOLE_STATE[r.state] || "") : linked;
    if (text + r.state !== shown) {   // sin repintar los botones debajo del ratón
      shown = text + r.state;
      state.textContent = text;
      buttons(r.state === "conflict" ? [["Keep this computer's", () => keep("here")], ["Keep the console's", () => keep("console")]] : []);
    }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  if (view.name === "game" && view.id === g.id) renderConsoleSave(g);
}
async function renderConsoleInfo() {
  const r = await api("/api/console").catch(() => null);
  if (!r) return;
  $("#console-on").checked = r.on;
  $("#console-info").innerHTML = !r.on ? "" : !r.running
    ? `<p class="muted">${esc(t("Not listening yet. If this doesn't change, another program is using port {port}.", { port: r.port }))}</p>`
    : `<p class="muted">${esc(t("In SaveSync's settings on the 3DS, type this address and key. If it can't connect, allow TCP port {port} in this computer's firewall.", { port: r.port }))}</p>
      <dl class="facts"><dt>${t("Server")}</dt><dd>${esc(r.address || "?")}${r.port === "8790" ? "" : ":" + esc(r.port)}</dd><dt>${t("Key")}</dt><dd>${esc(r.key)}</dd></dl>`
      + r.saves.map((x) => `<div class="row"><span>${esc(x.name)}</span><span class="muted">${esc(new Date(x.at * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" }))} · ${esc(t("Versions: {n}", { n: x.versions }))}</span></div>`).join("");
}

// ── Emuladores ──
function renderEmus() {
  const installed = new Set(meta.emulators.map((e) => e.flatpak).filter(Boolean));
  const names = new Set(meta.emulators.map((e) => e.name.toLowerCase()));
  const missing = meta.os === "windows" ? [] : meta.known.filter((k) => k.flatpak && !installed.has(k.flatpak) && !names.has(k.name.toLowerCase()));
  const emuRow = (e) => {
    const plats = e.platforms.split(",").filter(Boolean);
    const kind = e.flatpak ? "Flatpak" : /\.appimage$/i.test(e.exec) ? "AppImage" : t("Binary");
    return `<div class="emu"><div class="logo" style="background:hsl(${hue(e.name)},50%,35%)">${esc(initials(e.name))}</div>
      <div class="meta"><b>${esc(e.name)}</b> <span class="muted">· ${kind}${e.detected ? " · " + t("detected") : ""}${e.copy_dest && e.copy_state !== "queued" && e.copy_state !== "copying" ? " · " + t("copy in the library") : ""}</span>
      <div title="${esc(e.exec)}">${esc(e.exec)} ${esc(JSON.parse(e.args || "[]").join(" "))}</div>
      <div>${plats.map((p) => `<span class="tag">${esc(p)}</span>`).join("") || `<span class="muted">${t("No platforms")}</span>`}</div></div>
      <button class="btn" data-emu-open="${e.id}" title="${t("Default settings (controls, graphics…) for all its games")}">${t("Configure emulator")}</button><button class="btn" data-emu-edit="${e.id}">${t("Edit")}</button><button class="btn danger" data-emu-del="${e.id}">${t("Remove")}</button></div>`;
  };
  $("#view-emus").innerHTML = `<div class="page"><h1>${t("Emulators")}</h1>
    <p class="muted">${t("A console game opens with the emulator you choose for it or, if none, with the first one for its platform. Any binary or AppImage works (recognised by its name: Eden, Ryujinx, Dolphin, PCSX2…), or a Flatpak.")}</p>
    <div class="row" style="justify-content:flex-start"><button class="btn primary" data-act="emu-add">＋ ${t("Add emulator")}</button>
    <button class="btn" data-act="emu-detect">${t("Detect again")}</button></div>
    ${copies.filter((c) => c.kind === "emu").map((c) => noticeHTML(c)).join("")}
    <h2>${t("IN USE ({n})", { n: meta.emulators.length })}</h2>${meta.emulators.map(emuRow).join("") || `<p class="muted">${t("None yet.")}</p>`}
    ${missing.length ? `<h2>${t("INSTALL FROM FLATHUB")}</h2>${missing.map((k) => `<div class="emu"><div class="logo" style="background:hsl(${hue(k.name)},30%,25%)">${esc(initials(k.name))}</div>
      <div class="meta"><b>${esc(k.name)}</b><div>${k.platforms.split(",").map((p) => `<span class="tag">${esc(p)}</span>`).join("")}</div></div>
      <button class="btn" data-flatpak="${esc(k.flatpak)}">${t("Install")}</button></div>`).join("")}` : ""}</div>`;
}

// ── Navegación ──
function go(v, push = true) {
  if (push && JSON.stringify(v) !== JSON.stringify(view)) { back.push(view); fwd.length = 0; }
  view = v;
  render();
  if (v.name === "game") $("#view-game").scrollTop = 0;
}
function render() {
  const tab = view.name === "emus" ? "emus" : view.name === "settings" ? "settings" : "library";
  $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  $$(".view").forEach((v) => v.classList.remove("on"));
  $("#view-" + view.name).classList.add("on");
  $("#home-btn").classList.toggle("on", view.name === "home");
  renderSide();
  if (view.name === "home") renderHome();
  if (view.name === "game") renderGame(view.id);
  if (view.name === "emus") renderEmus();
  if (view.name === "settings") renderConsoleInfo();
  const cur = copies.find((c) => c.copy_state === "copying");
  if (cur) {
    $("#status").textContent = t("Copying {name}… {pct} %", { name: cur.name, pct: cur.copy_total ? Math.min(100, Math.round((cur.copied / cur.copy_total) * 100)) : 0 });
    copyStatus = true;
  } else if (copyStatus) { $("#status").textContent = ""; copyStatus = false; }
  const run = running();
  $("#running-count").textContent = run.length ? `▶ ${run.map((g) => g.name).join(", ")}` : "";
}

async function load() {
  [games, meta, copies, cats] = await Promise.all([api("/api/games"), api("/api/meta"), api("/api/copies"), api("/api/categories")]);
  const win = meta.os === "windows";
  document.documentElement.classList.toggle("win", win);
  renderFilter();
  render();
}

// ── Acciones ──
async function play(id) {
  const g = byId(id);
  if (!g) return;
  if (g.running) { if (view.name !== "game") go({ name: "game", id }); return; }
  if (starting.has(id)) return;
  starting.add(id);
  render();
  delete lastError[id];
  $("#status").textContent = t("Starting {name}…", { name: g.name });
  try {
    await api(`/api/games/${id}/play`, {});
    toast(t("{name} is starting", { name: g.name }));
  } catch (e) {
    lastError[id] = { message: e.message, log: e.log };
    toast(e.message, true);
    if (view.name !== "game" || view.id !== id) go({ name: "game", id });
  }
  $("#status").textContent = "";
  starting.delete(id);
  await load();
}
async function stop(id) {
  await api(`/api/games/${id}/stop`, {}).catch((e) => toast(e.message, true));
  setTimeout(load, 1200);
}

function openMenu(id, x, y) {
  const g = byId(id);
  const m = $("#menu");
  const items = [
    [g.running ? t("Stop") : t("Play"), () => (g.running ? stop(id) : play(id))],
    ["-"],
    [g.favorite ? t("Remove from favorites") : t("Add to favorites"), () => api(`/api/games/${id}/favorite`, { on: g.favorite ? "" : "1" }).then(load)],
    [t("Categories"), null, "cats"],
    [t("Properties…"), () => openGameDialog(g)],
    [t("Find images online"), async () => {
      toast(t("Searching images for {name}…", { name: g.name }));
      await api(`/api/games/${id}/find-art`, {}).catch((e) => toast(e.message, true));
      await load();
      bust = Date.now();
      render();
    }],
    [t("Open folder"), () => api(`/api/games/${id}/folder`, {}).catch(() => toast(t("No folder for this game"), true))],
  ];
  if (g.kind === "lutris") items.push([t("Configure in Lutris"), () => api("/api/lutris/open", {})]);
  if (g.kind !== "lutris" && !g.disc_exe) items.push([t("Prepare for disc"), async () => {
    const r = await api(`/api/games/${id}/disc-prepare`, {}).catch((e) => (toast(e.message, true), null));
    if (r) toast(t("Ready: burn the contents of {dir}", { dir: r.dir }));
  }]);
  if (g.platform === "Nintendo 3DS") items.push([t("Manage save files"), () => openSaves(g)]);
  if (g.kind === "rom") items.push([t("Configure emulator"), () => api(`/api/games/${id}/emulator`, {}).catch((e) => toast(e.message, true))]);
  items.push(["-"], [g.kind === "lutris" ? t("Hide from library") : t("Remove from library"), async () => {
    const copied = g.kind !== "lutris" && !g.disc_exe && g.copy_dest && g.copy_state !== "copying" && g.copy_state !== "queued";
    const r = await ask({ title: t("Remove “{name}”?", { name: g.name }), ok: t("Remove"), danger: true,
      text: g.kind === "lutris" ? t("It's hidden from Prisma Arcade. It stays installed in Lutris.") : copied ? t("It's removed from the library.") : t("It's removed from the library. No file is deleted."),
      check: copied ? t("Also move its copy to trash ({path})", { path: g.copy_dest }) : "" });
    if (!r.ok) return;
    await api(`/api/games/${id}/delete`, { files: r.checked ? "1" : "" }).catch((e) => toast(e.message, true));
    if (view.name === "game") go({ name: "home" });
    load();
  }]);
  m.innerHTML = items.map(([label, , sub], i) => (label === "-" ? "<hr>" : sub
    ? `<div class="sub-host"><button type="button" class="has-sub">${esc(label)}<span class="arrow">›</span></button><div class="menu submenu" id="cat-sub"></div></div>`
    : `<button data-i="${i}">${esc(label)}</button>`)).join("");
  renderCatSub(g);
  m.onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b || b.classList.contains("has-sub")) return;
    if (b.dataset.manage) { m.hidden = true; openCatDialog(g); return; }
    if (b.dataset.cat) {
      // Marcar o desmarcar al momento, sin cerrar el menú (como en Steam se pueden tocar varias seguidas).
      const ids = new Set(catIds(g));
      const c = +b.dataset.cat;
      if (ids.has(c)) ids.delete(c); else ids.add(c);
      await api(`/api/games/${id}/categories`, { ids: [...ids].join(",") }).catch((err) => toast(err.message, true));
      g.cats = [...ids].join(",");
      renderCatSub(g);
      load();
      return;
    }
    m.hidden = true;
    items[b.dataset.i][1]();
  };
  m.hidden = false;
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 8) + "px";
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + "px";
  // El submenú sale a la derecha; si no cabe, a la izquierda.
  m.classList.toggle("sub-left", m.getBoundingClientRect().right + 240 > innerWidth);
}
document.addEventListener("click", (e) => { if (!e.target.closest("#menu") && !e.target.closest("[data-menu]")) $("#menu").hidden = true; });

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-trash],[data-trash-all],[data-keep],[data-retry],[data-play],[data-stop],[data-fav],[data-menu],[data-id],[data-act],[data-scroll],[data-group],[data-emu-open],[data-emu-edit],[data-emu-del],[data-flatpak],[data-console]");
  if (!el) return;
  const d = el.dataset;
  if (d.trash) {
    const c = copyOf(d.trash);
    const r = await ask({ title: t("Move the original to trash?"), ok: t("Move to trash"), danger: true,
      text: t("{path} ({size}). The library copy is complete; you can restore it from the trash.", { path: c.copy_from, size: size(c.copy_total) }) });
    if (!r.ok) return;
    await api(`${copyUrl(c)}/trash-original`, {}).then(() => toast(t("Original moved to trash"))).catch((err) => toast(err.message, true));
    load();
  }
  else if (d.trashAll) {
    const done = copies.filter((c) => c.copy_state === "done" && c.original_exists);
    const r = await ask({ title: t("Move {n} originals to trash?", { n: done.length }), ok: t("Move to trash"), danger: true,
      text: done.map((c) => c.copy_from).join("\n") });
    if (!r.ok) return;
    for (const c of done) await api(`${copyUrl(c)}/trash-original`, {}).catch((err) => toast(err.message, true));
    toast(t("Originals moved to trash"));
    load();
  }
  else if (d.keep) { await api(`${copyUrl(copyOf(d.keep))}/keep-original`, {}); load(); }
  else if (d.retry) { await api(`${copyUrl(copyOf(d.retry))}/retry-copy`, {}); load(); }
  else if (d.play) { e.stopPropagation(); play(+d.play); }
  else if (d.stop) stop(+d.stop);
  else if (d.fav) { await api(`/api/games/${d.fav}/favorite`, { on: byId(+d.fav).favorite ? "" : "1" }); load(); }
  else if (d.menu) { const r = el.getBoundingClientRect(); openMenu(+d.menu, r.left - 180, r.bottom + 4); }
  else if (d.group) { collapsed[d.group] = !collapsed[d.group]; localStorage.setItem("prismaCollapsed", JSON.stringify(collapsed)); renderSide(); }
  else if (d.scroll) { const s = $("#recent-shelf"); s.scrollBy({ left: +d.scroll * s.clientWidth * .8 }); }
  else if (d.emuOpen) api(`/api/emulators/${d.emuOpen}/open`, {}).catch((err) => toast(err.message, true));
  else if (d.emuEdit) openEmuDialog(meta.emulators.find((x) => x.id === +d.emuEdit));
  else if (d.emuDel) {
    const em = meta.emulators.find((x) => x.id === +d.emuDel);
    const copied = em.copy_dest && em.copy_state !== "copying" && em.copy_state !== "queued";
    const r = await ask({ title: t("Remove “{name}”?", { name: em.name }), ok: t("Remove"), danger: true,
      text: copied ? t("It's removed from the emulator list.") : t("It's removed from the emulator list. The program is not deleted."),
      check: copied ? t("Also move its copy to trash ({path})", { path: em.copy_dest }) : "" });
    if (!r.ok) return;
    await api(`/api/emulators/${d.emuDel}/delete`, { files: r.checked ? "1" : "" }).catch((err) => toast(err.message, true));
    load();
  }
  else if (d.console) {
    el.disabled = true;
    await api(`/api/games/${d.console}/console`, { keep: d.side }).catch((err) => toast(err.message, true));
    renderConsoleSave(byId(+d.console));
  }
  else if (d.flatpak) installFlatpak(d.flatpak, el);
  else if (d.act === "add") openGameDialog(null);
  else if (d.act === "emu-add") openEmuDialog(null);
  else if (d.act === "emu-detect") { await api("/api/emulators/detect", {}); await load(); toast(t("Emulators detected again")); }
  else if (d.id) go({ name: "game", id: +d.id });
});
document.addEventListener("contextmenu", (e) => {
  // Nunca el menú del navegador (Atrás, Recargar…): en un campo de texto sí, por copiar y pegar.
  if (e.target.closest("input, textarea")) return;
  e.preventDefault();
  const el = e.target.closest("[data-id]");
  if (!el) return;
  openMenu(+el.dataset.id, e.clientX, e.clientY);
});
document.addEventListener("dblclick", (e) => { const el = e.target.closest(".item[data-id]"); if (el) play(+el.dataset.id); });
document.addEventListener("change", (e) => {
  if (e.target.id === "sort") { sortBy = e.target.value; localStorage.setItem("prismaSort", sortBy); renderHome(); }
});

$("#home-btn").onclick = () => go({ name: "home" });
$("#grid-btn").onclick = () => { go({ name: "home" }); setTimeout(() => $(".grid")?.scrollIntoView({ behavior: "smooth" }), 30); };
$("#filter").onchange = () => { renderSide(); if (view.name !== "home") go({ name: "home" }); else renderHome(); };
$("#search").oninput = () => { renderSide(); if (view.name === "home") renderHome(); };
$$("#tabs button").forEach((b) => (b.onclick = () => go({ name: b.dataset.tab === "library" ? "home" : b.dataset.tab })));
$("#back").onclick = () => { if (back.length) { fwd.push(view); view = back.pop(); render(); } };
$("#fwd").onclick = () => { if (fwd.length) { back.push(view); view = fwd.pop(); render(); } };
$("#add-game").onclick = () => openGameDialog(null);
$("#games-dir-pick").onclick = async () => { const r = await api("/api/pick-folder", {}); if (r.path) $("#games-dir").value = r.path; };
$("#games-dir-save").onclick = async () => {
  await api("/api/games-dir", { dir: $("#games-dir").value.trim() })
    .then((r) => toast(r.restart ? t("Saved: close and reopen Prisma Arcade to use that folder") : t("That's the current folder")))
    .catch((e) => toast(e.message, true));
};
$("#sgdb-save").onclick = async () => {
  await api("/api/settings", { sgdb_key: $("#sgdb-key").value });
  toast(t("Key saved: missing images will be searched for"));
};
api("/api/emu-fullscreen").then((r) => ($("#emu-fullscreen").checked = r.on)).catch(() => {});
$("#emu-fullscreen").onchange = (e) => api("/api/emu-fullscreen", { on: e.target.checked ? "1" : "0" }).catch((err) => toast(err.message, true));
$("#console-on").onchange = async (e) => {
  await api("/api/console", { on: e.target.checked ? "1" : "0" }).catch((err) => toast(err.message, true));
  // El servidor arranca en un par de segundos.
  for (const ms of [0, 3000, 3000]) { await new Promise((ok) => setTimeout(ok, ms)); await renderConsoleInfo(); }
};
$("#art-retry").onclick = async () => { await api("/api/art/retry-missing", {}); toast(t("Missing images will be searched for again")); };
$("#open-lutris").onclick = () => api("/api/lutris/open", {});
// Idioma: se guarda y se recarga la página entera (los textos fijos del HTML incluidos).
$("#lang").innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}"${k === LANG ? " selected" : ""}>${v}</option>`).join("");
$("#lang").onchange = (e) => { localStorage.setItem("prismaLang", e.target.value); location.reload(); };
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea")) { if (e.key === "Escape") e.target.blur(); return; }
  if (e.key === "/" || (e.ctrlKey && e.key === "f")) { e.preventDefault(); $("#search").focus(); }
  if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) $("#back").click();
  if (e.key === "Enter" && view.name === "game") play(view.id);
});

// ── Diálogo de juego (añadir / propiedades) ──
const gf = $("#game-form");
let editing = null;

function platformOptions(sel, value) {
  sel.innerHTML = meta.platforms.map((p) => `<option value="${esc(p.name)}"${p.name === value ? " selected" : ""}>${esc(p.name === "Linux" && meta.os === "windows" ? "Linux (WSL)" : p.name)}</option>`).join("");
}
function emulatorOptions() {
  const p = gf.platform.value;
  const cur = gf.emulator_id.value;
  const list = meta.emulators.filter((e) => e.platforms.split(",").includes(p));
  gf.emulator_id.innerHTML = `<option value="0">${t("Automatic")}${list.length ? ` (${esc(list[0].name)})` : " — " + t("none")}</option>`
    + meta.emulators.map((e) => `<option value="${e.id}">${esc(e.name)}${list.includes(e) ? "" : " " + t("(other platform)")}</option>`).join("");
  gf.emulator_id.value = [...gf.emulator_id.options].some((o) => o.value === cur) ? cur : "0";
}
function syncGameForm() {
  const p = gf.platform.value;
  gf.classList.toggle("rom", p !== "Windows" && p !== "Linux");
  gf.classList.toggle("win", p === "Windows");
  $("#exe-label").textContent = p === "Windows" ? t("Windows executable (.exe)") : p === "Linux" ? t("Executable, script or AppImage") : t("ROM / game image");
  emulatorOptions();
}
gf.platform.onchange = () => { syncGameForm(); copyPlan(); };
gf.exe.onchange = () => copyPlan();

// Qué se copiará: lo propone el servidor (solo el fichero o toda su carpeta) con los tamaños.
function copyModeOptions(p) {
  return `<option value="file">${esc(t("Only the file ({size})", { size: size(p.file_size) }))}</option>`
    + `<option value="folder"${p.folder_ok ? "" : " disabled"}>${esc(t("Its whole folder: {path} ({size})", { path: p.folder, size: p.folder_ok ? size(p.folder_size) : t("can't be copied whole") }))}</option>`;
}
async function copyPlan() {
  const scan = gf.classList.contains("scan");
  const box = $("#copy-box");
  $("#copy-label").textContent = scan ? t("Copy the ROMs to the Prisma Arcade library") : t("Copy to the Prisma Arcade library");
  if (scan) { $("#copy-note").textContent = t("Each ROM is copied to its own folder; afterwards you can send the originals to the trash."); box.hidden = false; return; }
  const exe = gf.exe.value.trim();
  if (!exe) { gf.copy_mode.innerHTML = ""; $("#copy-note").textContent = t("Choose the file to see what will be copied."); box.hidden = false; return; }
  try {
    const p = await api(`/api/copy-plan?exe_in=${encodeURIComponent(exe)}&platform=${encodeURIComponent(gf.platform.value)}`);
    box.hidden = p.inside_library;
    gf.copy_mode.innerHTML = copyModeOptions(p);
    gf.copy_mode.value = p.mode;
    const need = p.mode === "folder" ? p.folder_size : p.file_size;
    $("#copy-note").textContent = t("It's copied to {dest}/… and the game will launch from there. When it's done, Prisma Arcade will let you know so you can send the original to the trash.", { dest: p.dest })
      + (need > p.free ? " ⚠ " + t("Not enough space: {need} needed and {free} left.", { need: size(need), free: size(p.free) }) : "");
  } catch (e) { $("#copy-note").textContent = e.message; }
}
$$("#add-mode button").forEach((b) => (b.onclick = () => {
  $$("#add-mode button").forEach((x) => x.classList.toggle("on", x === b));
  gf.classList.toggle("scan", b.dataset.mode === "scan");
  copyPlan();
  if (b.dataset.mode === "scan" && (gf.platform.value === "Windows" || gf.platform.value === "Linux")) { gf.platform.value = "Nintendo Switch"; syncGameForm(); }
  $("#game-save").textContent = b.dataset.mode === "scan" ? t("Scan") : t("Add");
}));

function openGameDialog(g) {
  editing = g;
  gf.reset();
  gf.classList.remove("scan");
  gf.classList.toggle("edit", !!g);
  $$("#add-mode button").forEach((x, i) => x.classList.toggle("on", i === 0));
  $("#game-error").textContent = "";
  $("#game-dialog-title").textContent = g ? t("Properties of {name}", { name: g.name }) : t("Add a game");
  $("#game-save").textContent = g ? t("Save") : t("Add");
  platformOptions(gf.platform, g ? g.platform : "Linux");
  const lutris = g && g.kind === "lutris";
  for (const k of ["name", "platform", "exe", "args", "prefix", "workdir", "emulator_id"]) gf[k].disabled = lutris;
  if (g) {
    for (const k of ["name", "exe", "args", "prefix", "workdir", "cover", "hero"]) gf[k].value = g[k] || "";
  }
  syncGameForm();
  if (g) gf.emulator_id.value = g.emulator_id || "0";
  if (!g) { copyPlan(); discTargets(); }
  $("#game-dialog").showModal();
}

// «Ponerlo en un disco» (disc.lux): en vez de a la biblioteca, el juego va a una unidad montada o a un DVD.
async function discTargets() {
  const list = await api("/api/disc/targets").catch(() => []);
  gf.target.innerHTML = `<option value="">${esc(t("No, keep it on this computer"))}</option>` + list.map((d) => {
    const text = d.kind === "dvd" ? t("Burn a DVD in {name}", { name: d.name }) : t("Copy to the drive {name} ({free} free)", { name: d.name, free: size(d.free) });
    return `<option value="${esc(d.path)}"${d.busy ? " disabled" : ""}>${esc(text + (d.busy ? " · " + t("it already has a game") : ""))}</option>`;
  }).join("");
  discNote();
}
function discNote() {
  const on = !!gf.target.value;
  gf.classList.toggle("to-disc", on);
  $("#disc-note").textContent = on ? t("The game goes to the disc with its id and images, and the disc is named after it. The library remembers the disc, not where it's mounted: to play, insert it.") : "";
}
gf.target.onchange = discNote;
// Una grabación en curso: se sigue hasta que acaba.
async function watchBurn() {
  const b = await api("/api/disc/burn").catch(() => ({}));
  if (b.state === "burning") {
    $("#status").textContent = t("Burning the disc of {name}…", { name: b.name });
    setTimeout(watchBurn, 3000);
    return;
  }
  $("#status").textContent = "";
  if (b.state === "done") toast(t("The disc of {name} is ready", { name: b.name }));
  if (b.state === "error") toast(t("Couldn't burn the disc of {name}", { name: b.name }) + (b.error ? ": " + b.error.trim().split("\n").pop() : ""), true);
  if (b.state) load().catch(() => {});
}
$("#game-cancel").onclick = () => $("#game-dialog").close();

$$("[data-pick]").forEach((b) => (b.onclick = async () => {
  const folder = b.dataset.pick === "dir";
  const r = await api(folder ? "/api/pick-folder" : "/api/pick-file", {}).catch((e) => (toast(e.message, true), { path: "" }));
  if (!r.path) return;
  const form = b.closest("form");
  form[b.dataset.pick].value = r.path;
  if (b.dataset.pick === "exe" && !form.name.value) {
    form.name.value = r.path.split("/").pop().replace(/\.[^.]+$/, "").replace(/[([].*$/, "").replace(/[_.]+/g, " ").trim();
    if (/\.exe$/i.test(r.path)) { form.platform.value = "Windows"; syncGameForm(); }
    else if (/\.appimage$|\.sh$|\.x86_64$/i.test(r.path)) { form.platform.value = "Linux"; syncGameForm(); }
    else {
      const ext = r.path.split(".").pop().toLowerCase();
      const p = meta.platforms.find((p) => p.name !== "Linux" && p.name !== "Windows" && p.exts.includes(ext));
      if (p && (form.platform.value === "Linux" || form.platform.value === "Windows")) { form.platform.value = p.name; syncGameForm(); }
    }
  }
  // El catálogo (No-Intro/Redump) sabe el nombre de la ROM por el código de su cabecera.
  if (b.dataset.pick === "exe" && form === gf) {
    const guessed = form.name.value;
    api(`/api/identify?exe_in=${encodeURIComponent(r.path)}&platform=${encodeURIComponent(form.platform.value)}`)
      .then((id) => { if (id.name && form.name.value === guessed) form.name.value = id.name; }).catch(() => {});
  }
  if (b.dataset.pick === "exec") { guessEmu(r.path); emuCopyPlan(); }
  if (b.dataset.pick === "exe" || b.dataset.pick === "dir") copyPlan();
}));

gf.onsubmit = async (e) => {
  e.preventDefault();
  $("#game-error").textContent = "";
  const data = Object.fromEntries(new FormData(gf));
  try {
    if (gf.classList.contains("scan")) {
      const r = await api("/api/scan", { dir: data.dir, platform: gf.platform.value, emulator_id: gf.emulator_id.value, copy: gf.copy_on.checked ? "1" : "" });
      toast(r.added ? (gf.copy_on.checked ? t("{n} games added: they are being copied to the library", { n: r.added }) : t("{n} games added", { n: r.added }))
        : t("No new game found with those extensions"));
    } else if (editing) {
      await api(`/api/games/${editing.id}/update`, { ...data, name: gf.name.value, platform: gf.platform.value, exe: gf.exe.value,
        args: gf.args.value, prefix: gf.prefix.value, workdir: gf.workdir.value, emulator_id: gf.emulator_id.value });
    } else if (data.target) {
      const r = await api("/api/disc/make", { ...data, copy: gf.copy_mode.value || "file" });
      if (r.burning) { toast(t("Burning the disc. Don't take it out until it's ejected.")); watchBurn(); }
      else toast(t("Copying to the disc. I'll let you know when it's ready."));
      await load();
      go({ name: "game", id: r.id });
    } else {
      data.copy = gf.copy_on.checked && !$("#copy-box").hidden && gf.copy_mode.value ? gf.copy_mode.value : "none";
      delete data.copy_on; delete data.copy_mode;
      const r = await api("/api/games", data);
      if (r.warning) toast(t(r.warning), true);
      else if (data.copy !== "none") toast(t("Copying to the library. I'll let you know when you can delete the original."));
      await load();
      go({ name: "game", id: r.id });
    }
    $("#game-dialog").close();
    load();
  } catch (err) { $("#game-error").textContent = err.message; }
};

// ── Diálogo de emulador ──
const ef = $("#emu-form");
let editingEmu = null;
function guessEmu(path) {
  const base = path.split("/").pop().toLowerCase();
  const k = meta.known.find((k) => base.includes(k.key));
  if (!k) return;
  if (!ef.name.value) ef.name.value = k.name;
  if (!ef.args.value) ef.args.value = JSON.stringify(k.args);
  const ps = k.platforms.split(",");
  $$("#emu-platforms input").forEach((c) => (c.checked = c.checked || ps.includes(c.value)));
}
function openEmuDialog(e) {
  editingEmu = e;
  ef.reset();
  $("#emu-error").textContent = "";
  $("#emu-dialog-title").textContent = e ? t("Edit {name}", { name: e.name }) : t("Add emulator");
  ef.exec.disabled = !!e;
  $("#emu-copy-box").hidden = !!e;
  if (!e) emuCopyPlan();
  const ps = e ? e.platforms.split(",") : [];
  $("#emu-platforms").innerHTML = meta.platforms.filter((p) => p.name !== "Windows" && p.name !== "Linux")
    .map((p) => `<label><input type="checkbox" value="${esc(p.name)}"${ps.includes(p.name) ? " checked" : ""}>${esc(p.name)}</label>`).join("");
  if (e) { ef.exec.value = e.exec; ef.name.value = e.name; ef.args.value = e.args; }
  $("#emu-dialog").showModal();
}
// Igual que con los juegos: el servidor propone copiar solo el fichero (un AppImage) o toda su carpeta.
async function emuCopyPlan() {
  const exec = ef.exec.value.trim();
  ef.copy_mode.innerHTML = "";
  if (!exec) { $("#emu-copy-note").textContent = t("Choose the file to see what will be copied."); return; }
  try {
    const p = await api(`/api/copy-plan?exe_in=${encodeURIComponent(exec)}&platform=${meta.os === "windows" ? "Windows" : "Linux"}`);
    ef.copy_mode.innerHTML = copyModeOptions(p);
    ef.copy_mode.value = p.mode;
    $("#emu-copy-box").hidden = p.inside_library;
    $("#emu-copy-note").textContent = t("It's copied to {dest}/… and will launch from there. When it's done, Prisma Arcade will let you know so you can send the original to the trash.", { dest: p.dest + "/Emuladores" });
  } catch (err) { $("#emu-copy-note").textContent = err.message; }
}
ef.exec.onchange = emuCopyPlan;
$("#emu-cancel").onclick = () => $("#emu-dialog").close();
ef.onsubmit = async (ev) => {
  ev.preventDefault();
  const platforms = $$("#emu-platforms input:checked").map((c) => c.value).join(",");
  try {
    if (editingEmu) await api(`/api/emulators/${editingEmu.id}/update`, { name: ef.name.value, args: ef.args.value, platforms });
    else {
      const copy = ef.copy_on.checked && ef.copy_mode.value ? ef.copy_mode.value : "none";
      const r = await api("/api/emulators", { exec: ef.exec.value, name: ef.name.value, args: ef.args.value, platforms, copy });
      if (r.warning) toast(t(r.warning), true);
      else if (copy !== "none") toast(t("Copying the emulator to the library. I'll let you know when you can delete the original."));
    }
    $("#emu-dialog").close();
    load();
  } catch (err) { $("#emu-error").textContent = err.message; }
};

async function installFlatpak(id, btn) {
  try {
    await api("/api/flatpak/install", { id });
  } catch (e) { toast(e.message, true); return; }
  btn.disabled = true;
  btn.textContent = t("Installing…");
  $("#status").textContent = t("Installing {id} from Flathub…", { id });
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const s = await api("/api/flatpak/status");
    if (s.running) continue;
    $("#status").textContent = "";
    toast(s.ok ? t("Emulator installed") : t("Couldn't install {id}", { id }), !s.ok);
    load();
    return;
  }
}

// ── Cristal ──
const prefs = { glass: localStorage.getItem("prismaGlass") ?? "1", blur: localStorage.getItem("prismaBlur") ?? "1",
  opacity: localStorage.getItem("prismaOpacity") ?? "62", strength: localStorage.getItem("prismaBlurStrength") ?? "10" };
function applyDesign(sendBlur = true) {
  const root = document.documentElement;
  root.classList.toggle("glass", prefs.glass === "1");
  root.classList.toggle("blur", prefs.blur === "1");
  root.style.setProperty("--glass-a", String(prefs.opacity / 100));
  $("#glass-toggle").checked = prefs.glass === "1";
  $("#glass-blur").checked = prefs.blur === "1";
  $("#glass-opacity").value = prefs.opacity;
  $("#glass-blur-strength").value = prefs.strength;
  for (const [k, v] of Object.entries({ prismaGlass: prefs.glass, prismaBlur: prefs.blur, prismaOpacity: prefs.opacity, prismaBlurStrength: prefs.strength })) localStorage.setItem(k, v);
  if (sendBlur) api("/api/window/blur", { on: prefs.glass === "1" && prefs.blur === "1" ? "1" : "" }).catch(() => {});
}
$("#glass-toggle").onchange = (e) => { prefs.glass = e.target.checked ? "1" : "0"; applyDesign(); };
$("#glass-blur").onchange = (e) => { prefs.blur = e.target.checked ? "1" : "0"; applyDesign(); };
$("#glass-opacity").oninput = (e) => { prefs.opacity = e.target.value; applyDesign(false); };
$("#glass-blur-strength").onchange = (e) => { prefs.strength = e.target.value; applyDesign(false); api("/api/window/blur-strength", { value: e.target.value }).catch(() => {}); };

// ── Arranque y refresco ──
translateStatic();
applyDesign();
api("/api/games-dir").then((r) => ($("#games-dir").value = r.dir)).catch(() => {});
api("/api/settings").then((s) => ($("#sgdb-key").value = s.sgdb_key)).catch(() => {});
load().then(checkDisc).catch((e) => toast(e.message, true));
// Tiempo real: /api/live manda un evento cada vez que un juego arranca o termina. Si se corta, se reconecta.
async function live() {
  try {
    const r = await fetch("/api/live", { headers: { "X-Prisma-Token": token } });
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = dec.decode(value);
      if (chunk.includes("event: run")) load().catch(() => {});
      if (chunk.includes("event: disc")) checkDisc();
    }
  } catch {}
  setTimeout(live, 2000);
}
live();
watchBurn();
// Un disco de Prisma Arcade (disc.lux): si su juego está en la biblioteca se lanza; si no, se ofrece añadirlo.
async function checkDisc() {
  const r = await api("/api/disc/pending").catch(() => ({}));
  if (r.game_id) {
    await load();
    go({ name: "game", id: r.game_id });
    play(r.game_id);
  } else if (r.disc) {
    const d = r.disc;
    openGameDialog(null);
    gf.name.value = d.name;
    gf.platform.value = d.platform;
    syncGameForm();
    gf.exe.value = d.exe;
    gf.args.value = d.args;
    gf.disc_root.value = d.root;
    copyPlan();
    toast(t("Disc found: {name}", { name: d.name }));
  }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) load().catch(() => {}); });
setInterval(() => { if (copies.some((c) => c.copy_state === "queued" || c.copy_state === "copying")) load().catch(() => {}); }, 2000);
// Las imágenes se bajan en segundo plano (unas pocas cada 20 s): se refresca mientras quede alguna por buscar.
setInterval(() => { if (games.some((g) => !g.art_checked)) load().catch(() => {}); }, 15000);
// Al volver a la ventana, relee Lutris.
window.addEventListener("focus", () => api("/api/lutris/sync", {}).then(load).catch(() => {}));

// Submenú "Categories": todas, con ✓ las del juego, y debajo "Manage categories…".
function renderCatSub(g) {
  const sub = $("#cat-sub");
  if (!sub) return;
  const mine = new Set(catIds(g));
  sub.innerHTML = cats.map((c) => `<button type="button" data-cat="${c.id}"><span class="check">${mine.has(c.id) ? "✓" : ""}</span>${esc(c.name)}</button>`).join("")
    + (cats.length ? "<hr>" : "") + `<button type="button" data-manage="1"><span class="check">＋</span>${t("Manage categories…")}</button>`;
}

// ── Categorías de un juego: marcar, crear, renombrar y borrar ──
let catGame = null;
function renderCatList(checked) {
  $("#cat-list").innerHTML = cats.map((c) => `<div class="cat-row"><label class="inline"><input type="checkbox" value="${c.id}"${checked.has(c.id) ? " checked" : ""}> ${esc(c.name)}</label>
    <button type="button" class="btn" data-cat-rename="${c.id}">${t("Rename")}</button><button type="button" class="btn danger" data-cat-del="${c.id}">${t("Delete")}</button></div>`).join("")
    || `<p class="muted">${t("No categories yet: create the first one below.")}</p>`;
}
const catChecked = () => new Set($$("#cat-list input:checked").map((i) => +i.value));
function openCatDialog(g) {
  catGame = g;
  $("#cat-title").textContent = t("Categories of {name}", { name: g.name });
  $("#cat-new").value = "";
  renderCatList(new Set(catIds(g)));
  $("#cat-dialog").showModal();
}
async function addCategory() {
  const name = $("#cat-new").value.trim();
  if (!name) return;
  try {
    const c = await api("/api/categories", { name });
    const keep = catChecked();
    keep.add(c.id);
    cats = await api("/api/categories");
    renderCatList(keep);
    $("#cat-new").value = "";
  } catch (e) { toast(e.message, true); }
}
$("#cat-add").onclick = addCategory;
$("#cat-new").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addCategory(); } };
$("#cat-list").onclick = async (e) => {
  const b = e.target.closest("[data-cat-rename],[data-cat-del]");
  if (!b) return;
  const keep = catChecked();
  if (b.dataset.catRename) {
    const c = cats.find((x) => x.id === +b.dataset.catRename);
    const name = prompt(t("New name for the category"), c.name);
    if (!name || name.trim() === c.name) return;
    await api(`/api/categories/${c.id}/rename`, { name: name.trim() }).catch((err) => toast(err.message, true));
  } else {
    const c = cats.find((x) => x.id === +b.dataset.catDel);
    if (!confirm(t("Delete the category “{name}”? Games are not touched.", { name: c.name }))) return;
    await api(`/api/categories/${c.id}/delete`, {}).catch((err) => toast(err.message, true));
    keep.delete(c.id);
  }
  cats = await api("/api/categories");
  renderCatList(keep);
};
$("#cat-cancel").onclick = () => { $("#cat-dialog").close(); load(); };
$("#cat-form").onsubmit = async (e) => {
  e.preventDefault();
  await api(`/api/games/${catGame.id}/categories`, { ids: [...catChecked()].join(",") }).catch((err) => toast(err.message, true));
  $("#cat-dialog").close();
  load();
};

// ── Updates: the latest GitHub release, downloaded and put in place of the program (no compiler needed) ──
async function checkUpdate() {
  const u = await api("/api/update").catch(() => null);
  if (!u || !u.available) return;
  const dlg = $("#update-dialog"), go = $("#update-go");
  $("#update-hint").textContent = t("Version {version} (you have {current}). Changes since the installed version:", u);
  $("#update-notes").textContent = u.notes;
  $("#update-later").onclick = () => dlg.close();
  go.onclick = async () => {
    if (go.dataset.done) {
      await api("/api/restart", {}).catch(() => {});
      window.close();
      return;
    }
    go.disabled = true;
    go.textContent = t("Installing…");
    $("#update-error").textContent = "";
    try {
      await api("/api/update", {});
      $("#update-hint").textContent = t("Updated. Restart to use the new version.");
      go.dataset.done = "1";
      go.textContent = t("Restart Prisma Arcade");
    } catch (e) {
      $("#update-error").textContent = e.message;
      go.textContent = t("Update");
    }
    go.disabled = false;
  };
  dlg.showModal();
}
checkUpdate();
