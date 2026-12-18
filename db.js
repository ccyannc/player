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
  const db = await getDb();
  const tx = db.transaction(["songs", "audio", "playlists"], "readwrite");
  const songs = tx.objectStore("songs");
  let missing = false;
  songs.get(id).onsuccess = e => {
    if (!e.target.result) {
      missing = true;
      tx.abort();  // nothing gets written
      return;
    }
    songs.delete(id);
    tx.objectStore("audio").delete(id);
    const playlists = tx.objectStore("playlists");
    playlists.getAll().onsuccess = e2 => {
      for (const p of e2.target.result) {
        if (p.songIds.includes(id)) playlists.put({ ...p, songIds: p.songIds.filter(s => s !== id) });
      }
    };
  };
  try {
    await finished(tx);
  } catch (err) {
    throw missing ? new Error(`could not delete ${id}: song not in library`) : err;
  }
}

// new empty playlist; returns its id.
// names must be non-empty and unique (ignoring upper/lower case)
export async function createPlaylist(name) {
  name = name.trim();
  if (!name) throw new Error("playlist name is empty");
  const db = await getDb();
  const tx = db.transaction("playlists", "readwrite");
  const store = tx.objectStore("playlists");
  const id = crypto.randomUUID();
  let duplicate = false;
  store.getAll().onsuccess = e => {
    if (e.target.result.some(p => p.name.toLowerCase() === name.toLowerCase())) {
      duplicate = true;
      tx.abort();
      return;
    }
    store.put({ id, name, songIds: [], createdAt: Date.now() });
  };
  try {
    await finished(tx);
  } catch (err) {
    throw duplicate ? new Error(`a playlist named "${name}" already exists`) : err;
  }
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
  const db = await getDb();
  const tx = db.transaction("playlists", "readwrite");
  const store = tx.objectStore("playlists");
  let problem = null;
  store.getAll().onsuccess = e => {
    const all = e.target.result;
    const playlist = all.find(p => p.id === id);
    if (!playlist) {
      problem = "could not rename: playlist not found";
    } else if (all.some(p => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
      problem = `a playlist named "${name}" already exists`;
    }
    if (problem) {
      tx.abort();
      return;
    }
    store.put({ ...playlist, name });
  };
  try {
    await finished(tx);
  } catch (err) {
    throw problem ? new Error(problem) : err;
  }
}
