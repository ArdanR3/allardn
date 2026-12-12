# AllArdn — Self-Hosted Media Archiver

**AllArdn** adalah aplikasi *self-hosted media archiver* berbasis TypeScript monorepo untuk mengarsipkan video **MP4** (hingga 1080p / kualitas terbaik) dan audio **MP3** (128 / 192 / 320 kbps) secara lokal di perangkat Anda melalui Docker Compose — 100% gratis, tanpa iklan, tanpa batasan langganan cloud, dan bebas pelacak pihak ketiga.

## Platform yang Didukung

| Platform | Domain Whitelist Resmi | Format Output |
| :--- | :--- | :--- |
| **YouTube** | `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be` | MP4 (`Best`, `1080p`, `720p`, `480p`) · MP3 (`320`, `192`, `128 kbps`) |
| **TikTok** | `tiktok.com`, `www.tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com` | MP4 & MP3 |
| **Instagram** | `instagram.com`, `www.instagram.com` | MP4 & MP3 |
| **X / Twitter** | `x.com`, `www.x.com`, `twitter.com`, `www.twitter.com`, `mobile.twitter.com` | MP4 & MP3 |
| **Facebook** | `facebook.com`, `www.facebook.com`, `m.facebook.com`, `fb.watch`, `web.facebook.com` | MP4 & MP3 |

---

## Arsitektur Sistem

```mermaid
flowchart LR
  Web["Next.js 15 Studio UI (apps/web :3000)"] <-->|"REST + SSE EventSource"| API["Fastify API (apps/api :4000)"]
  Shared["@allardn/shared (Zod + URL Whitelist)"] -.-> Web
  Shared -.-> API
  API --> Queue["Bounded Job Queue (Max 2 Concurrent, TTL 60m)"]
  Queue --> History["Atomic history.json (Docker Volume / OS Temp)"]
  Queue --> Engine["yt-dlp + FFmpeg (spawn shell: false)"]
  Engine --> Files["Isolated Downloads Storage"]
  Files -->|"Safe Stream + Attachment Header"| Web
```

### Struktur Monorepo

```text
allardn/
├── packages/shared/       # Skema Zod bersama & strict URL validator 5 platform
├── apps/api/              # Fastify REST + SSE API, yt-dlp/FFmpeg runner, bounded queue, Dockerfile
├── apps/web/              # Next.js 15 App Router UI (standalone), SSE live queue, Dockerfile
├── tests/
│   ├── unit/              # 21 unit test Vitest (validator, CLI args, parser, queue, API, UI helpers)
│   └── e2e/               # Suite E2E deterministik Playwright
├── docs/screenshots/      # Tangkapan layar verifikasi desktop & mobile
├── docker-compose.yml     # Orkestrasi produksi dengan named volumes & healthcheck
└── .github/workflows/ci.yml
```

---

## Pratinjau Antarmuka

### Desktop Studio (`1440×900`)
![AllArdn Desktop Studio](docs/screenshots/desktop-studio.png)

### Mobile Responsive (`390×844`)
![AllArdn Mobile Responsive](docs/screenshots/mobile-studio.png)

---

## Quick Start (Docker Compose — Direkomendasikan)

Tidak perlu memasang `yt-dlp` atau `FFmpeg` secara manual di komputer host. Cukup pastikan **Docker Desktop** (atau Docker Engine) menyala lalu jalankan:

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
- **API Health Diagnostics:** `http://localhost:4000/api/health`

> **Kenapa pakai Named Volumes?** `docker-compose.yml` menyimpan media sementara dan `history.json` di Docker named volumes (`allardn_downloads` & `allardn_data`) agar file video besar tidak pernah membebani sinkronisasi cloud lokal seperti Google Drive atau OneDrive.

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
   *(Catatan: inspeksi dan unduhan nyata di luar Docker memerlukan biner `yt-dlp` dan `ffmpeg` tersedia di `PATH` sistem. Secara lokal tanpa env override, file unduhan dan riwayat disimpan di folder temp OS.)*

---

## Fitur Keamanan & Reliabilitas

- **Strict 5-Platform Hostname Whitelist (`@allardn/shared`):** Hanya mengizinkan protokol `https:` dan `http:` untuk daftar domain resmi 5 platform. Menolak kredensial (`user:pass@`), port kustom, IP mentah (`127.0.0.1`, `169.254.169.254`, `[::1]`), `localhost`, karakter kontrol, dan argumen diawali `-`.
- **Anti-Command Injection:** Semua eksekusi `yt-dlp` dijalankan via `child_process.spawn(..., { shell: false })` dengan flag wajib `--no-playlist`, `--no-exec`, `--restrict-filenames`, serta pemisah `--` tepat sebelum URL target.
- **Path Traversal Guard:** Pengiriman file unduhan (`GET /api/jobs/:id/file`) memvalidasi resolusi jalur ketat di dalam `DOWNLOADS_DIR`, memblokir `../`, pemisah subdirektori, dan null byte, serta menyertakan header `Content-Disposition: attachment` yang tersanitasi dan `X-Content-Type-Options: nosniff`.
- **Bounded Queue & Auto-Cleanup TTL:** Membatasi eksekusi serentak (`MAX_CONCURRENT_JOBS=2`), batas durasi maksimal (`MAX_DURATION_SECONDS=3600`), pembatalan proses aktif beserta pembersihan file parsial, penyimpanan `history.json` secara atomik, dan penghapusan otomatis file kedaluwarsa setelah 60 menit (`FILE_TTL_MINUTES=60`).
- **Container Non-Root:** Baik container `api` maupun `web` berjalan sebagai pengguna non-root (`appuser`) dengan image multi-stage `node:22-slim` dan Next.js `output: "standalone"`.

---

## Panduan Opsional: `cookies.txt` & Pembaruan `yt-dlp`

### Mengunduh Konten Privat / Berbatas Usia (Opsional)
Beberapa konten (seperti Instagram Reels atau video YouTube berbatas usia) membutuhkan sesi login. Anda dapat mengekspor cookie dalam format Netscape ke file lokal `cookies.txt` (diabaikan otomatis oleh `.gitignore` dan `.dockerignore`):

1. Simpan `cookies.txt` di root proyek.
2. Buka komentar dua baris berikut pada `docker-compose.yml` di bawah layanan `api`:
   ```yaml
   environment:
     COOKIES_FILE_PATH: /app/cookies.txt
   volumes:
     - ./cookies.txt:/app/cookies.txt:ro
   ```
3. Mulai ulang layanan API:
   ```bash
   docker compose up -d api
   ```

Flag `--cookies` hanya disertakan ke `yt-dlp` apabila env `COOKIES_FILE_PATH` diatur dan file tersebut benar-benar ada di disk.

### Memperbarui `yt-dlp` ke Rilis Terbaru
`apps/api/Dockerfile` mengunduh biner resmi terbaru langsung dari rilis GitHub `yt-dlp/yt-dlp` (bukan paket `apt` yang cepat tertinggal). Jika platform mengubah ekstraktornya, perbarui `yt-dlp` kapan saja dengan:

```bash
docker compose build --no-cache api && docker compose up -d api
```

---

## Pengujian & Verifikasi

```bash
npm run typecheck   # TypeScript strict di packages/shared, apps/api, apps/web
npm test            # 21 unit test Vitest (URL validator, CLI args, parser, queue, API, UI helpers)
npm run build       # Build shared, Fastify API, dan Next.js 15 standalone
npm run test:e2e    # Suite E2E deterministik Playwright (0 console error, alur SSE lengkap)
```

---

## Disclaimer Hukum & Etika

AllArdn dibangun murni sebagai alat arsip media pribadi (*personal self-hosted archiver*). Pengguna bertanggung jawab penuh atas konten yang diunduh, wajib menghormati hak cipta pembuat karya, serta mematuhi *Terms of Service* masing-masing platform (YouTube, TikTok, Instagram, X, dan Facebook). Jangan gunakan perangkat lunak ini untuk redistribusi ilegal atau pelanggaran lisensi.
