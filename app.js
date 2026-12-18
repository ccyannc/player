// app.js: the screen. only calls db.js, import.js and player.js; never touches storage or audio directly
import { getAllSongs, getState, requestPersistence, setState } from "./db.js";
import { importFiles } from "./import.js";
import {
  getPosition, next, onChange, play, previous, restorePlace, seekBy, seekTo, setupPlayer, toggle,
} from "./player.js";

const $ = id => document.getElementById(id);
const fmt = s => {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

const PLAY_ICON = '<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M7 5h3.2a.8.8 0 0 1 .8.8v12.4a.8.8 0 0 1-.8.8H7a.8.8 0 0 1-.8-.8V5.8A.8.8 0 0 1 7 5zm6.8 0H17a.8.8 0 0 1 .8.8v12.4a.8.8 0 0 1-.8.8h-3.2a.8.8 0 0 1-.8-.8V5.8a.8.8 0 0 1 .8-.8z" fill="currentColor"/></svg>';

let listCoverUrls = [];   // cover addresses for the song list, released on redraw
let playingId = null;

// the song list, newest first. tapping a song plays it, then continues down the list
async function renderLibrary() {
  const songs = await getAllSongs();
  listCoverUrls.forEach(URL.revokeObjectURL);
  listCoverUrls = [];
  const ul = $("songs");
  ul.textContent = "";
  $("empty").hidden = songs.length > 0;
  const ids = songs.map(s => s.id);
  for (const song of songs) {
    const url = URL.createObjectURL(song.cover);
    listCoverUrls.push(url);
    const li = document.createElement("li");
    li.dataset.id = song.id;
    li.classList.toggle("playing", song.id === playingId);
    const img = document.createElement("img");
    img.src = url;
    img.loading = "lazy";
    const t = document.createElement("div");
    t.className = "t";
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = song.title;
    const sub = document.createElement("div");
    sub.className = "sub";
    sub.textContent = [song.artist, fmt(song.duration)].filter(Boolean).join(" · ");
    t.append(title, sub);
    li.append(img, t);
    li.onclick = () => play(song.id, ids).catch(showError);
    ul.append(li);
  }
}

// now-playing bar: given to onChange(), so it runs whenever the song or play/pause changes
function drawNowPlaying({ song, coverUrl, playing }) {
  playingId = song?.id ?? null;
  // nothing loaded: no bar at all
  $("np").hidden = !song;
  document.body.classList.toggle("has-np", !!song);
  $("np-title").textContent = song ? song.title : "Nothing playing";
  $("np-artist").textContent = song?.artist ?? "";
  if (coverUrl) $("np-cover").src = coverUrl;
  else $("np-cover").removeAttribute("src");
  $("toggle").innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
  $("toggle").setAttribute("aria-label", playing ? "Pause" : "Play");
  for (const li of $("songs").children) li.classList.toggle("playing", li.dataset.id === playingId);
}

// progress bar and times, 4× a second while the app is visible
function tickProgress() {
  if (document.hidden) return;
  const { position, duration } = getPosition();
  $("pos").textContent = fmt(position);
  $("dur").textContent = fmt(duration);
  document.querySelector("#bar .fill").style.width = duration ? `${Math.min(100, (position / duration) * 100)}%` : "0";
}

// tap or drag on the bar to jump there
function setupSeekBar() {
  const bar = $("bar");
  const seekFromTouch = e => {
    const { duration } = getPosition();
    if (!duration) return;
    const rect = bar.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
    seekTo((x / rect.width) * duration);
    tickProgress();
  };
  bar.addEventListener("pointerdown", e => { bar.setPointerCapture(e.pointerId); seekFromTouch(e); });
  bar.addEventListener("pointermove", e => { if (bar.hasPointerCapture(e.pointerId)) seekFromTouch(e); });
}

// logs: import results and errors go here, never onto the main screen.
// kept across launches (last 200), newest first
const LOG_LIMIT = 200;
let logEntries = [];

async function log(text, kind = "info") {
  logEntries.unshift({ time: Date.now(), text, kind });
  logEntries.length = Math.min(logEntries.length, LOG_LIMIT);
  if (kind === "error") $("logs-btn").classList.add("alert");
  if (!$("logs").hidden) renderLogs();
  await setState("log", logEntries).catch(() => {});
}

function showError(err) {
  log(err?.message ?? String(err), "error");
}

function renderLogs() {
  const box = $("log-list");
  box.textContent = "";
  if (!logEntries.length) box.textContent = "Nothing logged yet.";
  for (const e of logEntries) {
    const row = document.createElement("div");
    if (e.kind === "error") row.className = "error";
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = new Date(e.time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    row.append(time, e.text);
    box.append(row);
  }
}

function setupLogs() {
  $("logs-btn").onclick = () => {
    $("logs-btn").classList.remove("alert");
    renderLogs();
    $("logs").hidden = false;
  };
  $("logs-close").onclick = () => { $("logs").hidden = true; };
  $("logs-clear").onclick = () => {
    logEntries = [];
    renderLogs();
    setState("log", logEntries).catch(() => {});
  };
  // anything that fails without a catch (e.g. auto-next while locked) still ends up here
  window.addEventListener("unhandledrejection", e => showError(e.reason));
  window.addEventListener("error", e => showError(e.error ?? e.message));
}

// + button: picker → importFiles; progress replaces the + while it runs, results go to the logs
async function onImport(files) {
  const label = $("import-label"), progress = $("import-progress");
  label.classList.add("busy");
  progress.textContent = `0 / ${files.length}`;
  try {
    const report = await importFiles(files, ({ done, total }) => {
      progress.textContent = `${done} / ${total}`;
    });
    await log(`import: ${report.saved.length} saved, ${report.failed.length} failed` +
      (report.saved.length ? `\n${report.saved.join("\n")}` : ""));
    for (const f of report.failed) await log(`import failed: ${f.name}: ${f.reason}`, "error");
  } finally {
    progress.textContent = "";
    label.classList.remove("busy");
  }
  await renderLibrary();
}

// temporary: measurements to track down the gap under the now-playing panel
function logScreenSize() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;bottom:0;height:0;padding-bottom:env(safe-area-inset-bottom);padding-top:env(safe-area-inset-top)";
  document.body.append(probe);
  const inset = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
  const top = parseFloat(getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  const np = $("np"), wasHidden = np.hidden;
  np.hidden = false;
  const r = np.getBoundingClientRect();
  np.hidden = wasHidden;
  log(`screen: window ${innerWidth}×${innerHeight}, device ${screen.width}×${screen.height}, ` +
    `visible ${Math.round(visualViewport?.height ?? 0)}, top inset ${top}, bottom inset ${inset}, panel ${Math.round(r.top)}–${Math.round(r.bottom)}, ` +
    `standalone ${navigator.standalone}`);
}

async function start() {
  logEntries = await getState("log", []);
  setupLogs();
  await requestPersistence();
  logScreenSize();

  setupPlayer();
  await renderLibrary();
  await restorePlace().catch(showError);
  onChange(drawNowPlaying);

  $("prev").onclick = () => previous().catch(showError);
  $("back").onclick = () => seekBy(-10);
  $("toggle").onclick = () => toggle().catch(showError);
  $("fwd").onclick = () => seekBy(10);
  $("next").onclick = () => next().catch(showError);
  setupSeekBar();

  const pick = $("pick");
  pick.onchange = () => {
    const files = [...pick.files];
    pick.value = "";  // picking the same files again still works
    if (files.length) onImport(files).catch(showError);
  };

  setInterval(tickProgress, 250);
  document.addEventListener("visibilitychange", tickProgress);
}

start().catch(showError);
