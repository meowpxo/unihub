-- ============================================================
-- Migration 004 — Push notifications for lecturer uploads
-- Run once against unihub_db:  mysql -u root -p unihub_db < 004_push_notifications.sql
-- (Also included in schema.sql, so `npm run db:setup` creates it too.)
-- ============================================================

USE unihub_db;

-- Expo push tokens, one row per device. A user can have several devices.
CREATE TABLE IF NOT EXISTS push_tokens (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  user_id     INT          NOT NULL,
  token       VARCHAR(255) NOT NULL UNIQUE,      -- ExponentPushToken[...]
  platform    VARCHAR(20)  DEFAULT NULL,
  created_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Which portal materials each user has already been told about (by push, or by
-- the in-app check when they open UniHub), so nothing is announced twice.
-- material_id 0 is a per-user "baseline taken" marker.
CREATE TABLE IF NOT EXISTS material_notifications (
  user_id      INT       NOT NULL,
  material_id  INT       NOT NULL,
  notified_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, material_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
