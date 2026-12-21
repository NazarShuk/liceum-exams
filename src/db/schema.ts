import { sqliteTable, integer, text, primaryKey, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

import type { ApplicationFieldTiming } from "@lib/application-diagnostics";
import type { SheetColumn, SheetEditableField, SheetRunSummary } from "@lib/sheets/types";

export const users = sqliteTable("users", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    externalId: text("external_id"),

    firstName: text().notNull(),
    lastName: text().notNull(),
    middleName: text(),
    birthDate: integer({ mode: "timestamp" }),
    phone: text("phone"),
    data: text("data", { mode: "json" }),
    role: text("role", { enum: ["applicant", "parent", "teacher", "admin"] })
        .notNull()
        .default("parent"),

    parentId: integer("parent_id"),

    lastNewsRead: text("last_news_read").default(sql`(CURRENT_TIMESTAMP)`),
    createdAt: text("created_at").default(sql`(CURRENT_TIMESTAMP)`),
});

export const applications = sqliteTable("applications", {
    id: integer("id").primaryKey({ autoIncrement: true }),

    userId: integer("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
    studentId: integer("student_id").references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`)
        .$onUpdate(() => sql`(CURRENT_TIMESTAMP)`),

    formId: integer("form_id")
        .notNull()
        .references(() => forms.id, { onDelete: "cascade" }),
    profileId: integer("profile_id")
        .notNull()
        .references(() => profiles.id, { onDelete: "cascade" }),
    campaignId: integer("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    answers: text({ mode: "json" }).notNull().default("{}").$type<{ [key: string]: unknown }>(),
    state: text({ enum: ["draft", "submitted"] })
        .notNull()
        .default("draft"),
    // Arbitrary text, so admins can use their own statuses on top of pending/accepted/rejected.
    status: text("status").notNull().default("pending"),
    notes: text("notes").notNull().default(""),
});

// How long it took an applicant to fill out and submit the form, one row per submitted application.
export const applicationDiagnostics = sqliteTable("application_diagnostics", {
    applicationId: integer("application_id")
        .primaryKey()
        .references(() => applications.id, { onDelete: "cascade" }),
    totalMs: integer("total_ms").notNull(),
    activeMs: integer("active_ms").notNull(),
    sessions: integer("sessions").notNull().default(1),
    startedAt: text("started_at").notNull(),
    completedAt: text("completed_at").notNull(),
    fields: text({ mode: "json" }).notNull().default("[]").$type<ApplicationFieldTiming[]>(),
    createdAt: text("created_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`),
});

export const forms = sqliteTable("forms", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    description: text("description"),

    createdAt: text("created_at").default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`)
        .$onUpdate(() => sql`(CURRENT_TIMESTAMP)`),

    schema: text("schema", { mode: "json" })
        .$type<
            {
                slug: string;
                title: string;
                type: "text" | "number" | "date" | "file" | "select" | "multiselect";
                regex: string;
                max: number;
                min: number;
                required?: boolean;
                options?: string[];
            }[]
        >()
        .notNull()
        .default([]),
});

export const campaigns = sqliteTable("campaigns", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    beginsAt: integer("begins_at", { mode: "timestamp" }),
    endsAt: integer("ends_at", { mode: "timestamp" }),
    allowMultipleProfiles: integer("allow_multiple_profiles", { mode: "boolean" }).notNull().default(false),
});

export const profiles = sqliteTable("profiles", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    description: text("description"),

    formId: integer().references(() => forms.id),
});

export const campaignsToProfiles = sqliteTable(
    "campaigns_to_profiles",
    {
        campaignId: integer("campaign_id")
            .notNull()
            .references(() => campaigns.id, { onDelete: "cascade" }),
        profileId: integer("profile_id")
            .notNull()
            .unique()
            .references(() => profiles.id, { onDelete: "cascade" }),
    },
    (t) => [primaryKey({ columns: [t.campaignId, t.profileId] })],
);

export const groups = sqliteTable("groups", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),

    createdAt: text("created_at").default(sql`(CURRENT_TIMESTAMP)`),
});

export const groupsToApplications = sqliteTable(
    "groups_to_applications",
    {
        groupId: integer("group_id")
            .notNull()
            .references(() => groups.id, { onDelete: "cascade" }),
        applicationId: integer("application_id")
            .notNull()
            .references(() => applications.id, { onDelete: "cascade" }),
    },
    (t) => [primaryKey({ columns: [t.groupId, t.applicationId] })],
);

export const groupsToTeachers = sqliteTable(
    "groups_to_teachers",
    {
        groupId: integer("group_id")
            .notNull()
            .references(() => groups.id, { onDelete: "cascade" }),
        teacherId: integer("teacher_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
    },
    (t) => [primaryKey({ columns: [t.groupId, t.teacherId] })],
);

export const applicantInvites = sqliteTable("applicant_invites", {
    id: text("id")
        .primaryKey()
        .$defaultFn(() => crypto.randomUUID()),
    applicationId: integer("application_id")
        .notNull()
        .references(() => applications.id, { onDelete: "cascade" }),
    createdAt: text("created_at").default(sql`(CURRENT_TIMESTAMP)`),
});

export const news = sqliteTable("news", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    tag: text("tag").notNull(),
    content: text("content").notNull(),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),

    createdAt: text("created_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`),
});

export const roadmapSteps = sqliteTable("roadmap_steps", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    details: text("details").notNull().default(""),
    dateLabel: text("date_label").notNull().default(""),
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull().default(0),
    createdAt: text("created_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`)
        .$onUpdate(() => sql`(CURRENT_TIMESTAMP)`),
});

export const roadmapProgress = sqliteTable(
    "roadmap_progress",
    {
        userId: integer("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        stepId: integer("step_id")
            .notNull()
            .references(() => roadmapSteps.id, { onDelete: "cascade" }),
        completedAt: text("completed_at")
            .notNull()
            .default(sql`(CURRENT_TIMESTAMP)`),
    },
    (t) => [primaryKey({ columns: [t.userId, t.stepId] })],
);

export const googleSheetsConnections = sqliteTable("google_sheets_connections", {
    userId: integer("user_id")
        .primaryKey()
        .references(() => users.id, { onDelete: "cascade" }),
    googleEmail: text("google_email").notNull().default(""),
    refreshToken: text("refresh_token").notNull(),
    status: text("status", { enum: ["active", "revoked"] })
        .notNull()
        .default("active"),
    createdAt: text("created_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`),
    updatedAt: text("updated_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`)
        .$onUpdate(() => sql`(CURRENT_TIMESTAMP)`),
});

export const campaignSheets = sqliteTable("campaign_sheets", {
    campaignId: integer("campaign_id")
        .primaryKey()
        .references(() => campaigns.id, { onDelete: "cascade" }),
    spreadsheetId: text("spreadsheet_id").notNull().unique(),
    connectionUserId: integer("connection_user_id")
        .notNull()
        .references(() => googleSheetsConnections.userId, { onDelete: "cascade" }),
    lastSyncedAt: text("last_synced_at"),
    lastError: text("last_error"),
    lastRunSummary: text("last_run_summary", { mode: "json" }).$type<SheetRunSummary>(),
    leaseUntil: integer("lease_until"),
    leaseOwner: text("lease_owner"),
    // Set by website actions so a sync that is already running runs once more afterwards.
    syncPending: integer("sync_pending", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`),
});

export const sheetTabs = sqliteTable(
    "sheet_tabs",
    {
        campaignId: integer("campaign_id")
            .notNull()
            .references(() => campaignSheets.campaignId, { onDelete: "cascade" }),
        formId: integer("form_id")
            .notNull()
            .references(() => forms.id, { onDelete: "cascade" }),
        sheetId: integer("sheet_id").notNull(),
        title: text("title").notNull(),
        tableId: text("table_id"),
        layout: text("layout", { mode: "json" }).$type<SheetColumn[]>().notNull().default([]),
    },
    (t) => [
        primaryKey({ columns: [t.campaignId, t.formId] }),
        uniqueIndex("sheet_tabs_campaign_sheet_idx").on(t.campaignId, t.sheetId),
    ],
);

// No foreign key to applications: the row must outlive a deleted application so the
// next sync knows which spreadsheet row to clear.
export const sheetSyncRows = sqliteTable("sheet_sync_rows", {
    applicationId: integer("application_id").primaryKey(),
    campaignId: integer("campaign_id")
        .notNull()
        .references(() => campaignSheets.campaignId, { onDelete: "cascade" }),
    status: text("status").notNull().default(""),
    notes: text("notes").notNull().default(""),
    snapshot: text("snapshot", { mode: "json" }).notNull().default("{}").$type<Record<string, string>>(),
    syncedAt: text("synced_at")
        .notNull()
        .default(sql`(CURRENT_TIMESTAMP)`),
});

export const sheetSyncConflicts = sqliteTable(
    "sheet_sync_conflicts",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        campaignId: integer("campaign_id")
            .notNull()
            .references(() => campaignSheets.campaignId, { onDelete: "cascade" }),
        applicationId: integer("application_id")
            .notNull()
            .references(() => applications.id, { onDelete: "cascade" }),
        field: text("field", { enum: ["status", "notes"] })
            .$type<SheetEditableField>()
            .notNull(),
        siteValue: text("site_value").notNull(),
        sheetValue: text("sheet_value").notNull(),
        detectedAt: text("detected_at")
            .notNull()
            .default(sql`(CURRENT_TIMESTAMP)`),
    },
    (t) => [uniqueIndex("sheet_sync_conflicts_app_field_idx").on(t.campaignId, t.applicationId, t.field)],
);
