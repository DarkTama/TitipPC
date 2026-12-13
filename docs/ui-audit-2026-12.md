# Audit UI semua layar terhadap ui-ux-pro-max (Desember 2026)

> Gambar tidak disimpan di repo. Buat ulang dengan `node tests/browser/ui-audit.mjs --shots docs/ui-audit-2026-12` (folder itu diabaikan git).

Tanggal: 13 Des 2026. Cabang: `DarkTama/r2-k-audit` (dasar `feat/project5-family-chat`). **Tidak ada kode produk yang diubah.** Laporan ini untuk disetujui pemilik sebelum ada yang memperbaiki.

Cara membaca: aturan merujuk ke `references/quick-reference.md` skill `ui-ux-pro-max` (§1 Aksesibilitas, §2 Sentuh, §3 Performa, §4 Gaya, §5 Tata letak, §6 Tipografi dan warna, §7 Animasi, §8 Formulir, §9 Navigasi). Gambar ada di folder `ui-audit-2026-12/`. Tingkat: **high** = menghalangi atau membingungkan tugas, **medium** = tampak rusak atau tidak konsisten, **low** = poles. Usaha: S (kecil), M (sedang), L (besar).

## Ringkasan

Total **45 temuan per layar** dan **11 masalah lintas layar**, ditambah 4 catatan di bagian Bug.

| Tingkat | Per layar | Lintas layar | Jumlah |
|---|---|---|---|
| high | 4 | 1 | 5 |
| medium | 22 | 6 | 28 |
| low | 19 | 4 | 23 |
| **Total** | 45 | 11 | 56 |

Yang sudah baik: kontras teks utama lolos di dua tema (5.6:1 sampai 9.3:1), ikon SVG dipakai konsisten, bar tab tidak lebih dari 5, sheet punya tombol tutup dan Escape. Masalah terbesar ada di tiga hal: **halaman yang terlalu panjang** (Pengaturan), **gaya yang terpisah** (halaman /v berwarna biru) dan **CSP** yang merusak halaman lewat VPS.

### 10 perbaikan teratas

| # | Id | Perbaikan |
|---|---|---|
| 1 | CH-01 | Form "Minta giliran" tertutup bar tab: anak tidak bisa mengirim |
| 2 | DB-01 | Login dasbor lewat VPS tanpa gaya (CSP memblokir style dan skrip inline) |
| 3 | AG-05 | Jendela tautan HP: kotak QR kosong dan teks 9 px saat PC belum terpasang |
| 4 | DB-09 | Pengaturan: 8 grup di satu halaman panjang, tanpa lompat atau lipat |
| 5 | X-07 | CSP VPS: skrip tema dan gaya login inline diblokir |
| 6 | DB-10 | Pengaturan: model simpan campur dan belasan tombol "Simpan" emas |
| 7 | X-01 | Dua sistem visual: halaman /v biru, sisanya Ink & Gold |
| 8 | LK-03 | Kode pendek dijawab "Kode kedaluwarsa" dan pesan salah tempat |
| 9 | CH-04 | Header chat desktop: judul "Keluarga" pecah jadi dua baris |
| 10 | AG-01 | Widget Agent: teks 9–10 px di bawah batas baca |

### Gambaran per area

**Aplikasi chat di VPS**

![Aplikasi chat di VPS](ui-audit-2026-12/ov-1-chat-vps.png)

**Halaman tautan HP**

![Halaman tautan HP](ui-audit-2026-12/ov-2-link.png)

**Dasbor PC**

![Dasbor PC](ui-audit-2026-12/ov-3-dashboard.png)

**Windows Agent**

![Windows Agent](ui-audit-2026-12/ov-4-agent.png)

**Aplikasi admin WPF**

![Aplikasi admin WPF](ui-audit-2026-12/ov-5-admin-wpf.png)

## Temuan per layar

### 1. Aplikasi chat di VPS (/chat, /pc)

| Id | Layar | Gambar | Aturan | Masalah | Saran perbaikan | Tingkat | Usaha |
|---|---|---|---|---|---|---|---|
| CH-01 | Anak · tab Waktu · form "Minta giliran" | [chat-kid-ask-sheet-phone-dark.png](ui-audit-2026-12/chat-kid-ask-sheet-phone-dark.png) | §5 fixed-element-offset; §8 sheet / form | Form "Minta giliran" muncul di dasar daftar. Tombol Batal dan Kirim setengah tertutup bar tab bawah. Halaman tidak bergulir ke form itu, jadi anak mengira tidak terjadi apa-apa. | Buka form sebagai sheet bawah sungguhan (di atas bar tab). Atau gulirkan ke form dan beri padding bawah setinggi bar tab. | high | S |
| CH-02 | Anak · tab Waktu | [chat-kid-waktu-phone-light.png](ui-audit-2026-12/chat-kid-waktu-phone-light.png) | §5 visual-hierarchy; §6 whitespace-balance, font-scale | Jadwal minggu ditulis tanggal mentah "2026-12-12 90 menit · 15:00–20:00". Tidak ada nama hari. Baris pertama menjorok, baris lain tidak. Anak sulit membaca "hari ini" dan "besok". | Pakai format yang sama dengan dasbor ("Sen, 14 Des"). Tandai hari ini dengan label. Sejajarkan semua baris. | medium | S |
| CH-03 | Anak · tab Waktu (desktop) | [chat-kid-waktu-desktop-dark.png](ui-audit-2026-12/chat-kid-waktu-desktop-dark.png) | §5 container-width, line-length | Di layar lebar isi menempel kiri dengan garis panjang. Sisi kanan kosong. Tombol "Minta ..." dan kartu tidak punya lebar maksimum yang rapi. | Beri lebar maksimum (±640 px) dan pusatkan, atau dua kolom. | low | S |
| CH-04 | Admin · daftar obrolan (desktop) | [chat-admin-list-desktop-light.png](ui-audit-2026-12/chat-admin-list-desktop-light.png) | §5 content-priority; §6 truncation-strategy | Judul "Keluarga" pecah jadi "Keluar / ga". Header sempit memuat judul, "Dasbor", "Pasang aplikasi" dan gerigi sekaligus. | Pindahkan "Pasang aplikasi" ke sheet Pengaturan. Biarkan judul satu baris. | medium | S |
| CH-05 | Admin dan anak · header, banner | [chat-admin-list-phone-light.png](ui-audit-2026-12/chat-admin-list-phone-light.png) | §4 primary-action; §5 content-jumping | "Pasang aplikasi" ditawarkan di tiga tempat: banner atas (dengan "Nanti"), tombol emas di header, dan sheet Pengaturan. Banner mendorong isi ke bawah. | Satu tempat saja: sheet Pengaturan. Banner hanya sekali, tanpa menggeser isi (overlay). | medium | S |
| CH-06 | Pengaturan (sheet) | [chat-kid-settings-phone-light.png](ui-audit-2026-12/chat-kid-settings-phone-light.png) | §4 primary-action; §8 progressive-disclosure | Dua tombol emas selebar layar ("Aktifkan pemberitahuan" dan "Pasang aplikasi") saling bersaing. Tidak jelas mana yang utama. | Jadikan satu utama, satu sekunder (outline). Kelompokkan tiap satu di bawah judul grupnya. | medium | S |
| CH-07 | Pengaturan (sheet) | [chat-admin-settings-desktop-dark.png](ui-audit-2026-12/chat-admin-settings-desktop-dark.png) | §1 color-contrast; §9 modal-escape | Tombol kembali ke daftar hanya teks abu kecil "Keluarga" di dasar sheet. Tidak tampak seperti tombol, kontras rendah. | Ganti dengan tombol "Selesai" yang jelas, atau andalkan tombol X di atas. | low | S |
| CH-08 | Admin · composer dengan pilihan tingkat | [chat-admin-composer-urgent-phone-light.png](ui-audit-2026-12/chat-admin-composer-urgent-phone-light.png) | §8 progressive-disclosure, field-grouping, input-labels | Memilih "Mendesak" membuka panel "Pilihan jawaban" setinggi ±230 px. Ada dua judul hampir sama ("Pilihan jawaban" dan "Tambah pilihan jawaban"). Thread tinggal sedikit terlihat. | Satu judul. Tampilkan chip pilihan dalam satu baris yang bisa digulir. Tombol Tambah di dalam kolom. | medium | M |
| CH-09 | Thread (semua) | [chat-admin-thread-phone-light.png](ui-audit-2026-12/chat-admin-thread-phone-light.png) | §5 readable-font-size; §6 font-scale | Jam pesan, "Dibaca", lencana "Admin" dan lencana tab memakai 11 px (chat.css .meta, .name-badge, .tab-badge). Di bawah batas 12 px. | Naikkan ke 12 px. Pertahankan abu tapi cek kontras 4.5:1. | low | S |
| CH-10 | Header dan form (semua) | [chat-admin-list-phone-light.png](ui-audit-2026-12/chat-admin-list-phone-light.png) | §2 touch-target-size | Tombol kecil memakai 40 px (.btn-small, .icon-btn). Aturan 44 px. Tombol gerigi dan "Nanti" terasa sempit untuk jempol anak. | Naikkan min-height ke 44 px, atau perluas area sentuh dengan padding tak terlihat. | low | S |

### 2. Halaman tautan HP (/v/unlinked.html, /link, login, enroll)

| Id | Layar | Gambar | Aturan | Masalah | Saran perbaikan | Tingkat | Usaha |
|---|---|---|---|---|---|---|---|
| LK-01 | unlinked · menunggu persetujuan | [link-unlinked-pending-phone-light.png](ui-audit-2026-12/link-unlinked-pending-phone-light.png) | §8 loading-states, submit-feedback; §2 loading-buttons | Layar "Menunggu persetujuan admin" statis. Tidak ada tanda proses, tidak ada petunjuk "halaman ini dicek tiap 5 detik" atau cara membatalkan. | Tambah indikator kecil (titik berdenyut, hormati reduced-motion) dan satu kalimat petunjuk. Tambah tombol "Batalkan permintaan". | medium | S |
| LK-02 | unlinked · masukkan kode | [link-unlinked-code-phone-light.png](ui-audit-2026-12/link-unlinked-code-phone-light.png) | §5 spacing-scale, touch-spacing; §8 input-helper-text | Catatan "Kalau HP ini tadi sudah ditautkan ..." menempel ±4 px di bawah tombol Lanjut. Catatan itu juga terus tampil saat anak mengetik kode, jadi mengganggu. | Beri jarak 16 px. Sembunyikan catatan saat form kode terbuka (tampilkan hanya di layar awal). | medium | S |
| LK-03 | unlinked · kode salah | [link-unlinked-code-error-phone-light.png](ui-audit-2026-12/link-unlinked-code-error-phone-light.png) | §8 error-placement, error-clarity, aria-live-errors | Kode "12" (terlalu pendek) dijawab "Kode kedaluwarsa, buat lagi di PC." Salah arti. Pesan muncul di atas label, bukan di bawah kolom. | Beda pesan: "Kode harus 6 angka" untuk salah format, "kedaluwarsa" hanya untuk kode kedaluwarsa. Letakkan pesan di bawah kolom. | medium | S |
| LK-04 | unlinked (semua keadaan) | [link-unlinked-scanner-phone-light.png](ui-audit-2026-12/link-unlinked-scanner-phone-light.png) | §2 touch-target-size | "Saya admin, masuk" adalah tautan teks 14 px tanpa area sentuh 44 px. Ini jalan keluar admin, tapi mudah meleset. | Jadikan tombol sekunder atau beri padding vertikal 12 px. | low | S |
| LK-05 | unlinked · ditolak, kedaluwarsa, digantikan | [link-unlinked-declined-phone-light.png](ui-audit-2026-12/link-unlinked-declined-phone-light.png) | §2 touch-spacing; §5 visual-hierarchy | Tombol "Coba lagi" menempel pada tautan "Saya admin, masuk". Alasan penolakan sama berat dengan "Akun" dan "Dipindai", padahal itu yang paling penting. | Beri jarak 16 px. Tebalkan atau beri kotak pada alasan. Lihat X-01 untuk warna biru. | low | S |
| LK-06 | login admin (/v/login.html) | [link-login-phone-light.png](ui-audit-2026-12/link-login-phone-light.png) | §4 consistency; §5 visual-hierarchy | Kartu turun ke tengah bawah dengan ruang kosong besar di atas. Kotak "Ingat perangkat ini" tampak penuh gelap tanpa tanda centang, tidak jelas terpilih atau tidak. | Pusatkan vertikal secara wajar. Pakai komponen kotak centang yang sama dengan halaman enroll. | low | S |
| LK-07 | enroll (/enroll) | [link-enroll-phone-light.png](ui-audit-2026-12/link-enroll-phone-light.png) | §8 submit-not-pre-disabled, error-placement, error-clarity | Tombol "Buat passkey" nonaktif dari awal. Alasannya ("Tautan tidak lengkap. Buat tautan baru.") muncul di bawah tombol, jauh dari yang dilihat orang. Kolom nama kosong tanpa contoh. | Tampilkan pesan di bagian atas kartu, dalam kotak galat. Jelaskan langkah selanjutnya (buka lagi dari PC). | medium | S |

### 3. Dasbor PC (/admin) lewat LAN dan lewat VPS

| Id | Layar | Gambar | Aturan | Masalah | Saran perbaikan | Tingkat | Usaha |
|---|---|---|---|---|---|---|---|
| DB-01 | Login dasbor lewat VPS (/admin/login) | [dash-vps-login-phone-light.png](ui-audit-2026-12/dash-vps-login-phone-light.png) | §4 consistency; §3 critical-css | Lewat VPS halaman login tampil tanpa gaya (huruf Times, kotak tunggal). Pembanding lewat LAN rapi (enam kotak kode: dash-lan-login-phone-light.png). Sebabnya CSP VPS "default-src 'self'" memblokir tag style dan script inline di login.html. Lihat X-07. | Pindahkan CSS dan skrip inline ke berkas (/assets/css/login.css, /assets/js/...). Atau beri nonce di CSP. | high | S |
| DB-02 | Semua halaman dasbor lewat VPS | [_console-log.txt](ui-audit-2026-12/_console-log.txt) | §3 content-jumping; §4 dark-mode-pairing | Skrip tema di head admin/index.html diblokir CSP lewat VPS (tercatat di berkas log). Tema gelap pilihan admin bisa muncul terang sesaat saat buka (kedip). Sudah dikenal; di sini dikonfirmasi di semua layar dasbor. | Pindahkan skrip ke /assets/js/theme-boot.js (sinkron, di head) dan muat dengan script src. | medium | S |
| DB-03 | Beranda · kotak "Perlu tindakan" dan kartu anak | [dash-vps-beranda-phone-dark.png](ui-audit-2026-12/dash-vps-beranda-phone-dark.png) | §5 visual-hierarchy; §4 primary-action | "Menunggu persetujuan" tampil lagi di kartu Adik sebagai tautan bergaris bawah, padahal kotak di atas sudah memuatnya. Terlihat seperti tautan tapi tak jelas ke mana. | Hapus baris ganda, atau jadikan lencana "menunggu" tanpa garis bawah dan tanpa aksi. | low | S |
| DB-04 | Beranda · baris aksi kartu anak | [dash-lan-beranda-desktop-light.png](ui-audit-2026-12/dash-lan-beranda-desktop-light.png) | §4 primary-action, state-clarity; §2 touch-spacing | Lima aksi (Kunci, Pesan, Chat, Layar, Jadwal) berbaris tanpa batas. "Chat" diberi latar seperti terpilih. "Kunci" tanpa sesi tampil abu seperti nonaktif tanpa alasan. Tidak jelas mana yang paling sering dipakai. | Satu gaya untuk semua aksi sekunder. Beri tooltip atau teks kecil alasan nonaktif ("Anak belum masuk"). | medium | S |
| DB-05 | Beranda · kartu anak (HP) | [dash-vps-beranda-phone-dark.png](ui-audit-2026-12/dash-vps-beranda-phone-dark.png) | §5 readable-font-size; §6 font-scale | Teks pendukung kartu ("Terpakai 78 dari 90 mnt", "Main sampai 20:00", "menit lagi") memakai 12–13 px abu di bawah bilah. Rapat dengan tombol -15 / +15 / +30 / +60. | Naikkan ke 14 px dan tambah jarak 8 px di atas baris tombol. | low | S |
| DB-06 | Jadwal (HP) | [dash-vps-jadwal-phone-light.png](ui-audit-2026-12/dash-vps-jadwal-phone-light.png) | §6 truncation-strategy; §5 content-priority, fixed-element-offset | Tiga tombol "Isi cepat" ada di atas kalender; satu terpotong ("Hari ini sampai jam..."). Tombol "Ubah jadwal" dan "Tambah pengecualian" baru muncul di dasar setelah 8 baris, dekat bar tab. | Biarkan teks tombol membungkus. Letakkan "Ubah jadwal" di header kartu kalender. Beri padding bawah bar tab. | medium | S |
| DB-07 | Jadwal (desktop) | [dash-vps-jadwal-desktop-dark.png](ui-audit-2026-12/dash-vps-jadwal-desktop-dark.png) | §5 container-width, adaptive-navigation | Kalender selebar ±600 px menempel kiri. Separuh kanan layar kosong. Satu kolom saja di layar 1366 px. | Tampilkan editor atau ringkasan minggu di kolom kanan. | low | M |
| DB-08 | Aktivitas | [dash-vps-aktivitas-phone-light.png](ui-audit-2026-12/dash-vps-aktivitas-phone-light.png) | §8 empty-states; §5 visual-hierarchy | Tiga kartu kosong bertumpuk ("Waktu layar 0m", "Belum ada aktivitas", "Pilih satu anak..."). Isinya saling bertentangan. Baris kejadian punya kolom kiri kosong. Catatan: data uji sedikit, tapi susunan kartu kosong ini nyata. | Satu kartu keadaan kosong dengan ajakan ("Belum ada data hari ini. Coba 7 hari."). Sembunyikan kartu yang kosong. | medium | S |
| DB-09 | Pengaturan (8 grup) | [dash-lan-pengaturan-phone-light.png](ui-audit-2026-12/dash-lan-pengaturan-phone-light.png) | §8 progressive-disclosure; §9 nav-hierarchy; §5 content-priority | Semua 8 grup ada di satu halaman ±3000 px di HP. Tidak ada daftar isi, lompat, atau lipat. Pemilik harus menggulir jauh untuk mencapai Keamanan. | Tambah baris pil di atas untuk lompat ke grup. Atau lipat grup (accordion) dengan ringkasan nilai. Grup yang jarang dipakai ditutup. | high | M |
| DB-10 | Pengaturan · model simpan | [dash-lan-pengaturan-desktop-light.png](ui-audit-2026-12/dash-lan-pengaturan-desktop-light.png) | §4 primary-action; §8 form-autosave, submit-feedback | Model simpan campur. Sakelar langsung tersimpan; kolom teks butuh "Simpan" per kartu. Ada belasan tombol emas "Simpan" di satu halaman. Tidak jelas mana yang sudah tersimpan. | Satu aturan: sakelar dan pilihan langsung simpan dengan toast; kolom teks pakai "Simpan" sekunder dan muncul hanya saat ada perubahan. | medium | M |
| DB-11 | Pengaturan · label | [dash-lan-pengaturan-phone-light.png](ui-audit-2026-12/dash-lan-pengaturan-phone-light.png) | §8 input-labels, input-helper-text | Dua pengaturan bahasa ("Bahasa" untuk perangkat ini dan "Bahasa di PC anak"). Istilah teknis dan kasar: "jatah", "Menit awal sebelum layar hubungkan muncul", "Bawaan minta libur: menit". Orang tua sulit menebak efeknya. | Ubah ke kalimat biasa dan beri contoh. Gabungkan dua bahasa dengan keterangan yang jelas. | medium | S |
| DB-12 | Sheet Pesan | [dash-lan-sheet-pesan-phone-light.png](ui-audit-2026-12/dash-lan-sheet-pesan-phone-light.png) | §4 consistency; §8 field-grouping | Sheet hanya punya dua tingkat (Penting dan Mendesak), dengan Penting emas terpilih. Di aplikasi chat ada tiga (Biasa, Penting, Mendesak) dengan Biasa awal. Tombol Kirim abu besar mirip tombol nonaktif permanen. | Samakan nama dan urutan tingkat di dua tempat. Jelaskan bahwa "Kirim" aktif setelah teks ditulis. | low | S |
| DB-13 | Sheet Kunci layar | [dash-vps-sheet-kunci-desktop-dark.png](ui-audit-2026-12/dash-vps-sheet-kunci-desktop-dark.png) | §1 focus-states; §8 destructive-emphasis, confirmation-dialogs | Fokus awal di "Langsung", padahal yang terpilih "15 dtk": dua cincin berbeda bertabrakan. "Logout paksa · game yang belum disimpan hilang" hanya teks merah, tanpa bentuk tombol dan tanpa konfirmasi. | Fokus awal ke pilihan terpilih. Jadikan "Logout paksa" tombol sekunder merah, dengan satu langkah konfirmasi. | medium | S |
| DB-14 | Sheet Pengecualian | [dash-vps-sheet-pengecualian-phone-dark.png](ui-audit-2026-12/dash-vps-sheet-pengecualian-phone-dark.png) | §8 input-labels, input-helper-text | Tiga kolom (Menit, Mulai, Sampai) tanpa satuan atau contoh. Pada HP, tiga kolom sempit sejajar. Simpan emas penuh tepat di bawah kolom. | Tambah satuan ("menit") dan ringkasan hasil ("Sampai 20:00, 180 menit"). Beri jarak 12 px sebelum Simpan. | low | S |
| DB-15 | Tab Obrolan di bilah dasbor | [dash-vps-obrolan-phone-light.png](ui-audit-2026-12/dash-vps-obrolan-phone-light.png) | §9 navigation-consistency, avoid-mixed-patterns, back-stack-integrity | Empat tab membuka layar di dalam dasbor; "Obrolan" membuka aplikasi lain (/chat). Di data uji layar tetap Beranda saat diketuk. Pengguna tidak tahu mereka meninggalkan dasbor. | Beri ikon panah keluar atau label "Chat ↗". Pastikan ada tombol "Dasbor" kembali yang jelas. | low | S |

### 4. Windows Agent (PNG dari UiSmoke)

| Id | Layar | Gambar | Aturan | Masalah | Saran perbaikan | Tingkat | Usaha |
|---|---|---|---|---|---|---|---|
| AG-01 | Widget · semua keadaan | [wpf-widget-normal-dark-id.png](ui-audit-2026-12/wpf-widget-normal-dark-id.png) | §5 readable-font-size; §6 font-scale; §1 color-contrast | Teks pendukung widget 9–10 px ("SISA WAKTU HARI INI", rentang jam 08:00 – 22:00, "Sesi terkunci (dijeda)"). Di bawah batas 12 px, abu pada latar gelap/terang tipis. | Minimal 12 px, dan hitung kontras 4.5:1. Hapus teks yang tidak membantu anak. | medium | S |
| AG-02 | Widget · nama akun panjang | [wpf-widget-almost-out-dark-id.png](ui-audit-2026-12/wpf-widget-almost-out-dark-id.png) | §6 truncation-strategy | Nama akun dipotong ("NamaAkunAnakYa…") tanpa tooltip atau cara melihat nama utuh. | Tambahkan tooltip. Atau tampilkan nama panggilan. | low | S |
| AG-03 | Widget · permintaan ditolak | [wpf-widget-mini-declined-edge-light-id.png](ui-audit-2026-12/wpf-widget-mini-declined-edge-light-id.png) | §6 truncation-strategy, long-token-wrapping; §8 error-recovery | Alasan penolakan dipotong di baris keenam ("Selesaikan") tanpa tanda ellipsis dan tanpa "selengkapnya". Anak tidak bisa membaca alasan utuh. | Beri ellipsis dan tautan "Baca selengkapnya", atau naikkan tinggi maksimum. | medium | S |
| AG-04 | Widget · tautan HP wajib | [wpf-widget-link-required-worst-light-id.png](ui-audit-2026-12/wpf-widget-link-required-worst-light-id.png) | §4 primary-action; §6 whitespace-balance | Dua tombol penuh berurutan: "Hubungkan HP" emas dan "Minta tambahan waktu". Catatan "Sisa 9 menit sebelum PC perlu HP" 9 px abu di antaranya. Pada kasus terburuk daftar "Sekarang / Berikutnya" ikut mendesak. | Kecilkan catatan menjadi satu baris 12 px di atas tombol. Satu primer saja. | low | S |
| AG-05 | Jendela tautan HP · keadaan tidak terpasang / offline | [wpf-link-not-paired-light-id.png](ui-audit-2026-12/wpf-link-not-paired-light-id.png) | §8 empty-states, error-recovery; §5 content-priority | Saat PC belum dipasangkan atau VPS offline, jendela menampilkan kotak QR kosong besar dengan satu kalimat 9 px di tengah. Tidak ada ikon, tidak ada langkah untuk anak ("Minta orang tua ..."). Pembanding: wpf-link-cover-offline-light-id.png. | Ganti kotak kosong dengan pesan 14 px, ikon, dan satu tombol "Beri tahu orang tua". Sembunyikan kotak QR. | high | S |
| AG-06 | Jendela tautan HP · menunggu | [wpf-link-waiting-dark-id.png](ui-audit-2026-12/wpf-link-waiting-dark-id.png) | §5 spacing-scale; §6 font-scale | Baris "Menunggu HP...", "Berlaku 1:35 lagi" dan "Keluar otomatis dalam 2:45" berdempetan 10 px di bawah kode. "Tutup" selebar layar dengan bobot sama seperti "Buat kode baru". | Beri jarak 8–12 px antar baris. Satu tombol utama, satu tautan teks. | low | S |
| AG-07 | Popup Mendesak (teks panjang) | [wpf-prompt-urgent-light-id.png](ui-audit-2026-12/wpf-prompt-urgent-light-id.png) | §8 progressive-disclosure; §5 content-priority | Pesan panjang dan 13 chip jawaban memanjangkan popup sampai ±670 px. Tombol "Kirim jawaban" nonaktif tampil sangat pudar. Anak harus menggulir untuk mencapai kolom jawaban. | Batasi tinggi pesan dengan gulir internal. Tampilkan 4–5 chip dulu dan "Lainnya". Kontras tombol nonaktif ≥3:1. | medium | M |
| AG-08 | Popup Penting (tanpa chat) | [wpf-prompt-no-chat-light-id.png](ui-audit-2026-12/wpf-prompt-no-chat-light-id.png) | §1 color-contrast; §8 disabled-states | Pada popup tanpa chat hanya ada "Oke". Lencana hitung mundur "60 dtk" kecil dan abu, tanpa bilah. Anak tidak tahu apa yang terjadi saat waktu habis. | Tambahkan satu baris "Pesan ini menutup sendiri dalam 60 detik" atau bilah tipis. | low | S |

### 5. Aplikasi admin WPF (jendela utama)

| Id | Layar | Gambar | Aturan | Masalah | Saran perbaikan | Tingkat | Usaha |
|---|---|---|---|---|---|---|---|
| AD-01 | Status · jendela utama | [wpf-admin-page-vps-connected-dark-id.png](ui-audit-2026-12/wpf-admin-page-vps-connected-dark-id.png) | §5 whitespace-balance, content-priority; §6 font-scale | Satu halaman gulir ±1600 px dengan enam kartu (alamat, kode masuk, Telegram, VPS, ...). Teks petunjuk 10–11 px abu. Kartu rapat, tanpa pemisah grup. | Pisahkan ke tab atau bagian yang bisa dilipat. Naikkan teks petunjuk ke 12 px. | medium | M |
| AD-02 | Status · kode masuk dashboard | [wpf-admin-page-totp-on-dark-id.png](ui-audit-2026-12/wpf-admin-page-totp-on-dark-id.png) | §8 destructive-emphasis; §9 destructive-nav-separation; §2 touch-spacing | "Matikan" (merah solid) duduk di samping "Buat kunci baru" tanpa jarak yang berarti. Tombol "Salin" ada di bawah kolom, bukan di sampingnya. | Pisahkan aksi berbahaya (jarak 16 px atau di sebelah kanan). Beri konfirmasi. Tempatkan "Salin" di ujung kolom. | medium | S |
| AD-03 | Status · kode masuk belum aktif | [wpf-admin-page-totp-off-light-id.png](ui-audit-2026-12/wpf-admin-page-totp-off-light-id.png) | §1 color-not-only, color-contrast; §5 visual-hierarchy | Peringatan keamanan "Belum aktif. Siapa pun di jaringan rumah bisa membuka dashboard." hanya teks oranye 11 px di dalam kartu. Itu hal terpenting di halaman, tapi tampak seperti catatan. | Beri kotak peringatan dengan ikon dan tombol "Aktifkan" tepat di dalamnya. | medium | S |
| AD-04 | Status · kolom isian (tema terang) | [wpf-admin-page-vps-unpaired-light-id.png](ui-audit-2026-12/wpf-admin-page-vps-unpaired-light-id.png) | §1 color-contrast (batas komponen 3:1) | Kolom isian berupa isian abu muda pada kartu putih tanpa garis tepi yang jelas (±1.4:1). Kolom Telegram dan VPS hampir menyatu dengan kartu. | Beri garis tepi 1 px dengan kontras ≥3:1 pada kolom. | low | S |
| AD-05 | Status · tautan bawah | [wpf-admin-status-console-error-light-id.png](ui-audit-2026-12/wpf-admin-status-console-error-light-id.png) | §4 consistency; §2 touch-target-size | "Jalankan setup lagi" dan "Buka dashboard web" memakai dua gaya berbeda. Yang pertama teks polos tanpa bentuk tombol. | Satu gaya tombol sekunder untuk tindakan bantu. | low | S |

## Masalah lintas layar

| Id | Masalah | Penjelasan | Tingkat | Usaha | Gambar |
|---|---|---|---|---|---|
| X-01 | Dua sistem visual: "Ink & Gold" dan biru | Chat, aplikasi keluarga dan dasbor memakai tokens "Ink & Gold" (emas, krem, tinta). Halaman /v (unlinked, link) memakai berkas link.css sendiri: biru #1f5fd1, latar abu-biru, tanpa tokens.css, dan hanya mengikuti tema sistem. Anak melihat dua aplikasi berbeda dalam satu alur (tautkan HP lalu chat). Rule §4 consistency, dark-mode-pairing. | medium | M | [link-unlinked-scanner-phone-light.png](ui-audit-2026-12/link-unlinked-scanner-phone-light.png), [chat-kid-waktu-phone-light.png](ui-audit-2026-12/chat-kid-waktu-phone-light.png) |
| X-02 | Skala spasi tidak konsisten | chat.css memakai 1–32 px dengan nilai ganjil (2, 3, 5, 7, 10, 14, 18 px; 29 kali 8 px, tetapi 19 kali 12 px dan 18 kali 6 px). link.css memakai rem (.25, .5, .75, 1, 1.25, 1.5). Dasbor memakai satuan lain lagi. Hasilnya jarak "kurang" antara tombol dan teks (LK-02, LK-05, AG-06). Rule §5 spacing-scale (4/8). | medium | M |  |
| X-03 | Dua gaya tombol untuk peran yang sama | Primer: emas (.btn-primary) di chat dan dasbor, biru (button) di /v, emas di WPF. Sekunder: outline putih, abu "raised", tanpa garis. Tombol kecil: 40 px di chat, tinggi lain di dasbor. Rule §4 consistency, primary-action. | medium | M | [ov-1-chat-vps.png](ui-audit-2026-12/ov-1-chat-vps.png), [ov-2-link.png](ui-audit-2026-12/ov-2-link.png) |
| X-04 | Banyak tombol primer per layar | Pengaturan dasbor punya belasan "Simpan" emas (DB-10). Sheet Pengaturan chat punya dua tombol emas (CH-06). Widget punya "Hubungkan HP" dan "Minta tambahan waktu". Rule §4 primary-action: satu CTA utama per layar. | medium | M |  |
| X-05 | Ukuran teks di bawah 12 px dan di luar skala | Chat: 11 px (.meta, .name-badge, .tab-badge, .tick-text). WPF: 9–10 px di widget, jendela tautan dan Status admin. Ukuran yang dipakai: 11, 12, 13, 14, 15, 16, 20, 22 px tanpa aturan. Rule §5 readable-font-size, §6 font-scale. | medium | M | [wpf-widget-normal-dark-id.png](ui-audit-2026-12/wpf-widget-normal-dark-id.png) |
| X-06 | Sasaran sentuh di bawah 44 px | .btn-small dan .icon-btn 40 px; tautan teks ("Saya admin, masuk") tanpa area sentuh; tombol kecil di pojok widget (setelan, kecilkan). Rule §2 touch-target-size, touch-spacing. Memenuhi syarat web 24 px (web-target-size), tapi aplikasi ini dipakai anak di HP. | low | S |  |
| X-07 | CSP VPS memblokir skrip dan gaya inline | CSP "default-src 'self'" untuk halaman yang diteruskan dari PC memblokir tag script di admin/index.html (tema) dan tag script plus style di admin/login.html. Akibat: kedip tema (DB-02) dan login tanpa gaya (DB-01). Lihat _console-log.txt. Rule §4 consistency, §3 critical-css. | high | S | [dash-vps-login-phone-light.png](ui-audit-2026-12/dash-vps-login-phone-light.png), [_console-log.txt](ui-audit-2026-12/_console-log.txt) |
| X-08 | Format tanggal dan jam berbeda-beda | Tab Waktu: "2026-12-12". Dasbor: "Sen, 14 Des". Kolom tanggal: "13/12/2026". Halaman tautan: "13 Des 2026, 00.28". Jam di chat "00.34" (titik), jadwal "15:00" (titik dua). Rule §6 number-tabular, consistency. | medium | S | [chat-kid-waktu-phone-light.png](ui-audit-2026-12/chat-kid-waktu-phone-light.png), [link-unlinked-declined-phone-light.png](ui-audit-2026-12/link-unlinked-declined-phone-light.png) |
| X-09 | Tema: tidak semua halaman mengikuti pilihan admin | Chat dan dasbor punya tombol tema (Sistem/Terang/Gelap). Halaman /v/unlinked dan /link hanya mengikuti tema sistem, tanpa tombol. Login dan enroll punya tombol "Tema" sendiri. Rule §4 dark-mode-pairing, consistency. | low | S | [link-unlinked-expired-phone-dark.png](ui-audit-2026-12/link-unlinked-expired-phone-dark.png) |
| X-10 | Garis tepi komponen terlalu pucat di tema terang | --line #DDD9CF di atas putih ±1.4:1. Kolom isian dan kartu hampir menyatu (WPF dan dasbor). Teks sendiri lolos (5.6:1 sampai 9.3:1 untuk pasangan utama). Rule §1 color-contrast (komponen 3:1). | low | S | [wpf-admin-page-vps-unpaired-light-id.png](ui-audit-2026-12/wpf-admin-page-vps-unpaired-light-id.png) |
| X-11 | Tawaran "Pasang aplikasi" berulang | Tiga tempat di chat (banner, header, sheet). Rule §4 primary-action; §5 content-jumping. Lihat CH-05. | low | S |  |

## Bug (bukan tampilan)

- **BUG-1 Teks "{admin}" mentah di judul popup (perlu dicek).** Di PNG UiSmoke judul popup Penting dan Mendesak tertulis "Pesan penting dari {admin}". Kode: PromptDialogWindow.xaml.cs:51 memakai L.T("agent.prompt.title"), dan L.cs mengganti {admin} saat kamus diterapkan (L.AdminName, bawaan "admin"). Kemungkinan hanya artefak UiSmoke yang tidak menerapkan kamus lewat L. Belum terbukti di aplikasi asli; pemilik perlu melihat satu popup sungguhan.
- **BUG-2 Login dasbor lewat VPS tanpa gaya.** Lihat DB-01 dan X-07. Ini cacat fungsi (halaman tampak rusak), bukan hanya tampilan, kalau jalur itu terjangkau lewat VPS.
- **BUG-3 Tombol Kunci mati kalau sesi tanpa sessionId.** home.js:316 menonaktifkan tombol Kunci saat child.session tidak punya field sessionId. Bukan bug kalau API asli selalu menyertakannya; di data uji awal saya salah memberi "id". Hanya catatan agar kontrak /api/admin/dashboard dicek.
- **BUG-4 Skrip audit: beberapa halaman habis waktu.** ui-audit.mjs tidak memotret /v/login pada satu kombinasi dan beberapa keadaan unlinked (declined, expired, superseded) pada kombinasi tertentu karena evaluasi halaman macet saat navigasi. Kekurangan alat, bukan produk. Lihat Batasan.

## Batasan audit (yang tidak terpotret)

- **Kamera pemindai QR** di /v/unlinked.html: browser tanpa kepala tidak punya kamera, jadi layar pemindai sebenarnya tidak terpotret. Yang tampil adalah cadangan "masukkan kode".
- **Halaman offline** (/v/offline.html) dan **PIN lock** anak: tidak terpotret. Halaman offline hanya tampil saat PC mati dan langsung meneruskan ke dasbor saat PC (palsu) online. PIN lock butuh PIN terpasang di database uji; tidak dicoba.
- **Sheet Kunci lewat LAN**: tidak terpotret (tombol tak ditemukan di satu kombinasi). Sheet yang sama terpotret lewat VPS (DB-13); isinya sama.
- **Dasbor PC**: dipotret dengan berkas asli (`src/ParentalControl.Service/wwwroot`) dan data buatan (`ui-audit.mjs`). "LAN" = server http lokal biasa yang melayani berkas yang sama tanpa CSP; bukan layanan terpasang. Data aktivitas sedikit.
- **Beberapa keadaan** (unlinked declined, expired, superseded; /link token salah; login) kena batas waktu pada satu atau dua kombinasi tema dan ukuran; keadaan itu ada di kombinasi lain (lihat daftar berkas).
- **Windows Agent dan admin WPF**: dari PNG UiSmoke (108 gambar, id/en, terang/gelap). Ukuran asli jendela, bukan layar fisik. Hanya sebagian dimasukkan ke folder gambar.
- **Ikon terjemahan merah muda** di beberapa gambar adalah gelembung terjemah Edge, bukan bagian aplikasi.
- Gambar web diambil sebagai PNG 390×844 (HP) dan 1366×768 (desktop), terang dan gelap, tapi folder docs hanya memuat layar yang punya temuan (nama berkas memuat ukuran dan tema). Seluruh set (±160 PNG) bisa dibuat ulang dengan skrip.

## Cara menjalankan ulang

```
node tests/browser/ui-audit.mjs --shots <folder>
node tests/browser/ui-audit.mjs --shots <folder> --only sheet-kunci,beranda
dotnet run --project tests/ParentalControl.UiSmoke -- <folder kosong>
```

Skrip membangun `pcserver`, memakai folder data sementara, dan fake PC. Tidak menyentuh layanan terpasang atau `C:\ProgramData\ParentalControl`. Hasil: `<area>-<layar>-<phone|desktop>-<light|dark>.png` dan `_log.txt`.
