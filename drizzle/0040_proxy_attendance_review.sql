-- Migration: 0040_proxy_attendance_review.sql
-- Description: Expand attendance_session_logs status enum with SUSPICIOUS_PROXY and add faculty review audit columns.
-- Single-operation DDL statements for TiDB Serverless & MySQL 8.0 compatibility.

ALTER TABLE `attendance_session_logs` MODIFY COLUMN `status` enum('SUCCESS','FAILED_LOCATION','FAILED_EXPIRED','FAILED_PIN','LOCKED','SUSPICIOUS_PROXY') DEFAULT 'SUCCESS';
--> statement-breakpoint
ALTER TABLE `attendance_session_logs` ADD COLUMN `matched_student_id` int NULL AFTER `student_id`;
--> statement-breakpoint
ALTER TABLE `attendance_session_logs` ADD COLUMN `review_status` enum('PENDING','LEGITIMATE_SHARED_DEVICE','CONFIRMED_PROXY') NULL AFTER `status`;
--> statement-breakpoint
ALTER TABLE `attendance_session_logs` ADD COLUMN `reviewed_by_staff_id` int NULL AFTER `review_status`;
--> statement-breakpoint
ALTER TABLE `attendance_session_logs` ADD COLUMN `reviewed_at` timestamp NULL AFTER `reviewed_by_staff_id`;
--> statement-breakpoint
ALTER TABLE `attendance_session_logs` ADD COLUMN `review_notes` text NULL AFTER `reviewed_at`;
--> statement-breakpoint
CREATE INDEX `idx_asl_session_status_review` ON `attendance_session_logs` (`session_id`, `status`, `review_status`);
