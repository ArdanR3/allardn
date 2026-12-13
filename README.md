# AllArdn — Self-Hosted Media Archiver

**AllArdn** adalah aplikasi *self-hosted media archiver* berbasis TypeScript monorepo untuk mengarsipkan **Video MP4** (hingga 1080p / kualitas terbaik), **Audio MP3** (128 / 192 / 320 kbps), serta **Foto & Carousel (IMG / ZIP)** secara lokal di perangkat Anda melalui Docker Compose — 100% gratis, tanpa iklan, tanpa batasan langganan cloud, dan bebas pelacak pihak ketiga.

## Platform yang Didukung

| Platform | Domain Whitelist Resmi | Format Output |
| :--- | :--- | :--- |
| **YouTube** | `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be` | MP4 (`Best`, `1080p`, `720p`, `480p`) · MP3 (`320`, `192`, `128 kbps`) · Cover HD (`IMG`) |
| **TikTok** | `tiktok.com`, `www.tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com` | MP4 · MP3 · Foto & Slideshow (`IMG` / `ZIP`) |
| **Instagram** | `instagram.com`, `www.instagram.com` | MP4 (Reels/Video) · MP3 · Post & Carousel (`IMG` / `ZIP`) |
| **X / Twitter** | `x.com`, `www.x.com`, `twitter.com`, `www.twitter.com`, `mobile.twitter.com` | MP4 · MP3 · Multi-Foto (`IMG` / `ZIP`) |
| **Facebook** | `facebook.com`, `www.facebook.com`, `m.facebook.com`, `fb.watch`, `web.facebook.com` | MP4 · MP3 · Foto (`IMG` / `ZIP`) |

---

## Arsitektur Sistem

```mermaid
flowchart LR
  Web["Next.js 15 Broadcast Editorial UI (apps/web :3000)"] <-->|"REST + SSE + Range 206 Preview"| API["Fastify API (apps/api :4000)"]
  Shared["@allardn/shared (Zod + 5-Platform Whitelist)"] -.-> Web
  Shared -.-> API
  API --> Preview["Anti-SSRF Preview Proxy (TTL 15m, Range 206 + Images)"]
  API --> Queue["Bounded Job Queue (Max 2 Concurrent, TTL 60m)"]
  Queue --> History["Atomic history.json (Docker Volume / OS Temp)"]
  Queue --> YtDlp["yt-dlp (Video, Audio, Cover HD)"]
  Queue --> GalleryDl["gallery-dl (Photo & Carousel, Max 30/job)"]
  YtDlp --> FFmpeg["FFmpeg + fflate ZIP Packager"]
  GalleryDl --> FFmpeg
  FFmpeg --> Files["Isolated Downloads Storage"]
  Files -->|"Safe Stream + Attachment Header"| Web
```

### Struktur Monorepo

```text
allardn/
├── packages/shared/       # Skema Zod bersama (Video, Audio, Foto/Carousel) & URL whitelist 5 platform
├── apps/api/              # Fastify REST + SSE + Anti-SSRF Preview Proxy (Range 206 & Images), yt-dlp + gallery-dl + FFmpeg
├── apps/web/              # Next.js 15 Broadcast Editorial UI (Light/Obsidian switch, Crimson Rail, Diagonal Wipe, Showcase & Lightbox)
├── tests/
│   ├── unit/              # 37 unit test Vitest (validator, yt-dlp/gallery-dl, preview token/proxy Range 206, ZIP, CORS/URL, queue, API)
│   └── e2e/               # 4 suite E2E deterministik Playwright (theme switch, showcase player, full video/lightbox preview, MP4/MP3/ZIP SSE)
├── docs/screenshots/      # Tangkapan layar verifikasi desktop & mobile
├── docker-compose.yml     # Orkestrasi produksi dengan named volumes & healthcheck
└── .github/workflows/ci.yml
```

---

## Pratinjau Antarmuka

### Desktop Broadcast Studio (`1440×900`)
![AllArdn Desktop Studio](docs/screenshots/desktop-studio.png)

### Mobile Responsive (`390×844`)
![AllArdn Mobile Responsive](docs/screenshots/mobile-studio.png)

---

## Quick Start (Docker Compose — Direkomendasikan)

Tidak perlu memasang `yt-dlp`, `gallery-dl`, atau `FFmpeg` secara manual di komputer host. Cukup pastikan **Docker Desktop** (atau Docker Engine) menyala lalu jalankan:

```bash
docker compose up --build
```

Atau jalankan di latar belakang memakai skrip npm:

```bash
npm run docker:up
# Untuk menghentikan:
npm run docker:down
```

Setelah container sehat, buka:
- **Studio UI:** `http://localhost:3000`
- **API Health Diagnostics (`yt-dlp`, `gallery-dl`, `FFmpeg`):** `http://localhost:4000/api/health`

> **Kenapa pakai Named Volumes?** `docker-compose.yml` menyimpan media sementara dan `history.json` di Docker named volumes (`allardn_downloads` & `allardn_data`) agar file video, foto, atau arsip `.zip` tidak membebani sinkronisasi cloud lokal seperti Google Drive atau OneDrive.

---

## Mode Development Lokal (Tanpa Docker)

1. Pasang dependensi monorepo:
   ```bash
   npm install
   ```
2. Salin konfigurasi contoh (opsional):
   ```bash
   cp .env.example .env
   ```
3. Jalankan API (`:4000`) dan Web (`:3000`) sekaligus:
   ```bash
   npm run dev
   ```
   *(Catatan: inspeksi dan unduhan nyata di luar Docker memerlukan biner `yt-dlp`, `gallery-dl`, dan `ffmpeg` di `PATH` sistem. Secara lokal tanpa env override, file unduhan dan riwayat disimpan di folder temp OS.)*

---

## Fitur Keamanan & Reliabilitas

- **Strict 5-Platform Hostname Whitelist (`@allardn/shared`):** Hanya mengizinkan protokol `https:` dan `http:` untuk daftar domain resmi 5 platform. Menolak kredensial (`user:pass@`), port kustom, IP mentah (`127.0.0.1`, `169.254.169.254`, `[::1]`), `localhost`, karakter kontrol, dan argumen diawali `-`.
- **Anti-Command Injection:** Seluruh eksekusi `yt-dlp`, `gallery-dl`, dan `FFmpeg` dijalankan via `child_process.spawn(..., { shell: false })` dengan flag aman (`--no-playlist`, `--no-exec`, `--restrict-filenames`, `--range 1-30`) serta pemisah `--` tepat sebelum URL target.
- **Smart Inspect Fallback & Auto-Packaging Foto/Carousel:** Saat URL berupa postingan foto atau carousel (misal TikTok `/photo/` atau post foto IG/X/FB), inspeksi otomatis beralih ke `gallery-dl --dump-json`. Hasil 1 foto dikirim langsung sebagai gambar (`.webp`/`.jpg`/`.png`), sedangkan carousel (>1 foto, batas `MAX_PHOTOS_PER_JOB=30`) otomatis dikemas ke 1 arsip `.zip` lintas-OS menggunakan `fflate`.
- **Anti-SSRF Full Streaming, Thumbnail & On-Demand Mux Preview Proxy (`/api/preview/*`):** Token ephemeral 15 menit menyimpan target stream/gambar/thumbnail tervalidasi di memori tanpa menerima URL mentah dari client. Mendukung penerusan header `Range` (`206 Partial Content`), proxy thumbnail (`/api/preview/image/:token/thumb`) dengan fallback platform otomatis, serta on-demand DASH/HLS MP4 `faststart` muxer untuk Instagram Reels & YouTube (<=10 menit) dengan single-flight lock dan auto-cleanup 15 menit.
- **Per-Platform Cookie Isolation & TikTok Impersonation:** Mendukung direktori `COOKIES_DIR` (`cookies/youtube.txt`, `cookies/tiktok.txt`, dll.) agar cookie YouTube tidak pernah bocor ke TikTok, normalisasi otomatis YouTube Shorts ke `/watch?v=`, serta `yt-dlp[default,curl-cffi]` (`--impersonate chrome`) dan prioritas codec H.264 (`avc1`) di Docker.
- **Broadcast Editorial Motion UI (v3):** Tema default **Editorial Light** dengan tombol switch **Obsidian Dark** (`localStorage`), Permanent Crimson Left Rail, Crimson Overlay Drawer, Diagonal Vector Wipe (`prefers-reduced-motion` compliant), 5-Platform Tilted Showcase Carousel, Interactive Hover-Preview Queue Table, dan Bottom DAW Status Bar.
- **Path Traversal Guard:** Pengiriman file (`GET /api/jobs/:id/file`) memvalidasi resolusi jalur ketat di dalam `DOWNLOADS_DIR`, memblokir `../`, pemisah subdirektori, dan null byte, serta mengirim `Content-Disposition: attachment` yang tersanitasi dan `X-Content-Type-Options: nosniff`.
- **Bounded Queue & Auto-Cleanup TTL:** Membatasi konkurensi (`MAX_CONCURRENT_JOBS=2`), batas durasi maksimal (`MAX_DURATION_SECONDS=3600`), pembatalan proses aktif beserta penghapusan folder/file parsial, penyimpanan atomik `history.json`, dan pembersihan otomatis file kedaluwarsa setelah 60 menit (`FILE_TTL_MINUTES=60`).
- **Container Non-Root:** Baik container `api` maupun `web` berjalan sebagai pengguna non-root (`appuser`) dengan image multi-stage `node:22-slim` dan Next.js `output: "standalone"`.

---

## Self-Hosted Cloud Deployment (Docker + Tailscale)

AllArdn siap dijalankan 24/7 di VPS Linux (seperti Azure VM `Standard_B1s`) di balik jaringan privat **Tailscale** tanpa membuka port aplikasi ke internet publik:

1. Clone repositori di server lalu buat file lokal `docker-compose.override.yml` (otomatis diabaikan oleh `.gitignore` dan `.dockerignore`) bila ingin mengaktifkan `cookies.txt`:
   ```yaml
   services:
     api:
       environment:
         COOKIES_FILE_PATH: /app/cookies.txt
       volumes:
         - ./cookies.txt:/app/cookies.txt
   ```
   *(Hindari suffix `:ro` pada mount `cookies.txt` agar `yt-dlp` dapat menyegarkan token sesi tanpa terkena galat `Read-only file system`.)*
2. Jalankan stack produksi:
   ```bash
   docker compose up --build -d
   ```
3. Akses langsung dari perangkat lain di jaringan Tailscale Anda lewat:
   ```text
   http://<IP-TAILSCALE>:3000
   ```
   - Frontend otomatis mendeteksi host browser pada port `4000` (`NEXT_PUBLIC_API_URL` default kosong).
   - Backend otomatis mengizinkan CORS & SSE dari rentang IP Tailscale (`100.64.0.0/10`) serta LAN privat (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) pada port `3000`.
   - Image API sudah menanam `/etc/yt-dlp.conf` (`--js-runtimes node` dan `--remote-components ejs:github`) sehingga `yt-dlp` langsung memakai Node.js 22 di dalam container untuk memecahkan *challenge* YouTube tanpa konfigurasi tambahan.

---

## Panduan Opsional: `cookies.txt` & Pembaruan Ekstraktor

### Mengunduh Konten Privat / Carousel / Berbatas Usia (Opsional)
Beberapa konten (seperti Instagram Reels/Carousel privat atau video YouTube berbatas usia) membutuhkan sesi login. Anda dapat mengekspor cookie dalam format Netscape ke file lokal `cookies.txt` (diabaikan otomatis oleh `.gitignore` dan `.dockerignore`), lalu memasangnya via `docker-compose.override.yml` seperti contoh di atas dan menjalankan:

```bash
docker compose up -d api
```

Flag `--cookies` hanya diteruskan ke `yt-dlp` atau `gallery-dl` jika `COOKIES_FILE_PATH` diset dan file benar-benar ada di disk.

### Memperbarui `yt-dlp` & `gallery-dl` ke Rilis Terbaru
`apps/api/Dockerfile` mengunduh biner resmi terbaru `yt-dlp` dari rilis GitHub serta memasang `gallery-dl` terbaru dalam venv Python terisolasi. Untuk memperbarui keduanya kapan saja:

```bash
docker compose build --no-cache api && docker compose up -d api
```

---

## Pengujian & Verifikasi

```text
npm run typecheck   # TypeScript strict di packages/shared, apps/api, apps/web
npm test            # 45 unit test Vitest (URL validator, cookies isolation, Shorts, TikTok H.264, X MP4, on-demand muxer, Range 206, queue, API)
npm run build       # Build shared, Fastify API, dan Next.js 15 standalone
npm run test:e2e    # 4 suite E2E deterministik Playwright (theme switch, showcase, video/lightbox/thumb proxy, MP4/MP3/ZIP SSE, 0 console error)
```

---

## Disclaimer Hukum & Etika

AllArdn dibangun murni sebagai alat arsip media pribadi (*personal self-hosted archiver*). Pengguna bertanggung jawab penuh atas konten yang diunduh, wajib menghormati hak cipta pembuat karya, serta mematuhi *Terms of Service* masing-masing platform (YouTube, TikTok, Instagram, X, dan Facebook). Jangan gunakan perangkat lunak ini untuk redistribusi ilegal atau pelanggaran lisensi.
