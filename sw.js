// sw.js: keeps the app's own files on the phone so it opens with no connection.
// every file comes from the phone straight away and is refreshed in the background when online,
// so a pushed change shows up on the launch after the one that downloaded it.
// the songs aren't here: they live in indexeddb (db.js)

const CACHE = "player-files";

self.addEventListener("install", () => self.skipWaiting());                // a new sw.js takes over straight away
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));  // and controls the open page too

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;   // anything else: browser as usual
  // the page itself is kept under one name, whatever ?query the launch used
  const key = req.mode === "navigate" ? new URL("./", self.registration.scope).href : req;
  e.respondWith(fromPhoneThenRefresh(key, req, e));
});

async function fromPhoneThenRefresh(key, req, e) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(key);
  if (saved) {
    // no-cache: ask github itself, not the browser's 10-minute copy (a quick "unchanged" when nothing changed)
    const refresh = fetch(req.url, { cache: "no-cache" }).then(res => keep(cache, key, res));
    e.waitUntil(refresh.catch(() => {}));   // offline: keep the saved copy, no error
    return saved;
  }
  const res = await fetch(req);   // never seen before: only the network has it
  await keep(cache, key, res.clone());
  return res;
}

// save good answers only: an error page or a redirect never replaces a working copy
async function keep(cache, key, res) {
  if (res.ok && !res.redirected) await cache.put(key, res);
}
