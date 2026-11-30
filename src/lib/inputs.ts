/**
 * Normalizes free-text values coming from the browser before they are validated or stored.
 * - NFC keeps Cyrillic (and other composed characters) in a single canonical form.
 * - Invisible/control characters such as zero-width spaces are dropped.
 * - Runs of whitespace collapse to one space, so "  Ivan   Petrenko " becomes "Ivan Petrenko".
 */
const INVISIBLE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏⁠-⁯﻿]/g;

export function cleanText(value: string): string {
    return value.normalize("NFC").replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ").trim();
}

/** Cleans a single form value, leaving non-strings (e.g. files) untouched. */
export function cleanInput(value: unknown): unknown {
    return typeof value === "string" ? cleanText(value) : value;
}

/** Cleans a list of answers, dropping blanks and duplicates. */
export function cleanList(values: unknown[]): string[] {
    return [...new Set(values.map((value) => cleanText(String(value))).filter((value) => value !== ""))];
}
