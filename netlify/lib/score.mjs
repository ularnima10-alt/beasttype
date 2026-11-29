// Server-side re-simulation of a typing test. The client sends the words and its
// keystroke log; the server recomputes wpm / accuracy / consistency itself, so
// nobody can post a made-up number to the leaderboard.
import { EN, UZ } from "../../public/words.mjs";

export const TIMES = [15, 30, 60];
export const LANGS = ["en", "uz"];
export const MIN_ACC = 85;      // below this accuracy the result is not ranked
export const MAX_WPM = 300;     // anything above is rejected as impossible
export const MAX_KPS = 25;      // max average keystrokes per second

const SETS = { en: new Set(EN), uz: new Set(UZ) };

// Monkeytype-style consistency (0..100) from per-second keystroke counts.
export function consistencyOf(buckets) {
  const n = buckets.length;
  if (!n) return 0;
  const raw = buckets.map((c) => c * 12);           // chars/sec -> raw wpm
  const mean = raw.reduce((a, b) => a + b, 0) / n;
  if (mean === 0) return 0;
  const sd = Math.sqrt(raw.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  const cv = sd / mean;
  return Math.round(100 * (1 - Math.tanh(cv + cv ** 3 / 3 + cv ** 5 / 5)));
}

export function simulate(words, log, time, lang) {
  const bad = (error) => ({ ok: false, error });
  if (!TIMES.includes(time) || !LANGS.includes(lang)) return bad("bad mode");
  if (!Array.isArray(words) || words.length < 1 || words.length > 500) return bad("bad words");
  if (!Array.isArray(log) || log.length < 1 || log.length > 9000) return bad("bad log");
  const set = SETS[lang];
  for (const w of words) if (typeof w !== "string" || !set.has(w)) return bad("unknown word");

  const typed = words.map(() => "");
  const buckets = new Array(time).fill(0);
  let idx = 0, total = 0, correct = 0, strokes = 0, lastT = 0;

  for (const e of log) {
    if (!Array.isArray(e) || e.length < 2) return bad("bad event");
    const [t, k, c] = e;
    if (!Number.isInteger(t) || t < lastT || t > time * 1000 + 300) return bad("bad time");
    lastT = t;
    const b = Math.min(time - 1, Math.floor(t / 1000));
    if (k === "c") {
      if (typeof c !== "string" || c.length !== 1) return bad("bad char");
      const exp = words[idx], pos = typed[idx].length;
      total++; strokes++; buckets[b]++;
      if (pos < exp.length && c === exp[pos]) correct++;
      if (pos < exp.length + 8) typed[idx] += c;
    } else if (k === "s") {
      if (!typed[idx].length || idx >= words.length - 1) continue;
      total++; strokes++; buckets[b]++;
      if (typed[idx] === words[idx]) correct++;
      idx++;
    } else if (k === "b") {
      if (typed[idx].length) typed[idx] = typed[idx].slice(0, -1);
      else if (idx > 0 && typed[idx - 1] !== words[idx - 1]) idx--;
    } else return bad("bad kind");
  }

  if (strokes < 10) return bad("too short");
  if (lastT > 0 && strokes / (lastT / 1000) > MAX_KPS) return bad("too fast");

  let wordChars = 0;
  for (let i = 0; i <= idx; i++) {
    if (i < idx && typed[i] === words[i]) wordChars += words[i].length + 1;
    else if (i === idx && words[i].startsWith(typed[i])) wordChars += typed[i].length;
  }
  const min = time / 60;
  const wpm = Math.round((wordChars / 5 / min) * 100) / 100;
  const raw = Math.round((total / 5 / min) * 100) / 100;
  const acc = total ? Math.round((1000 * correct) / total) / 10 : 0;
  if (wpm > MAX_WPM) return bad("impossible wpm");
  return { ok: true, wpm, raw, acc, cons: consistencyOf(buckets), strokes };
}
