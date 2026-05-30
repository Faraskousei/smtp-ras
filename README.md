# SMTP Campaign Dashboard

Aplikasi lokal untuk membuat email blast dengan konfigurasi SMTP, daftar penerima, live preview, dan warna template email yang bisa diubah.

## Menjalankan

```powershell
node server.js
```

Buka `http://localhost:3000`.

## Fitur

- Konfigurasi subject, nama pengirim, akun SMTP, warna tema, dan pesan custom.
- Placeholder di pesan: `{{NAMA}}`, `{{KODEID}}`, `{{EMAIL}}`, `{{KATEGORI}}`, `{{ALAMAT}}`, `{{LINKDRIVE}}`.
- Daftar penerima bisa ditambah, dihapus, dan dipreview satu per satu.
- Template upload tersedia dalam format CSV dan XLSX di halaman dashboard.
- Upload data CSV/XLSX langsung masuk ke daftar penerima dan tampil dalam tabel hasil upload.
- Email yang mencurigakan seperti `gmail.con`, domain tanpa ekstensi, titik ganda, atau format salah akan ditandai merah.
- Live preview email mengikuti warna tema yang dipilih.
- Log pengiriman berjalan menampilkan proses per penerima: mulai kirim, berhasil, atau gagal.
- Manajemen akun SMTP: host, port, SSL, STARTTLS, username, password, from email, reply-to.
- Cek koneksi SMTP, kirim test email, dan kirim blast ke daftar penerima.
- Inbox Email berbasis IMAP untuk membaca balasan, status read/unread, sync manual, polling otomatis, dan thread balasan terkait email terkirim.

## Catatan SMTP

Konfigurasi non-secret disimpan di `data/config.json` agar aplikasi lokal mudah dipakai ulang. Credential SMTP/IMAP wajib disimpan di `.env`, bukan di frontend.

Panduan IMAP ada di `docs/email-imap.md`.
