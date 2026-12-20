import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { env } from "cloudflare:workers";
import { desc, eq } from "drizzle-orm";
import { getDrizzle } from "@db/drizzle";
import {
    applications,
    campaignSheets,
    googleSheetsConnections,
    sheetSyncConflicts,
    sheetSyncRows,
    users,
} from "@db/schema";
import { logErrorEvent, logEvent } from "@lib/analytics";
import { APPLICATION_STATUSES } from "@lib/status";
import {
    createSpreadsheet,
    getAccessToken,
    getSpreadsheet,
    SheetsApiError,
    SheetsAuthError,
    SheetsConfigError,
} from "@lib/sheets/google";
import { INITIAL_SHEET_TITLE } from "@lib/sheets/layout";
import { isValidSheetValue } from "@lib/sheets/merge";
import { syncCampaign } from "@lib/sheets/sync";
import type { SheetState } from "@lib/sheets/types";

type Db = ReturnType<typeof getDrizzle>;

function requireAdmin(user: { id: number; role: string } | undefined) {
    if (!user || user.role !== "admin") throw new ActionError({ code: "UNAUTHORIZED" });
    return user;
}

function spreadsheetUrl(spreadsheetId: string) {
    return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}

function parseSpreadsheetId(input: string): string | null {
    const match = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(input);
    if (match) return match[1];
    const trimmed = input.trim();
    return /^[a-zA-Z0-9_-]{20,}$/.test(trimmed) ? trimmed : null;
}

async function loadState(db: Db, userId: number, campaignId: number): Promise<SheetState> {
    const configured = Boolean(env.SHEETS_TOKEN_KEY && env.GOOGLE_CLIENT_SECRET);
    const link = await db.query.campaignSheets.findFirst({ where: { campaignId } });
    const connectionUserId = link?.connectionUserId ?? userId;
    const connection = await db.query.googleSheetsConnections.findFirst({
        where: { userId: connectionUserId },
    });

    let sheet: SheetState["sheet"] = null;
    if (link) {
        sheet = {
            spreadsheetId: link.spreadsheetId,
            url: spreadsheetUrl(link.spreadsheetId),
            lastSyncedAt: link.lastSyncedAt,
            lastError: link.lastError,
            syncing: link.leaseUntil != null && link.leaseUntil > Date.now(),
            summary: link.lastRunSummary ?? null,
        };
    }

    const conflictRows = await db
        .select({
            id: sheetSyncConflicts.id,
            applicationId: sheetSyncConflicts.applicationId,
            field: sheetSyncConflicts.field,
            siteValue: sheetSyncConflicts.siteValue,
            sheetValue: sheetSyncConflicts.sheetValue,
            detectedAt: sheetSyncConflicts.detectedAt,
            firstName: users.firstName,
            lastName: users.lastName,
        })
        .from(sheetSyncConflicts)
        .innerJoin(applications, eq(applications.id, sheetSyncConflicts.applicationId))
        .leftJoin(users, eq(users.id, applications.userId))
        .where(eq(sheetSyncConflicts.campaignId, campaignId))
        .orderBy(desc(sheetSyncConflicts.detectedAt));

    return {
        configured,
        connection: connection ? { email: connection.googleEmail, status: connection.status } : null,
        sheet,
        conflicts: conflictRows.map((row) => ({
            id: row.id,
            applicationId: row.applicationId,
            applicant: row.firstName ? `${row.firstName} ${row.lastName}`.trim() : null,
            field: row.field,
            siteValue: row.siteValue,
            sheetValue: row.sheetValue,
            detectedAt: row.detectedAt,
        })),
    };
}

async function activeConnection(db: Db, userId: number) {
    const connection = await db.query.googleSheetsConnections.findFirst({ where: { userId } });
    if (!connection || connection.status !== "active") {
        throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetReconnect" });
    }
    return connection;
}

async function handleGoogleError(db: Db, userId: number, error: unknown, path: string | undefined) {
    if (error instanceof ActionError) throw error;
    if (error instanceof SheetsAuthError) {
        await db
            .update(googleSheetsConnections)
            .set({ status: "revoked" })
            .where(eq(googleSheetsConnections.userId, userId));
        throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetReconnect" });
    }
    if (error instanceof SheetsConfigError) {
        throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetNotConfigured" });
    }
    console.error("Google Sheets request failed", error);
    logErrorEvent({
        source: "server",
        type: "sheet_google_exception",
        path,
        userId,
        message: error instanceof Error ? error.message : String(error),
    });
    throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetGoogleFailed" });
}

export const getSheetState = defineAction({
    accept: "json",
    input: z.object({ campaignId: z.number().int().positive() }),
    handler: async (input, context) => {
        requireAdmin(context.locals.user);
        const db = getDrizzle();
        return loadState(db, context.locals.user!.id, input.campaignId);
    },
});

export const createSheet = defineAction({
    accept: "json",
    input: z.object({ campaignId: z.number().int().positive() }),
    handler: async (input, context) => {
        const user = requireAdmin(context.locals.user);
        const db = getDrizzle();

        const existing = await db.query.campaignSheets.findFirst({ where: { campaignId: input.campaignId } });
        if (existing) throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetAlreadyConnected" });
        const campaign = await db.query.campaigns.findFirst({ where: { id: input.campaignId } });
        if (!campaign) throw new ActionError({ code: "BAD_REQUEST", message: "errors.campaignNotFound" });
        if (!env.SHEETS_TOKEN_KEY) {
            throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetNotConfigured" });
        }

        const connection = await activeConnection(db, user.id);
        try {
            const accessToken = await getAccessToken(connection);
            const spreadsheet = await createSpreadsheet(
                accessToken,
                `${campaign.title} - applications`,
                INITIAL_SHEET_TITLE,
            );
            await db.insert(campaignSheets).values({
                campaignId: input.campaignId,
                spreadsheetId: spreadsheet.spreadsheetId,
                connectionUserId: user.id,
            });
        } catch (error) {
            await handleGoogleError(db, user.id, error, context.url?.pathname);
        }

        await syncCampaign(input.campaignId);
        logEvent({
            type: "sheet_create",
            user,
            path: context.url?.pathname,
            target: "campaigns",
            targetId: input.campaignId,
        });
        return loadState(db, user.id, input.campaignId);
    },
});

export const attachSheet = defineAction({
    accept: "json",
    input: z.object({
        campaignId: z.number().int().positive(),
        url: z.string().trim().min(1, "errors.sheetUrlRequired"),
    }),
    handler: async (input, context) => {
        const user = requireAdmin(context.locals.user);
        const db = getDrizzle();

        const existing = await db.query.campaignSheets.findFirst({ where: { campaignId: input.campaignId } });
        if (existing) throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetAlreadyConnected" });

        const spreadsheetId = parseSpreadsheetId(input.url);
        if (!spreadsheetId) {
            throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetUrlInvalid" });
        }
        const attachedElsewhere = await db.query.campaignSheets.findFirst({ where: { spreadsheetId } });
        if (attachedElsewhere) {
            throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetAlreadyAttached" });
        }
        if (!env.SHEETS_TOKEN_KEY) {
            throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetNotConfigured" });
        }

        const connection = await activeConnection(db, user.id);
        try {
            const accessToken = await getAccessToken(connection);
            await getSpreadsheet(spreadsheetId, accessToken);
            await db.insert(campaignSheets).values({
                campaignId: input.campaignId,
                spreadsheetId,
                connectionUserId: user.id,
            });
        } catch (error) {
            if (error instanceof SheetsApiError && (error.status === 403 || error.status === 404)) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetCannotAccess" });
            }
            await handleGoogleError(db, user.id, error, context.url?.pathname);
        }

        await syncCampaign(input.campaignId);
        logEvent({
            type: "sheet_attach",
            user,
            path: context.url?.pathname,
            target: "campaigns",
            targetId: input.campaignId,
            detail: spreadsheetId,
        });
        return loadState(db, user.id, input.campaignId);
    },
});

export const disconnectSheet = defineAction({
    accept: "json",
    input: z.object({ campaignId: z.number().int().positive() }),
    handler: async (input, context) => {
        const user = requireAdmin(context.locals.user);
        const db = getDrizzle();
        await db.delete(campaignSheets).where(eq(campaignSheets.campaignId, input.campaignId));
        logEvent({
            type: "sheet_disconnect",
            user,
            path: context.url?.pathname,
            target: "campaigns",
            targetId: input.campaignId,
        });
        return loadState(db, user.id, input.campaignId);
    },
});

export const syncSheetNow = defineAction({
    accept: "json",
    input: z.object({ campaignId: z.number().int().positive() }),
    handler: async (input, context) => {
        const user = requireAdmin(context.locals.user);
        const db = getDrizzle();
        const link = await db.query.campaignSheets.findFirst({ where: { campaignId: input.campaignId } });
        if (!link) throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetNotConnected" });
        await syncCampaign(input.campaignId);
        logEvent({
            type: "sheet_sync",
            user,
            path: context.url?.pathname,
            target: "campaigns",
            targetId: input.campaignId,
        });
        return loadState(db, user.id, input.campaignId);
    },
});

export const resolveSheetConflict = defineAction({
    accept: "json",
    input: z.object({
        conflictId: z.number().int().positive(),
        choice: z.enum(["site", "sheet"]),
    }),
    handler: async (input, context) => {
        const user = requireAdmin(context.locals.user);
        const db = getDrizzle();
        const conflict = await db.query.sheetSyncConflicts.findFirst({ where: { id: input.conflictId } });
        if (!conflict) throw new ActionError({ code: "BAD_REQUEST", message: "errors.sheetConflictNotFound" });

        const application = await db.query.applications.findFirst({ where: { id: conflict.applicationId } });
        if (!application) throw new ActionError({ code: "BAD_REQUEST", message: "errors.applicationNotFound" });

        if (input.choice === "sheet") {
            if (!isValidSheetValue(conflict.field, conflict.sheetValue, APPLICATION_STATUSES)) {
                throw new ActionError({
                    code: "BAD_REQUEST",
                    message: conflict.field === "status" ? "errors.invalidStatus" : "errors.sheetNotesTooLong",
                });
            }
            await db
                .update(applications)
                .set(conflict.field === "status" ? { status: conflict.sheetValue } : { notes: conflict.sheetValue })
                .where(eq(applications.id, application.id));
            await db.delete(sheetSyncConflicts).where(eq(sheetSyncConflicts.id, conflict.id));
        } else {
            // Point the base at the sheet's value so the next run sees a website-side change and pushes it.
            const base = await db.query.sheetSyncRows.findFirst({
                where: { applicationId: application.id },
            });
            if (base) {
                await db
                    .update(sheetSyncRows)
                    .set(conflict.field === "status" ? { status: conflict.sheetValue } : { notes: conflict.sheetValue })
                    .where(eq(sheetSyncRows.applicationId, application.id));
            }
            await db.delete(sheetSyncConflicts).where(eq(sheetSyncConflicts.id, conflict.id));
        }

        await syncCampaign(conflict.campaignId);
        logEvent({
            type: "sheet_conflict_resolve",
            user,
            path: context.url?.pathname,
            target: "applications",
            targetId: application.id,
            detail: `${conflict.field}:${input.choice}`,
        });
        return loadState(db, user.id, conflict.campaignId);
    },
});
