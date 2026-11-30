**Preview budget AI bulanan — 30 November 2026**

Branch `feat/monthly-ai-budget`, baseline production `df629b0f633f1176408cfadb7195a6ddf98d899c`. Implementasi dan pengujian berada di lokal. Belum ada commit, push, migrasi production, atau deploy untuk perubahan ini. Inspeksi Supabase production hanya memakai akses read-only; semua fixture, reset, dan mutation pengujian memakai Supabase lokal terpisah.

**Masalah dan keputusan pemilik**

Saran Rp522.307 berasal dari target historis yang dibekukan dengan setting lama. Mengganti retained floor tidak mengubah snapshot target tersebut; prefill transfer juga dibatasi remaining target. Pemilik kemudian menjelaskan bahwa Rp700.000 adalah alokasi AI per bulan, bukan saldo minimum tetap: setelah AI dibayar Rp200.000, dana AI yang masih ditahan Rp500.000.

Model baru menghitung `max(0, saldo pribadi tercatat − total sisa budget yang masih ditahan)`. Sisa bulan berjalan ditahan sampai bulan berakhir dan tagihannya resolved. Sisa bulan lama dengan tagihan pending tetap ditahan terpisah; budget baru didanai setelah monthly income dikonfirmasi. Biaya bank, dana titipan, transfer, dan expense lainnya tidak menjadi pemakaian AI. Semua recurring expense `SUBSCRIPTION` pada rekening bulanan termasuk budget ini; tidak ada deteksi berdasarkan nama provider.

Contoh sintetis preview: saldo pribadi BCA Rp1.500.000, dana titipan Rp431.999,93, alokasi AI Rp700.000, AI dibayar Rp200.000. Dana AI ditahan Rp500.000 dan saran transfer Rp1.000.000. Nilai ini tampil sama pada Beranda, Rutinitas, dan form transfer, walaupun target lama Rp522.307 masih tersimpan. Ini perhitungan dari catatan FinTrack, tanpa integrasi saldo bank atau transfer otomatis.

**Perubahan dan preservasi data**

- Migration additive `0014_monthly_ai_budget` menambahkan setting nullable dan tabel plan per account/bulan, lengkap dengan RLS, owner policy, runtime grants, serta backup SELECT. Setting lama tetap utuh dan budget default nonaktif. Migration ini berbeda dari rancangan `0014_primary_account_split` yang dibatalkan pada rilis 9 November.
- Pengaturan menyediakan aktivasi eksplisit. Plan bulan ini/default berikutnya dapat diubah tanpa menimpa plan bulan sebelumnya. Aktivasi/perubahan budget bukan transaksi dan tidak mengubah ledger, opening snapshot, atau versi target yang sudah ada.
- Beranda, Rutinitas, task/digest, dan form transfer memakai saran yang sama per route. Bookmark target lama memakai nominal dinamis penuh. Saran tetap muncul ketika seluruh target historis terpenuhi. Target pada bulan aktivasi tetap tersedia sebagai histori, tanpa tampil sebagai saran kedua pada kartu siklus.
- Transfer aktual tetap mempertahankan ownership. Bagian personal memenuhi target lama oldest-first; sisanya menjadi transfer aktual tanpa ditandai excess target lama. Seluruh uang tetap dicatat tepat sekali pada ledger/laporan.
- Actual AI memakai hasil efektif sesudah koreksi/void. Pembayaran terlambat mengurangi budget siklus tagihannya; bulan baru mempunyai plan terpisah. Budget belum didanai, saldo kurang, budget habis dengan tagihan pending, biaya bank pending, prior cycle sebelum aktivasi yang belum selesai, dan discrepancy ditampilkan sesuai kondisi.
- Page load tidak menulis plan atau target. Pengecualian lazy occurrence bulan baru tetap mengikuti aturan proyek. Export snapshot read-only menyertakan plan mentah dan row `BUDGET` dengan `PLAN_NOT_FLOW`; budget tidak menambah cashflow. Target lama diberi konteks historis pada CSV.

**Verifikasi lokal**

Supabase sintetis `fintrack_ai_budget_20261130`: API `55921`, database `55922`, pooler `55929`. Node `24.22.2`, build Next.js Turbopack. Lingkungan pengujian menolak URL database/API selain loopback pada port tersebut dan tidak menyalin environment production.

| Pemeriksaan | Hasil |
| --- | --- |
| Migration 0014, provisioning, migration ulang | Lulus |
| Lint, typecheck, build | Lulus |
| Unit | 234 lulus |
| Database | 176 lulus; 1 stress opt-in dilewati |
| Browser dev | 66 test unik lulus melalui suite penuh dan rerun terarah |
| Rerun budget/fitur/Laporan sesudah perubahan terakhir | 12 lulus |
| Browser production build | 6 lulus |
| Budget Beranda / Rutinitas / form transfer | 42/44, 39/40, 42/44 query |
| Tambahan 24 bulan riwayat | Jumlah query identik |
| Perbandingan source dengan salinan yang diuji | 318 file identik; src/tests/drizzle |

Sepuluh tes database budget membuktikan aktivasi tanpa perubahan uang, target histori tetap utuh, konservasi personal cash dan dana titipan, transfer surplus tanpa double count, pelepasan akhir bulan, dua alokasi terpisah, perubahan limit tanpa overwrite bulan lama, koreksi/void AI, pembayaran terlambat, void income, kekurangan saldo, read tanpa write, klasifikasi export, dan RLS/grants.

Pada suite browser penuh awal, 65 dari 66 test lulus; fixture history berbasis “45 hari lalu” tidak menghasilkan siklus lama pada akhir November. Fixture diubah menggunakan batas bulan kalender. Seluruh 12 test budget/fitur/Laporan kemudian lulus, termasuk history disclosure yang sebelumnya gagal. Enam test production build membuktikan perubahan alokasi dan konfirmasi pembayaran AI memperbarui Beranda/Rutinitas yang sudah diprefetch serta prefill transfer.

Warning hydration/style pada motion dan `The destination stream closed early` masih tampak pada suite lama, sebagaimana audit 9 November. Assertion pada regresi terkait lulus; laporan ini tidak menyatakan seluruh console bebas warning. Stress ekspor besar dan beban production tidak dijalankan ulang untuk slice ini; pemeriksaan performa budget mengukur query count dengan tambahan dua tahun riwayat.

Bukti JSON, log, hash source, dan screenshot lokal berada di `/home/agribychaniago/.cache/fintrack-ai-budget-20261130-ersn63jo/evidence`. Preview menggunakan data sintetis dan tidak melakukan transfer atau mengubah akun production.

Smoke preview production build lulus pada Beranda, Rutinitas, form transfer, dan Pengaturan: nominal contoh sesuai, tidak ada page error, dan viewport ponsel 412 px memiliki scroll width 412 px. Screenshot terang/gelap dan ponsel diambil dengan reduced motion agar tidak menangkap frame awal animasi. Pemeriksaan preview hanya membaca data, tanpa menyimpan setting atau transfer.

**Batas rilis berikutnya**

Preview berada di `http://127.0.0.1:3360`. Review owner dilakukan sebelum commit/deploy. Rilis berikutnya memerlukan migration additive `0014` melalui `pnpm db:migrate` sebelum aplikasi baru melayani request. Aktivasi dilakukan setelah versi baru tersedia dan smoke baca berhasil; migration/deploy tidak mengaktifkan budget otomatis.

Sebelum aktivasi, rollback aplikasi tetap memakai perilaku legacy. Setelah aktivasi, aplikasi lama masih membaca ledger yang sama tetapi sarannya kembali memakai floor/target legacy; jangan mengikuti saran versi lama sampai build budget dipulihkan. Rollback tidak boleh menghapus tabel/plan, target/alokasi, snapshot, atau ledger. Tidak ada kontraksi schema maupun perubahan data production dalam pekerjaan preview ini.

**Dukungan runner saat persiapan rilis**

Sesudah owner menyetujui rilis, runner ditambah opsi eksplisit `pnpm db:migrate --supabase-project-ref=<ref>` untuk autentikasi admin CLI yang tersedia tanpa password PostgreSQL. Jalur ini mempertahankan file/hash/timestamp Drizzle, memeriksa prefix jurnal, mengunci dan memeriksa ulang jurnal, lalu mengirim DDL beserta pencatatan migrasi dalam satu transaksi. Verifikasi ulang memastikan seluruh hash sesuai; retry selesai tidak menulis migrasi lagi. Tidak ada role atau password yang diubah. Jalur koneksi admin lama tetap dipakai oleh bootstrap dan CI.

Lint, typecheck, build, 237 unit dan 177 tes database lokal lulus setelah penambahan ini. Tes tambahan menolak history yang berubah, membuktikan no-op pada replay, dan memastikan DDL serta journal ikut rollback ketika statement gagal. Persiapan ini tidak mengubah kode aplikasi yang sudah direview; status rilis production dicatat terpisah setelah deployment.
