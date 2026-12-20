CREATE TABLE `campaign_sheets` (
	`campaign_id` integer PRIMARY KEY,
	`spreadsheet_id` text NOT NULL UNIQUE,
	`connection_user_id` integer NOT NULL,
	`last_synced_at` text,
	`last_error` text,
	`last_run_summary` text,
	`lease_until` integer,
	`lease_owner` text,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT `fk_campaign_sheets_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_campaign_sheets_connection_user_id_google_sheets_connections_user_id_fk` FOREIGN KEY (`connection_user_id`) REFERENCES `google_sheets_connections`(`user_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `google_sheets_connections` (
	`user_id` integer PRIMARY KEY,
	`google_email` text DEFAULT '' NOT NULL,
	`refresh_token` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	`updated_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT `fk_google_sheets_connections_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sheet_sync_conflicts` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`campaign_id` integer NOT NULL,
	`application_id` integer NOT NULL,
	`field` text NOT NULL,
	`site_value` text NOT NULL,
	`sheet_value` text NOT NULL,
	`detected_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT `fk_sheet_sync_conflicts_campaign_id_campaign_sheets_campaign_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaign_sheets`(`campaign_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_sheet_sync_conflicts_application_id_applications_id_fk` FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sheet_sync_rows` (
	`application_id` integer PRIMARY KEY,
	`campaign_id` integer NOT NULL,
	`status` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`snapshot` text DEFAULT '{}' NOT NULL,
	`synced_at` text DEFAULT (CURRENT_TIMESTAMP) NOT NULL,
	CONSTRAINT `fk_sheet_sync_rows_campaign_id_campaign_sheets_campaign_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaign_sheets`(`campaign_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sheet_tabs` (
	`campaign_id` integer NOT NULL,
	`form_id` integer NOT NULL,
	`sheet_id` integer NOT NULL,
	`title` text NOT NULL,
	`layout` text DEFAULT '[]' NOT NULL,
	CONSTRAINT `sheet_tabs_pk` PRIMARY KEY(`campaign_id`, `form_id`),
	CONSTRAINT `fk_sheet_tabs_campaign_id_campaign_sheets_campaign_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaign_sheets`(`campaign_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_sheet_tabs_form_id_forms_id_fk` FOREIGN KEY (`form_id`) REFERENCES `forms`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sheet_sync_conflicts_app_field_idx` ON `sheet_sync_conflicts` (`campaign_id`,`application_id`,`field`);--> statement-breakpoint
CREATE UNIQUE INDEX `sheet_tabs_campaign_sheet_idx` ON `sheet_tabs` (`campaign_id`,`sheet_id`);