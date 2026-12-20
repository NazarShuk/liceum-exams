export const SITE_ORIGIN = "https://liceum-exams.nshis.com";

export type SheetFieldLike = {
    slug: string;
    title: string;
    type: string;
};

/** Converts 0-based column index to an A1 column name. */
export function columnLetter(index: number): string {
    let name = "";
    let n = index + 1;
    while (n > 0) {
        const remainder = (n - 1) % 26;
        name = String.fromCharCode(65 + remainder) + name;
        n = Math.floor((n - 1) / 26);
    }
    return name;
}

/** Quotes a sheet title for use in an A1 range. */
export function quoteSheetTitle(title: string): string {
    return `'${title.replace(/'/g, "''")}'`;
}

export function rangeForCell(sheetTitle: string, rowIndex: number, columnIndex: number): string {
    return `${quoteSheetTitle(sheetTitle)}!${columnLetter(columnIndex)}${rowIndex + 1}`;
}

export function formatAnswer(field: SheetFieldLike, value: unknown): string {
    if (value == null) return "";
    if (field.type === "file") {
        if (typeof value === "object" && value !== null && "key" in value) {
            const key = (value as { key?: unknown }).key;
            if (typeof key === "string" && key !== "") {
                return `${SITE_ORIGIN}/file?key=${encodeURIComponent(key)}`;
            }
        }
        return typeof value === "string" && value !== "" ? value : "";
    }
    if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
    if (typeof value === "string") return value;
    return String(value);
}

/** Parses SQLite `CURRENT_TIMESTAMP` text (UTC without a zone marker) and ISO strings. */
export function parseDbDate(value: string | null | undefined): Date | null {
    if (!value) return null;
    const sqlite = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(value);
    const date = sqlite ? new Date(`${sqlite[1]}T${sqlite[2]}Z`) : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** Google Forms style timestamp: `YYYY-MM-DD HH:mm` in the spreadsheet's time zone. */
export function formatTimestamp(value: string | Date | null | undefined, timeZone: string): string {
    const date = value instanceof Date ? value : parseDbDate(value);
    if (!date) return "";

    let zone = timeZone || "Europe/Kyiv";
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(date);
    } catch {
        zone = "Europe/Kyiv";
    }

    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(date);
    const lookup = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
    return `${lookup("year")}-${lookup("month")}-${lookup("day")} ${lookup("hour")}:${lookup("minute")}`;
}
