# FinTrack Implementation Plan

_Rencana teknis turunan dari `PRD.md` v0.18 dan `docs/audit/2026-09-30-readiness.md`. PRD tetap menjadi source of truth untuk perilaku produk; dokumen ini mengatur urutan kerja, bentuk data, dan cara verifikasi._

| Metadata | Nilai |
| --- | --- |
| **Dibuat** | 30 September 2026 |
| **Basis** | PRD v0.18, audit readiness 30 September 2026 |
| **Slice aktif** | S0–S14 selesai; production aktif sejak 30 September 2026 (tanpa backup R2 dan custom SMTP atas keputusan pemilik) |

## 1. Status ringkas

| Area | Status |
| --- | --- |
| Scaffold Next.js 16 + TypeScript strict + Tailwind 4 | Selesai |
| Drizzle + migration runner + provisioning role | Selesai |
| Role `fintrack_app`, `fintrack_probe`, `fintrack_backup` + schema `fintrack`/`ops` | Selesai |
| `app_owner` singleton + RLS + `withOwnerDb()` / `requireOwner()` | Selesai |
| Internal keepalive route + probe relation | Selesai; keepalive harian aktif di production |
| CI: lint, typecheck, unit test, build, database test | Hijau di GitHub Actions |
| Spike pada Supabase hosted (pooler `fintrack_app.<project-ref>`) | Lulus pada staging `ap-southeast-1` (39/39 integration test) |
| S1: bootstrap owner idempoten + recovery `--rebind` | Selesai |
| S1: adapter cookie dan Bearer → principal yang sama; penolakan identity ambigu | Selesai |
| S1: `/api/v1/session`, logout lokal/global, kontrak error JSON | Selesai |
| S1: `/login`, `/forgot-password`, `/auth/callback`, `/reset-password`, `proxy.ts` | Selesai; login diuji end-to-end di browser (Playwright) |
| S1: runbook bootstrap dan recovery | `docs/runbooks/owner-bootstrap-and-recovery.md` |
| S2: utilitas uang IDR persis dan kalender Asia/Jakarta | Selesai |
| S2: schema account, kategori, setting, dana titipan, onboarding, posisi awal, definisi rule | Selesai (migration `0002`, RLS di file yang sama) |
| S2: `/api/v1/onboarding` (GET, PUT draft dengan `If-Match`, POST confirm atomik) | Selesai; fixture onboarding direproduksi, konfirmasi paralel dan rollback diuji |
| S2: UI onboarding 5 layar (mobile-first) + test end-to-end Playwright | Selesai |
| Koreksi saldo awal melalui superseding opening snapshot | Selesai (API di S3, UI `/akun/saldo-awal` di S12) |
| S3: ledger append-only `ledger_entry` + `ledger_leg` (physical/external effect terpisah) | Selesai (migration `0003`, `0004`) |
| S3: `postLedgerEntry()` dengan invariant per jenis, batas cutover, pertanyaan hari cutover, dana titipan tidak negatif sepanjang riwayat | Selesai; fixture dana titipan 7 langkah direproduksi |
| S3: `GET /api/v1/accounts` (saldo calculated, status freshness, `Personal cash tercatat`) | Selesai |
| S4: dana titipan (terima, kembalikan, bayar kebutuhan pemilik, pindah, konversi dua arah, arsip) | Selesai; fixture 7 langkah direproduksi |
| S5: pengeluaran khusus + kategori, income/expense lain, `Koreksi` (reversal + replacement, reversal-only void) | Selesai |
| S6: transfer dengan komponen dana titipan, target + versi immutable, alokasi oldest-first, surplus, `Tutup target`, recalculation chain | Selesai (migration `0007`) |
| S7: income harian (pause/resume, override, lazy evaluation) + settlement mingguan (draft, catch-up, snapshot, living expense negatif + warning) | Selesai (migration `0008`); fixture empat minggu Rp930.000 direproduksi |
| S8: koreksi riwayat yang sudah disettle (`CORRECTION_POSTING`, resync per batas closing, as-settled vs corrected) | Selesai |
| S9: siklus BCA bulanan (occurrence lazy, resolution append-only, revision prospektif, gating kronologis, target dibekukan saat siap) | Selesai (migration `0009`, `0010`); fixture BCA Rp335.000 direproduksi |
| S10: konfirmasi saldo physical-first, `BALANCE_ADJUSTMENT`, replacement, prompt bulanan, badge precedence | Selesai |
| S11: laporan bulanan kalender, `CALENDAR_DAY_PRORATA_V1`, completeness, dashboard, riwayat settlement | Selesai; fixture satu bulan penuh (Februari 2021) direproduksi |
| S12: UI Beranda, Rutinitas, Aktivitas, Akun, Catat, Pengaturan; tema terang/gelap/sistem; mutation menunggu server | Selesai; test end-to-end mencatat, mengoreksi, dan merender setiap halaman |
| S13: export ZIP (JSON + CSV + manifest, snapshot `REPEATABLE READ`), registry cakupan export | Selesai; test registry gagal bila tabel baru belum diklasifikasikan |
| S22: CSV analisis corrected + ZIP lengkap satu snapshot, panduan AI, pemeriksaan angka dan pasangan unduhan | Aktif di production 1 November 2026. CI Node 24/Turbopack: lint/typecheck, 226 unit + 149 DB + 57 e2e pengembangan + 4 e2e produksi lulus. Regresi hosted staging 149 test unik dan smoke revisi/void, checksum, owner/401/403, serta pasangan unduhan lulus; [audit rilis](audit/2026-11-01-export-release.md). [Stress lokal sampai 10 tahun/10 unduhan bersamaan lulus](audit/2026-10-31-export-stress.md); kapasitas beban ekstrem Vercel dan unggahan ChatGPT tanpa prompt belum diuji |
| S13: manifest PWA + ikon (termasuk maskable), tanpa service worker | Selesai |
| S13: backup harian terenkripsi (`age`) ke R2 + restore drill otomatis setiap run dan di CI | Selesai di kode (migration `0011`); aktif setelah pemilik mengisi secret |
| S14: uang tunai (`Tunai`, account `CASH`) di-settle bersama DANA dalam satu settlement pool; aktivasi dari settlement, hitung dompet tiap settlement, koreksi dan freshness pool | Selesai (migration `0012`); test integrasi pool + e2e UI settlement |
| Staging hosted | Migration `0000`–`0013` diterapkan; regresi 1 November 2026: 149 test unik lulus melalui rerun terarah, satu stress test khusus lokal dilewati. Bundle backup lewat session pooler + restore drill lulus pada verifikasi sebelumnya |

## 2. Hasil spike S0 (lokal, Supabase CLI 2.118.0, PostgreSQL 17.6, Supavisor 2.9.13)

Terbukti oleh `tests/db/platform.integration.test.ts`:

- Role custom `fintrack_app` dapat login melalui Supavisor transaction pooler dengan username `fintrack_app.<tenant>`
- `set_config('request.jwt.claims', …, true)` bekerja di dalam transaction melalui pooler dengan `prepare: false`
- Claims tidak bocor ke transaction berikutnya setelah commit maupun rollback, baik lewat pooler maupun koneksi langsung
- Setelah transaction-local setting berakhir, `current_setting` mengembalikan string kosong, bukan NULL; fungsi `fintrack.request_auth_user_id()` menanganinya secara eksplisit
- Supabase user valid yang bukan owner mendapat `NOT_OWNER` (403) dan tidak melihat row apa pun
- Binding kosong menghasilkan `APP_NOT_INITIALIZED` (503); policy memakai `=` sehingga NULL tidak pernah cocok (audit IR-6)
- Menghapus Auth user mengosongkan binding melalui `ON DELETE SET NULL` tanpa menghapus `app_owner`
- `anon` dan `authenticated` tidak memiliki akses ke schema `fintrack` maupun `ops`
- `fintrack_probe` hanya dapat membaca `ops.keepalive_probe`
- Role `postgres` bawaan Supabase memiliki `BYPASSRLS`, sehingga runtime memang wajib memakai role terpisah
- `postgres` dapat membuat role `fintrack_backup` dengan `BYPASSRLS`; backup role dapat membaca seluruh row tetapi tidak dapat menulis
- Database dapat dibangun dari nol (`supabase db reset` → `pnpm db:migrate`) dan migration idempotent

Temuan tambahan S1 (lokal):

- Menonaktifkan provider Email untuk memblokir signup juga memblokir login email/password. Signup publik diblokir melalui setting global "Allow new users to sign up", sedangkan provider Email tetap aktif
- Link undangan dan recovery memakai `token_hash` yang diverifikasi server di `/auth/callback`; alur email → callback → cookie session → owner berhasil diuji melalui Mailpit dan dev server
- Script yang dijalankan langsung oleh Node (type stripping) tidak boleh memakai syntax TypeScript non-erasable; `erasableSyntaxOnly` diaktifkan agar typecheck menangkapnya

Hasil pada Supabase hosted staging (30 September 2026, PostgreSQL 17.6, region `ap-southeast-1`):

- Seluruh 39 integration test lulus melalui `aws-0-ap-southeast-1.pooler.supabase.com`: transaction mode (port 6543) untuk runtime dan session mode (port 5432) untuk admin serta test koneksi langsung
- Username pooler hosted berformat `<role>.<project-ref>`, dan role custom diterima pooler
- `postgres` dapat membuat role `fintrack_backup` dengan `BYPASSRLS`
- Data API menolak schema `fintrack` dan `ops` (`PGRST106`)
- Konfigurasi Auth staging sesuai runbook: signup publik mati, provider email aktif, anonymous mati, konfirmasi email aktif
- Host database langsung `db.<project-ref>.supabase.co` hanya memiliki alamat IPv6; seluruh akses dari mesin tanpa IPv6 memakai pooler

Menjalankan suite terhadap staging: isi `.env.staging.local` (gitignored), lalu `FINTRACK_ENV=staging pnpm vitest run --project db`.

## 3. Struktur kode

```text
src/app/                  Route Handlers dan halaman (tipis; tanpa business logic)
src/server/db/            Koneksi runtime, schema Drizzle, withOwnerDb()
src/server/auth/          (S1) adapter cookie/Bearer → VerifiedClaims
src/server/domain/        (S3+) logika domain TypeScript murni tanpa Next.js/DB
src/server/application/   (S2+) use case yang menggabungkan domain dan repository
src/server/ops/           Keepalive dan utilitas operasional
drizzle/                  Migration yang di-commit (generated + custom SQL)
scripts/                  Migration runner dan provisioning role
tests/                    Integration test yang membutuhkan Supabase lokal
```

Aturan: domain function menerima dan mengembalikan nilai murni; repository hanya menerima `OwnerTx`; Route Handler hanya melakukan parsing, memanggil use case, dan memetakan error ke kontrak API.

## 4. Konvensi data

| Topik | Keputusan teknis | Asal |
| --- | --- | --- |
| Uang | `bigint` minor unit (sen) di database; string desimal di API; tidak ada `number` untuk uang | PRD Representasi uang |
| Ledger | Satu inti append-only `ledger_entry` + `ledger_leg`; `personal_effect = physical_effect − external_effect`; runtime hanya `SELECT`/`INSERT`; penulisan diserialkan dengan advisory lock per owner | Keputusan teknis S3 |
| Waktu pencatatan | `recorded_at` berpresisi milidetik agar round-trip DB↔JavaScript persis; saldo terkini tidak membandingkan jam aplikasi dengan jam database | Temuan S3 di staging |
| Urutan ledger | `(effective_business_date, recorded_at, id)` | PRD Time rules, audit MC-1 |
| Supersession | Setiap tabel dengan `supersedes_id` juga menyimpan `superseded_by_id` dan partial unique index `WHERE superseded_by_id IS NULL` pada kunci logisnya; keduanya ditulis dalam transaction yang sama | Audit MC-7 |
| Transfer target | `transfer_target(owner_id, context_type, context_key, source_account_id, destination_account_id)` unik; `context_key` = settlement id atau `YYYY-MM` | Audit MC-6 |
| Cycle | `cycle_key` `YYYY-MM` pada kedua jenis occurrence; monthly cycle adalah grouping turunan | PRD Time rules, audit MC-10 |
| Non-overlap | `EXCLUDE USING gist (owner_id WITH =, daterange(start_date, end_date, '[]') WITH &&)` untuk settlement dan daily-income state period; contiguity dicek di application layer + property test | Audit IR-2 |
| Invariant agregat | Tabel posisi external termaterialisasi per `(holding_id, account_id)` dengan `CHECK (position >= 0)` dan `SELECT … FOR UPDATE`; total komponen transfer dan total allocation dicek dalam transaction yang sama | Audit IR-1 |
| Idempotency | Header `Idempotency-Key` wajib pada POST/PATCH; tabel `idempotency_record(owner_id, key, method, path, request_hash, response_status, response_body, created_at)`; replay 24 jam; key sama dengan body berbeda → `409 IDEMPOTENCY_KEY_REUSED` | Audit IR-3 |
| Konkurensi lazy evaluation | `UNIQUE (rule_id, effective_date)` pada transition dan advisory lock per rule saat evaluasi | Audit IR-9 |
| Rekonstruksi settlement | Satu fungsi murni `reconstructSettlement(input)` dipakai oleh as-settled dan corrected view | Audit IR-10 |

Rekomendasi arsitektur (belum dikunci PRD): satu inti append-only `ledger_entry` + `ledger_leg` dengan kolom `physical_effect`, `external_ownership_effect`, dan `personal_effect` turunan. Keputusan final diambil pada awal S3 setelah S2 selesai.

## 5. Peta migration

| Migration | Isi | Slice |
| --- | --- | --- |
| `0000_platform_roles` | `btree_gist`, role `fintrack_app`/`fintrack_probe`/`fintrack_backup` (NOLOGIN) | S0 |
| `0001_platform_schema` | Schema `fintrack`/`ops`, `app_owner`, fungsi owner, RLS, `ops.keepalive_probe` | S0 |
| `0002_onboarding_schema` | Account, kategori, setting, dana titipan, onboarding snapshot, posisi awal, definisi rule | S2 |
| `0003_ledger_core` | `ledger_entry`, `ledger_leg`, index urutan kanonik, FK supersede deferrable | S3 |
| `0004_ledger_recorded_at_precision` | `recorded_at` presisi milidetik | S3 |
| `0005_ledger_classification` | Klasifikasi ledger (event class, correction role, source) | S3–S5 |
| `0006_idempotency` | `idempotency_record` | S5 |
| `0007_transfers` | `transfer_target`, `transfer_target_version`, `transfer_allocation`, reserve account | S6 |
| `0008_daily_income_and_settlement` | Transition, override, `balance_confirmation`, `settlement` (EXCLUDE gist, trigger immutable) | S7 |
| `0009_monthly_cycles` | Occurrence income/kewajiban, `occurrence_resolution` | S9 |
| `0010_revision_supersession_deferrable` | FK supersede revision deferrable | S9 |
| `0011_backup_journal_grant` | `fintrack_backup` dapat membaca journal migration untuk bundle backup | S13 |
| `0012_tunai_settlement_pool` | `account_type` `CASH`, `account.settlement_account_id`, `account_activation_position`, kolom tunai pada `settlement` | S14 |

Registry cakupan export (M12) berada di `src/server/application/export.ts`, bukan migration.

## 6. Slice

| # | Slice | Bergantung | Exit criteria | Diblokir oleh |
| --- | --- | --- | --- | --- |
| S0 | Platform + security spike | — | Lint/typecheck/test/build hijau di CI; DB dibangun dari nol; spike lokal lulus; spike hosted lulus | — (spike hosted lulus) |
| S1 | Identity + authorization | S0 | Bootstrap idempoten; adapter cookie dan Bearer → `VerifiedClaims`; login/logout lokal dan global; recovery generik; 13 skenario auth + jalur pengecualian auth hijau; runbook rebind | — |
| S2 | Accounts, onboarding, konfigurasi awal | S1 | Draft → confirmed atomik; opening + external; rule dan setting awal; seed `Vape`; fixture onboarding PRD direproduksi | — |
| S3 | Ledger core | S2 | Konvensi tanda PRD; saldo calculated as-of; urutan kanonik; aturan inklusi date-only terhadap timestamp; superseding opening snapshot | — |
| S4 | External funds | S3 | Lima quick action; posisi ≥ 0; syarat arsip; fixture 7 langkah direproduksi | — |
| S5 | Financial events + koreksi periode terbuka | S3 | Special expense + kategori; reversal/replacement; reversal-only void; `Catat income/expense lain` | — |
| S6 | Transfer + target + allocation | S4, S5 | Ownership composition; allocation oldest-first; surplus; `Tutup target`; recalculation chain | — |
| S7 | Daily income + weekly settlement | S6 | Pause/resume, override, lazy evaluation; snapshot lengkap; catch-up; living expense negatif + warning; fixture Februari 2027 | — |
| S8 | Koreksi settled history | S7 | `CORRECTION_POSTING`; corrected view DANA; koreksi override setelah settlement | — |
| S9 | BCA monthly cycle | S6, S7 | Occurrence + resolution; revision; gating kronologis; obligation-only cycle; tolak first cycle masa lalu; tolak source DANA; fixture BCA | — |
| S10 | Balance confirmation + reconciliation | S7, S9 | Physical-first; `BALANCE_ADJUSTMENT`; replacement; prompt bulanan + fallback akhir bulan | — |
| S11 | Reporting + metrics | S8–S10 | Seluruh metric; `CALENDAR_DAY_PRORATA_V1`; completeness; as-settled vs corrected | — |
| S12 | UI | S11 | App shell; dashboard; theme; aksesibilitas; mutation menunggu server | — |
| S13 | Portability + operations | S11 | Export ZIP; manifest PWA; backup R2 + restore drill; keepalive aktif | Akun Cloudflare R2, SMTP, project production |
| S14 | Uang tunai dalam settlement pool | S7, S8 | Aktivasi dari settlement; dompet dihitung tiap settlement; transfer internal pool netral; target reserve dari DANA saja; koreksi settled dan replacement dompet; e2e UI | — |
| S15 | Palette `Petrol & Paper`, geometri siku, ikon provider, kepadatan Beranda | S12 | Selesai; token baru lolos kontras; radius 0 kecuali radio; ikon BCA (myBCA), DANA, dan Jago; progress bar, strip tujuh hari, kartu kelayakan chart; query budget Beranda tidak naik | — |
| S16 | Motion + perapian form | S15 | Selesai; `LazyMotion` pada surface P3; reduced-motion; form memakai satu pola submit | — |
| S17 | Halaman Laporan + Chart.js | S15 | Selesai; `/aktivitas/laporan`; chart lazy hanya ≥ `md` dan setelah threshold; text summary; query budget | — |
| S18 | Pengingat Telegram | S12 | Selesai; aktif di production sejak 2 Oktober 2026 (migration 0013, token terpasang, run pertama SENT); digest harian tanpa nominal; satu per tanggal bisnis; workflow terjadwal; secret tidak di repo | Chat id pemilik (pemilik mengirim `/start` ke bot) |
| S19 | Motion ekspresif-tenang | S16, S17 | Selesai; P9: section berurutan, count-up headline tanpa kilatan sebelum hydration, progress dan strip terisi, hover dan tekan, `+ Catat` berputar, centang tergambar, chart tergambar, hitung mundur toast; reduced-motion tanpa gerak dan tanpa delay | — |
| S20 | Motion Meriah | S19 | Selesai; P10: intensitas Meriah, geser antar tab (View Transitions), indikator tab, kartu berurutan, tugas selesai dirayakan, angka bergulir, skeleton berkilau, riak kotak, isi sheet berurutan, denyut hari ini, kilau progress, garis headline; reduced-motion tanpa gerak | — |
| S21 | Polish + hardening | S20 | Selesai; digest Telegram tanpa transaksi terbuka saat memanggil Telegram dan maksimal 10 judul; ikon jam untuk status menunggu; toast untuk revisi perkiraan; toast di bawah header pada HP dan bisa diketuk; skeleton akun dengan tile; langkah onboarding crossfade; selisih Laporan tanpa sen; grafik Laporan tidak dibangun ulang saat refresh; sheet tanpa celah saat memantul; baris tugas yang diputar ulang tersembunyi dari screen reader; count-up headline menunggu elemennya tampil lewat `ResizeObserver` (batas 10 detik), tanpa cek per frame | — |
| S22 | Ekspor untuk analisis AI | S11, S13 | Selesai; CSV corrected + ZIP lengkap dari satu snapshot read-only, instruksi/arti dataset, efek koreksi digabung, pemeriksaan saldo/cashflow/coverage, pasangan ID+checksum, dua unduhan dari satu request, regression unit/DB/browser produksi. Respons ChatGPT tanpa prompt belum diverifikasi | — |

Rencana S15–S18: `docs/superpowers/plans/2026-10-01-visual-refresh-roadmap.md`. Rencana S19: `docs/superpowers/plans/2026-10-02-s19-expressive-motion.md`. Rencana S20: `docs/superpowers/plans/2026-10-02-s20-meriah-motion.md`. Rencana S21: `docs/superpowers/plans/2026-10-02-s21-polish-and-hardening.md`.

Slice boleh dimulai hanya ketika seluruh item pada kolom "Diblokir oleh" sudah berupa keputusan LOCKED di PRD.

## S23. Pemisahan Jago, Laporan, dan Rutinitas — 9 November 2026

Disetujui pemilik dan dicatat LOCKED di PRD; implementasi lokal untuk preview sebelum rilis.

- Rilis tanpa perubahan schema: rancangan migration `0014_primary_account_split` dibatalkan sebelum diterapkan ke production. Utama memakai UUID deterministik dari namespace `fintrack:reserve-primary:v1`, owner ID, dan reserve ID pada tabel account yang sudah ada. Jangan mengganti namespace/algoritme setelah setup dikonfirmasi. Pembacaan status memakai satu query set akun milik owner, tidak bergantung nama provider/purpose atau default expense.
- `POST /api/v1/accounts/split`: mutation owner dengan Idempotency-Key. Owner ledger lock melindungi versi saldo dan setup. Opening Utama nol + transfer internal dari reserve lama menjaga total/ownership. Saldo nol tidak membuat fake entry. Tidak dijalankan oleh deploy/page load.
- `/akun/pisah-jago`: tampilkan saldo/ownership, isi porsi Utama, pratinjau, konfirmasi. Riwayat lama tetap gabungan; default expense dan tujuan transfer operasional pindah ke Utama. ID reserve lama tetap Tabungan untuk laporan. Target terbuka memakai `basis.transferDestinationAccountId` pada versi superseding; lookup context mencakup ID tujuan lama agar koreksi tidak membuat target duplikat. Target yang sudah selesai tidak diubah.
- Rutinitas: current cycle di bagian utama; history dalam disclosure; deep link task lama membukanya. Loader dan aturan unresolved/transfer target tetap digunakan.
- Laporan: hingga 12 bulan dengan query count tetap; lazy Chart.js, maksimal dua series, data pendamping, desktop/mobile dan reduced motion. Batasi chart historis sampai bulan terpilih.
- Verifikasi lokal pada schema sampai `0013`: exact-sen conservation, immutable originals, stale/duplicate setup, retry, ownership, identitas tetap saat nama/default expense berubah, reserve growth, transfer dua arah, export consistency, page budgets, layout, history disclosure, dan kontrol chart. Rollback aplikasi tidak menghapus akun atau ledger yang dibuat melalui konfirmasi owner.

## S24. Budget AI bulanan — 30 November 2026

Mengikuti koreksi makna alokasi oleh pemilik pada PRD: Rp700.000 adalah budget per bulan; pembayaran AI mengurangi sisa yang ditahan, bukan mempertahankan saldo minimum tetap.

- Migration additive `0014_monthly_ai_budget`: dua kolom nullable pada monthly setting dan tabel plan per account/bulan, beserta RLS, owner policy, dan grants runtime/backup. Nilai lama tidak diubah; budget tetap nonaktif sampai owner mengaktifkannya melalui Pengaturan. Migration hanya diterapkan melalui `pnpm db:migrate`.
- `PATCH /api/v1/settings` menerima `aiBudget: { accountId, amount }`. Owner ledger lock menjaga perubahan alokasi dan materialisasi plan. Aktivasi berlaku mulai bulan berjalan; perubahan nominal memperbarui bulan berjalan/default berikutnya, sementara plan bulan sebelumnya tetap tersimpan. Operasi ini tidak membukukan uang.
- `domain/ai-budget.ts` menghitung sisa, carry pending, pelepasan akhir bulan, kelebihan alokasi, dan kekurangan saldo dengan bigint. Application memakai actual efektif monthly income dan `SUBSCRIPTION`; bank fee dan dana titipan terpisah. Pending tidak diselesaikan secara otomatis.
- Saran per route memakai saldo personal terbaru dikurangi seluruh sisa alokasi yang masih ditahan. Beranda, Rutinitas, task/digest, dan form transfer menggunakan perhitungan yang sama; prefill tidak lagi dibatasi nominal target historis pada route budget. Saran tetap tersedia ketika seluruh target lama terpenuhi.
- Ledger/snapshot/target lama tetap utuh. Transfer aktual memenuhi target lama oldest-first; surplus budget mode tidak dibuat sebagai excess target lama. Siklus budget tidak membuat frozen target baru. Target yang sudah ada pada bulan aktivasi tetap dapat diaudit dalam riwayat, tanpa menjadi saran kedua pada kartu siklus aktif.
- Ekspor menyertakan semua plan mentah dan row `BUDGET` dengan `PLAN_NOT_FLOW`; target account budget diberi penjelasan historis. Tidak ada penambahan pada total cashflow.
- Pengujian lokal memakai Supabase sintetis terpisah: konservasi uang dan ownership, koreksi/void/late charge, pergantian bulan, plan lama immutable, RLS, query tetap saat riwayat bertambah, form browser, dan invalidasi tab prefetched pada production build. Hasil final dan batas rilis dicatat di [audit preview budget](audit/2026-11-30-ai-budget-preview.md).
- Urutan rilis berikutnya: review owner → migration additive → deploy aplikasi → smoke baca → aktivasi budget oleh owner. Sebelum aktivasi, rollback aplikasi lama tetap memakai model legacy. Setelah aktivasi, rollback aplikasi tidak menghapus plan/ledger tetapi mengembalikan tampilan saran legacy; hentikan penggunaan saran itu sampai build budget dipulihkan. Jangan drop tabel/kolom, menghapus alokasi, atau mengubah transaksi untuk melakukan rollback.

Klarifikasi 5 Desember 2026: cadangan bulan berjalan memakai saldo pribadi yang sudah ada, tanpa syarat income bulan yang sama. Income terkonfirmasi atau hari terakhir bulan memicu persiapan alokasi berikutnya. Sisa berjalan yang tagihannya selesai ikut mengisi alokasi berikutnya, sementara tagihan pending tetap memiliki cadangan sendiri. Domain menghitung komponen berjalan/berikutnya/carry; Beranda, Rutinitas, dan form menampilkan komponen yang sama. Tidak ada migration, backfill, perpindahan tanggal income, atau write finansial dari perhitungan ini. Uji mencakup income pending/void, uang kurang, carry yang belum dimaterialisasi, tutup bulan, dan batas waktu Jakarta.

## 7. Kontrak API

- Base path `/api/v1`; internal keepalive berada di `/api/internal/keepalive` di luar versioning
- Amount berupa string desimal (`"831999.93"`); date-only `YYYY-MM-DD`; timestamp RFC 3339 dengan offset
- Error selalu JSON: `{ "error": { "code", "message", "details?", "requestId" } }`; API tidak pernah redirect ke HTML
- Aggregate yang dapat diedit memakai `If-Match`; mismatch → `409 STALE_VERSION`
- Endpoint laporan menerima `?view=as_settled|corrected` (default `corrected`)

Katalog error awal (audit MC-12):

| Status | Code | Makna |
| --- | --- | --- |
| 401 | `INVALID_IDENTITY` | Credential tidak ada, tidak valid, atau kedaluwarsa |
| 401 | `AMBIGUOUS_IDENTITY` | Cookie dan Bearer token membawa identity berbeda |
| 403 | `NOT_OWNER` | Supabase user valid tetapi bukan owner |
| 503 | `APP_NOT_INITIALIZED` | Owner belum di-bootstrap atau binding hilang |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Key sama dengan request body berbeda |
| 409 | `STALE_VERSION` | `If-Match` tidak cocok |
| 409 | `INVARIANT_VIOLATION` | Mutation melanggar invariant domain |
| 422 | `VALIDATION_FAILED` | Input tidak valid, termasuk amount dengan lebih dari dua desimal |

Peta endpoint per resource mengikuti audit §6 dan disesuaikan saat slice terkait dimulai.

## 8. Rencana test

- **Golden fixture** (wajib, bukan contoh): empat minggu Februari 2027, fixture BCA, rekonsiliasi lintas-akun, fixture external tujuh langkah, dan contoh prorata 27 Oktober–2 November. Masing-masing masuk pada slice yang memperkenalkannya
- **Invariant per leg** menggantikan acceptance tautologis `physical = personal + external` (audit MC-13): setiap leg memenuhi `personal_effect = physical_effect − external_ownership_effect`, dan saldo yang dihitung dari leg harus sama dengan saldo yang dihitung dari posisi termaterialisasi
- **Test tambahan audit T-01…T-25** dipetakan ke slice sesuai audit §8; T-06 kini menguji `Tutup target`, T-07 menguji penolakan onboarding tanpa floor, T-08 menguji penolakan source DANA, T-09 menguji warning living expense negatif, dan T-19 menguji penolakan first cycle masa lalu
- **Property test** untuk prorata exact-sum, rounding half-up average, dan contiguity settlement
- **Security test** S0 berjalan pada setiap CI run

## 9. Environment gates

Mengikuti audit §9 dengan perubahan berikut:

- IR-5 tidak lagi relevan karena gate tiga hari dihapus dari workflow keepalive (keputusan OD-4)
- P8 sekarang mencakup provisioning `fintrack_probe` dan `KEEPALIVE_DATABASE_URL` pada Vercel Production
- Gate baru S-SPIKE: `pnpm test:db` harus lulus terhadap project staging hosted melalui pooler hosted sebelum S1 dianggap selesai

## 10. Hal yang membutuhkan pemilik

Seluruh langkah ada di `docs/runbooks/production-and-release.md` dan `docs/runbooks/backup-and-restore.md`:

1. ~~Project Supabase production, environment Vercel Production, MFA~~: selesai 30 September 2026 (`fintrack_prod`, `fintrack-new-woad.vercel.app`)
2. Custom SMTP untuk invite dan password recovery: ditunda; owner dibuat langsung di Dashboard (runbook bootstrap §3)
3. ~~Backup R2~~: **tidak diaktifkan atas keputusan pemilik (30 September 2026)**. Jika data production hilang, pemilik memilih setup ulang. Workflow `database-backup.yml` tetap nonaktif (`FINTRACK_BACKUP_ENABLED` tidak diisi) dan secret koneksinya dihapus dari GitHub; pipeline tetap diuji di CI sehingga dapat diaktifkan kapan saja
4. ~~Keepalive~~: aktif sejak 30 September 2026
5. ~~Bootstrap owner production dan onboarding~~: selesai 30 September 2026

Catatan: password database dan secret key staging yang pernah dibagikan lewat chat tidak dirotasi atas keputusan pemilik (30 September 2026); staging tidak pernah dipakai untuk data production.
