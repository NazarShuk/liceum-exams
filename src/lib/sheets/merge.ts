import type { SheetEditableField } from "./types";

export type FieldMergeAction = "none" | "push" | "pull" | "conflict";

export const MAX_NOTES_LENGTH = 5000;

/**
 * Decides what to do with one editable cell. `base` is the value both sides
 * agreed on after the previous sync, or null when the row is new to the sheet.
 */
export function decideField(base: string | null, siteValue: string, sheetValue: string): FieldMergeAction {
    if (siteValue === sheetValue) return "none";
    if (base === null) return "push";

    const siteChanged = siteValue !== base;
    const sheetChanged = sheetValue !== base;
    if (sheetChanged && !siteChanged) return "pull";
    if (siteChanged && !sheetChanged) return "push";
    return "conflict";
}

export function normalizeStatus(value: unknown): string {
    return cellToString(value).trim();
}

export function normalizeNotes(value: unknown): string {
    return cellToString(value).replace(/\r\n?/g, "\n");
}

export function cellToString(value: unknown): string {
    if (value == null) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return String(value);
}

export function isValidSheetValue(field: SheetEditableField, value: string, statuses: readonly string[]): boolean {
    if (field === "status") return statuses.includes(value);
    return value.length <= MAX_NOTES_LENGTH;
}
