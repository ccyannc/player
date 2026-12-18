// db.js: the song library on the phone (indexeddb)

const DB_NAME = "player";
const DB_VERSION = 1;

// stores:
//   songs     { id, title, artist, duration, cover: Blob, addedAt }   key: id (youtube id)
//   audio     the .m4a file as a Blob                                 key: id
//   playlists { id, name, songIds: [...], createdAt }                 key: id (random)
//   state     small saved values: queue, current song, position      key: name
export function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const db = req.result;
      // each block runs once per phone; later versions add blocks, never edit old ones
      if (e.oldVersion < 1) {
        db.createObjectStore("songs", { keyPath: "id" });
        db.createObjectStore("audio");
        db.createObjectStore("playlists", { keyPath: "id" });
        db.createObjectStore("state");
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // a newer version of the page wants to upgrade: let it
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("database is busy in another window"));
  });
}

// ask ios to never clear the library to free space.
// granted automatically in a home screen app; a safari tab gets false.
// returns what happened so the page can show it (e.g. a warning in a plain tab)
export async function requestPersistence() {
  if (!navigator.storage?.persist) return { supported: false, persisted: false };
  // only ask if not already granted
  const persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
  const { usage, quota } = await navigator.storage.estimate();
  return { supported: true, persisted, usage, quota };
}

// one shared connection, opened on first use
let dbPromise = null;
function getDb() {
  return (dbPromise ??= openDb());
}

// resolve when a transaction has been written to disk, or fail with its error
function finished(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("save cancelled"));
  });
}

// run fn inside one write transaction. fn gets (tx, fail); calling fail("reason")
// cancels everything fn did, and the reason becomes the error
async function change(stores, fn) {
  const db = await getDb();
  const tx = db.transaction(stores, "readwrite");
  let problem = null;
  const fail = reason => {
    problem = reason;
    tx.abort();
  };
  fn(tx, fail);
  try {
    await finished(tx);
  } catch (err) {
    throw problem ? new Error(problem) : err;
  }
}

// add or replace a song: details and audio in one transaction, so a song is never half-saved
// song: { id, title, artist, duration, cover: Blob }, audioFile: the .m4a (File or Blob)
export async function saveSong(song, audioFile) {
  if (!song.id || !(song.cover instanceof Blob) || !(audioFile instanceof Blob)) {
    throw new Error(`saveSong: incomplete song ${song.id ?? "(no id)"}`);
  }
  const db = await getDb();
  const tx = db.transaction(["songs", "audio"], "readwrite");
  const songs = tx.objectStore("songs");
  // keep the original date when re-importing a song
  songs.get(song.id).onsuccess = e => {
    const addedAt = e.target.result?.addedAt ?? Date.now();
    const { id, title, artist, duration, cover } = song;
    songs.put({ id, title, artist, duration, cover, addedAt });
  };
  tx.objectStore("audio").put(audioFile, song.id);
  await finished(tx);
}

// turn a single indexeddb request into a promise
function result(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// one song's details (no audio), or undefined if it isn't in the library
export async function getSong(id) {
  const db = await getDb();
  return result(db.transaction("songs").objectStore("songs").get(id));
}

// every song's details, newest first (for the library list)
export async function getAllSongs() {
  const db = await getDb();
  const songs = await result(db.transaction("songs").objectStore("songs").getAll());
  return songs.sort((a, b) => b.addedAt - a.addedAt);
}

// the .m4a for one song, only loaded when it's about to play
export async function getAudio(id) {
  const db = await getDb();
  return result(db.transaction("audio").objectStore("audio").get(id));
}

// remove a song everywhere: details, audio, and every playlist that has it.
// fails if the song isn't in the library
export async function deleteSong(id) {
  await change(["songs", "audio", "playlists"], (tx, fail) => {
    const songs = tx.objectStore("songs");
    songs.get(id).onsuccess = e => {
      if (!e.target.result) return fail(`could not delete ${id}: song not in library`);
      songs.delete(id);
      tx.objectStore("audio").delete(id);
      const playlists = tx.objectStore("playlists");
      playlists.getAll().onsuccess = e2 => {
        for (const p of e2.target.result) {
          if (p.songIds.includes(id)) playlists.put({ ...p, songIds: p.songIds.filter(s => s !== id) });
        }
      };
    };
  });
}

// new empty playlist; returns its id.
// names must be non-empty and unique (ignoring upper/lower case)
export async function createPlaylist(name) {
  name = name.trim();
  if (!name) throw new Error("playlist name is empty");
  const id = crypto.randomUUID();
  await change("playlists", (tx, fail) => {
    const store = tx.objectStore("playlists");
    store.getAll().onsuccess = e => {
      if (e.target.result.some(p => p.name.toLowerCase() === name.toLowerCase())) {
        return fail(`a playlist named "${name}" already exists`);
      }
      store.put({ id, name, songIds: [], createdAt: Date.now() });
    };
  });
  return id;
}

// one playlist, or undefined if it doesn't exist
export async function getPlaylist(id) {
  const db = await getDb();
  return result(db.transaction("playlists").objectStore("playlists").get(id));
}

// all playlists, a–z by name (for the playlist screen)
export async function getAllPlaylists() {
  const db = await getDb();
  const playlists = await result(db.transaction("playlists").objectStore("playlists").getAll());
  return playlists.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

// rename a playlist. fails if it doesn't exist or another playlist already has that name
export async function renamePlaylist(id, name) {
  name = name.trim();
  if (!name) throw new Error("playlist name is empty");
  await change("playlists", (tx, fail) => {
    const store = tx.objectStore("playlists");
    store.getAll().onsuccess = e => {
      const all = e.target.result;
      const playlist = all.find(p => p.id === id);
      if (!playlist) return fail("could not rename: playlist not found");
      if (all.some(p => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
        return fail(`a playlist named "${name}" already exists`);
      }
      store.put({ ...playlist, name });
    };
  });
}

// delete a playlist; its songs stay in the library. fails if it doesn't exist
export async function deletePlaylist(id) {
  await change("playlists", (tx, fail) => {
    const store = tx.objectStore("playlists");
    store.get(id).onsuccess = e => {
      if (!e.target.result) return fail("could not delete: playlist not found");
      store.delete(id);
    };
  });
}

// add a song to the end of a playlist.
// fails if the playlist or song doesn't exist, or the song is already in it
export async function addToPlaylist(id, songId) {
  await change(["playlists", "songs"], (tx, fail) => {
    const store = tx.objectStore("playlists");
    store.get(id).onsuccess = e => {
      const playlist = e.target.result;
      if (!playlist) return fail("could not add: playlist not found");
      if (playlist.songIds.includes(songId)) return fail(`"${playlist.name}" already has this song`);
      tx.objectStore("songs").count(songId).onsuccess = e2 => {
        if (!e2.target.result) return fail(`could not add ${songId}: song not in library`);
        store.put({ ...playlist, songIds: [...playlist.songIds, songId] });
      };
    };
  });
}

// take one song out of a playlist; the song stays in the library.
// fails if the playlist doesn't exist or doesn't have the song
export async function removeFromPlaylist(id, songId) {
  await change("playlists", (tx, fail) => {
    const store = tx.objectStore("playlists");
    store.get(id).onsuccess = e => {
      const playlist = e.target.result;
      if (!playlist) return fail("could not remove: playlist not found");
      if (!playlist.songIds.includes(songId)) return fail(`"${playlist.name}" doesn't have this song`);
      store.put({ ...playlist, songIds: playlist.songIds.filter(s => s !== songId) });
    };
  });
}

// small values that survive closing the app: queue, current song, position, settings.
// returns fallback if nothing is saved under that name yet
export async function getState(name, fallback = undefined) {
  const db = await getDb();
  const value = await result(db.transaction("state").objectStore("state").get(name));
  return value === undefined ? fallback : value;
}

// save a value under a name, replacing what was there.
// values must be plain data (text, numbers, lists, objects), not functions or page elements
export async function setState(name, value) {
  await change("state", tx => {
    tx.objectStore("state").put(value, name);
  });
}
