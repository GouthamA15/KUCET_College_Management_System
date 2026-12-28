-- Migration: 0041_lateral_entry_examinations_and_progression.sql
-- Description: Add configurable academic regulations, curriculum credits, student semester enrollments,
--   external examination sessions & registrations, hall tickets, course attempts, semester results,
--   and promotion decisions for Regular & Lateral-Entry (TG ECET) B.Tech students.
-- Single-operation DDL statements for TiDB Serverless & MySQL 8.0 compatibility.

CREATE TABLE IF NOT EXISTS `academic_regulations` (
  `id` int AUTO_INCREMENT NOT NULL,
  `regulation_code` varchar(50) NOT NULL,
  `name` varchar(255) NOT NULL,
  `effective_from_year` int NOT NULL,
  `is_verified` boolean NOT NULL DEFAULT false,
  `is_active` boolean NOT NULL DEFAULT false,
  `min_attendance_percent` decimal(5,2) NOT NULL DEFAULT '75.00',
  `condonation_min_percent` decimal(5,2) NOT NULL DEFAULT '65.00',
  `max_duration_regular_years` int,
  `max_duration_lateral_years` int,
  `require_fee_clearance` boolean NOT NULL DEFAULT false,
  `grade_scale` json,
  `pass_rules` json,
  `promotion_rules` json,
  `source_reference` varchar(500),
  `verified_by_admin_id` int,
  `verified_at` timestamp NULL,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `academic_regulations_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_acad_reg_code` UNIQUE(`regulation_code`)
);
--> statement-breakpoint
CREATE INDEX `idx_acad_reg_active` ON `academic_regulations` (`is_active`, `is_verified`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `curriculum_course_credits` (
  `id` int AUTO_INCREMENT NOT NULL,
  `regulation_id` int NOT NULL,
  `branch` varchar(50) NOT NULL,
  `semester` tinyint NOT NULL,
  `subject_code` varchar(50) NOT NULL,
  `credits` decimal(4,2) NOT NULL,
  `is_mandatory_non_credit` boolean NOT NULL DEFAULT false,
  `max_cie_marks` decimal(5,2) NOT NULL DEFAULT '30.00',
  `max_see_marks` decimal(5,2) NOT NULL DEFAULT '70.00',
  `is_lateral_exempted` boolean NOT NULL DEFAULT false,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `curriculum_course_credits_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_ccc_reg_branch_sem_sub` UNIQUE(`regulation_id`, `branch`, `semester`, `subject_code`)
);
--> statement-breakpoint
CREATE INDEX `idx_ccc_branch_sem` ON `curriculum_course_credits` (`branch`, `semester`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `student_semester_enrollments` (
  `id` int AUTO_INCREMENT NOT NULL,
  `student_id` int NOT NULL,
  `academic_year` varchar(9) NOT NULL,
  `semester` tinyint NOT NULL,
  `year_of_study` tinyint NOT NULL,
  `branch` varchar(50) NOT NULL,
  `regulation_id` int,
  `entry_type` enum('REGULAR','LATERAL') NOT NULL,
  `enrollment_status` enum('ACTIVE','COMPLETED','DETAINED','PROMOTED','RE_ADMITTED') NOT NULL DEFAULT 'ACTIVE',
  `is_lateral_entry_point` boolean NOT NULL DEFAULT false,
  `created_by_staff_id` int,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `student_semester_enrollments_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_sse_student_ay_sem` UNIQUE(`student_id`, `academic_year`, `semester`)
);
--> statement-breakpoint
CREATE INDEX `idx_sse_branch_sem` ON `student_semester_enrollments` (`branch`, `semester`, `academic_year`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `exam_sessions` (
  `id` int AUTO_INCREMENT NOT NULL,
  `session_code` varchar(80) NOT NULL,
  `title` varchar(255) NOT NULL,
  `academic_year` varchar(9) NOT NULL,
  `semester` tinyint NOT NULL,
  `session_type` enum('REGULAR','SUPPLEMENTARY','REGULAR_AND_SUPPLEMENTARY') NOT NULL DEFAULT 'REGULAR_AND_SUPPLEMENTARY',
  `regulation_id` int NOT NULL,
  `registration_start` timestamp NULL,
  `registration_end` timestamp NULL,
  `exam_fee_regular` decimal(10,2) NOT NULL DEFAULT '0.00',
  `exam_fee_supplementary_per_subject` decimal(10,2) NOT NULL DEFAULT '0.00',
  `status` enum('DRAFT','OPEN','CLOSED','LOCKED','RESULTS_PUBLISHED') NOT NULL DEFAULT 'DRAFT',
  `created_by_staff_id` int,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `exam_sessions_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_exam_session_code` UNIQUE(`session_code`)
);
--> statement-breakpoint
CREATE INDEX `idx_exam_session_ay_sem` ON `exam_sessions` (`academic_year`, `semester`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `exam_registrations` (
  `id` int AUTO_INCREMENT NOT NULL,
  `exam_session_id` int NOT NULL,
  `student_id` int NOT NULL,
  `enrollment_id` int,
  `branch` varchar(50) NOT NULL,
  `semester` tinyint NOT NULL,
  `registration_type` enum('REGULAR','SUPPLEMENTARY','MIXED') NOT NULL DEFAULT 'REGULAR',
  `status` enum('DRAFT','SUBMITTED','VERIFIED','APPROVED','REJECTED','CANCELLED','LOCKED') NOT NULL DEFAULT 'DRAFT',
  `total_fee_amount` decimal(10,2) NOT NULL DEFAULT '0.00',
  `fee_clearance_status` enum('PENDING','PAID','EXEMPTED','NOT_REQUIRED') NOT NULL DEFAULT 'PENDING',
  `payment_ref` varchar(255),
  `attendance_eligible` boolean NOT NULL DEFAULT false,
  `attendance_percent_snapshot` decimal(5,2),
  `rejection_reason` text,
  `submitted_at` timestamp NULL,
  `verified_by_staff_id` int,
  `verified_at` timestamp NULL,
  `approved_by_staff_id` int,
  `approved_at` timestamp NULL,
  `locked_at` timestamp NULL,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `exam_registrations_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_er_session_student` UNIQUE(`exam_session_id`, `student_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_er_student` ON `exam_registrations` (`student_id`);
--> statement-breakpoint
CREATE INDEX `idx_er_status` ON `exam_registrations` (`exam_session_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `exam_registration_subjects` (
  `id` int AUTO_INCREMENT NOT NULL,
  `registration_id` int NOT NULL,
  `exam_session_id` int NOT NULL,
  `student_id` int NOT NULL,
  `subject_code` varchar(50) NOT NULL,
  `subject_semester` tinyint NOT NULL,
  `attempt_type` enum('REGULAR','BACKLOG') NOT NULL DEFAULT 'REGULAR',
  `attempt_number` int NOT NULL DEFAULT 1,
  `is_exempted` boolean NOT NULL DEFAULT false,
  `exam_date` date,
  `exam_slot` varchar(50),
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `exam_registration_subjects_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_ers_reg_subject` UNIQUE(`registration_id`, `subject_code`)
);
--> statement-breakpoint
CREATE INDEX `idx_ers_student_session` ON `exam_registration_subjects` (`student_id`, `exam_session_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `hall_tickets` (
  `id` int AUTO_INCREMENT NOT NULL,
  `hall_ticket_number` varchar(64) NOT NULL,
  `exam_session_id` int NOT NULL,
  `registration_id` int NOT NULL,
  `student_id` int NOT NULL,
  `roll_no` varchar(20) NOT NULL,
  `branch` varchar(50) NOT NULL,
  `semester` tinyint NOT NULL,
  `academic_year` varchar(9) NOT NULL,
  `exam_centre` varchar(255) NOT NULL DEFAULT 'KUCET Campus, Warangal',
  `status` enum('ISSUED','REVOKED') NOT NULL DEFAULT 'ISSUED',
  `verification_hash` varchar(64) NOT NULL,
  `issued_by_staff_id` int,
  `issued_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `revoked_by_staff_id` int,
  `revoked_at` timestamp NULL,
  `revoke_reason` text,
  `metadata` json,
  CONSTRAINT `hall_tickets_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_ht_number` UNIQUE(`hall_ticket_number`)
);
--> statement-breakpoint
CREATE INDEX `idx_ht_session_student` ON `hall_tickets` (`exam_session_id`, `student_id`);
--> statement-breakpoint
CREATE INDEX `idx_ht_registration` ON `hall_tickets` (`registration_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `student_course_attempts` (
  `id` int AUTO_INCREMENT NOT NULL,
  `student_id` int NOT NULL,
  `exam_session_id` int NOT NULL,
  `registration_id` int,
  `subject_code` varchar(50) NOT NULL,
  `branch` varchar(50) NOT NULL,
  `subject_semester` tinyint NOT NULL,
  `academic_year` varchar(9) NOT NULL,
  `attempt_type` enum('REGULAR','BACKLOG') NOT NULL DEFAULT 'REGULAR',
  `attempt_number` int NOT NULL DEFAULT 1,
  `cie_marks` decimal(5,2),
  `see_marks` decimal(5,2),
  `practical_marks` decimal(5,2),
  `project_marks` decimal(5,2),
  `total_marks` decimal(6,2),
  `max_marks` decimal(6,2) NOT NULL DEFAULT '100.00',
  `credits` decimal(4,2) NOT NULL DEFAULT '0.00',
  `is_mandatory_non_credit` boolean NOT NULL DEFAULT false,
  `letter_grade` varchar(10),
  `grade_points` decimal(4,2),
  `result_status` enum('PASS','FAIL','ABSENT','EXEMPTED','PENDING') NOT NULL DEFAULT 'PENDING',
  `is_backlog_cleared` boolean NOT NULL DEFAULT false,
  `is_published` boolean NOT NULL DEFAULT false,
  `published_at` timestamp NULL,
  `created_by_staff_id` int,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `student_course_attempts_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_sca_student_session_sub` UNIQUE(`student_id`, `exam_session_id`, `subject_code`)
);
--> statement-breakpoint
CREATE INDEX `idx_sca_student_sub` ON `student_course_attempts` (`student_id`, `subject_code`, `result_status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `student_semester_results` (
  `id` int AUTO_INCREMENT NOT NULL,
  `student_id` int NOT NULL,
  `exam_session_id` int NOT NULL,
  `academic_year` varchar(9) NOT NULL,
  `semester` tinyint NOT NULL,
  `regulation_id` int NOT NULL,
  `registered_credits` decimal(6,2) NOT NULL DEFAULT '0.00',
  `earned_credits` decimal(6,2) NOT NULL DEFAULT '0.00',
  `sgpa` decimal(4,2),
  `cgpa` decimal(4,2),
  `total_backlogs` int NOT NULL DEFAULT 0,
  `pending_backlogs` int NOT NULL DEFAULT 0,
  `is_published` boolean NOT NULL DEFAULT false,
  `published_at` timestamp NULL,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `student_semester_results_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_ssr_student_session` UNIQUE(`student_id`, `exam_session_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_ssr_student_sem` ON `student_semester_results` (`student_id`, `semester`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `promotion_decisions` (
  `id` int AUTO_INCREMENT NOT NULL,
  `student_id` int NOT NULL,
  `source_academic_year` varchar(9) NOT NULL,
  `source_semester` tinyint NOT NULL,
  `target_academic_year` varchar(9) NOT NULL,
  `target_semester` tinyint NOT NULL,
  `regulation_id` int NOT NULL,
  `entry_type` enum('REGULAR','LATERAL') NOT NULL,
  `decision` enum('ELIGIBLE','NOT_ELIGIBLE','PENDING_VERIFICATION','REQUIRES_ADMIN_REVIEW','DETAINED') NOT NULL,
  `credits_registered` decimal(6,2) NOT NULL DEFAULT '0.00',
  `credits_earned` decimal(6,2) NOT NULL DEFAULT '0.00',
  `attendance_percent` decimal(5,2),
  `pending_backlogs` int NOT NULL DEFAULT 0,
  `rule_summary` json,
  `reason` text,
  `decided_by_staff_id` int,
  `decided_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `applied_to_enrollment_id` int,
  CONSTRAINT `promotion_decisions_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_pd_student_src_tgt` UNIQUE(`student_id`, `source_academic_year`, `source_semester`, `target_semester`)
);
--> statement-breakpoint
CREATE INDEX `idx_pd_student` ON `promotion_decisions` (`student_id`);
