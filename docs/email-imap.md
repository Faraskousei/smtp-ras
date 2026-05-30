# Email IMAP Inbox

Fitur IMAP dipakai untuk membaca email masuk dan balasan dari penerima kampanye. SMTP tetap dipakai untuk mengirim email.

## 1. Setting `.env`

Salin `.env.example` menjadi `.env`, lalu isi dengan akun email dan App Password.

```env
IMAP_HOST=imap.gmail.com
IMAP_PORT=993
IMAP_SECURE=true
IMAP_USER=email_kamu@gmail.com
IMAP_PASS=app_password_kamu

SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=email_kamu@gmail.com
SMTP_PASS=app_password_kamu
SMTP_FROM=email_kamu@gmail.com
SMTP_REPLY_TO=email_kamu@gmail.com
```

Jangan memakai password utama Gmail. Gunakan Google App Password.

## 2. Aktifkan IMAP di Gmail

1. Buka Gmail.
2. Klik ikon gear, lalu **See all settings**.
3. Buka tab **Forwarding and POP/IMAP**.
4. Pada bagian **IMAP access**, pilih **Enable IMAP**.
5. Simpan perubahan.

## 3. Buat Google App Password

1. Buka akun Google.
2. Masuk ke **Security**.
3. Aktifkan **2-Step Verification** jika belum aktif.
4. Buka **App passwords**.
5. Buat password untuk aplikasi email.
6. Simpan 16 karakter App Password ke `IMAP_PASS` dan `SMTP_PASS` di `.env`.

## 4. Menjalankan Sync Manual

Dari dashboard:

1. Buka tab **Inbox Email**.
2. Klik **Refresh / Sync**.
3. Email terbaru dari INBOX akan dibaca, diparse, dan disimpan ke `data/email-db.json`.

Endpoint manual:

```http
POST /api/emails/sync
```

Contoh body:

```json
{
  "limit": 50
}
```

## 5. Cara Kerja Thread Balasan

Setiap email yang dikirim SMTP dicatat ke tabel `emails_sent` dengan `message_id`.

Saat IMAP membaca email masuk, sistem menyimpan:

- `messageId`
- `inReplyTo`
- `references`
- status read/unread dari flag IMAP `\Seen`

Jika `inReplyTo` atau `references` cocok dengan `message_id` email yang pernah dikirim sistem, data akan ditautkan ke `email_threads`.

## 6. Troubleshooting

Jika inbox tidak terbaca:

- Pastikan `.env` sudah ada dan tidak memakai placeholder.
- Pastikan `IMAP_HOST=imap.gmail.com`, `IMAP_PORT=993`, dan `IMAP_SECURE=true`.
- Pastikan Gmail IMAP sudah aktif.
- Pastikan App Password benar dan tidak memakai password utama Gmail.
- Restart server setelah mengubah `.env`.
- Klik **Refresh / Sync** di dashboard.
- Lihat log terminal. Login gagal akan muncul sebagai log `[IMAP] Sync gagal: ...`.

Jika email balasan tidak masuk filter **Balasan terkait**:

- Pastikan email dikirim melalui dashboard ini setelah fitur database aktif.
- Balasan harus mempertahankan header email asli, terutama `In-Reply-To` atau `References`.
- Beberapa klien email yang membuat pesan baru, bukan reply, tidak memiliki header thread sehingga tetap tampil di **Semua**, tetapi tidak di **Balasan terkait**.
