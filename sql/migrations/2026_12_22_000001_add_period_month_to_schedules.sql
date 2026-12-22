-- ==============================================================================
-- MIGRATION: 2026_12_22_000001_add_period_month_to_schedules.sql
-- DESCRIPTION: Menambahkan kolom period_month pada tabel schedules agar jadwal
--              les & bimbingan dapat disortir dan difilter per bulan.
-- DATABASE: MySQL 5.7+ / MySQL 8.0+ / MariaDB
-- ==============================================================================

-- Opsional: Aktifkan baris di bawah jika nama database belum dipilih di phpMyAdmin / cPanel / CLI:
-- USE `rumbala_db`;

-- 1. Tambahkan kolom period_month (format 'YYYY-MM', misal '2026-12') pada tabel schedules
ALTER TABLE `schedules`
  ADD COLUMN `period_month` VARCHAR(20) NULL DEFAULT NULL AFTER `day_of_week`;

-- 2. Isi period_month untuk data jadwal yang sudah ada berdasarkan tanggal dibuat (created_at)
UPDATE `schedules`
SET `period_month` = DATE_FORMAT(`created_at`, '%Y-%m')
WHERE `period_month` IS NULL;
