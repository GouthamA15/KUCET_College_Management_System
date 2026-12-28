-- Migration 0042: Staff Onboarding Email Delivery Queue
-- Safe, additive migration (does not drop or modify existing tables/data).
-- Historical ownership: `staff_accounts.password_changed_at` (nullable timestamp)
-- was created in migration 0016_reconcile_staff_and_hod_schema.sql (line 48)
-- and is intentionally NOT duplicated here.

CREATE TABLE IF NOT EXISTS `staff_onboarding_email_jobs` (
  `id` int AUTO_INCREMENT NOT NULL,
  `registration_request_id` int NOT NULL,
  `staff_account_id` int,
  `job_type` enum('APPROVAL_CREDENTIALS','REJECTION_NOTICE') NOT NULL,
  `recipient_email` varchar(255) NOT NULL,
  `recipient_name` varchar(255) NOT NULL,
  `employee_id` varchar(255),
  `assigned_role` varchar(50),
  `rejection_reason` text,
  `encrypted_password` text,
  `status` enum('PENDING','PROCESSING','SENT','FAILED','EXHAUSTED') NOT NULL DEFAULT 'PENDING',
  `attempt_count` int NOT NULL DEFAULT 0,
  `max_attempts` int NOT NULL DEFAULT 5,
  `next_retry_at` timestamp NULL,
  `last_error` varchar(500),
  `message_id` varchar(255),
  `sent_at` timestamp NULL,
  `created_at` timestamp DEFAULT (now()),
  `updated_at` timestamp NULL ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `staff_onboarding_email_jobs_id` PRIMARY KEY(`id`),
  INDEX `idx_soej_request` (`registration_request_id`),
  INDEX `idx_soej_staff` (`staff_account_id`),
  INDEX `idx_soej_status_retry` (`status`, `next_retry_at`)
);
