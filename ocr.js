/**
 * ocr.js — Pemindai OCR KTP Indonesia (Client-side via Tesseract.js)
 * Mendukung upload foto / kamera HP, ekstraksi otomatis Nama Lengkap,
 * Tempat & Tanggal Lahir, dan Jenis Kelamin.
 * Catatan Privasi (UU No. 27/2022): Foto KTP diproses 100% di browser perangkat
 * pengguna dan TIDAK diunggah ke Google Spreadsheet. NIK bersifat opsional / disensor.
 */
(function (global) {
  'use strict';

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    return new Promise((resolve, reject) => {
      if (!navigator.onLine) {
        reject(new Error('Sedang offline. Gunakan kolom tempel teks KTP atau sambungkan internet untuk memuat modul OCR.'));
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      script.onload = () => resolve(window.Tesseract);
      script.onerror = () => reject(new Error('Gagal memuat Tesseract.js dari CDN. Periksa koneksi internet.'));
      document.head.appendChild(script);
    });
  }

  /**
   * Parser teks hasil OCR e-KTP Indonesia.
   * Mengambil Nama, Tempat Lahir, Tanggal Lahir (DD-MM-YYYY -> YYYY-MM-DD), Jenis Kelamin, dan NIK (hanya untuk tampilan/masking).
   */
  function parseKtpText(rawText) {
    const text = String(rawText || '').replace(/\r/g, '\n');
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

    const result = {
      nikMasked: '',
      fullName: '',
      birthPlace: '',
      birthDate: '',
      birthDateRaw: '',
      gender: '',
      address: '',
      rawText: text
    };

    // 1. Deteksi NIK (16 digit) — langsung disamarkan untuk kepatuhan privasi
    const nikMatch = text.match(/\b(\d{16})\b/);
    if (nikMatch) {
      const nik = nikMatch[1];
      result.nikMasked = nik.slice(0, 6) + '******' + nik.slice(-4);
    }

    // 2. Deteksi Nama Lengkap
    for (const line of lines) {
      const m = line.match(/^nama\s*[:;.\-]?\s*(.+)$/i);
      if (m && m[1].trim().length >= 2) {
        result.fullName = cleanName(m[1]);
        break;
      }
    }

    // 3. Deteksi Tempat / Tanggal Lahir (contoh: YOGYAKARTA, 12-04-1995 atau SLEMAN 03/07/1966)
    const dobRegex = /(\d{2})[\-\/\.](\d{2})[\-\/\.](\d{4})/;
    for (const line of lines) {
      if (/tempat.*lahir|tgl.*lahir|lahir/i.test(line) || dobRegex.test(line)) {
        const dm = line.match(dobRegex);
        if (dm) {
          const dd = dm[1];
          const mm = dm[2];
          const yyyy = dm[3];
          result.birthDateRaw = `${dd}-${mm}-${yyyy}`;
          result.birthDate = `${yyyy}-${mm}-${dd}`;
          // Ambil tempat lahir sebelum tanggal
          const beforeDate = line.slice(0, dm.index)
            .replace(/tempat\s*\/?\s*tgl\.?\s*lahir\s*[:;.\-]?\s*/i, '')
            .replace(/[,:;.\-]+$/, '')
            .trim();
          if (beforeDate && beforeDate.length >= 3 && !/\d/.test(beforeDate)) {
            result.birthPlace = toTitleCase(beforeDate);
          }
          break;
        }
      }
    }

    // 4. Deteksi Jenis Kelamin
    if (/perempuan|wanita/i.test(text)) {
      result.gender = 'P';
    } else if (/laki[\-\s]?laki|pria/i.test(text)) {
      result.gender = 'L';
    }

    // 5. Deteksi Alamat singkat (opsional)
    for (const line of lines) {
      const am = line.match(/^alamat\s*[:;.\-]?\s*(.+)$/i);
      if (am && am[1].trim().length >= 3) {
        result.address = toTitleCase(am[1].trim());
        break;
      }
    }

    return result;
  }

  function cleanName(raw) {
    const cleaned = raw.replace(/[^a-zA-Z\s.,'\-]/g, ' ').replace(/\s+/g, ' ').trim();
    return toTitleCase(cleaned);
  }

  function toTitleCase(str) {
    return String(str || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => {
        if (/^(hj|dr|ir|sh|se|mm|spd|skom)\.?$/i.test(w)) {
          return w.charAt(0).toUpperCase() + w.slice(1);
        }
        return w.charAt(0).toUpperCase() + w.slice(1);
      })
      .join(' ');
  }

  async function scanKtpImage(file, onProgress) {
    const Tesseract = await loadTesseract();
    const res = await Tesseract.recognize(file, 'ind+eng', {
      logger: (m) => {
        if (typeof onProgress === 'function' && m && m.status) {
          const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : null;
          onProgress({ status: m.status, progress: pct });
        }
      }
    });
    const text = (res && res.data && res.data.text) ? res.data.text : '';
    return parseKtpText(text);
  }

  global.KtpOCR = {
    scanKtpImage,
    parseKtpText
  };
})(window);
