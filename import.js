// import.js: turn picked .m4a files into library songs

import { saveSong } from "./db.js";

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

// title, artist, cover and youtube id from the tags inside an .m4a (moov → udta → meta → ilst).
// reads only the file's index, not the audio. missing tags come back as null
export async function readTags(file) {
  const read = async (pos, len) => new DataView(await file.slice(pos, pos + len).arrayBuffer());
  const fourcc = (v, at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

  // top level: step over boxes by their headers until moov
  let pos = 0, moov = null;
  while (pos + 8 <= file.size) {
    const h = await read(pos, 16);
    let size = h.getUint32(0), hdr = 8;
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; }
    else if (size === 0) size = file.size - pos;
    if (size < hdr) break;
    if (fourcc(h, 4) === "moov") { moov = await read(pos + hdr, size - hdr); break; }
    pos += size;
  }
  const tags = { title: null, artist: null, cover: null, id: null };
  if (!moov) return tags;

  // the boxes inside a box: [{ type, start, end }]
  const children = (start, end) => {
    const out = [];
    for (let i = start; i + 8 <= end;) {
      const size = moov.getUint32(i);
      if (size < 8 || i + size > end) break;
      out.push({ type: fourcc(moov, i + 4), start: i + 8, end: i + size });
      i += size;
    }
    return out;
  };
  const find = (list, type) => list.find(b => b.type === type);

  const udta = find(children(0, moov.byteLength), "udta");
  const meta = udta && find(children(udta.start, udta.end), "meta");
  if (!meta) return tags;
  // iso meta has 4 bytes of version/flags before its children, quicktime meta doesn't
  const metaStart = fourcc(moov, meta.start + 4) === "hdlr" ? meta.start : meta.start + 4;
  const ilst = find(children(metaStart, meta.end), "ilst");
  if (!ilst) return tags;

  const text = bytes => new TextDecoder().decode(bytes).trim();
  for (const item of children(ilst.start, ilst.end)) {
    const data = find(children(item.start, item.end), "data");
    if (!data) continue;
    const kind = moov.getUint32(data.start);  // 1 = text, 13 = jpeg, 14 = png
    const bytes = new Uint8Array(moov.buffer, moov.byteOffset + data.start + 8, data.end - data.start - 8);
    if (item.type === "©nam") tags.title = text(bytes);
    if (item.type === "©ART") tags.artist = text(bytes);
    if (item.type === "©cmt") tags.id = YOUTUBE_ID.test(text(bytes)) ? text(bytes) : null;
    if (item.type === "covr") tags.cover = new Blob([bytes.slice()], { type: kind === 14 ? "image/png" : "image/jpeg" });
  }
  return tags;
}

// confirm the phone can actually decode this file; resolves with its length in seconds.
// rejects if it can't be played, or if the check takes longer than 10 s
export function checkPlays(file, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    let timer;
    const finish = (settle, value) => {
      clearTimeout(timer);
      audio.removeAttribute("src");
      audio.load();               // let go of the file
      URL.revokeObjectURL(url);
      settle(value);
    };
    audio.preload = "metadata";   // read the header only, don't buffer the song
    audio.onloadedmetadata = () => {
      if (isFinite(audio.duration) && audio.duration > 0) finish(resolve, audio.duration);
      else finish(reject, new Error("file has no length"));
    };
    audio.onerror = () => finish(reject, new Error(`can't be played (media error ${audio.error?.code})`));
    timer = setTimeout(() => finish(reject, new Error("timed out checking the file")), timeoutMs);
    audio.src = url;
  });
}

// import picked files into the library, one at a time.
// calls onProgress({ done, total, name }) after each file.
// returns { saved: [titles], failed: [{ name, reason }] }
export async function importFiles(files, onProgress = () => {}) {
  const isM4a = f => /\.m4a$/i.test(f.name);
  const songs = [...files].filter(isM4a);
  const report = {
    saved: [],
    failed: [...files].filter(f => !isM4a(f)).map(f => ({ name: f.name, reason: "not an .m4a file" })),
  };

  for (const [i, file] of songs.entries()) {
    try {
      const tags = await readTags(file);
      const missing = ["id", "title", "cover"].filter(k => !tags[k]);
      if (missing.length) throw new Error(`missing in tags: ${missing.join(", ")}`);
      const duration = await checkPlays(file);
      // label the audio consistently, whatever the picker called it
      const audio = new Blob([file], { type: "audio/mp4" });
      await saveSong({ id: tags.id, title: tags.title, artist: tags.artist ?? "", duration, cover: tags.cover }, audio);
      report.saved.push(tags.title);
    } catch (err) {
      report.failed.push({ name: file.name, reason: err.message });
    }
    onProgress({ done: i + 1, total: songs.length, name: file.name });
  }
  return report;
}
