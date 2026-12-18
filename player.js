// player.js: plays library songs, lock screen / carplay, ±10, auto-next, remembers your place
import { getAudio, getSong, getState, setState } from "./db.js";

const SKIP = 10;          // seconds for ±10 (lock screen, carplay, in the app)
let audio = null;         // the one <audio> element, made by setupPlayer()
let current = null;       // details of the loaded song
let list = [];            // song ids being played through, in order
let audioUrl = null;      // short-lived addresses for the loaded file and cover
let coverUrl = null;

// load a song from the library and start it.
// ids: what plays after it (library order, a playlist); keeps the current list if left out
export async function play(id, ids = list.length ? list : [id]) {
  const [song, file] = await Promise.all([getSong(id), getAudio(id)]);
  if (!song || !file) throw new Error(`can't play ${id}: not in library`);
  list = ids;
  const oldAudioUrl = audioUrl, oldCoverUrl = coverUrl;
  audioUrl = URL.createObjectURL(file);
  coverUrl = URL.createObjectURL(song.cover);
  current = song;
  showOnLockScreen(song);   // function 2
  audio.src = audioUrl;
  // free the previous song's file and cover only now that nothing points at them
  if (oldAudioUrl) URL.revokeObjectURL(oldAudioUrl);
  if (oldCoverUrl) URL.revokeObjectURL(oldCoverUrl);
  notify();                 // tells the screen; part of onChange()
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
