CREATE TABLE `application_diagnostics` (
	`application_id` integer PRIMARY KEY,
	`total_ms` integer NOT NULL,
	`active_ms` integer NOT NULL,
	`sessions` integer DEFAULT 1 NOT NULL,
	`started_at` text NOT NULL,
	`completed_at` text NOT NULL,
	`fields` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT `fk_application_diagnostics_application_id_applications_id_fk` FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON DELETE CASCADE
);
