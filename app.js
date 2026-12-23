// app.js: the screen. only calls db.js, import.js and player.js; never touches storage or audio directly
import { getAllSongs, getState, requestPersistence, setState } from "./db.js";
import { importFiles } from "./import.js";
import { matches, normalize, searchWords } from "./search.js?v=21";
import { addSwipe } from "./swipe.js?v=25";
import {
  getPosition, next, onChange, play, previous, seekBy, seekTo, setupPlayer, toggle,
} from "./player.js?v=17";

const $ = id => document.getElementById(id);
const fmt = s => {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

const PLAY_ICON = '<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path d="M7 5h3.2a.8.8 0 0 1 .8.8v12.4a.8.8 0 0 1-.8.8H7a.8.8 0 0 1-.8-.8V5.8A.8.8 0 0 1 7 5zm6.8 0H17a.8.8 0 0 1 .8.8v12.4a.8.8 0 0 1-.8.8h-3.2a.8.8 0 0 1-.8-.8V5.8a.8.8 0 0 1 .8-.8z" fill="currentColor"/></svg>';

// sort choices: a main comparison (flipped when reversed) and a tie-break that never flips
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
const byText = key => (a, b) => collator.compare(a[key], b[key]);
const SORTS = {
  artist: { label: "Artist",         dirs: ["A–Z", "Z–A"],          main: byText("artist"), tie: byText("title") },
  title:  { label: "Title",          dirs: ["A–Z", "Z–A"],          main: byText("title"),  tie: byText("artist") },
  length: { label: "Length",         dirs: ["Shortest", "Longest"], main: (a, b) => a.duration - b.duration, tie: byText("title") },
  added:  { label: "Recently added", dirs: ["Newest", "Oldest"],    main: (a, b) => b.addedAt - a.addedAt,   tie: byText("title") },
};
const DEFAULT_SORT = { by: "artist", reversed: false };
let currentSort = DEFAULT_SORT;

// a sorted copy; the original list is left alone
function sortSongs(songs, { by, reversed }) {
  const { main, tie } = SORTS[by];
  return [...songs].sort((a, b) => (reversed ? -main(a, b) : main(a, b)) || tie(a, b));
}

// ids of the rows currently shown, in order
const visibleIds = () => [...$("songs").children].filter(li => !li.hidden).map(li => li.dataset.id);

let listCoverUrls = [];   // cover addresses for the song list, released on redraw
let playingId = null;

// the song list in the chosen sort. tapping a song plays it, then continues down the list
async function renderLibrary() {
  const songs = sortSongs(await getAllSongs(), currentSort);
  listCoverUrls.forEach(URL.revokeObjectURL);
  listCoverUrls = [];
  const ul = $("songs");
  ul.textContent = "";
  $("empty").hidden = songs.length > 0;
  for (const song of songs) {
    const url = URL.createObjectURL(song.cover);
    listCoverUrls.push(url);
    const li = document.createElement("li");
    li.dataset.id = song.id;
    li.dataset.text = normalize(`${song.title} ${song.artist}`);   // what search looks through
    li.classList.toggle("playing", song.id === playingId);
    const row = document.createElement("div");
    row.className = "row";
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
    row.append(img, t);
    li.append(row);
    li.onclick = () => play(song.id, visibleIds()).catch(showError);   // continue through what's shown
    addSwipe(li);
    ul.append(li);
  }
  applySearch();   // keep the current search applied, e.g. after re-sorting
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
  if (kind === "error") $("title").classList.add("alert");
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

// run fn when a finger stays on el for ms; lifting or moving (a scroll) cancels it
function onLongPress(el, fn, ms = 500) {
  let timer = null, startX = 0, startY = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener("pointerdown", e => {
    startX = e.clientX; startY = e.clientY;
    timer = setTimeout(() => { timer = null; fn(); }, ms);
  });
  el.addEventListener("pointermove", e => {
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancel();
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(ev, cancel);
}

// hold the title to open the logs
function setupLogs() {
  onLongPress($("title"), () => {
    $("title").classList.remove("alert");
    renderLogs();
    $("logs").hidden = false;
  });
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

// import button: picker → importFiles; progress replaces the icon while it runs, results go to the logs
async function onImport(files) {
  const label = $("import-label"), progress = $("import-progress");
  label.classList.add("busy");
  progress.textContent = `0 / ${files.length}`;
  try {
    const report = await importFiles(files, ({ done, total }) => {
      progress.textContent = `${done} / ${total}`;
    });
    await log(`import: ${report.saved.length} successful, ${report.failed.length} failed`);
    for (const f of report.failed) await log(`import failed: ${f.name}: ${f.reason}`, "error");
  } finally {
    progress.textContent = "";
    label.classList.remove("busy");
  }
  await renderLibrary();
}

// sort icon: loads the saved choice; menu opens under the icon, tap outside closes it
async function setupSort() {
  const saved = await getState("sort", DEFAULT_SORT);
  currentSort = SORTS[saved?.by] ? saved : DEFAULT_SORT;   // ignore a saved choice that no longer exists
  $("sort-btn").onclick = e => { e.stopPropagation(); toggleSortMenu(); };
  document.addEventListener("click", () => toggleSortMenu(false));
}

// same row again flips the direction; another row starts in its default direction.
// the menu stays open, redrawn, so the change is visible
function choose(by) {
  currentSort = { by, reversed: by === currentSort.by ? !currentSort.reversed : false };
  setState("sort", currentSort).catch(showError);
  toggleSortMenu(true);
  renderLibrary().catch(showError);
}

const FLIP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8 20V5M4.5 8.5L8 5l3.5 3.5M16 4v15M12.5 15.5L16 19l3.5-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// every row shows its direction (the default one when not chosen);
// the chosen row is highlighted with a flip icon: tapping it again reverses
function toggleSortMenu(open = $("sort-menu").hidden) {
  const menu = $("sort-menu");
  menu.hidden = !open;
  if (!open) return;
  menu.textContent = "";
  for (const [by, s] of Object.entries(SORTS)) {
    const on = by === currentSort.by;
    const row = document.createElement("button");
    row.className = on ? "on" : "";
    const label = document.createElement("span");
    label.textContent = s.label;
    const dir = document.createElement("span");
    dir.className = "dir";
    dir.textContent = s.dirs[on && currentSort.reversed ? 1 : 0];
    if (on) dir.insertAdjacentHTML("beforeend", FLIP_ICON);
    row.append(label, dir);
    row.onclick = e => { e.stopPropagation(); choose(by); };
    menu.append(row);
  }
}

// show the rows whose title or artist contains every typed word
function applySearch() {
  const words = searchWords($("search").value);
  let shown = 0;
  for (const li of $("songs").children) {
    const hit = matches(li.dataset.text, words);
    li.hidden = !hit;
    if (hit) shown++;
  }
  $("no-results").hidden = !(words.length && shown === 0 && $("songs").children.length);
  $("no-results").textContent = `No songs match "${$("search").value.trim()}".`;
}

// 🔍 opens the field under the header; cancel clears and closes it
function setupSearch() {
  const bar = $("search-bar"), input = $("search");
  $("search-btn").onclick = () => {
    bar.hidden = false;
    input.focus();   // must happen inside the tap, or ios won't raise the keyboard
  };
  input.oninput = applySearch;
  input.onkeydown = e => { if (e.key === "Enter") input.blur(); };   // search key: just hide the keyboard
  $("search-cancel").onclick = () => {
    input.value = "";
    input.blur();
    bar.hidden = true;
    applySearch();
  };
}

// log each song start (info: no dot), including the same song twice in a row
let loggedLoads = 0;
function logSongChange({ song, loads }) {
  if (!song || loads === loggedLoads) return;
  loggedLoads = loads;
  log(`playing: ${song.title} — ${song.artist}`);
}

// offline: register sw.js, then store every file this launch already loaded,
// so the app can be reopened offline even after its very first launch
async function setupOffline() {
  if (!("serviceWorker" in navigator)) throw new Error("not available in this browser");
  await navigator.serviceWorker.register("./sw.js");
  const urls = [new URL("./", location.href).href, ...performance.getEntriesByType("resource").map(r => r.name)]
    .filter(u => u.startsWith(location.origin + "/"));
  const cache = await caches.open("player-files");
  let added = 0;
  await Promise.all(urls.map(async u => { if (!(await cache.match(u))) { await cache.add(u); added++; } }));
  log(added ? `offline: ready (saved ${added} files)` : "offline: ready");   // info, no dot
}

async function start() {
  logEntries = await getState("log", []);
  setupLogs();
  await requestPersistence();

  setupPlayer();
  await setupSort();
  setupSearch();
  await renderLibrary();
  onChange(drawNowPlaying);
  onChange(logSongChange);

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
  setupOffline().catch(err => log(`offline setup failed: ${err.message}`, "error"));   // a real problem: dot
}

start().catch(showError);
