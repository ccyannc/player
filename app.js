// app.js: the screen. only calls db.js, import.js and player.js; never touches storage or audio directly
import { getAllSongs, requestPersistence } from "./db.js";
import { importFiles } from "./import.js";
import {
  getPosition, next, onChange, play, previous, restorePlace, seekBy, seekTo, setupPlayer, toggle,
} from "./player.js";

const $ = id => document.getElementById(id);
const fmt = s => {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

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
  $("toggle").textContent = playing ? "⏸" : "▶︎";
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

// import button: picker → importFiles with progress → summary → redraw the list
async function onImport(files) {
  const status = $("status");
  status.textContent = `Importing 0 / ${files.length}…`;
  const report = await importFiles(files, ({ done, total, name }) => {
    status.textContent = `Importing ${done} / ${total} – ${name}`;
  });
  const lines = [`${report.saved.length} saved, ${report.failed.length} failed`];
  for (const f of report.failed) lines.push(`✗ ${f.name}: ${f.reason}`);
  status.textContent = lines.join("\n");
  await renderLibrary();
}

function showError(err) {
  $("status").textContent = `✗ ${err.message}`;
}

async function start() {
  await requestPersistence();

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
