// beasttype API — one Netlify Function that serves everything under /api/*
// Storage: Netlify Blobs (no external database needed).
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";
import { simulate, TIMES, LANGS, MIN_ACC } from "../lib/score.mjs";

export const config = { path: "/api/*" };

const env = (k) => process.env[k] || "";
const store = (name) => getStore({ name, consistency: "strong" });
const COOKIE = "bt_session";
const MONTH = 60 * 60 * 24 * 30;
// Admins are listed in the ADMIN_IDS env variable (comma separated user ids, e.g. "g_1234567890,t_987654321")
const isAdmin = (id) => !!id && env("ADMIN_IDS").split(",").map((x) => x.trim()).filter(Boolean).includes(id);

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

/* ---------------- sessions (HMAC-signed cookie) ---------------- */
function sign(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", env("SESSION_SECRET")).update(b).digest("base64url");
  return `${b}.${mac}`;
}
function verify(token) {
  if (!env("SESSION_SECRET") || !token) return null;
  const [b, mac] = token.split(".");
  if (!b || !mac) return null;
  const good = crypto.createHmac("sha256", env("SESSION_SECRET")).update(b).digest("base64url");
  const a = Buffer.from(mac), c = Buffer.from(good);
  if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) return null;
  try {
    const p = JSON.parse(Buffer.from(b, "base64url").toString());
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}
function sessionUid(req) {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  const p = m && verify(m[1]);
  return p ? p.uid : null;
}
const cookieHeader = (token, maxAge) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

/* ---------------- helpers ---------------- */
const ID_RE = /^[gt]_[A-Za-z0-9]{1,40}$/;
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, max);
const hex = (v) => (/^#[0-9a-fA-F]{6}$/.test(v) ? v : null);
const num = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);

function sanitizeTheme(t) {
  t = t && typeof t === "object" ? t : {};
  return {
    mode: ["solid", "gradient", "image"].includes(t.mode) ? t.mode : "solid",
    color: hex(t.color) || "#0f1115",
    color2: hex(t.color2) || "#1b1030",
    angle: num(t.angle, 0, 360, 135),
    accent: hex(t.accent) || "#f5a524",
    dim: num(t.dim, 0, 90, 50),
    blur: num(t.blur, 0, 20, 0),
    imageSource: ["url", "upload"].includes(t.imageSource) ? t.imageSource : "",
    imageUrl: /^https:\/\/[^\s"'()<>\\]{1,480}$/.test(t.imageUrl || "") ? t.imageUrl : "",
  };
}

const avatarPath = (u) =>
  u.hasAvatar ? `/api/avatar/${u.id}?v=${u.avatarV || 0}` : u.avatarUrl ? `/api/avatar/${u.id}?v=0` : null;

function publicUser(u) {
  return {
    id: u.id, name: u.name, bio: u.bio || "", avatar: avatarPath(u),
    provider: u.provider, joined: u.createdAt, stats: u.stats || { tests: 0, seconds: 0 }, bests: u.bests || {},
  };
}
const ownUser = (u) => ({ ...publicUser(u), theme: u.theme || null, hasBgImage: !!u.hasBgImage, isAdmin: isAdmin(u.id) });

async function upsertUser(id, provider, p) {
  const users = store("users");
  let u = await users.get(id, { type: "json" });
  if (!u) {
    u = {
      id, provider, name: clean(p.name, 24) || "beast", bio: "", avatarUrl: p.picture || "", hasAvatar: false,
      theme: null, stats: { tests: 0, seconds: 0 }, bests: {}, createdAt: Date.now(),
    };
  } else if (p.picture) u.avatarUrl = p.picture;
  await users.setJSON(id, u);
  return u;
}

async function readJson(req, limit = 200_000) {
  const text = await req.text();
  if (text.length > limit) throw Object.assign(new Error("too large"), { status: 413 });
  try { return JSON.parse(text || "{}"); } catch { throw Object.assign(new Error("bad json"), { status: 400 }); }
}

const DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

/* ---------------- main ---------------- */
export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  const method = req.method;

  try {
    if (method !== "GET" && method !== "HEAD") {
      const origin = req.headers.get("origin");
      if (origin && new URL(origin).host !== url.host) return json({ error: "bad origin" }, 403);
    }

    /* --- public config --- */
    if (path === "/config" && method === "GET")
      return json({ googleClientId: env("GOOGLE_CLIENT_ID"), telegramBot: env("TELEGRAM_BOT_USERNAME"), ready: !!env("SESSION_SECRET") });

    /* --- auth --- */
    if (path === "/auth/google" && method === "POST") {
      if (!env("SESSION_SECRET") || !env("GOOGLE_CLIENT_ID")) return json({ error: "google login is not configured" }, 503);
      const { credential } = await readJson(req);
      if (typeof credential !== "string" || credential.length > 4000) return json({ error: "bad credential" }, 400);
      const r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(credential));
      if (!r.ok) return json({ error: "google rejected the token" }, 401);
      const t = await r.json();
      const okIss = ["accounts.google.com", "https://accounts.google.com"].includes(t.iss);
      if (t.aud !== env("GOOGLE_CLIENT_ID") || !okIss || +t.exp * 1000 < Date.now() || !t.sub)
        return json({ error: "invalid google token" }, 401);
      const u = await upsertUser("g_" + t.sub, "google", { name: t.name || (t.email || "").split("@")[0], picture: t.picture });
      const token = sign({ uid: u.id, exp: Math.floor(Date.now() / 1000) + MONTH });
      return json({ user: ownUser(u) }, 200, { "set-cookie": cookieHeader(token, MONTH) });
    }

    if (path === "/auth/telegram" && method === "POST") {
      if (!env("SESSION_SECRET") || !env("TELEGRAM_BOT_TOKEN")) return json({ error: "telegram login is not configured" }, 503);
      const body = await readJson(req);
      const { hash, ...data } = body;
      const allowed = ["id", "first_name", "last_name", "username", "photo_url", "auth_date"];
      const fields = Object.keys(data).filter((k) => allowed.includes(k)).sort();
      if (fields.length !== Object.keys(data).length || typeof hash !== "string") return json({ error: "bad data" }, 400);
      const check = fields.map((k) => `${k}=${data[k]}`).join("\n");
      const secret = crypto.createHash("sha256").update(env("TELEGRAM_BOT_TOKEN")).digest();
      const mac = crypto.createHmac("sha256", secret).update(check).digest("hex");
      const a = Buffer.from(mac), b = Buffer.from(hash);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return json({ error: "invalid telegram signature" }, 401);
      if (Date.now() / 1000 - Number(data.auth_date) > 86400) return json({ error: "telegram login expired" }, 401);
      const name = [data.first_name, data.last_name].filter(Boolean).join(" ") || data.username || "beast";
      const u = await upsertUser("t_" + String(data.id).replace(/\D/g, ""), "telegram", { name, picture: data.photo_url });
      const token = sign({ uid: u.id, exp: Math.floor(Date.now() / 1000) + MONTH });
      return json({ user: ownUser(u) }, 200, { "set-cookie": cookieHeader(token, MONTH) });
    }

    if (path === "/logout" && method === "POST") return json({ ok: true }, 200, { "set-cookie": cookieHeader("", 0) });

    /* --- my profile --- */
    const uid = sessionUid(req);

    if (path === "/me" && method === "GET") {
      if (!uid) return json({ user: null });
      const u = await store("users").get(uid, { type: "json" });
      return json({ user: u ? ownUser(u) : null });
    }

    if (path === "/me" && method === "PUT") {
      if (!uid) return json({ error: "login required" }, 401);
      const users = store("users");
      const u = await users.get(uid, { type: "json" });
      if (!u) return json({ error: "no user" }, 404);
      const b = await readJson(req, 300_000);
      if ("name" in b) { const n = clean(b.name, 24); if (n.length < 1) return json({ error: "name is empty" }, 400); u.name = n; }
      if ("bio" in b) u.bio = clean(b.bio, 160);
      if ("theme" in b) u.theme = sanitizeTheme(b.theme);
      if ("avatar" in b) {
        if (b.avatar === null) { u.hasAvatar = false; await store("avatars").delete(uid); }
        else if (typeof b.avatar === "string" && b.avatar.length <= 120_000 && DATA_URL.test(b.avatar)) {
          await store("avatars").set(uid, b.avatar); u.hasAvatar = true; u.avatarV = Date.now();
        } else return json({ error: "bad avatar" }, 400);
      }
      await users.setJSON(uid, u);
      return json({ user: ownUser(u) });
    }

    /* --- custom background image (private to the owner) --- */
    if (path === "/bg") {
      if (!uid) return json({ error: "login required" }, 401);
      const users = store("users"), bgs = store("bgs");
      if (method === "GET") {
        const d = await bgs.get(uid);
        return d ? json({ data: d }) : json({ data: null });
      }
      if (method === "PUT") {
        const { data } = await readJson(req, 1_800_000);
        if (typeof data !== "string" || data.length > 1_500_000 || !DATA_URL.test(data)) return json({ error: "bad image" }, 400);
        await bgs.set(uid, data);
        const u = await users.get(uid, { type: "json" }); u.hasBgImage = true; await users.setJSON(uid, u);
        return json({ ok: true });
      }
      if (method === "DELETE") {
        await bgs.delete(uid);
        const u = await users.get(uid, { type: "json" }); if (u) { u.hasBgImage = false; await users.setJSON(uid, u); }
        return json({ ok: true });
      }
    }

    /* --- public avatar --- */
    let m = path.match(/^\/avatar\/([^/]+)$/);
    if (m && method === "GET") {
      if (!ID_RE.test(m[1])) return new Response("not found", { status: 404 });
      const u = await store("users").get(m[1], { type: "json" });
      if (!u) return new Response("not found", { status: 404 });
      if (u.hasAvatar) {
        const d = await store("avatars").get(m[1]);
        const mm = d && d.match(/^data:(image\/[a-z]+);base64,(.+)$/);
        if (mm) return new Response(Buffer.from(mm[2], "base64"), { headers: { "content-type": mm[1], "cache-control": "public, max-age=3600" } });
      }
      if (u.avatarUrl && /^https:\/\//.test(u.avatarUrl)) return Response.redirect(u.avatarUrl, 302);
      return new Response("not found", { status: 404 });
    }

    /* --- public profile --- */
    m = path.match(/^\/user\/([^/]+)$/);
    if (m && method === "GET") {
      if (!ID_RE.test(m[1])) return json({ error: "not found" }, 404);
      const u = await store("users").get(m[1], { type: "json" });
      return u ? json({ user: publicUser(u) }) : json({ error: "not found" }, 404);
    }

    /* --- submit a score --- */
    if (path === "/score" && method === "POST") {
      if (!uid) return json({ error: "login required" }, 401);
      const me = await store("users").get(uid, { type: "json" });
      if (me && me.banned) return json({ error: "account blocked" }, 403);
      const { time, lang, words, log } = await readJson(req, 250_000);
      const res = simulate(words, log, time, lang);
      if (!res.ok) return json({ error: res.error }, 422);

      const users = store("users"), lb = store("lb");
      const u = await users.get(uid, { type: "json" });
      if (!u) return json({ error: "no user" }, 404);
      if (Date.now() - (u.lastScoreAt || 0) < (time - 2) * 1000) return json({ error: "too many submissions" }, 429);
      u.lastScoreAt = Date.now();

      const cat = `${time}-${lang}`;
      const ranked = res.acc >= MIN_ACC;
      let newBest = false;
      const entry = { uid, wpm: res.wpm, raw: res.raw, acc: res.acc, cons: res.cons, at: Date.now() };

      if (ranked) {
        const day = new Date().toISOString().slice(0, 10);
        for (const key of [`all/${cat}/${uid}`, `day/${day}/${cat}/${uid}`]) {
          const prev = await lb.get(key, { type: "json" });
          if (!prev || entry.wpm > prev.wpm) { await lb.setJSON(key, entry); if (key.startsWith("all/") && !prev) newBest = true; if (key.startsWith("all/") && prev) newBest = true; }
        }
        u.bests = u.bests || {};
        const pb = u.bests[cat];
        if (!pb || entry.wpm > pb.wpm) u.bests[cat] = { wpm: entry.wpm, raw: entry.raw, acc: entry.acc, cons: entry.cons, at: entry.at };
      }
      u.stats = u.stats || { tests: 0, seconds: 0 };
      u.stats.tests += 1; u.stats.seconds += time;
      await users.setJSON(uid, u);
      return json({ saved: true, ranked, newBest, result: res, minAcc: MIN_ACC });
    }

    /* --- leaderboard --- */
    if (path === "/leaderboard" && method === "GET") {
      const time = +url.searchParams.get("time") || 30;
      const lang = url.searchParams.get("lang") || "en";
      const period = url.searchParams.get("period") === "day" ? "day" : "all";
      const sort = url.searchParams.get("sort") === "cons" ? "cons" : "wpm";
      if (!TIMES.includes(time) || !LANGS.includes(lang)) return json({ error: "bad mode" }, 400);

      const cat = `${time}-${lang}`;
      const day = new Date().toISOString().slice(0, 10);
      const prefix = period === "day" ? `day/${day}/${cat}/` : `all/${cat}/`;
      const lb = store("lb");
      const { blobs } = await lb.list({ prefix });
      let entries = (await Promise.all(blobs.slice(0, 600).map((b) => lb.get(b.key, { type: "json" })))).filter(Boolean);
      entries.sort((a, b) => b[sort] - a[sort] || b.wpm - a.wpm);
      entries = entries.slice(0, 100);
      const users = store("users");
      const found = await Promise.all(entries.map(async (e) => {
        const u = await users.get(e.uid, { type: "json" });
        if (u && u.banned) return null; // blocked users are hidden from the ranking
        return { id: e.uid, name: u ? u.name : "beast", avatar: u ? avatarPath(u) : null, wpm: e.wpm, raw: e.raw, acc: e.acc, cons: e.cons, at: e.at };
      }));
      const rows = found.filter(Boolean).map((r, i) => ({ rank: i + 1, ...r }));
      return json({ rows, time, lang, period, sort, minAcc: MIN_ACC });
    }

    /* --- admin (only ids listed in ADMIN_IDS) --- */
    if (path.startsWith("/admin/")) {
      if (!isAdmin(uid)) return json({ error: "forbidden" }, 403);
      const users = store("users"), lb = store("lb");

      const loadUsers = async () => {
        const { blobs } = await users.list();
        return (await Promise.all(blobs.slice(0, 2000).map((b) => users.get(b.key, { type: "json" })))).filter(Boolean);
      };
      // remove leaderboard entries of a user (one category, or all when cat is null)
      const removeScores = async (id, cat) => {
        const cats = cat ? [cat] : TIMES.flatMap((t) => LANGS.map((l) => `${t}-${l}`));
        for (const c of cats) await lb.delete(`all/${c}/${id}`);
        const { blobs } = await lb.list({ prefix: "day/" });
        const tails = cats.map((c) => `/${c}/${id}`);
        await Promise.all(blobs.filter((b) => tails.some((t) => b.key.endsWith(t))).map((b) => lb.delete(b.key)));
      };

      if (path === "/admin/stats" && method === "GET") {
        const list = await loadUsers();
        const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
        const sum = (f) => list.reduce((s, u) => s + (f(u) || 0), 0);
        return json({
          users: list.length,
          today: list.filter((u) => u.createdAt >= dayStart.getTime()).length,
          tests: sum((u) => u.stats && u.stats.tests),
          minutes: Math.round(sum((u) => u.stats && u.stats.seconds) / 60),
          google: list.filter((u) => u.provider === "google").length,
          telegram: list.filter((u) => u.provider === "telegram").length,
          banned: list.filter((u) => u.banned).length,
        });
      }

      if (path === "/admin/users" && method === "GET") {
        const q = clean(url.searchParams.get("q"), 40).toLowerCase();
        let list = await loadUsers();
        if (q) list = list.filter((u) => String(u.name).toLowerCase().includes(q) || u.id.toLowerCase().includes(q));
        list.sort((a, b) => b.createdAt - a.createdAt);
        return json({
          total: list.length,
          users: list.slice(0, 200).map((u) => ({
            id: u.id, name: u.name, provider: u.provider, joined: u.createdAt, avatar: avatarPath(u),
            tests: (u.stats && u.stats.tests) || 0,
            best: Math.max(0, ...Object.values(u.bests || {}).map((b) => b.wpm)) || 0,
            banned: !!u.banned, admin: isAdmin(u.id),
          })),
        });
      }

      if (path === "/admin/ban" && method === "POST") {
        const { id, banned } = await readJson(req);
        if (!ID_RE.test(id || "")) return json({ error: "bad id" }, 400);
        if (isAdmin(id)) return json({ error: "admin can't be blocked" }, 400);
        const u = await users.get(id, { type: "json" });
        if (!u) return json({ error: "no user" }, 404);
        u.banned = !!banned;
        await users.setJSON(id, u);
        return json({ ok: true, banned: u.banned });
      }

      if (path === "/admin/delete" && method === "POST") {
        const { id } = await readJson(req);
        if (!ID_RE.test(id || "")) return json({ error: "bad id" }, 400);
        if (isAdmin(id)) return json({ error: "admin can't be deleted" }, 400);
        await removeScores(id, null);
        await users.delete(id);
        await store("avatars").delete(id);
        await store("bgs").delete(id);
        return json({ ok: true });
      }

      if (path === "/admin/score-delete" && method === "POST") {
        const { id, time, lang } = await readJson(req);
        if (!ID_RE.test(id || "") || !TIMES.includes(+time) || !LANGS.includes(lang)) return json({ error: "bad request" }, 400);
        const cat = `${+time}-${lang}`;
        await removeScores(id, cat);
        const u = await users.get(id, { type: "json" });
        if (u && u.bests && u.bests[cat]) { delete u.bests[cat]; await users.setJSON(id, u); }
        return json({ ok: true });
      }

      return json({ error: "not found" }, 404);
    }

    return json({ error: "not found" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: e.status ? e.message : "server error" }, e.status || 500);
  }
};
