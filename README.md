[README.md](https://github.com/user-attachments/files/36977984/README.md)
# Panduan Deploy: Aplikasi PoKel {POHON KELUARGA} (Offline-First)

Arsitektur aplikasi ini mengikuti PRD v1 dengan alur **dari bawah ke atas** (mulai dari Generasi 1 / orang awal, lalu naik ke orang tua, kakek-nenek, buyut, dan seterusnya):

- **Frontend:** GitHub Pages (HTML/CSS/JS + PWA Service Worker + IndexedDB)
- **Backend:** Google Apps Script Web App (`backend/Code.gs`)
- **Database:** Google Spreadsheet (sheet `Persons`, `ParentChild`, `Unions`, `Users`, `AuditLog`, `Meta`)

## 1. Setup Database & Backend (Google Spreadsheet + Apps Script)

1. Buka [Google Sheets](https://sheets.google.com) dan buat spreadsheet baru (misalnya: **DB Pohon Keluarga**).
2. Di spreadsheet tersebut, klik menu **Ekstensi → Apps Script**.
3. Hapus seluruh isi bawaan `Code.gs`, lalu salin seluruh isi file `backend/Code.gs` ke editor Apps Script.
4. Simpan proyek (`Ctrl + S` / `Cmd + S`).
5. Pada dropdown fungsi di toolbar atas, pilih **`setupDatabase`**, lalu klik **Jalankan (Run)**.
   - Izinkan akses (Review permissions → Advanced → Go to project → Allow).
   - Cek kembali spreadsheet: 6 sheet (`Persons`, `ParentChild`, `Unions`, `Users`, `AuditLog`, `Meta`) otomatis terbuat dengan header rapi.
6. Klik tombol **Terapkan (Deploy) → Deployment baru (New deployment)**:
   - Jenis: **Aplikasi Web (Web app)**
   - Jalankan sebagai: **Saya (Me)**
   - Yang memiliki akses: **Siapa saja (Anyone)**
7. Klik **Terapkan**, lalu **salin URL Web App** yang berakhiran `/exec`.

## 2. Deploy Frontend ke GitHub Pages

1. Buat repositori publik baru di GitHub (misalnya `pohon-keluarga`).
2. Unggah seluruh isi folder `frontend/` ke **root** repositori:
   - `index.html`
   - `styles.css`
   - `db.js`
   - `graph.js`
   - `export.js`
   - `app.js`
   - `sw.js`
   - `manifest.json`
   - `icon.svg`
3. Buka tab **Settings → Pages** di repositori GitHub Anda.
4. Pada bagian **Build and deployment → Source**, pilih **Deploy from a branch**.
5. Pilih branch `main` dan folder `/ (root)`, lalu klik **Save**.
6. Tunggu 1–2 menit hingga situs aktif di `https://<username>.github.io/pohon-keluarga/`.

## 3. Menghubungkan Frontend ke Google Spreadsheet

1. Buka URL GitHub Pages aplikasi Anda.
2. Pilih **Muat Contoh Keluarga (3 Generasi)** atau **Mulai Pohon Baru**.
3. Buka tab **Pengaturan**.
4. Tempel **URL Web App Google Apps Script** (`/exec`) ke kolom yang tersedia, lalu klik **Simpan Pengaturan**.
5. Klik **Uji Koneksi** untuk memastikan status terhubung.
6. Jika Anda sudah punya data lokal, klik **Unggah Semua Data Lokal ke Sheet** untuk sinkronisasi awal.

## 4. Cara Kerja Mode Offline & Sinkronisasi Otomatis

- **Tersimpan Lokal:** Setiap kali Anda menambah, mengubah, atau menghapus anggota/relasi, data langsung tersimpan di **IndexedDB** browser dan masuk ke antrean **`syncQueue`**.
- **Tanpa Internet:** Anda tetap bisa membuka aplikasi (berkat Service Worker `sw.js`), melihat pohon, mencari nama, mengecek hubungan, dan menambah/mengedit data.
- **Auto-Sync Saat Online:** Begitu jaringan kembali (`online` event browser), atau setiap 45 detik saat online, aplikasi otomatis mengirim seluruh antrean ke endpoint `syncBatch` Apps Script secara **idempoten** (menggunakan `opId` unik agar tidak ada data ganda saat retry), lalu menarik perubahan terbaru dari Spreadsheet menggunakan resolusi konflik **Last-Write-Wins** (`updatedAt`).
- **Tips Pengujian Cepat:** Klik tombol **Simulasi Offline** di bilah atas, tambah/edit beberapa anggota, lihat badge antrean bertambah di tab **Riwayat & Sinkron**, lalu klik **Kembali Online**.

## 5. Fitur PRD yang Sudah Terimplementasi

| ID | Fitur | Status |
| --- | --- | --- |
| F2 | Profil lengkap (nama, panggilan, gender, gelar, marga, bin/binti, lahir, wafat, makam, catatan) | Tersedia |
| F3 | Tambah orang tua (tombol cepat di atas kartu), pasangan, anak, dan saudara | Tersedia |
| F4 | Visualisasi pohon (leluhur di atas, keturunan di bawah), geser, zoom, lipat cabang | Tersedia |
| F5 | Kartu "Belum diketahui" dan tanggal perkiraan (mis. `~1940` atau tahun saja) | Tersedia |
| F6 | Pencarian nama, panggilan, tempat lahir | Tersedia |
| F8 | Cek hubungan kekerabatan (BFS shortest path + label hubungan Indonesia/Inggris) | Tersedia |
| F9 | Ekspor GEDCOM (`.ged`), JSON backup/impor, dan cetak PDF | Tersedia |
| F10 | Riwayat perubahan (`AuditLog`) & antrean sinkronisasi offline | Tersedia |
| Validasi | Anti-siklus leluhur, maks 1 ayah/ibu kandung, peringatan tanggal janggal, deteksi nama ganda | Tersedia |
| Aksesibilitas | Switcher ukuran huruf (`Normal`, `Besar`, `Sesepuh`), kontras tinggi, bahasa ID/EN | Tersedia |

> **Catatan CORS:** Frontend mengirim `POST` ke Google Apps Script menggunakan `Content-Type: text/plain;charset=utf-8` (bukan `application/json`) agar browser tidak memicu CORS preflight `OPTIONS` yang tidak didukung Apps Script.

## 6. Pembaruan v2: Login, OCR KTP & Cek Otomatis Urutan Silsilah

- **Login & Daftar Akun (F1):** Tersedia layar Masuk/Daftar dengan hash **SHA-256** yang terhubung ke sheet `Users` di Google Apps Script. Kredensial juga disimpan aman di cache lokal (IndexedDB) sehingga pengguna tetap bisa login kembali saat **offline**. Peran `Pembaca` otomatis menjadi *read-only* (hanya lihat).
- **Input & Cek Menggunakan OCR KTP:**
  - Diproses **100% di browser** pengguna menggunakan `Tesseract.js` — foto KTP **tidak** dikirim ke Google Spreadsheet dan NIK langsung disamarkan sesuai kepatuhan **UU PDP No. 27 Tahun 2022**.
  - Saat offline atau gagal memuat CDN OCR, pengguna tetap bisa menempel teks hasil baca KTP (mis. dari Google Lens) dan menekan **Ekstrak Data KTP**.
  - Tersedia di dua tempat: tombol **Scan OCR KTP** di dalam form *Tambah/Ubah Anggota*, dan di tab **Cek Silsilah & KTP**.
- **Cek Otomatis Urutan Silsilah (v2):**
  - Cari anggota berdasarkan **Nama Lengkap** dan opsional **Tanggal / Tahun Lahir** (manual atau hasil OCR KTP).
  - Menampilkan skor kecocokan, **urutan silsilah ke atas** (Orang Tua → Kakek & Nenek → Buyut → Canggah → dst.), **urutan silsilah ke bawah** (Anak → Cucu → Cicit), pasangan, saudara, dan hubungan otomatis dengan Generasi 1.
