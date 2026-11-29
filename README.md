# 🦁 beasttype

Yozish tezligi testi: Google / Telegram bilan kirish, profil (rasm + bio), o'zgartiriladigan orqa fon va umumiy reyting (tezlik + stabillik).

```
beasttype/
├─ public/
│  ├─ index.html          ← butun frontend (test, reyting, profil, fon sozlamalari)
│  └─ words.mjs           ← so'z ro'yxatlari (frontend va server ikkalasi ishlatadi)
├─ netlify/
│  ├─ functions/api.mjs   ← backend: login, profil, reyting, fon rasmi
│  └─ lib/score.mjs       ← natijani serverda qayta hisoblash (aldashdan himoya)
├─ netlify.toml
└─ package.json           ← @netlify/blobs (ma'lumotlar bazasi sifatida)
```

Alohida baza kerak emas: foydalanuvchilar va reyting **Netlify Blobs**da saqlanadi (Netlify bilan birga keladi).

## 1. Netlify'ga joylash

Eng oson yo'l — papkani GitHub'ga yuklab, Netlify'da **Add new site → Import from Git** qiling.
(Oddiy "drag & drop" ishlamaydi, chunki funksiya va `npm install` kerak.)

Yoki terminaldan:

```bash
npm i -g netlify-cli
cd beasttype
npm install
netlify deploy --prod
```

Sizdagi `beasttype.netlify.app` saytini shu loyiha bilan almashtirish uchun: Netlify → Site → **Deploys**'da yangi deploy qiling (yoki shu saytni GitHub repo'ga ulang).

## 2. Environment variables

Netlify → **Site configuration → Environment variables**:

| Nomi | Nima | Majburiy |
|---|---|---|
| `SESSION_SECRET` | Tasodifiy uzun matn (cookie imzosi uchun). Masalan: `openssl rand -hex 32` | ha |
| `GOOGLE_CLIENT_ID` | Google OAuth Client ID | Google uchun |
| `TELEGRAM_BOT_TOKEN` | @BotFather bergan token | Telegram uchun |
| `TELEGRAM_BOT_USERNAME` | Bot username'i, `@`siz (masalan `beasttype_bot`) | Telegram uchun |

O'zgartirgandan keyin saytni qayta deploy qiling.

### Google login

1. https://console.cloud.google.com → yangi project → **APIs & Services → OAuth consent screen** (External, nom va email kiriting).
2. **Credentials → Create credentials → OAuth client ID → Web application**.
3. **Authorized JavaScript origins**: `https://beasttype.netlify.app` (va test uchun `http://localhost:8888`).
4. Chiqqan **Client ID**ni `GOOGLE_CLIENT_ID` ga qo'ying. (Client secret kerak emas.)

### Telegram login

1. Telegram'da **@BotFather** → `/newbot` → bot yarating → **token**ni oling.
2. `/setdomain` → botni tanlang → `beasttype.netlify.app` (https'siz).
3. Token → `TELEGRAM_BOT_TOKEN`, bot username → `TELEGRAM_BOT_USERNAME`.

> Telegram tugmasi faqat `/setdomain`da ko'rsatilgan haqiqiy domenda ishlaydi (localhost'da ishlamaydi).

## 3. Lokal sinash

```bash
npm install
npx netlify dev        # http://localhost:8888
```
`.env` fayliga o'zgaruvchilarni yozing (Google localhost'da ishlaydi, Telegram ishlamaydi).

## Qanday ishlaydi

- **Fon**: 🎨 tugmasi → tayyor mavzular, bir rangli / gradient / o'z rasmingiz (yuklash yoki https havola), qoraytirish va xiralashtirish, accent rangi. Matn rangi fon yorug'ligiga qarab avtomatik o'zgaradi. Hisobga kirgan bo'lsangiz, fon serverda saqlanadi va boshqa qurilmada ham chiqadi.
- **Profil**: ism, bio (160 belgi), rasm (Google/Telegram rasmi yoki o'zingiz yuklagan), shaxsiy rekordlar. Reytingdagi ismni bossangiz, o'sha odamning profili ochiladi.
- **Reyting**: 15/30/60 soniya × english/o'zbek, *all-time* yoki *bugun*, **tezlik** yoki **stabillik** bo'yicha tartiblash.
- **Stabillik (consistency)**: soniyama-soniya yozish tezligi qanchalik tekis ekani (0–100%, Monkeytype formulasi).
- **Aldashdan himoya**: brauzer faqat so'zlar va tugmalar logini yuboradi; wpm, aniqlik va stabillikni **server o'zi qayta hisoblaydi**. Ro'yxatda yo'q so'zlar, mumkin bo'lmagan tezlik (>300 wpm, soniyasiga >25 tugma) va juda tez-tez yuborish rad etiladi. Reytingga faqat aniqligi ≥85% natijalar kiradi (`netlify/lib/score.mjs`da o'zgartirish mumkin).

## Cheklovlar

- Reyting hisoblash hozircha har so'rovda barcha yozuvlarni o'qiydi — bir necha yuz foydalanuvchigacha yaxshi ishlaydi. Undan katta bo'lsa, tartiblangan indeks (yoki oddiy DB) kerak bo'ladi.
- Mobil qurilmalarda klaviatura bilan yozish ishlaydi, lekin test asosan kompyuter uchun mo'ljallangan.
