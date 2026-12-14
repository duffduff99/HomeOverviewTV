import { h, icon, setIcon, weatherIcon, isNum, timeParts, fmtDate, setTimeOptions, resetFormatCache, friendly } from "./util.js";
import { Particles } from "./particles.js";
import { MusicPlayer } from "./music.js";
import { playChime } from "./chime.js";
import { CameraView, cameraOptions } from "./camera.js";
import * as weather from "./screens/weather.js";
import * as energy from "./screens/energy.js";
import * as cameras from "./screens/cameras.js";
import * as calendar from "./screens/calendar.js";
import * as tiles from "./screens/tiles.js";
import * as air from "./screens/air.js";
import * as indoor from "./screens/indoor.js";
import * as news from "./screens/news.js";

const SCREEN_TYPES = { weather, energy, cameras, calendar, tiles, air, indoor, news };
const $ = (sel) => document.querySelector(sel);

const app = {
  config: null, states: {}, data: {}, screens: new Map(), current: null,
  alerts: [], message: "", interrupt: null, theme: null, track: null,
};
const ctx = {
  get states() { return app.states; },
  get data() { return app.data; },
  get h12() { return app.config?.display?.time_format !== "24h"; },
  st: (id) => (id ? app.states[id] : undefined),
};

// ---------------------------------------------------------------- scaling
function fit() {
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  $("#stage").style.transform = `translate(-50%, -50%) scale(${scale})`;
}
window.addEventListener("resize", fit);
fit();

// ------------------------------------------------------------- websocket
let ws;
function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onmessage = (ev) => handle(JSON.parse(ev.data));
  ws.onopen = () => setConnection(true);
  ws.onclose = () => { setConnection(false); setTimeout(connect, 3000); };
}
const send = (msg) => ws?.readyState === 1 && ws.send(JSON.stringify(msg));

function setConnection(ok, haOk = true) {
  const el = $("#conn");
  el.hidden = ok && haOk;
  el.textContent = !ok ? "Reconnecting to channel server…" : "Waiting for Home Assistant…";
}

function handle(msg) {
  switch (msg.type) {
    case "init":
      // The server restarted with (possibly) new code: load it, rather than keep running the old page.
      if (app.version && msg.version && msg.version !== app.version) { location.reload(); return; }
      app.version = msg.version;
      app.config = msg.config;
      app.states = msg.states || {};
      app.data = msg.data || {};
      app.alerts = msg.alerts || [];
      app.message = msg.message || "";
      setTimeOptions({ timezone: msg.config.timezone, ...msg.config.display });
      resetFormatCache();
      applyTheme(msg.theme);
      buildScreens();
      music.apply(msg.music);
      setScreen(msg.screen);
      setInterrupt(msg.interrupt);
      setConnection(true, msg.connected);
      renderAll();
      break;
    case "states":
      Object.assign(app.states, msg.states);
      for (const [k, v] of Object.entries(msg.states)) if (v == null) delete app.states[k];
      setConnection(true, true);
      renderAll();
      break;
    case "data":
      if (msg.id != null) app.data[msg.key] = { ...(app.data[msg.key] || {}), [msg.id]: msg.value };
      else app.data[msg.key] = msg.value;
      renderAll();
      break;
    case "screen": setScreen(msg.screen); break;
    case "theme": applyTheme(msg.theme); break;
    case "alerts": app.alerts = msg.alerts; renderAlerts(); break;
    case "message": app.message = msg.message; renderTicker(); break;
    case "interrupt": setInterrupt(msg.interrupt); break;
    case "music": music.apply(msg.music); renderTicker(); break;
    case "music_cmd": if (msg.cmd === "skip") music.next(); break;
  }
}

// ----------------------------------------------------------------- theme
const particles = new Particles($("#particles"));
function applyTheme(theme) {
  if (!theme) return;
  app.theme = theme;
  const root = document.documentElement;
  const bg = $("#bg");
  bg.replaceChildren();
  bg.style.background = theme.background || "";
  if (theme.background_image) {
    bg.append(h("div.bg-image", { style: `background-image:url('${theme.base_url}${encodeURI(theme.background_image)}')` }));
  }
  if (theme.background_video) {
    const v = h("video.bg-video", { autoplay: true, muted: true, loop: true, playsinline: true, src: theme.base_url + encodeURI(theme.background_video) });
    v.muted = true;
    bg.append(v);
  }
  if (theme.decor) bg.append(h("div.bg-decor", { html: theme.decor }));
  bg.style.setProperty("--dim", theme.dim ?? 0.25);
  for (const [k, v] of Object.entries(theme.colors || {})) root.style.setProperty(`--${k}`, v);
  let link = $("#theme-css");
  if (theme.css) {
    if (!link) { link = h("link", { rel: "stylesheet", id: "theme-css" }); document.head.append(link); }
    link.href = theme.css;
  } else if (link) link.remove();
  document.body.dataset.theme = theme.id;
  particles.set(theme.particles, effectsOn(), particleOptions());
}

// ------------------------------------------------------------ broadcast mode
// The TV feed (through a modulator) gets its own look; a monitor keeps the
// normal one. A display picks with ?display=broadcast / ?display=monitor in its
// URL; otherwise display.mode in config.yaml decides.
const URL_MODE = new URLSearchParams(location.search).get("display");
function fadeSeconds() {
  const v = isBroadcast() ? (app.config.broadcast?.transition_seconds ?? 1) : (app.config.display?.transition_seconds ?? 1);
  return Math.max(0, Number(v) || 0);
}
function isBroadcast() {
  const mode = (URL_MODE || app.config?.display?.mode || "monitor").toLowerCase();
  return mode === "broadcast" || mode === "tv";
}
function effectsOn() {
  return isBroadcast() ? app.config?.broadcast?.effects !== false : app.config?.display?.effects !== false;
}
// Broadcast: particles as on a monitor unless particle_density/size/speed say otherwise.
function particleOptions() {
  if (!isBroadcast()) return {};
  const bc = app.config?.broadcast || {};
  const n = (v, d) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.min(x, 4) : d; };
  return { density: n(bc.particle_density, 1), size: n(bc.particle_size, 1), speed: n(bc.particle_speed, 1) };
}
function applyBroadcast() {
  const on = isBroadcast();
  const bc = app.config.broadcast || {};
  const body = document.body;
  body.classList.toggle("broadcast", on);
  if (!on) return;
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  // Tunable sizes and levels -> CSS custom properties.
  // Text sizes; 0 means "same as on a monitor" (the bolder weights still apply).
  const label = num(bc.label_size, 20, 0, 60), bodySize = num(bc.body_size, 28, 0, 80);
  body.classList.toggle("bc-design-labels", label === 0);
  body.classList.toggle("bc-design-body", bodySize === 0);
  if (label) body.style.setProperty("--bc-label", `${label}px`);
  if (bodySize) body.style.setProperty("--bc-body", `${bodySize}px`);
  body.classList.toggle("bc-reduced-motion", bc.animations === false);
  const line = Math.round(num(bc.line_width, 4, 2, 12) / 2) * 2;   // keep it even (interlace)
  body.style.setProperty("--bc-line", `${line}px`);
  body.style.setProperty("--bc-border", `${Math.max(2, line / 2)}px`);
  body.style.setProperty("--bc-panel-lift", num(bc.panel_lift, 0.12, 0, 0.5));
  body.style.setProperty("--bc-panel-mix", `${Math.round(num(bc.panel_lift, 0.12, 0, 0.4) * 250)}%`);
  body.style.setProperty("--bc-inner-lift", Math.min(0.5, num(bc.panel_lift, 0.12, 0, 0.5) * 0.85));
  body.style.setProperty("--bc-panel-l", (num(bc.panel_lift, 0.12, 0, 0.4) * 2.4).toFixed(3));
  body.style.setProperty("--bc-panel-alpha", num(bc.panel_opacity, 0.72, 0.2, 1));
  body.style.setProperty("--bc-panel-blur", `${num(bc.panel_blur, 16, 0, 40)}px`);
  body.style.setProperty("--bc-dither", num(bc.dither, 0.02, 0, 0.2));
  // Background: lift so nothing is darker than min_dark (hue kept), and desaturate.
  const m = num(bc.min_dark, 45, 0, 128) / 255;
  for (const f of document.querySelectorAll(".bc-bg-func")) {
    f.setAttribute("slope", (1 - m).toFixed(4));
    f.setAttribute("intercept", m.toFixed(4));
  }
  $("#bc-bg-sat").setAttribute("values", num(bc.background_saturation, 0.85, 0, 2));
}
function broadcastStageFilter() {
  // Optional lift for the whole picture, and a red boost against a cyan cast.
  if (!isBroadcast()) return "";
  const bc = app.config.broadcast || {};
  const lift = Math.min(0.3, Math.max(0, Number(bc.global_lift) || 0));
  const red = Math.min(1.3, Math.max(0.7, Number(bc.red_gain) || 1));
  if (!lift && red === 1) return "";
  for (const f of document.querySelectorAll(".bc-global-gb")) {
    f.setAttribute("slope", (1 - lift).toFixed(4)); f.setAttribute("intercept", lift.toFixed(4));
  }
  const r = $("#bc-global-r");
  r.setAttribute("slope", ((1 - lift) * red).toFixed(4)); r.setAttribute("intercept", lift.toFixed(4));
  return "url(#bc-global)";
}

// --------------------------------------------------------------- screens
function buildScreens() {
  for (const s of app.screens.values()) s.hide?.();
  app.screens.clear();
  app.current = null;
  const host = $("#screens");
  host.replaceChildren();
  const display = app.config.display || {};
  const broadcast = isBroadcast();
  const bc = app.config.broadcast || {};
  applyBroadcast();
  document.body.classList.toggle("no-effects", !effectsOn());
  document.body.classList.toggle("high-contrast", !broadcast && display.high_contrast === true);
  const safe = broadcast ? (bc.safe_area ?? 5) : (display.safe_area ?? 3);
  $("#stage").style.setProperty("--safe-x", `${safe * 19.2}px`);
  $("#stage").style.setProperty("--safe-y", `${safe * 10.8}px`);
  $("#stage").style.setProperty("--fade", `${fadeSeconds()}s`);
  // Picture adjustments, to compensate for a modulator or TV that shifts the image.
  const adj = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, 3) : 1; };
  let [br, co, sa] = [adj(display.brightness), adj(display.contrast), adj(display.saturation)];
  // levels: limited squeezes 0-255 into roughly 16-235 ("video" levels), for a
  // modulator/TV that treats the input as video and crushes dark greys.
  if (String(display.levels).toLowerCase() === "limited") co *= 219 / 255;
  const adjust = br === 1 && co === 1 && sa === 1 ? "" : `brightness(${br}) contrast(${co}) saturate(${sa})`;
  $("#stage").style.filter = [broadcastStageFilter(), adjust].filter(Boolean).join(" ");
  if (app.theme) particles.set(app.theme.particles, effectsOn(), particleOptions());
  $("#brand-name").textContent = app.config.name;
  $("#brand-sub").textContent = app.config.subtitle;
  document.title = `${app.config.name} TV`;

  const pills = $("#pills");
  pills.replaceChildren();
  for (const cfg of app.config.screens) {
    const mod = SCREEN_TYPES[cfg.type];
    if (!mod) continue;
    try {
      const screen = mod.create(cfg, ctx);
      screen.cfg = cfg;
      screen.pill = h("div.pill", h("span.pill-label", cfg.title || cfg.type), h("span.pill-bar"));
      pills.append(screen.pill);
      host.append(screen.el);
      app.screens.set(cfg.id, screen);
    } catch (err) {
      console.error("Screen failed to build", cfg, err);
    }
  }
  pills.append(h("span.pill-next", { id: "pill-next" }));
  if (!app.screens.size) {
    host.append(h("div.screen.is-active.empty-state", h("div.panel",
      h("h2", "No screens configured yet"), h("p", "Add screens to config.yaml - see config.example.yaml."))));
  }
}

function setScreen(info) {
  if (!info?.id) return;
  const next = app.screens.get(info.id);
  if (!next) return;
  const prev = app.current;
  if (prev !== next) {
    if (prev) {
      prev.el.classList.remove("is-active");
      prev.pill.classList.remove("is-active");
      const fadeMs = fadeSeconds() * 1000;
      setTimeout(() => { if (app.current !== prev) prev.hide?.(); }, fadeMs + 100);
    }
    next.el.classList.add("is-active");
    next.show?.();
  }
  app.current = next;
  try { next.update(ctx); } catch (e) { console.error(e); }
  // progress bar: restart animation for the remaining time
  next.pill.classList.remove("is-active");
  void next.pill.offsetWidth;
  next.pill.style.setProperty("--dur", `${info.remaining ?? info.duration}s`);
  for (const s of app.screens.values()) s.pill.classList.remove("held");
  next.pill.classList.toggle("held", !!info.held);   // held from Home Assistant: no countdown
  next.pill.classList.add("is-active");
  const upcoming = !info.held && info.next && app.screens.get(info.next);
  $("#pill-next").textContent = upcoming ? `Next: ${upcoming.cfg.title || upcoming.cfg.type}` : "";
  applyTabsMode();
  renderTicker();
}

// Header tabs: all of them, or (when they don't fit, or by choice) just the
// current screen plus what's next. display.tabs: auto | all | compact | hidden
function applyTabsMode() {
  const pills = $("#pills");
  const mode = String(app.config?.display?.tabs || "auto").toLowerCase();
  pills.hidden = mode === "hidden" || mode === "none";
  if (pills.hidden) return;
  if (mode !== "auto") { pills.classList.toggle("compact", mode === "compact"); return; }
  // auto: lay out all the tabs, and fall back to compact if they'd run into
  // the house name or the clock.
  pills.classList.remove("compact");
  const p = pills.getBoundingClientRect();
  const left = document.querySelector(".brand > div:last-child").getBoundingClientRect();
  const rightEl = [$("#hdr-weather"), document.querySelector(".clock")].find((e) => e && !e.hidden);
  const right = rightEl.getBoundingClientRect();
  const scale = p.width / Math.max(1, pills.offsetWidth) || 1;
  const margin = 24 * scale;
  if (p.left < left.right + margin || p.right > right.left - margin) pills.classList.add("compact");
}
document.fonts?.ready.then(() => applyTabsMode());

let renderQueued = false;
function renderAll() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderHeader();
    for (const s of app.screens.values()) {
      // only the visible screen (and the one fading out) need fresh numbers
      if (s === app.current || s.el.classList.contains("is-active")) {
        try { s.update(ctx); } catch (e) { console.error(e); }
      } else s.stale = true;
    }
    renderTicker();
    renderAlerts();
  });
}

// ---------------------------------------------------------------- header
function renderClock() {
  const now = new Date();
  const t = timeParts(now);
  $("#clock-time").textContent = t.time;
  $("#clock-period").textContent = t.period;
  $("#clock-date").textContent = fmtDate(now);
}
setInterval(renderClock, 1000);
renderClock();

function renderHeader() {
  const hdr = app.config?.header || {};
  const w = ctx.st(hdr.weather);
  const t = ctx.st(hdr.temperature);
  const night = ctx.st("sun.sun")?.state === "below_horizon";
  const box = $("#hdr-weather");
  box.hidden = !w && !t;
  if (w) setIcon($("#hdr-weather-icon"), weatherIcon(w.state, night));
  $("#hdr-weather-icon").hidden = !w;
  const temp = t && isNum(t.state) ? t.state : w?.attributes?.temperature;
  $("#hdr-temp").textContent = isNum(temp) ? `${Math.round(Number(temp))}°` : "";
}

// ------------------------------------------------------- lower third ticker
let tickerItems = [], tickerIndex = 0, tickerKey = "", shownMessage = "", tickerReady = false;
const OFF_STATES = ["off", "standby", "unavailable", "unknown"];

/** Title/artist from a "now playing" text sensor, or null if it's empty. */
function trackFromSensor(st, opts = {}) {
  const text = String(st?.state ?? "").trim();
  if (!text || ["unknown", "unavailable", "none", "off", "idle", "-"].includes(text.toLowerCase())) return null;
  const at = st.attributes || {};
  if (at.title || at.media_title) {          // separate title/artist attributes, if the sensor has them
    return { title: at.title || at.media_title, artist: at.artist || at.media_artist || null };
  }
  if (opts.split && text.includes(opts.split)) {
    const [first, ...rest] = text.split(opts.split);
    let [artist, title] = [first.trim(), rest.join(opts.split).trim()];
    if (opts.order === "title_artist") [artist, title] = [title, artist];
    return { title, artist };
  }
  return { title: text, artist: null };
}

/** A frequency sensor's value in MHz (FM) or kHz (AM), whatever unit it reports. */
function frequencyOf(st) {
  const v = parseFloat(String(st?.state ?? "").replace(",", "."));
  if (!Number.isFinite(v)) return null;
  return v >= 1e6 ? v / 1e6 : v >= 1e4 ? v / 1e3 : v;   // Hz or kHz -> MHz for FM
}

/** A receiver/amplifier: hidden when off; otherwise its input, or the radio station's track. */
function receiverItem(mp, st) {
  if (OFF_STATES.includes(String(st.state).toLowerCase())) return null;
  const a = st.attributes || {};
  const where = mp.name || friendly(st);
  const source = a.source ? String(a.source) : "";
  const label = (mp.source_names || {})[source] || source;
  const tuner = mp.tuner || {};
  if (tuner.source && source.toLowerCase() === String(tuner.source).toLowerCase()) {
    const freq = frequencyOf(ctx.st(tuner.frequency));
    const station = Number(tuner.station);
    const ours = freq != null && Number.isFinite(station) && Math.abs(freq - station) < 0.05;
    if (ours) {
      const track = trackFromSensor(ctx.st(tuner.now_playing), tuner);
      const stationName = tuner.name || `${station} FM`;
      if (track) {
        return { kind: "playing", tag: "Now Playing", icon: "radio", title: track.title,
          sub: [track.artist, `on ${stationName}`].filter(Boolean).join("  ·  ") };
      }
      return { kind: "playing", tag: "Now Playing", icon: "radio", title: stationName, sub: where };
    }
    const band = freq != null && freq < 200 ? `FM ${freq.toFixed(1)}` : freq != null ? `AM ${Math.round(freq)}` : label || "Radio";
    return { kind: "playing", tag: "Now Playing", icon: "radio", title: band, sub: where };
  }
  // Other inputs: what's playing if the receiver knows it, otherwise the input's name.
  const title = a.media_title || label;
  if (!title) return null;
  const sub = a.media_title ? [a.media_artist, `${label ? label + " · " : ""}${where}`] : [where];
  return { kind: "playing", tag: "Now Playing", icon: "radio", title, sub: sub.filter(Boolean).join("  ·  "),
    art: a.media_title ? a.entity_picture : null };
}

function buildTickerItems() {
  const items = [];
  for (const mp of app.config?.now_playing?.media_players || []) {
    const st = ctx.st(mp.entity);
    if (!st) continue;
    if (!mp.entity.startsWith("media_player.")) {
      // A text sensor (sensor., input_text., text.) whose value is the current track.
      const track = trackFromSensor(st, mp);
      if (!track) continue;
      items.push({ kind: "playing", tag: "Now Playing", icon: "radio", title: track.title,
        sub: [track.artist, `on ${mp.name || friendly(st)}`].filter(Boolean).join("  ·  "), art: st.attributes?.entity_picture });
      continue;
    }
    if (mp.tuner || mp.show_source || mp.source_names) {   // a receiver: follow its power and input
      const item = receiverItem(mp, st);
      if (item) items.push(item);
      continue;
    }
    if (st.state !== "playing") continue;
    const a = st.attributes || {};
    const title = a.media_title || a.media_channel || a.app_name;
    if (!title) continue;
    items.push({ kind: "playing", tag: "Now Playing", icon: "radio", title, sub: [a.media_artist || a.media_album_name, `on ${mp.name || friendly(st)}`].filter(Boolean).join("  ·  "), art: a.entity_picture });
  }
  if (app.message) items.push({ kind: "message", tag: "Message", icon: "message", title: app.message });
  return items;
}
function renderTicker() {
  if (!app.config) return;
  const items = buildTickerItems();
  const key = JSON.stringify(items);
  if (key !== tickerKey) {
    tickerKey = key;
    tickerItems = items;
    if (tickerIndex >= items.length) tickerIndex = 0;
    // A new or changed message jumps the queue and gets a full turn on screen,
    // instead of waiting for the bar to rotate round to it.
    if (app.message && app.message !== shownMessage) {
      tickerIndex = items.findIndex((it) => it.kind === "message");
      restartTickerTimer();
      // Chime when new text appears (not when part of a message is cleared, and
      // not for a message that was already up when the page loaded).
      const before = new Set(shownMessage.split(MESSAGE_SEP));
      if (tickerReady && app.message.split(MESSAGE_SEP).some((part) => !before.has(part))) messageChime();
    }
    shownMessage = app.message || "";
    tickerReady = true;
    showTickerItem();
  }
  const tr = visibleTrack();
  $("#bgm").hidden = !tr;
  updateLowerBar(!$("#ticker-tag").hidden);
  if (tr) $("#bgm-title").textContent = [tr.title, tr.artist].filter(Boolean).join(" — ");
}
// Hide the whole bottom bar when it would be empty (no track, message, up-next or music).
function updateLowerBar(hasItem) {
  document.body.classList.toggle("no-lower", !hasItem && !visibleTrack());
}
// The background-music track, unless music.show_track: false hides it.
function visibleTrack() {
  return music.settings?.show_track === false ? null : app.track;
}
function upNextItem() {
  const ids = [...app.screens.keys()];
  if (ids.length < 2 || !app.current) return null;
  const nxt = app.screens.get(ids[(ids.indexOf(app.current.cfg.id) + 1) % ids.length]);
  return { kind: "next", tag: "Up Next", icon: "info", title: nxt.cfg.title || nxt.cfg.type, sub: app.config.name };
}
function showTickerItem() {
  const showNext = app.config?.now_playing?.show_up_next !== false;
  const item = tickerItems[tickerIndex] || (showNext ? upNextItem() : null);
  const box = $("#ticker-item");
  $("#ticker-tag").hidden = !item;
  updateLowerBar(!!item);
  if (!item) { box.replaceChildren(); return; }
  $("#ticker-tag-label").textContent = item.tag;
  setIcon($("#ticker-tag-icon"), item.icon);
  $("#ticker-tag").dataset.kind = item.kind;
  const content = h("div.ticker-content",
    item.art ? h("img.ticker-art", { src: item.art, alt: "" }) : null,
    h("div.ticker-text", h("div.ticker-title", item.title), item.sub ? h("div.ticker-sub", item.sub) : null));
  box.replaceChildren(content);
}
const MESSAGE_SEP = "  •  ";   // the server joins the helper's text and the MQTT message with this
function messageChime() {
  const m = app.config?.message || {};
  if (m.chime === false) return;
  const ms = playChime({ volume: m.chime_volume ?? 60, sound: m.chime_sound || null });
  if (ms) music.duckFor(ms + 400);
}

let tickerTimer = null;
function restartTickerTimer() {
  clearInterval(tickerTimer);
  tickerTimer = setInterval(() => {
    if (tickerItems.length > 1) { tickerIndex = (tickerIndex + 1) % tickerItems.length; showTickerItem(); }
    else if (!tickerItems.length) showTickerItem();
  }, 9000);
}
restartTickerTimer();

// ----------------------------------------------------------------- alerts
let alertKey = "";
function renderAlerts() {
  const key = JSON.stringify(app.alerts);
  if (key === alertKey) return;
  alertKey = key;
  const band = $("#alert");
  band.hidden = !app.alerts.length;
  document.body.classList.toggle("has-alert", app.alerts.length > 0);
  if (!app.alerts.length) return;
  band.dataset.level = app.alerts.some((a) => a.level === "critical") ? "critical" : "warning";
  const text = app.alerts.map((a) => a.text).join("     •     ");
  const track = $("#alert-track");
  track.replaceChildren(h("span", text), h("span", { "aria-hidden": "true" }, text));
  track.style.animationDuration = `${Math.max(14, text.length * 0.22)}s`;
}

// -------------------------------------------------------------- interrupt
let interruptCam = null;
function setInterrupt(info) {
  const box = $("#interrupt");
  if (interruptCam) { interruptCam.stop(); interruptCam = null; }
  app.interrupt = info;
  box.hidden = !info;
  document.body.classList.toggle("has-interrupt", !!info);
  music.duck(!!info);
  if (app.current?.cfg.type === "cameras") info ? app.current.hide?.() : app.current.show?.();
  if (!info) return;
  interruptCam = new CameraView(info.camera, info.title, {
    mode: "live", interval: 2, ...cameraOptions(app.config, info.camera),
    ...(info.position != null ? { position: info.position } : {}) });
  const remaining = Math.max(1, (info.until ? info.until * 1000 - Date.now() : info.duration * 1000) / 1000);
  const bar = h("div.int-bar");
  bar.style.animationDuration = `${remaining}s`;
  box.replaceChildren(interruptCam.el,
    h("div.int-banner", h("span.int-dot"), icon("bell", "int-icon"), h("span", info.title)), bar);
  interruptCam.start();
}

// ------------------------------------------------------------------ music
const music = new MusicPlayer((track) => {
  app.track = track ? { title: track.title, artist: track.artist } : null;
  renderTicker();
  send({ type: "track", track: app.track });
});

connect();
