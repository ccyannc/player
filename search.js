// search.js: matching for the library search. no screen code, so the test page can load it

// lowercase, accents and punctuation removed, so "Évidence" matches "evidence"
// and "I've" matches "ive" (straight or curly apostrophe)
export const normalize = text =>
  (text ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\p{P}/gu, "").toLowerCase();

// the typed text as words to look for; extra spaces ignored
export const searchWords = query => normalize(query).split(/\s+/).filter(Boolean);

// true when every word appears in the (normalized) text; no words matches everything
export const matches = (text, words) => words.every(w => text.includes(w));
