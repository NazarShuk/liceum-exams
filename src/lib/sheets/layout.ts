import { APPLICATION_STATUSES } from "@lib/status";
import type { DeveloperMetadata } from "./google";
import { columnLetter, quoteSheetTitle } from "./format";
import type { SheetColumn } from "./types";

export const COLUMN_METADATA_KEY = "liceum_exams_column";
export const TAB_METADATA_KEY = "liceum_exams_tab";
/** Title of the placeholder tab in spreadsheets created by the app, renamed on first sync. */
export const INITIAL_SHEET_TITLE = "Liceum sync";

export const TIMESTAMP_KEY = "timestamp";
export const STUDENT_NAME_KEY = "student:name";
export const STUDENT_BIRTH_DATE_KEY = "student:birthDate";
export const STUDENT_PHONE_KEY = "student:phone";
export const GUARDIAN_NAME_KEY = "guardian:name";
export const GUARDIAN_BIRTH_DATE_KEY = "guardian:birthDate";
export const GUARDIAN_PHONE_KEY = "guardian:phone";
export const PROFILE_KEY = "profile";
export const STATUS_KEY = "status";
export const NOTES_KEY = "notes";
export const ID_KEY = "id";

/** Managed columns after the form answers, in the order they appear in a tab. */
export const NON_FIELD_COLUMN_ORDER = [
    STUDENT_NAME_KEY,
    STUDENT_BIRTH_DATE_KEY,
    STUDENT_PHONE_KEY,
    GUARDIAN_NAME_KEY,
    GUARDIAN_BIRTH_DATE_KEY,
    GUARDIAN_PHONE_KEY,
    PROFILE_KEY,
    STATUS_KEY,
    NOTES_KEY,
    ID_KEY,
] as const;

const ADMIN_KEYS = new Set<string>(NON_FIELD_COLUMN_ORDER);

export function fieldColumnKey(slug: string): string {
    return `field:${slug}`;
}

export function isFieldColumnKey(key: string): boolean {
    return key.startsWith("field:");
}

export function isAdminColumnKey(key: string): boolean {
    return ADMIN_KEYS.has(key);
}

export function expectedColumns(
    form: { schema: { slug: string; title: string }[] },
    includeProfile: boolean,
): SheetColumn[] {
    const columns: SheetColumn[] = [
        { key: TIMESTAMP_KEY, title: "Timestamp" },
        ...form.schema.map((field) => ({
            key: fieldColumnKey(field.slug),
            title: field.title.trim() || field.slug,
        })),
    ];
    columns.push(
        { key: STUDENT_NAME_KEY, title: "Student" },
        { key: STUDENT_BIRTH_DATE_KEY, title: "Student date of birth" },
        { key: STUDENT_PHONE_KEY, title: "Student phone" },
        { key: GUARDIAN_NAME_KEY, title: "Guardian" },
        { key: GUARDIAN_BIRTH_DATE_KEY, title: "Guardian date of birth" },
        { key: GUARDIAN_PHONE_KEY, title: "Guardian phone" },
    );
    if (includeProfile) columns.push({ key: PROFILE_KEY, title: "Profile" });
    columns.push({ key: STATUS_KEY, title: "Status", editable: true });
    columns.push({ key: NOTES_KEY, title: "Notes", editable: true });
    columns.push({ key: ID_KEY, title: "Application ID", hidden: true });
    return columns;
}

export function columnMetadataValue(campaignId: number, formId: number, key: string): string {
    return JSON.stringify([campaignId, formId, key]);
}

export function parseColumnMetadata(
    value: string | undefined,
): { campaignId: number; formId: number; key: string } | null {
    if (!value) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        if (
            Array.isArray(parsed) &&
            typeof parsed[0] === "number" &&
            typeof parsed[1] === "number" &&
            typeof parsed[2] === "string"
        ) {
            return { campaignId: parsed[0], formId: parsed[1], key: parsed[2] };
        }
    } catch {
        // not our metadata
    }
    return null;
}

export function tabMetadataValue(campaignId: number, formId: number): string {
    return JSON.stringify([campaignId, formId]);
}

export function parseTabMetadata(value: string | undefined): { campaignId: number; formId: number } | null {
    if (!value) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed) && typeof parsed[0] === "number" && typeof parsed[1] === "number") {
            return { campaignId: parsed[0], formId: parsed[1] };
        }
    } catch {
        // not our metadata
    }
    return null;
}

/** Column metadata belonging to this sheet, one entry per key (lowest index wins). */
export function columnMetadataForSheet(
    metadata: DeveloperMetadata[],
    sheetId: number,
    campaignId: number,
    formId: number,
): Map<string, { metadataId?: number; index: number }> {
    const result = new Map<string, { metadataId?: number; index: number }>();
    for (const entry of metadata) {
        if (entry.metadataKey !== COLUMN_METADATA_KEY) continue;
        const range = entry.location?.dimensionRange;
        if (!range || range.sheetId !== sheetId || range.dimension !== "COLUMNS") continue;
        if (typeof range.startIndex !== "number" || range.endIndex !== range.startIndex + 1) continue;
        const parsed = parseColumnMetadata(entry.metadataValue);
        if (!parsed || parsed.campaignId !== campaignId || parsed.formId !== formId) continue;
        const existing = result.get(parsed.key);
        if (!existing || range.startIndex < existing.index) {
            result.set(parsed.key, { metadataId: entry.metadataId, index: range.startIndex });
        }
    }
    return result;
}

export function sanitizeTabTitle(title: string): string {
    const cleaned = title
        .replace(/[[\]*?/\\:]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 90);
    return cleaned || "Form";
}

export function uniqueTabTitle(base: string, existingTitles: string[]): string {
    const taken = new Set(existingTitles.map((title) => title.toLowerCase()));
    const sanitized = sanitizeTabTitle(base);
    if (!taken.has(sanitized.toLowerCase())) return sanitized;
    for (let n = 2; n < 1000; n++) {
        const suffix = ` (${n})`;
        const candidate = sanitized.slice(0, 100 - suffix.length) + suffix;
        if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return sanitized.slice(0, 90) + " " + crypto.randomUUID().slice(0, 6);
}

export function tabValuesRange(title: string, rowCount: number, columnCount: number): string {
    const lastColumn = columnLetter(Math.max(0, columnCount - 1));
    return `${quoteSheetTitle(title)}!A1:${lastColumn}${Math.max(1, rowCount)}`;
}

export function createTabMetadataRequest(sheetId: number, campaignId: number, formId: number) {
    return {
        createDeveloperMetadata: {
            developerMetadata: {
                metadataKey: TAB_METADATA_KEY,
                metadataValue: tabMetadataValue(campaignId, formId),
                location: { sheetId },
                visibility: "DOCUMENT",
            },
        },
    };
}

export function createColumnMetadataRequest(
    sheetId: number,
    index: number,
    campaignId: number,
    formId: number,
    key: string,
) {
    return {
        createDeveloperMetadata: {
            developerMetadata: {
                metadataKey: COLUMN_METADATA_KEY,
                metadataValue: columnMetadataValue(campaignId, formId, key),
                location: {
                    dimensionRange: {
                        sheetId,
                        dimension: "COLUMNS",
                        startIndex: index,
                        endIndex: index + 1,
                    },
                },
                visibility: "DOCUMENT",
            },
        },
    };
}

export function deleteDeveloperMetadataRequest(metadataId: number) {
    return {
        deleteDeveloperMetadata: {
            dataFilter: { developerMetadataLookup: { metadataId } },
        },
    };
}

export function insertColumnRequest(sheetId: number, index: number, inheritFromBefore = false) {
    return {
        insertDimension: {
            range: { sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1 },
            inheritFromBefore,
        },
    };
}

export function appendColumnsRequest(sheetId: number, length: number) {
    return { appendDimension: { sheetId, dimension: "COLUMNS", length } };
}

export function appendRowsRequest(sheetId: number, length: number) {
    return { appendDimension: { sheetId, dimension: "ROWS", length } };
}

export function textFormatColumnRequest(sheetId: number, index: number) {
    return {
        repeatCell: {
            range: { sheetId, startColumnIndex: index, endColumnIndex: index + 1 },
            cell: { userEnteredFormat: { numberFormat: { type: "TEXT" } } },
            fields: "userEnteredFormat.numberFormat",
        },
    };
}

export function headerCellStyleRequest(sheetId: number, index: number) {
    return {
        repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: index, endColumnIndex: index + 1 },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: "userEnteredFormat.textFormat.bold",
        },
    };
}

export function headerStyleRequest(sheetId: number, columnCount: number) {
    return {
        repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: columnCount },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: "userEnteredFormat.textFormat.bold",
        },
    };
}

export function hideColumnRequest(sheetId: number, index: number) {
    return {
        updateDimensionProperties: {
            range: { sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1 },
            properties: { hiddenByUser: true },
            fields: "hiddenByUser",
        },
    };
}

export function statusValidationRequest(sheetId: number, index: number, rowCount: number) {
    return {
        setDataValidation: {
            range: {
                sheetId,
                startRowIndex: 1,
                endRowIndex: rowCount,
                startColumnIndex: index,
                endColumnIndex: index + 1,
            },
            rule: {
                condition: {
                    type: "ONE_OF_LIST",
                    values: APPLICATION_STATUSES.map((status) => ({ userEnteredValue: status })),
                },
                showCustomUi: true,
                strict: true,
            },
        },
    };
}

/** Requests applied when a managed tab is first created. */
export function initialTabSetupRequests(
    sheetId: number,
    title: string,
    columns: SheetColumn[],
    campaignId: number,
    formId: number,
    rowCount: number,
): unknown[] {
    const requests: unknown[] = [
        {
            updateSheetProperties: {
                properties: { sheetId, title, gridProperties: { frozenRowCount: 1 } },
                fields: "title,gridProperties.frozenRowCount",
            },
        },
        createTabMetadataRequest(sheetId, campaignId, formId),
    ];
    columns.forEach((column, index) => {
        requests.push(createColumnMetadataRequest(sheetId, index, campaignId, formId, column.key));
        requests.push(textFormatColumnRequest(sheetId, index));
        if (column.key === STATUS_KEY) requests.push(statusValidationRequest(sheetId, index, rowCount));
        if (column.hidden) requests.push(hideColumnRequest(sheetId, index));
    });
    requests.push(headerStyleRequest(sheetId, columns.length));
    return requests;
}
