// db.js: the song library on the phone (indexeddb)

const DB_NAME = "player";
const DB_VERSION = 1;

// stores:
//   songs     { id, title, artist, duration, cover: Blob, addedAt }   key: id (youtube id)
//   audio     the .m4a file as a Blob                                 key: id
//   playlists { id, name, songIds: [...] }                            key: id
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
