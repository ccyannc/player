// player.js: plays library songs, lock screen / carplay, ±10, auto-next, remembers your place
import { getAudio, getSong, getState, setState } from "./db.js";

const SKIP = 10;          // seconds for ±10 (lock screen, carplay, in the app)
let audio = null;         // the one <audio> element, made by setupPlayer()
let current = null;       // details of the loaded song
let list = [];            // song ids being played through, in order
let audioUrl = null;      // short-lived addresses for the loaded file and cover
let coverUrl = null;

// load a song and show it (screen + lock screen) without starting it
async function load(id, ids) {
  const [song, file] = await Promise.all([getSong(id), getAudio(id)]);
  if (!song || !file) throw new Error(`can't play ${id}: not in library`);
  list = ids;
  const oldAudioUrl = audioUrl, oldCoverUrl = coverUrl;
  audioUrl = URL.createObjectURL(file);
  coverUrl = URL.createObjectURL(song.cover);
  current = song;
  showOnLockScreen(song);
  audio.src = audioUrl;
  // free the previous song's file and cover only now that nothing points at them
  if (oldAudioUrl) URL.revokeObjectURL(oldAudioUrl);
  if (oldCoverUrl) URL.revokeObjectURL(oldCoverUrl);
  notify();
}

// load a song from the library and start it.
// ids: what plays after it (library order, a playlist); keeps the current list if left out
export async function play(id, ids = list.length ? list : [id]) {
  await load(id, ids);
  await audio.play();
}

// title, artist and cover on the lock screen and carplay
function showOnLockScreen(song) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song.title,
    artist: song.artist,
    artwork: [{ src: coverUrl, sizes: "512x512", type: song.cover.type || "image/jpeg" }],
  });
}

// stop where we are; resume() continues from the same spot
export function pause() {
  audio.pause();
}

// continue the loaded song; does nothing if no song is loaded yet
export async function resume() {
  if (!current) return;
  await audio.play();
}

// the ▶︎/⏸ button: pause if playing, otherwise resume
export async function toggle() {
  if (audio.paused) await resume();
  else pause();
}

// where the last jump is heading; set until the audio gets there (cleared in setupPlayer)
let seekTarget = null;

// jump to a point in the song (the scrubber, in the app or on the lock screen).
// stays inside the song; does nothing if no song is loaded
export function seekTo(secs) {
  if (!current) return;
  seekTarget = Math.max(0, Math.min(secs, (audio.duration || 0) - 0.1));
  audio.currentTime = seekTarget;
  updatePosition();   // function 8
}

// ±10 (buttons, lock screen, carplay). quick repeated presses count from where the
// previous jump is heading, not from where the audio is right now
export function seekBy(secs) {
  if (!current) return;
  const from = audio.seeking && seekTarget !== null ? seekTarget : audio.currentTime;
  seekTo(from + secs);
}

// the elapsed time and scrubber on the lock screen and carplay
function updatePosition() {
  if (!navigator.mediaSession?.setPositionState || !current || !isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      playbackRate: audio.playbackRate,
      // mid-jump, report where we're heading so the lock screen doesn't show the old time
      position: Math.min(seekTarget ?? audio.currentTime, audio.duration),
    });
  } catch {
    // ios rejects odd values while a song is still loading; the next update corrects it
  }
}

// ⏭ and auto-next: the next song in the list that's still in the library.
// at the end of the list nothing happens; deleted songs are skipped
export async function next() {
  if (!current) return;
  for (let i = list.indexOf(current.id) + 1; i < list.length; i++) {
    if (await getSong(list[i])) return play(list[i]);
  }
}

// ⏮: more than 3 s into the song restarts it; otherwise the previous song in the list.
// on the first song, it restarts
export async function previous() {
  if (!current) return;
  if (audio.currentTime > 3) return seekTo(0);
  for (let i = list.indexOf(current.id) - 1; i >= 0; i--) {
    if (await getSong(list[i])) return play(list[i]);
  }
  seekTo(0);
}

// remember song, position and list, so reopening the app picks up where you were
async function savePlace() {
  if (!current) return;
  await setState("nowPlaying", { songId: current.id, position: audio.currentTime, list });
}

// on startup: load the remembered song at its position, paused.
// does nothing on first launch, or if that song has since been deleted
export async function restorePlace() {
  const place = await getState("nowPlaying");
  if (!place || !(await getSong(place.songId))) return;
  await load(place.songId, place.list);
  // the position can only be set once the file's length is known
  audio.addEventListener("loadedmetadata", () => seekTo(place.position), { once: true });
}

// the screen signs up here to hear about changes: new song, playing / paused
const listeners = new Set();
export function onChange(fn) {
  listeners.add(fn);
  fn(snapshot());   // tell it the current state straight away
}

// what the screen needs to draw the now-playing bar
function snapshot() {
  return { song: current, coverUrl, playing: !!audio && !audio.paused };
}

function notify() {
  const state = snapshot();
  for (const fn of listeners) fn(state);
}

// for the progress bar: where we are and how long the song is (seconds)
export function getPosition() {
  return { position: seekTarget ?? audio?.currentTime ?? 0, duration: current ? audio.duration || current.duration : 0 };
}

// run once at startup: the <audio> element, audioSession, lock-screen buttons, auto-next, saving
export function setupPlayer() {
  audio = document.createElement("audio");
  audio.preload = "auto";
  document.body.append(audio);

  // tells ios this is a music player: auto-next keeps working with the screen locked (phase 0)
  if (navigator.audioSession) navigator.audioSession.type = "playback";

  // lock screen / carplay buttons. only ±10, no track buttons: those would replace the skip buttons
  const ms = navigator.mediaSession;
  if (ms) {
    const handlers = {
      play: () => resume(),
      pause: () => pause(),
      seekbackward: () => seekBy(-SKIP),   // ignore the offset ios sends; always 10
      seekforward: () => seekBy(SKIP),
      seekto: d => seekTo(d.seekTime),     // dragging the lock-screen scrubber
    };
    for (const [action, fn] of Object.entries(handlers)) {
      try { ms.setActionHandler(action, fn); } catch { /* not supported in this browser */ }
    }
  }

  // auto-next
  audio.addEventListener("ended", () => next());

  // keep the lock-screen clock right
  audio.addEventListener("seeked", () => { seekTarget = null; updatePosition(); });
  for (const ev of ["loadedmetadata", "play", "pause", "ratechange"]) audio.addEventListener(ev, updatePosition);

  // tell ios and the screen about play / pause, wherever it came from
  audio.addEventListener("play", () => { if (ms) ms.playbackState = "playing"; notify(); savePlace(); });
  audio.addEventListener("pause", () => { if (ms) ms.playbackState = "paused"; notify(); savePlace(); });

  // remember your place: every 5 s while playing, plus on play / pause above and when the app is hidden
  let lastSave = 0;
  audio.addEventListener("timeupdate", () => {
    if (Date.now() - lastSave > 5000) { lastSave = Date.now(); savePlace(); }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) savePlace(); });
}
