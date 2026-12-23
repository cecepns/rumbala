-- ==============================================================================
-- MIGRATION: 2026_12_23_000001_add_schedule_date_to_schedules.sql
-- DESCRIPTION: Menambahkan kolom schedule_date (DATE) pada tabel schedules
--              agar jadwal les & bimbingan dicatat per hari (tanggal spesifik),
--              bukan rutin mingguan, sehingga perhitungan "Jadwal kelas aktif hari ini"
--              hanya menghitung jadwal yang benar-benar dibuat untuk tanggal hari ini.
-- DATABASE: MySQL 5.7+ / MySQL 8.0+ / MariaDB
-- ==============================================================================

-- Opsional: Aktifkan baris di bawah jika nama database belum dipilih di phpMyAdmin / cPanel / CLI:
-- USE `rumbala_db`;

ALTER TABLE `schedules`
  ADD COLUMN `schedule_date` DATE NULL DEFAULT NULL AFTER `day_of_week`;
