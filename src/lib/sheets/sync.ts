import { and, eq, isNull, lt, or } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { getDrizzle } from "@db/drizzle";
import {
    applicationDiagnostics,
    applications,
    campaignSheets,
    forms,
    googleSheetsConnections,
    sheetSyncConflicts,
    sheetSyncRows,
    sheetTabs,
    users,
} from "@db/schema";
import { APPLICATION_STATUSES } from "@lib/status";
import { logErrorEvent } from "@lib/analytics";
import {
    batchGetValues,
    batchUpdate,
    batchUpdateValues,
    type CellValue,
    type DeveloperMetadata,
    getAccessToken,
    getSpreadsheet,
    type SpreadsheetMeta,
    searchDeveloperMetadata,
    SheetsApiError,
    SheetsAuthError,
    SheetsConfigError,
} from "./google";
import {
    appendColumnsRequest,
    COLUMN_METADATA_KEY,
    columnMetadataForSheet,
    createColumnMetadataRequest,
    deleteDeveloperMetadataRequest,
    expectedColumns,
    GUARDIAN_BIRTH_DATE_KEY,
    GUARDIAN_NAME_KEY,
    GUARDIAN_PHONE_KEY,
    headerCellStyleRequest,
    hideColumnRequest,
    ID_KEY,
    INITIAL_SHEET_TITLE,
    initialTabSetupRequests,
    insertColumnRequest,
    isAdminColumnKey,
    isFieldColumnKey,
    NON_FIELD_COLUMN_ORDER,
    NOTES_KEY,
    parseColumnMetadata,
    parseTabMetadata,
    PROFILE_KEY,
    statusValidationRequest,
    STATUS_KEY,
    STUDENT_BIRTH_DATE_KEY,
    STUDENT_NAME_KEY,
    STUDENT_PHONE_KEY,
    TAB_METADATA_KEY,
    tabValuesRange,
    textFormatColumnRequest,
    TIMESTAMP_KEY,
    uniqueTabTitle,
} from "./layout";
import { columnLetter, formatAnswer, formatTimestamp, quoteSheetTitle, rangeForCell } from "./format";
import { cellToString, decideField, isValidSheetValue, normalizeNotes, normalizeStatus } from "./merge";
import {
    addTableRequest,
    buildTableColumnProperties,
    insertTableRowsRequest,
    type ManagedTable,
    replyAddedTableId,
    sameTableRange,
    type TableRange,
    tableRange,
    uniqueTableName,
    updateTableRangeRequest,
} from "./tables";
import type { SheetColumn, SheetEditableField, SheetRunSummary, SheetSyncResult, SheetWarning } from "./types";

const LEASE_MS = 4 * 60 * 1000;
const MAX_WARNINGS = 50;

type Db = ReturnType<typeof getDrizzle>;
type FormRow = typeof forms.$inferSelect;
type SheetTabRow = typeof sheetTabs.$inferSelect;
type CampaignProfile = { id: number; title: string; formId: number | null };

type TabDef = {
    formId: number;
    form: FormRow;
    columns: SheetColumn[];
    colIndex: Map<string, number>;
    fieldBySlug: Map<string, FormRow["schema"][number]>;
    sheetId: number;
    title: string;
    rowCount: number;
    columnCount: number;
    tableId: string | null;
    table?: ManagedTable;
};

type TabSheet = {
    tab: TabDef;
    rows: CellValue[][];
    canonical: Map<number, RowEntry>;
    appIds: Set<number>;
    lastUsedRowIndex: number;
};

type RowEntry = { rowIndex: number; id: number; rawId: string };

type PendingWrite = { tab: TabDef; rowIndex: number; colIndex: number; value: string };

type PendingBase = {
    applicationId: number;
    status: string;
    notes: string;
    snapshot: Record<string, string>;
    isNew: boolean;
    changed: boolean;
};

type AppRow = {
    id: number;
    formId: number;
    profileId: number;
    status: string;
    notes: string;
    answers: Record<string, unknown>;
    createdAt: string | null;
    updatedAt: string;
    completedAt: string | null;
    studentFirstName: string | null;
    studentLastName: string | null;
    studentMiddleName: string | null;
    studentBirthDate: Date | null;
    studentPhone: string | null;
    guardianFirstName: string | null;
    guardianLastName: string | null;
    guardianMiddleName: string | null;
    guardianBirthDate: Date | null;
    guardianPhone: string | null;
};

function fullName(firstName: string | null, lastName: string | null, middleName: string | null): string {
    return [firstName, lastName, middleName].filter(Boolean).join(" ");
}

function dateOnly(value: Date | null): string {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function replySheetId(response: { replies?: Record<string, unknown>[] }): number {
    const reply = response.replies?.[0] as { addSheet?: { properties?: { sheetId?: number } } } | undefined;
    const sheetId = reply?.addSheet?.properties?.sheetId;
    if (typeof sheetId !== "number") throw new Error("Google Sheets did not return the new tab id");
    return sheetId;
}

/**
 * Older builds could not read column metadata back and re-created it on every
 * sync. Keep one entry per tab/column and delete the rest before doing any work.
 */
function dedupeDeveloperMetadata(metadata: DeveloperMetadata[]): {
    kept: DeveloperMetadata[];
    deleteIds: number[];
} {
    const groups = new Map<string, { entry: DeveloperMetadata; index: number }[]>();
    const add = (group: string, entry: DeveloperMetadata, index: number) => {
        const list = groups.get(group);
        if (list) list.push({ entry, index });
        else groups.set(group, [{ entry, index }]);
    };

    for (const entry of metadata) {
        if (entry.metadataKey === COLUMN_METADATA_KEY) {
            const range = entry.location?.dimensionRange;
            if (
                !range ||
                range.dimension !== "COLUMNS" ||
                range.sheetId == null ||
                typeof range.startIndex !== "number" ||
                range.endIndex !== range.startIndex + 1
            ) {
                continue;
            }
            const parsed = parseColumnMetadata(entry.metadataValue);
            if (!parsed) continue;
            add(`c|${range.sheetId}|${parsed.campaignId}|${parsed.formId}|${parsed.key}`, entry, range.startIndex);
        } else if (entry.metadataKey === TAB_METADATA_KEY) {
            const sheetId = entry.location?.sheetId ?? entry.location?.dimensionRange?.sheetId;
            const parsed = parseTabMetadata(entry.metadataValue);
            if (sheetId == null || !parsed) continue;
            add(`t|${sheetId}|${parsed.campaignId}|${parsed.formId}`, entry, 0);
        }
    }

    const deleteIds = new Set<number>();
    for (const entries of groups.values()) {
        if (entries.length < 2) continue;
        entries.sort((a, b) => a.index - b.index || (a.entry.metadataId ?? 0) - (b.entry.metadataId ?? 0));
        for (const { entry } of entries.slice(1)) {
            if (entry.metadataId != null) deleteIds.add(entry.metadataId);
        }
    }

    if (deleteIds.size === 0) return { kept: metadata, deleteIds: [] };
    return {
        kept: metadata.filter((entry) => entry.metadataId == null || !deleteIds.has(entry.metadataId)),
        deleteIds: [...deleteIds],
    };
}

async function ensureLayout(
    db: Db,
    accessToken: string,
    spreadsheetId: string,
    spreadsheet: Awaited<ReturnType<typeof getSpreadsheet>>,
    metadata: DeveloperMetadata[],
    campaignId: number,
    formGroups: { form: FormRow; profileCount: number }[],
    existingTabs: SheetTabRow[],
): Promise<TabDef[]> {
    const sheetMap = new Map(
        (spreadsheet.sheets ?? []).map((sheet) => [sheet.properties.sheetId, sheet.properties] as const),
    );

    const tabMetadata = new Map<string, number>();
    for (const entry of metadata) {
        if (entry.metadataKey !== TAB_METADATA_KEY) continue;
        const parsed = parseTabMetadata(entry.metadataValue);
        if (!parsed) continue;
        const sheetId = entry.location?.sheetId ?? entry.location?.dimensionRange?.sheetId;
        if (sheetId != null && sheetMap.has(sheetId)) {
            tabMetadata.set(`${parsed.campaignId}:${parsed.formId}`, sheetId);
        }
    }

    type WorkItem = {
        form: FormRow;
        columns: SheetColumn[];
        stored?: SheetTabRow;
        sheetId: number;
        title: string;
        rowCount: number;
        columnCount: number;
        isNew: boolean;
        metaCols?: Map<string, { metadataId?: number; index: number }>;
    };

    const usedSheetIds = new Set<number>();
    for (const row of existingTabs) {
        if (sheetMap.has(row.sheetId)) usedSheetIds.add(row.sheetId);
    }
    for (const sheetId of tabMetadata.values()) usedSheetIds.add(sheetId);

    const items: WorkItem[] = [];

    for (const { form, profileCount } of formGroups) {
        const columns = expectedColumns(form, profileCount > 1);
        const stored = existingTabs.find((row) => row.formId === form.id);

        let sheetId: number | undefined;
        if (stored && sheetMap.has(stored.sheetId)) sheetId = stored.sheetId;
        if (sheetId == null) sheetId = tabMetadata.get(`${campaignId}:${form.id}`);

        if (sheetId != null) {
            usedSheetIds.add(sheetId);
            const properties = sheetMap.get(sheetId)!;
            const grid = properties.gridProperties;
            items.push({
                form,
                columns,
                stored,
                sheetId,
                title: properties.title,
                rowCount: Math.max(1, grid?.rowCount ?? 1000),
                columnCount: Math.max(1, grid?.columnCount ?? 26),
                isNew: false,
            });
            continue;
        }

        const placeholder = [...sheetMap.values()].find(
            (sheet) => sheet.title === INITIAL_SHEET_TITLE && !usedSheetIds.has(sheet.sheetId),
        );
        if (placeholder) {
            usedSheetIds.add(placeholder.sheetId);
            const existingTitles = [...sheetMap.values()]
                .filter((sheet) => sheet.sheetId !== placeholder.sheetId)
                .map((sheet) => sheet.title);
            const title = uniqueTabTitle(form.title, existingTitles);
            const grid = placeholder.gridProperties;
            sheetMap.set(placeholder.sheetId, { ...placeholder, title });
            items.push({
                form,
                columns,
                stored,
                sheetId: placeholder.sheetId,
                title,
                rowCount: Math.max(1, grid?.rowCount ?? 1000),
                columnCount: Math.max(1, grid?.columnCount ?? 26),
                isNew: true,
            });
            continue;
        }

        const existingTitles = [...sheetMap.values()].map((sheet) => sheet.title);
        const title = uniqueTabTitle(form.title, existingTitles);
        const columnCount = Math.max(26, columns.length + 5);
        const response = await batchUpdate(spreadsheetId, accessToken, [
            {
                addSheet: {
                    properties: {
                        title,
                        gridProperties: { rowCount: 1000, columnCount, frozenRowCount: 1 },
                    },
                },
            },
        ]);
        const newSheetId = replySheetId(response);
        usedSheetIds.add(newSheetId);
        sheetMap.set(newSheetId, {
            sheetId: newSheetId,
            title,
            gridProperties: { rowCount: 1000, columnCount, frozenRowCount: 1 },
        });
        items.push({
            form,
            columns,
            stored,
            sheetId: newSheetId,
            title,
            rowCount: 1000,
            columnCount,
            isNew: true,
        });
    }

    for (const item of items) {
        if (!item.isNew) {
            item.metaCols = columnMetadataForSheet(metadata, item.sheetId, campaignId, item.form.id);
        }
    }

    const needHeaders = items.filter((item) => {
        if (item.isNew) return false;
        return item.columns.some((column) => !item.metaCols?.has(column.key));
    });
    const headerMap = new Map<number, CellValue[]>();
    if (needHeaders.length > 0) {
        const ranges = needHeaders.map(
            (item) => `${quoteSheetTitle(item.title)}!A1:${columnLetter(Math.max(0, item.columnCount - 1))}1`,
        );
        const responses = await batchGetValues(spreadsheetId, accessToken, ranges);
        needHeaders.forEach((item, index) => headerMap.set(item.form.id, responses[index]?.[0] ?? []));
    }

    const tabs: TabDef[] = [];

    for (const item of items) {
        const columnIndex = new Map<string, number>();
        const headerWrites: { range: string; values: CellValue[][] }[] = [];

        if (item.isNew) {
            if (item.columnCount < item.columns.length) {
                const extra = item.columns.length - item.columnCount;
                await batchUpdate(spreadsheetId, accessToken, [appendColumnsRequest(item.sheetId, extra)]);
                item.columnCount += extra;
            }
            await batchUpdate(
                spreadsheetId,
                accessToken,
                initialTabSetupRequests(
                    item.sheetId,
                    item.title,
                    item.columns,
                    campaignId,
                    item.form.id,
                    item.rowCount,
                ),
            );
            for (const [index, column] of item.columns.entries()) {
                columnIndex.set(column.key, index);
                headerWrites.push({
                    range: rangeForCell(item.title, 0, index),
                    values: [[column.title]],
                });
            }
            await batchUpdateValues(spreadsheetId, accessToken, headerWrites);
        } else {
            const metaCols = item.metaCols ?? new Map();
            const expectedKeys = new Set(item.columns.map((column) => column.key));
            const claimed = new Set<number>();
            const requests: unknown[] = [];

            for (const [key, info] of metaCols) {
                claimed.add(info.index);
                if (expectedKeys.has(key)) columnIndex.set(key, info.index);
                else if (info.metadataId != null) requests.push(deleteDeveloperMetadataRequest(info.metadataId));
            }

            const header = headerMap.get(item.form.id);
            const storedLayout = item.stored?.layout ?? [];
            if (header) {
                for (const column of item.columns) {
                    if (columnIndex.has(column.key)) continue;
                    const previousTitle = storedLayout.find((entry) => entry.key === column.key)?.title ?? column.title;
                    const index = header.findIndex(
                        (cell, i) => !claimed.has(i) && cellToString(cell).trim() === previousTitle,
                    );
                    if (index >= 0) {
                        claimed.add(index);
                        columnIndex.set(column.key, index);
                        requests.push(
                            createColumnMetadataRequest(item.sheetId, index, campaignId, item.form.id, column.key),
                        );
                    }
                }
            }

            let currentColumnCount = item.columnCount;
            for (const column of item.columns) {
                if (columnIndex.has(column.key)) continue;

                const adminIndices = [...columnIndex.entries()]
                    .filter(([key]) => isAdminColumnKey(key))
                    .map(([, index]) => index);
                const appendIndex = columnIndex.size > 0 ? Math.max(...columnIndex.values()) + 1 : 0;
                let target: number;
                if (column.key === TIMESTAMP_KEY) {
                    target = 0;
                } else if (isFieldColumnKey(column.key)) {
                    target = adminIndices.length ? Math.min(...adminIndices) : appendIndex;
                } else {
                    const order: readonly string[] = NON_FIELD_COLUMN_ORDER;
                    const position = order.indexOf(column.key);
                    const laterIndices =
                        position >= 0
                            ? order
                                  .slice(position + 1)
                                  .map((key) => columnIndex.get(key))
                                  .filter((index): index is number => index != null)
                            : [];
                    target = laterIndices.length ? Math.min(...laterIndices) : appendIndex;
                }

                if (target < currentColumnCount) {
                    requests.push(insertColumnRequest(item.sheetId, target));
                    currentColumnCount += 1;
                } else {
                    const extra = target - currentColumnCount + 1;
                    requests.push(appendColumnsRequest(item.sheetId, extra));
                    currentColumnCount += extra;
                }

                for (const [key, index] of columnIndex) {
                    if (index >= target) columnIndex.set(key, index + 1);
                }
                columnIndex.set(column.key, target);

                requests.push(createColumnMetadataRequest(item.sheetId, target, campaignId, item.form.id, column.key));
                requests.push(textFormatColumnRequest(item.sheetId, target));
                requests.push(headerCellStyleRequest(item.sheetId, target));
                if (column.key === STATUS_KEY) {
                    requests.push(statusValidationRequest(item.sheetId, target, item.rowCount));
                }
                if (column.hidden) requests.push(hideColumnRequest(item.sheetId, target));
                headerWrites.push({
                    range: rangeForCell(item.title, 0, target),
                    values: [[column.title]],
                });
            }

            if (requests.length > 0) await batchUpdate(spreadsheetId, accessToken, requests);
            if (headerWrites.length > 0) await batchUpdateValues(spreadsheetId, accessToken, headerWrites);
            item.columnCount = currentColumnCount;
        }

        const record = { sheetId: item.sheetId, title: item.title, layout: item.columns };
        if (item.stored) {
            if (
                item.stored.sheetId !== item.sheetId ||
                item.stored.title !== item.title ||
                JSON.stringify(item.stored.layout) !== JSON.stringify(item.columns)
            ) {
                await db
                    .update(sheetTabs)
                    .set(record)
                    .where(and(eq(sheetTabs.campaignId, campaignId), eq(sheetTabs.formId, item.form.id)));
            }
        } else {
            await db.insert(sheetTabs).values({ campaignId, formId: item.form.id, ...record });
        }

        const fieldBySlug = new Map(item.form.schema.map((field) => [field.slug, field] as const));
        tabs.push({
            formId: item.form.id,
            form: item.form,
            columns: item.columns,
            colIndex: columnIndex,
            fieldBySlug,
            sheetId: item.sheetId,
            title: item.title,
            rowCount: item.rowCount,
            columnCount: item.columnCount,
            tableId: item.stored?.tableId ?? null,
        });
    }

    return tabs;
}

async function ensureTables(
    db: Db,
    accessToken: string,
    spreadsheetId: string,
    tablesSpreadsheet: SpreadsheetMeta,
    campaignId: number,
    tabs: TabDef[],
    tabSheets: Map<number, TabSheet>,
): Promise<void> {
    const sheetsById = new Map(
        (tablesSpreadsheet.sheets ?? []).map((sheet) => [sheet.properties.sheetId, sheet] as const),
    );
    const usedNames = new Set<string>();
    for (const sheet of tablesSpreadsheet.sheets ?? []) {
        for (const table of sheet.tables ?? []) {
            if (table.name) usedNames.add(table.name.toLowerCase());
        }
    }

    for (const tab of tabs) {
        const rows = tabSheets.get(tab.formId)?.rows ?? [];
        const headerRow = rows[0] ?? [];
        const managedColumns = [...tab.colIndex.values()];
        if (managedColumns.length === 0) continue;
        const minColumn = Math.min(...managedColumns);
        const maxColumn = Math.max(...managedColumns);
        const managedKeyByColumn = new Map<number, string>();
        for (const [key, index] of tab.colIndex) managedKeyByColumn.set(index, key);

        const sheetInfo = sheetsById.get(tab.sheetId);
        const tables = sheetInfo?.tables ?? [];
        let existing = tab.tableId ? tables.find((table) => table.tableId === tab.tableId) : undefined;
        if (!existing) {
            // Recover after reconnecting or when local sync state was lost.
            existing = tables.find((table) => {
                if (!table.tableId) return false;
                const range = tableRange(table);
                return (
                    range != null &&
                    range.startRowIndex === 0 &&
                    range.startColumnIndex <= maxColumn &&
                    range.endColumnIndex >= minColumn + 1
                );
            });
            if (existing?.tableId) {
                tab.tableId = existing.tableId;
                await db
                    .update(sheetTabs)
                    .set({ tableId: existing.tableId })
                    .where(and(eq(sheetTabs.campaignId, campaignId), eq(sheetTabs.formId, tab.formId)));
            }
        }
        const existingRange = existing ? tableRange(existing) : null;

        let maxManagedRow = 0;
        for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
            const row = rows[rowIndex] ?? [];
            if (managedColumns.some((column) => cellToString(row[column]) !== "")) maxManagedRow = rowIndex;
        }
        const neededEndRow = Math.max(2, maxManagedRow + 1);

        if (!existing || !existingRange || !existing.tableId) {
            const range: TableRange = {
                sheetId: tab.sheetId,
                startRowIndex: 0,
                endRowIndex: neededEndRow,
                startColumnIndex: minColumn,
                endColumnIndex: maxColumn + 1,
            };
            const name = uniqueTableName(tab.form.title || tab.title, usedNames);
            usedNames.add(name.toLowerCase());
            const { properties } = buildTableColumnProperties({
                startColumn: range.startColumnIndex,
                endColumn: range.endColumnIndex,
                headerRow,
                managedKeyByColumn,
            });
            const response = await batchUpdate(spreadsheetId, accessToken, [addTableRequest(name, range, properties)]);
            const tableId = replyAddedTableId(response);
            await db
                .update(sheetTabs)
                .set({ tableId })
                .where(and(eq(sheetTabs.campaignId, campaignId), eq(sheetTabs.formId, tab.formId)));
            tab.tableId = tableId;
            tab.table = { tableId, name, range, columnProperties: properties, footerRows: 0 };
            continue;
        }

        const range: TableRange = {
            sheetId: tab.sheetId,
            startRowIndex: 0,
            endRowIndex: Math.max(existingRange.endRowIndex, neededEndRow),
            startColumnIndex: Math.min(existingRange.startColumnIndex, minColumn),
            endColumnIndex: Math.max(existingRange.endColumnIndex, maxColumn + 1),
        };
        const { properties, changed: propertiesChanged } = buildTableColumnProperties({
            startColumn: range.startColumnIndex,
            endColumn: range.endColumnIndex,
            headerRow,
            managedKeyByColumn,
            existing: existing.columnProperties ?? [],
            previousStartColumn: existingRange.startColumnIndex,
        });
        const rangeChanged = !sameTableRange(existingRange, range);
        if (rangeChanged || propertiesChanged) {
            const fields = [rangeChanged ? "range" : "", propertiesChanged ? "columnProperties" : ""]
                .filter(Boolean)
                .join(",");
            await batchUpdate(spreadsheetId, accessToken, [
                {
                    updateTable: {
                        table: {
                            tableId: existing.tableId,
                            ...(rangeChanged ? { range } : {}),
                            ...(propertiesChanged ? { columnProperties: properties } : {}),
                        },
                        fields,
                    },
                },
            ]);
        }
        tab.table = {
            tableId: existing.tableId,
            name: existing.name ?? tab.title,
            range,
            columnProperties: properties,
            footerRows: existing.rowsProperties?.footerColorStyle != null ? 1 : 0,
        };
    }
}

async function performSync(
    db: Db,
    campaignId: number,
    link: { spreadsheetId: string; connectionUserId: number },
    connection: { userId: number; refreshToken: string },
): Promise<{ summary: SheetRunSummary; changed: boolean }> {
    const accessToken = await getAccessToken(connection);
    const spreadsheet = await getSpreadsheet(link.spreadsheetId, accessToken);
    const timeZone = spreadsheet.properties?.timeZone || "Europe/Kyiv";

    const metadata = await searchDeveloperMetadata(link.spreadsheetId, accessToken, [
        COLUMN_METADATA_KEY,
        TAB_METADATA_KEY,
    ]);
    const { kept: activeMetadata, deleteIds } = dedupeDeveloperMetadata(metadata);
    for (let i = 0; i < deleteIds.length; i += 200) {
        await batchUpdate(
            link.spreadsheetId,
            accessToken,
            deleteIds.slice(i, i + 200).map(deleteDeveloperMetadataRequest),
        );
    }

    const campaign = await db.query.campaigns.findFirst({
        where: { id: campaignId },
        with: { profiles: { with: { form: true } } },
    });
    if (!campaign) throw new Error("Campaign not found");

    const profiles = campaign.profiles as (CampaignProfile & { form: FormRow | null })[];
    const formGroups = new Map<number, { form: FormRow; profileCount: number }>();
    for (const profile of profiles) {
        if (!profile.formId || !profile.form) continue;
        const entry = formGroups.get(profile.formId);
        if (entry) entry.profileCount += 1;
        else formGroups.set(profile.formId, { form: profile.form, profileCount: 1 });
    }

    const existingTabs = await db.select().from(sheetTabs).where(eq(sheetTabs.campaignId, campaignId));
    const tabs = await ensureLayout(
        db,
        accessToken,
        link.spreadsheetId,
        spreadsheet,
        activeMetadata,
        campaignId,
        [...formGroups.values()],
        existingTabs,
    );
    if (tabs.length === 0) {
        return {
            summary: { at: new Date().toISOString(), pushed: 0, pulled: 0, conflicts: 0, warnings: [] },
            changed: false,
        };
    }

    const rangeValues = await batchGetValues(
        link.spreadsheetId,
        accessToken,
        tabs.map((tab) => tabValuesRange(tab.title, tab.rowCount, tab.columnCount)),
    );

    const warnings: SheetWarning[] = [];
    const addWarning = (warning: SheetWarning) => {
        if (warnings.length < MAX_WARNINGS) warnings.push(warning);
    };

    const tabSheets = new Map<number, TabSheet>();
    tabs.forEach((tab, tabIndex) => {
        const rows = rangeValues[tabIndex] ?? [];
        const idColumn = tab.colIndex.get(ID_KEY);
        const canonical = new Map<number, RowEntry>();
        let lastUsedRowIndex = 0;

        for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
            const row = rows[rowIndex] ?? [];
            if (row.some((cell) => cellToString(cell) !== "")) lastUsedRowIndex = rowIndex;
            if (rowIndex === 0 || idColumn == null) continue;

            const rawId = cellToString(row[idColumn]).trim();
            if (rawId === "") continue;
            if (!/^[1-9]\d*$/.test(rawId)) {
                addWarning({ code: "unknown-row", row: rowIndex + 1, value: rawId });
                continue;
            }
            const id = Number(rawId);
            if (canonical.has(id)) {
                addWarning({ code: "unknown-row", row: rowIndex + 1, value: rawId });
                continue;
            }
            canonical.set(id, { rowIndex, id, rawId });
        }

        tabSheets.set(tab.formId, {
            tab,
            rows,
            canonical,
            appIds: new Set(),
            lastUsedRowIndex,
        });
    });

    // Column inserts done by ensureLayout may have adjusted table ranges, so
    // table metadata is read again before any row placement decisions.
    const tablesSpreadsheet = await getSpreadsheet(link.spreadsheetId, accessToken);
    await ensureTables(db, accessToken, link.spreadsheetId, tablesSpreadsheet, campaignId, tabs, tabSheets);

    const studentUser = alias(users, "sheet_student");
    const guardianUser = alias(users, "sheet_guardian");
    const appRows = (await db
        .select({
            id: applications.id,
            formId: applications.formId,
            profileId: applications.profileId,
            status: applications.status,
            notes: applications.notes,
            answers: applications.answers,
            createdAt: applications.createdAt,
            updatedAt: applications.updatedAt,
            completedAt: applicationDiagnostics.completedAt,
            studentFirstName: studentUser.firstName,
            studentLastName: studentUser.lastName,
            studentMiddleName: studentUser.middleName,
            studentBirthDate: studentUser.birthDate,
            studentPhone: studentUser.phone,
            guardianFirstName: guardianUser.firstName,
            guardianLastName: guardianUser.lastName,
            guardianMiddleName: guardianUser.middleName,
            guardianBirthDate: guardianUser.birthDate,
            guardianPhone: guardianUser.phone,
        })
        .from(applications)
        .leftJoin(applicationDiagnostics, eq(applicationDiagnostics.applicationId, applications.id))
        .leftJoin(studentUser, eq(studentUser.id, applications.studentId))
        .leftJoin(guardianUser, eq(guardianUser.id, applications.userId))
        .where(and(eq(applications.campaignId, campaignId), eq(applications.state, "submitted")))) as AppRow[];

    const profileTitle = new Map(profiles.map((profile) => [profile.id, profile.title] as const));
    const appsByTab = new Map<number, AppRow[]>();
    const campaignAppIds = new Set<number>();
    for (const app of appRows) {
        campaignAppIds.add(app.id);
        const sheet = tabSheets.get(app.formId);
        if (!sheet) continue;
        sheet.appIds.add(app.id);
        const list = appsByTab.get(app.formId);
        if (list) list.push(app);
        else appsByTab.set(app.formId, [app]);
    }

    const sortTime = (app: AppRow) => {
        const value = app.completedAt ?? app.updatedAt ?? app.createdAt ?? "";
        const time = Date.parse(value.includes("T") ? value : value.replace(" ", "T") + "Z");
        return Number.isNaN(time) ? 0 : time;
    };
    for (const list of appsByTab.values()) list.sort((a, b) => sortTime(a) - sortTime(b) || a.id - b.id);

    const baseRows = await db.select().from(sheetSyncRows).where(eq(sheetSyncRows.campaignId, campaignId));
    const baseById = new Map(baseRows.map((row) => [row.applicationId, row] as const));
    const existingConflicts = await db
        .select({ applicationId: sheetSyncConflicts.applicationId, field: sheetSyncConflicts.field })
        .from(sheetSyncConflicts)
        .where(eq(sheetSyncConflicts.campaignId, campaignId));
    const existingConflictKeys = new Set(existingConflicts.map((row) => `${row.applicationId}:${row.field}`));

    const writeMap = new Map<string, PendingWrite>();
    const queueWrite = (tab: TabDef, rowIndex: number, columnKey: string, value: string) => {
        const columnIndex = tab.colIndex.get(columnKey);
        if (columnIndex == null) return;
        writeMap.set(`${tab.sheetId}:${rowIndex}:${columnIndex}`, {
            tab,
            rowIndex,
            colIndex: columnIndex,
            value,
        });
    };

    const pendingBases: PendingBase[] = [];
    const conflictDeleteKeys = new Map<string, { applicationId: number; field: SheetEditableField }>();
    const conflictUpserts = new Map<
        string,
        { applicationId: number; field: SheetEditableField; siteValue: string; sheetValue: string }
    >();

    const deleteConflict = (applicationId: number, field: SheetEditableField) => {
        const key = `${applicationId}:${field}`;
        if (!existingConflictKeys.has(key)) return;
        existingConflictKeys.delete(key);
        conflictDeleteKeys.set(key, { applicationId, field });
    };
    const upsertConflict = (
        applicationId: number,
        field: SheetEditableField,
        siteValue: string,
        sheetValue: string,
    ) => {
        const key = `${applicationId}:${field}`;
        conflictDeleteKeys.delete(key);
        conflictUpserts.set(key, { applicationId, field, siteValue, sheetValue });
    };

    let pushedCount = 0;
    let pulledCount = 0;
    const nowIso = new Date().toISOString();

    type RowAllocator = {
        tab: TabDef;
        freeRows: number[];
        freePointer: number;
        appendCount: number;
        fallbackNextRow: number;
    };
    const rowAllocators = new Map<number, RowAllocator>();
    for (const [formId, sheet] of tabSheets) {
        const tab = sheet.tab;
        const freeRows: number[] = [];
        if (tab.table) {
            const dataEndRow = tab.table.range.endRowIndex - tab.table.footerRows;
            for (let rowIndex = tab.table.range.startRowIndex + 1; rowIndex < dataEndRow; rowIndex++) {
                const row = sheet.rows[rowIndex] ?? [];
                if (row.every((cell) => cellToString(cell) === "")) freeRows.push(rowIndex);
            }
        }
        rowAllocators.set(formId, {
            tab,
            freeRows,
            freePointer: 0,
            appendCount: 0,
            fallbackNextRow: sheet.lastUsedRowIndex + 1,
        });
    }
    const allocateRow = (allocator: RowAllocator): number => {
        if (allocator.freePointer < allocator.freeRows.length) {
            return allocator.freeRows[allocator.freePointer++];
        }
        if (allocator.tab.table) {
            const appendStart = allocator.tab.table.range.endRowIndex - allocator.tab.table.footerRows;
            return appendStart + allocator.appendCount++;
        }
        return allocator.fallbackNextRow++;
    };

    for (const [formId, sheet] of tabSheets) {
        const tab = sheet.tab;
        const apps = appsByTab.get(formId) ?? [];
        const allocator = rowAllocators.get(formId);

        for (const app of apps) {
            const base = baseById.get(app.id) ?? null;
            const entry = sheet.canonical.get(app.id);
            const answers = app.answers ?? {};

            const siteValues = new Map<string, string>();
            for (const column of tab.columns) {
                let value = "";
                if (column.key === TIMESTAMP_KEY) {
                    value =
                        base?.snapshot?.[TIMESTAMP_KEY] ??
                        formatTimestamp(app.completedAt ?? app.updatedAt ?? app.createdAt, timeZone);
                } else if (isFieldColumnKey(column.key)) {
                    const slug = column.key.slice("field:".length);
                    const field = tab.fieldBySlug.get(slug);
                    value = field ? formatAnswer(field, answers[slug]) : "";
                } else if (column.key === STUDENT_NAME_KEY) {
                    value = fullName(app.studentFirstName, app.studentLastName, app.studentMiddleName);
                } else if (column.key === STUDENT_BIRTH_DATE_KEY) {
                    value = dateOnly(app.studentBirthDate);
                } else if (column.key === STUDENT_PHONE_KEY) {
                    value = app.studentPhone ?? "";
                } else if (column.key === GUARDIAN_NAME_KEY) {
                    value = fullName(app.guardianFirstName, app.guardianLastName, app.guardianMiddleName);
                } else if (column.key === GUARDIAN_BIRTH_DATE_KEY) {
                    value = dateOnly(app.guardianBirthDate);
                } else if (column.key === GUARDIAN_PHONE_KEY) {
                    value = app.guardianPhone ?? "";
                } else if (column.key === PROFILE_KEY) {
                    value = profileTitle.get(app.profileId) ?? "";
                } else if (column.key === STATUS_KEY) {
                    value = normalizeStatus(app.status);
                } else if (column.key === NOTES_KEY) {
                    value = normalizeNotes(app.notes);
                } else if (column.key === ID_KEY) {
                    value = String(app.id);
                }
                siteValues.set(column.key, value);
            }

            if (!entry) {
                const rowIndex = allocator ? allocateRow(allocator) : sheet.lastUsedRowIndex + 1;
                for (const column of tab.columns) {
                    queueWrite(tab, rowIndex, column.key, siteValues.get(column.key) ?? "");
                }
                pushedCount += 1;
                deleteConflict(app.id, "status");
                deleteConflict(app.id, "notes");
                pendingBases.push({
                    applicationId: app.id,
                    status: siteValues.get(STATUS_KEY) ?? "",
                    notes: siteValues.get(NOTES_KEY) ?? "",
                    snapshot: Object.fromEntries(
                        tab.columns.map((column) => [column.key, siteValues.get(column.key) ?? ""]),
                    ),
                    isNew: !base,
                    changed: true,
                });
                continue;
            }

            const row = sheet.rows[entry.rowIndex] ?? [];
            let baseStatus = base?.status ?? null;
            let baseNotes = base?.notes ?? null;
            const newSnapshot: Record<string, string> = {};
            let pushed = false;
            let pulled = false;
            const previousSnapshot = base?.snapshot ?? {};

            for (const column of tab.columns) {
                const columnIndex = tab.colIndex.get(column.key);
                if (columnIndex == null) continue;
                const siteValue = siteValues.get(column.key) ?? "";

                if (column.editable) {
                    const field: SheetEditableField = column.key === STATUS_KEY ? "status" : "notes";
                    const baseValue = field === "status" ? baseStatus : baseNotes;
                    const sheetRaw = cellToString(row[columnIndex]);
                    const sheetValue = field === "status" ? normalizeStatus(sheetRaw) : normalizeNotes(sheetRaw);
                    const action = decideField(baseValue, siteValue, sheetValue);

                    if (action === "none") {
                        if (field === "status") baseStatus = siteValue;
                        else baseNotes = siteValue;
                        deleteConflict(app.id, field);
                        newSnapshot[column.key] = sheetValue;
                    } else if (action === "push") {
                        queueWrite(tab, entry.rowIndex, column.key, siteValue);
                        if (field === "status") baseStatus = siteValue;
                        else baseNotes = siteValue;
                        deleteConflict(app.id, field);
                        pushed = true;
                        newSnapshot[column.key] = siteValue;
                    } else if (action === "conflict") {
                        upsertConflict(app.id, field, siteValue, sheetValue);
                        newSnapshot[column.key] = sheetValue;
                    } else {
                        if (!isValidSheetValue(field, sheetValue, APPLICATION_STATUSES)) {
                            addWarning({
                                code: field === "status" ? "invalid-status" : "invalid-notes",
                                applicationId: app.id,
                            });
                            queueWrite(tab, entry.rowIndex, column.key, siteValue);
                            if (field === "status") baseStatus = siteValue;
                            else baseNotes = siteValue;
                            deleteConflict(app.id, field);
                            pushed = true;
                            newSnapshot[column.key] = siteValue;
                        } else {
                            const originalSite = field === "status" ? app.status : app.notes;
                            const updated = await db
                                .update(applications)
                                .set(field === "status" ? { status: sheetValue } : { notes: sheetValue })
                                .where(and(eq(applications.id, app.id), eq(applications[field], originalSite)))
                                .returning({ id: applications.id });
                            if (updated.length > 0) {
                                if (field === "status") baseStatus = sheetValue;
                                else baseNotes = sheetValue;
                                deleteConflict(app.id, field);
                                pulled = true;
                                newSnapshot[column.key] = sheetValue;
                            } else {
                                addWarning({ code: "concurrent-edit", applicationId: app.id });
                                newSnapshot[column.key] = sheetValue;
                            }
                        }
                    }
                } else {
                    const sheetValue = cellToString(row[columnIndex]);
                    if (siteValue !== sheetValue) {
                        queueWrite(tab, entry.rowIndex, column.key, siteValue);
                        pushed = true;
                        const previous = previousSnapshot[column.key];
                        if (
                            column.key !== ID_KEY &&
                            previous !== undefined &&
                            siteValue === previous &&
                            sheetValue !== previous
                        ) {
                            addWarning({ code: "readonly-edited", applicationId: app.id, column: column.key });
                        }
                    }
                    newSnapshot[column.key] = siteValue;
                }
            }

            if (pushed) pushedCount += 1;
            if (pulled) pulledCount += 1;

            const finalStatus = baseStatus ?? siteValues.get(STATUS_KEY) ?? "";
            const finalNotes = baseNotes ?? siteValues.get(NOTES_KEY) ?? "";
            const snapshotChanged = JSON.stringify(previousSnapshot) !== JSON.stringify(newSnapshot);
            const changed = !base || base.status !== finalStatus || base.notes !== finalNotes || snapshotChanged;
            if (changed) {
                pendingBases.push({
                    applicationId: app.id,
                    status: finalStatus,
                    notes: finalNotes,
                    snapshot: newSnapshot,
                    isNew: !base,
                    changed: true,
                });
            }
        }
    }

    // Applications deleted on the website lose the cells the app manages and become ordinary rows.
    const rowByAppId = new Map<number, { sheet: TabSheet; rowIndex: number }>();
    for (const sheet of tabSheets.values()) {
        for (const entry of sheet.canonical.values()) {
            if (!rowByAppId.has(entry.id)) rowByAppId.set(entry.id, { sheet, rowIndex: entry.rowIndex });
        }
    }

    const clearedRows = new Set<string>();
    const baseDeletes: number[] = [];
    for (const base of baseRows) {
        if (campaignAppIds.has(base.applicationId)) continue;
        baseDeletes.push(base.applicationId);
        const occurrence = rowByAppId.get(base.applicationId);
        if (!occurrence) continue;
        clearedRows.add(`${occurrence.sheet.tab.sheetId}:${occurrence.rowIndex}`);
        for (const column of occurrence.sheet.tab.columns) {
            queueWrite(occurrence.sheet.tab, occurrence.rowIndex, column.key, "");
        }
    }

    for (const sheet of tabSheets.values()) {
        for (const entry of sheet.canonical.values()) {
            if (clearedRows.has(`${sheet.tab.sheetId}:${entry.rowIndex}`)) continue;
            if (!sheet.appIds.has(entry.id)) {
                addWarning({ code: "unknown-row", row: entry.rowIndex + 1, value: entry.rawId });
            }
        }
    }

    // New rows go inside the table when possible, otherwise rows are inserted at
    // the table's end and the table range is extended before writing values.
    const structuralRequests: unknown[] = [];
    for (const tab of tabs) {
        const allocator = rowAllocators.get(tab.formId);
        if (tab.table && allocator && allocator.appendCount > 0) {
            const count = allocator.appendCount;
            const oldEnd = tab.table.range.endRowIndex;
            const insertIndex = oldEnd - tab.table.footerRows;
            if (insertIndex >= tab.rowCount) {
                structuralRequests.push({
                    appendDimension: { sheetId: tab.sheetId, dimension: "ROWS", length: count },
                });
            } else {
                structuralRequests.push(insertTableRowsRequest(tab.sheetId, insertIndex, count));
            }
            tab.table.range = { ...tab.table.range, endRowIndex: oldEnd + count };
            structuralRequests.push(updateTableRangeRequest(tab.table.tableId, tab.table.range));
            tab.rowCount += count;
        } else if (!tab.table) {
            let maxRowIndex = -1;
            for (const write of writeMap.values()) {
                if (write.tab.sheetId === tab.sheetId && write.rowIndex > maxRowIndex) maxRowIndex = write.rowIndex;
            }
            if (maxRowIndex >= tab.rowCount) {
                structuralRequests.push({
                    appendDimension: {
                        sheetId: tab.sheetId,
                        dimension: "ROWS",
                        length: maxRowIndex + 1 - tab.rowCount,
                    },
                });
                tab.rowCount = maxRowIndex + 1;
            }
        }
    }
    if (structuralRequests.length > 0) await batchUpdate(link.spreadsheetId, accessToken, structuralRequests);

    await batchUpdateValues(
        link.spreadsheetId,
        accessToken,
        [...writeMap.values()].map((write) => ({
            range: rangeForCell(write.tab.title, write.rowIndex, write.colIndex),
            values: [[write.value]],
        })),
    );

    for (const pending of pendingBases) {
        await db
            .insert(sheetSyncRows)
            .values({
                applicationId: pending.applicationId,
                campaignId,
                status: pending.status,
                notes: pending.notes,
                snapshot: pending.snapshot,
                syncedAt: nowIso,
            })
            .onConflictDoUpdate({
                target: sheetSyncRows.applicationId,
                set: {
                    campaignId,
                    status: pending.status,
                    notes: pending.notes,
                    snapshot: pending.snapshot,
                    syncedAt: nowIso,
                },
            });
    }

    for (const applicationId of baseDeletes) {
        await db.delete(sheetSyncRows).where(eq(sheetSyncRows.applicationId, applicationId));
    }

    for (const { applicationId, field } of conflictDeleteKeys.values()) {
        await db
            .delete(sheetSyncConflicts)
            .where(
                and(
                    eq(sheetSyncConflicts.campaignId, campaignId),
                    eq(sheetSyncConflicts.applicationId, applicationId),
                    eq(sheetSyncConflicts.field, field),
                ),
            );
    }

    for (const conflict of conflictUpserts.values()) {
        await db
            .insert(sheetSyncConflicts)
            .values({ campaignId, ...conflict, detectedAt: nowIso })
            .onConflictDoUpdate({
                target: [sheetSyncConflicts.campaignId, sheetSyncConflicts.applicationId, sheetSyncConflicts.field],
                set: {
                    siteValue: conflict.siteValue,
                    sheetValue: conflict.sheetValue,
                    detectedAt: nowIso,
                },
            });
    }

    const summary: SheetRunSummary = {
        at: nowIso,
        pushed: pushedCount,
        pulled: pulledCount,
        conflicts: conflictUpserts.size,
        warnings: warnings.slice(0, MAX_WARNINGS),
    };
    const changed = writeMap.size > 0 || pulledCount > 0 || conflictUpserts.size > 0 || baseDeletes.length > 0;

    return { summary, changed };
}

export async function syncCampaign(campaignId: number): Promise<SheetSyncResult> {
    const db = getDrizzle();
    const link = await db.query.campaignSheets.findFirst({ where: { campaignId } });
    if (!link) return { ok: false, error: "sheet.error.notConnected" };

    const connection = await db.query.googleSheetsConnections.findFirst({
        where: { userId: link.connectionUserId },
    });
    if (!connection || connection.status !== "active") return { ok: false, error: "sheet.error.revoked" };

    const owner = crypto.randomUUID();
    const now = Date.now();
    const claimed = await db
        .update(campaignSheets)
        .set({ leaseUntil: now + LEASE_MS, leaseOwner: owner })
        .where(
            and(
                eq(campaignSheets.campaignId, campaignId),
                or(isNull(campaignSheets.leaseUntil), lt(campaignSheets.leaseUntil, now)),
            ),
        )
        .returning({ campaignId: campaignSheets.campaignId });
    if (claimed.length === 0) return { ok: false, error: "sheet.error.busy" };

    try {
        for (;;) {
            // Clear pending before reading state. A website change arriving during this
            // run sets it again and is picked up by the next iteration.
            await db
                .update(campaignSheets)
                .set({ syncPending: false })
                .where(and(eq(campaignSheets.campaignId, campaignId), eq(campaignSheets.leaseOwner, owner)));

            const result = await performSync(db, campaignId, link, connection);

            const released = await db
                .update(campaignSheets)
                .set({
                    lastSyncedAt: new Date().toISOString(),
                    lastError: null,
                    lastRunSummary: result.summary,
                    leaseUntil: null,
                    leaseOwner: null,
                })
                .where(
                    and(
                        eq(campaignSheets.campaignId, campaignId),
                        eq(campaignSheets.leaseOwner, owner),
                        eq(campaignSheets.syncPending, false),
                    ),
                )
                .returning({ campaignId: campaignSheets.campaignId });

            if (released.length > 0) {
                return { ok: true, summary: result.summary, changed: result.changed };
            }

            const current = await db.query.campaignSheets.findFirst({ where: { campaignId } });
            if (!current || current.leaseOwner !== owner) {
                return { ok: true, summary: result.summary, changed: result.changed };
            }
            // A change arrived while syncing; run once more with the same lease.
        }
    } catch (error) {
        let message: string;
        if (error instanceof SheetsAuthError || error instanceof SheetsConfigError) {
            message = error.code;
            if (error instanceof SheetsAuthError) {
                await db
                    .update(googleSheetsConnections)
                    .set({ status: "revoked" })
                    .where(eq(googleSheetsConnections.userId, connection.userId));
            }
        } else {
            if (!(error instanceof SheetsApiError)) console.error("Sheet sync failed", error);
            else console.error("Sheet sync failed", error.status, error.message);
            message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
        }
        await db
            .update(campaignSheets)
            .set({ lastError: message, syncPending: false, leaseUntil: null, leaseOwner: null })
            .where(and(eq(campaignSheets.campaignId, campaignId), eq(campaignSheets.leaseOwner, owner)));
        return { ok: false, error: message };
    }
}

export async function runScheduledSheetSync(): Promise<void> {
    const db = getDrizzle();
    const links = await db.select({ campaignId: campaignSheets.campaignId }).from(campaignSheets);
    for (const { campaignId } of links) {
        try {
            const result = await syncCampaign(campaignId);
            if (!result.ok && result.error !== "sheet.error.busy") {
                logErrorEvent({
                    source: "server",
                    type: "sheet_sync_failed",
                    message: `${campaignId}:${result.error}`,
                });
            }
        } catch (error) {
            console.error("Scheduled sheet sync failed", campaignId, error);
            logErrorEvent({
                source: "server",
                type: "sheet_sync_exception",
                message: error instanceof Error ? error.message : String(error),
            });
        }
    }
}
