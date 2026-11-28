# PayBridge: Aplikasi Invoice QRIS Dinamis & Verifikasi Pembayaran Multi-Layer

**PayBridge** adalah aplikasi manajemen invoice untuk freelancer dan penyedia jasa mahasiswa yang menghasilkan kode **QRIS Dinamis** melalui payment gateway **Xendit QR Codes API** (beserta **Offline Sandbox Simulator**) dan memverifikasi status transaksi menggunakan **tiga lapisan verifikasi**:
1. **Webhook Notification (`/api/webhooks/xendit`)**: Verifikasi `x-callback-token` dengan *constant-time comparison*, validasi nominal pembayaran (*amount guard*), dan **Idempotency Guard**.
2. **Active Polling**: Pengecekan berkala (`verificationWorker.ts`) dan *on-demand* ke endpoint pembayaran QR Xendit saat webhook terlambat atau hilang.
3. **Transaction Reconciliation**: Rekonsiliasi terjadwal (`node-cron`) untuk mendeteksi dan memperbaiki selisih status transaksi maupun QRIS yang kedaluwarsa.

Selain itu, nominal tagihan Rupiah (**IDR**) dikonversi secara real-time ke **Bitcoin (BTC)** dan **Ethereum (ETH)** menggunakan **CoinGecko API** dengan fallback offline deterministik.

---

## Quick Start: 1 Perintah Demo Offline & Uji Otomatis (Tanpa API Key)

Penilai dapat menjalankan seluruh alur persona (**Raka Pratama**), verifikasi keamanan, konversi kripto, dan benchmark akurasi **tanpa database eksternal atau API key** dengan satu perintah:

```bash
npm install && npm run db:generate && npm run demo
```

Untuk menjalankan **10 uji otomatis** (QRIS offline, status mapping Xendit, callback token verification, amount tampering guard, benchmark akurasi, konversi BTC/ETH, JWT + OTP 6 digit, dan rate limiter):

```bash
npm test
```

---

## Rumusan Masalah Riset
> *"Seberapa efektif kombinasi webhook, polling, dan rekonsiliasi dalam menjaga keakuratan status pembayaran dibandingkan hanya menggunakan webhook? Pengujian dilakukan dengan simulasi webhook terlambat, gagal, dan terkirim berulang."*

---

## Struktur Workspace (Monorepo)

```text
paybridge/
├── docker-compose.yml          # Container PostgreSQL 16 lokal (port 5432)
├── docker-compose.demo.yml     # Stack Docker full-stack Demo (port 4001)
├── docker-compose.prod.yml     # Stack Docker Production (port 4000)
├── package.json                # Root workspace scripts (backend + frontend)
├── requirements.txt            # Daftar dependensi runtime, backend, dan frontend (mirror package.json)
├── backend/                    # Node.js + Express + TypeScript + Prisma ORM
│   ├── prisma/
│   │   ├── schema.prisma       # Skema DB: User, Invoice, PaymentTransaction, WebhookEvent, AuditLog, SimulationRun
│   │   └── seed.ts             # Data awal akun demo, invoice sampel, dan benchmark simulasi
│   ├── tests/
│   │   └── paybridge.test.ts   # 10 uji otomatis (node:test) tanpa ketergantungan API key
│   └── src/
│       ├── config/             # Konfigurasi environment (Zod) & koneksi Prisma
│       ├── middleware/         # JWT Authentication, Rate Limiter, & Error Handler
│       ├── routes/             # REST API (Auth + OTP, Invoice, Verification, Crypto)
│       ├── scripts/            # CLI Offline Demo (runOfflineDemo.ts)
│       ├── services/           # Xendit QRIS, Webhook/Polling/Reconciliation, Simulasi, Resend Email, CoinGecko
│       └── workers/            # Background Active Polling & Cron Reconciliation
└── frontend/                   # React 19 + TypeScript + Vite + Tailwind CSS
    ├── DESIGN.md               # Arah desain editorial "Kertas, tinta, satu aksen"
    └── src/
        ├── components/         # Layout navigasi, dialog konfirmasi, state data, & badge status
        ├── pages/              # Auth (OTP), Dashboard, Invoices CRUD, Public Payment QRIS, Reliability Lab, Audit Logs, Legal
        ├── services/           # Fetch API wrapper
        └── utils/              # Formatter IDR, BTC/ETH, dan tanggal
```

*(Catatan Pengembangan Lanjutan: Seluruh modul di atas, termasuk migrasi ke Xendit QR Codes API, Idempotency Guard, Amount Validation, OTP Email via Resend, dan Laboratorium Simulasi Perbandingan Before-vs-After merupakan pengembangan lanjutan mandiri di luar modul praktikum dasar).*

---

## Menjalankan Aplikasi Full-Stack (Web UI + PostgreSQL)

### 1. Menggunakan Docker Compose (Cara Tercepat untuk Mode Demo)
```bash
cp backend/.env.example backend/.env.demo
docker compose -f docker-compose.demo.yml up -d --build
```
Aplikasi Web + API berjalan di `http://localhost:4001` (akun demo: `freelancer@paybridge.id` / `Password123!`).

### 2. Menggunakan Terminal Lokal (`make` atau `npm`)
Pastikan **Docker Desktop** sudah berjalan, lalu:

```bash
# Jalankan PostgreSQL, push schema, dan seed data demo
npm run db:up
npm run db:push
npm run db:seed

# Terminal 1: Backend (Port 4000)
npm run dev:backend

# Terminal 2: Frontend (Port 5173)
npm run dev:frontend
```

Buka `http://localhost:5173` di browser.

---

## Konfigurasi Xendit Sandbox & Production

1. **Mode Offline (`SIMULATOR`):** Default pada `backend/.env.example`, bekerja 100% tanpa API key Xendit.
2. **Mode Xendit Development (`XENDIT_DEVELOPMENT`):**
   - Isi `PAYMENT_GATEWAY_MODE="XENDIT_DEVELOPMENT"` dan `XENDIT_SECRET_KEY="xnd_development_..."` di `backend/.env`.
   - Set `XENDIT_WEBHOOK_TOKEN` sesuai *Callback Verification Token* di Xendit Dashboard.
   - Ekspos backend lokal dengan Cloudflare Tunnel / ngrok:
     ```bash
     cloudflared tunnel --url http://localhost:4000
     ```
   - Daftarkan Callback URL di **Xendit Dashboard -> Settings -> Callbacks -> QR Codes**:
     ```text
     https://<domain-tunnel-kamu>/api/webhooks/xendit
     ```
3. **Mode Production (`XENDIT_PRODUCTION`):**
   - Set `PAYMENT_GATEWAY_MODE="XENDIT_PRODUCTION"` dan `ENABLE_SIMULATION_MODE="false"`.
   - Panel simulasi dan seed data demo otomatis dinonaktifkan; server memblokir startup apabila kunci masih menggunakan `xnd_development_` atau `JWT_SECRET` default.

---

## Keamanan, Privasi, dan Kepatuhan Regulasi

- **Perlindungan Data Pribadi:** Mengacu pada **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)** ([jdih.kominfo.go.id](https://jdih.kominfo.go.id/produk_hukum/view/id/836/t/undangundang+nomor+27+tahun+2022)): hashing sandi dengan `bcryptjs`, `clientEmail` opsional (prinsip minimisasi data), halaman `/privacy` & `/terms`, dan token rahasia hanya disimpan sebagai digest SHA-256 pada log webhook.
- **Penyelenggaraan Jasa Pembayaran & QRIS:** Mengacu pada **PBI No. 23/6/PBI/2021 tentang Penyedia Jasa Pembayaran** ([bi.go.id](https://www.bi.go.id/id/publikasi/peraturan/Pages/PBI_230621.aspx)) dan **PADG No. 21/18/PADG/2019 tentang Implementasi Standar Nasional QRIS** ([bi.go.id](https://www.bi.go.id/id/publikasi/peraturan/Pages/PADG_211819.aspx)): pemrosesan dana dilakukan langsung oleh PJP berizin (Xendit) melalui QRIS dinamis berstandar EMVCo dengan verifikasi `x-callback-token` *timing-safe* dan validasi nominal anti-manipulasi.
- **Perdagangan Aset Keuangan Digital:** Mengacu pada **POJK No. 27 Tahun 2024 tentang Penyelenggaraan Perdagangan Aset Keuangan Digital Termasuk Aset Kripto** ([ojk.go.id](https://www.ojk.go.id/id/regulasi/Pages/POJK-Nomor-27-Tahun-2024.aspx)): konversi BTC dan ETH pada invoice bersifat referensi informatif nilai pasar real-time, sedangkan penyelesaian pembayaran tetap menggunakan mata uang Rupiah (IDR) melalui QRIS.
