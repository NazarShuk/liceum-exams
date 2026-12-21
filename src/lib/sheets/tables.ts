import { APPLICATION_STATUSES } from "@lib/status";
import type { GridRange, SheetTable, TableColumnProperties } from "./google";
import { STATUS_KEY } from "./layout";
import { cellToString } from "./merge";

export type TableRange = {
    sheetId: number;
    startRowIndex: number;
    endRowIndex: number;
    startColumnIndex: number;
    endColumnIndex: number;
};

export type ManagedTable = {
    tableId: string;
    name: string;
    range: TableRange;
    columnProperties: TableColumnProperties[];
    /** 1 when the table has a footer row at the end of its range. */
    footerRows: number;
};

export function tableRange(table: { range?: GridRange }): TableRange | null {
    const range = table.range;
    if (
        !range ||
        range.sheetId == null ||
        range.startRowIndex == null ||
        range.endRowIndex == null ||
        range.startColumnIndex == null ||
        range.endColumnIndex == null
    ) {
        return null;
    }
    return {
        sheetId: range.sheetId,
        startRowIndex: range.startRowIndex,
        endRowIndex: range.endRowIndex,
        startColumnIndex: range.startColumnIndex,
        endColumnIndex: range.endColumnIndex,
    };
}

export function sameTableRange(a: TableRange, b: TableRange): boolean {
    return (
        a.sheetId === b.sheetId &&
        a.startRowIndex === b.startRowIndex &&
        a.endRowIndex === b.endRowIndex &&
        a.startColumnIndex === b.startColumnIndex &&
        a.endColumnIndex === b.endColumnIndex
    );
}

export function statusColumnProperty(columnIndex: number, columnName: string): TableColumnProperties {
    return {
        columnIndex,
        columnName,
        columnType: "DROPDOWN",
        dataValidationRule: {
            condition: {
                type: "ONE_OF_LIST",
                values: APPLICATION_STATUSES.map((status) => ({ userEnteredValue: status })),
            },
        },
    };
}

export function textColumnProperty(columnIndex: number, columnName: string): TableColumnProperties {
    return { columnIndex, columnName, columnType: "TEXT" };
}

/**
 * Builds table column properties for the full table width, keeping entries the
 * user or Google Sheets already configured and filling only the missing ones.
 */
export function buildTableColumnProperties(args: {
    startColumn: number;
    endColumn: number;
    headerRow: unknown[];
    managedKeyByColumn: Map<number, string>;
    existing?: TableColumnProperties[];
    previousStartColumn?: number;
}): { properties: TableColumnProperties[]; changed: boolean } {
    const { startColumn, endColumn, headerRow, managedKeyByColumn, existing = [], previousStartColumn } = args;
    const width = endColumn - startColumn;
    const shift = previousStartColumn == null ? 0 : previousStartColumn - startColumn;

    const byIndex = new Map<number, TableColumnProperties>();
    for (const property of existing) {
        const index = (property.columnIndex ?? 0) + shift;
        if (index < 0 || index >= width || byIndex.has(index)) continue;
        byIndex.set(index, { ...property, columnIndex: index });
    }

    let changed = shift !== 0 || byIndex.size < existing.length;
    for (let index = 0; index < width; index++) {
        if (byIndex.has(index)) continue;
        changed = true;
        const sheetColumn = startColumn + index;
        const name = cellToString(headerRow[sheetColumn]).trim() || `Column ${index + 1}`;
        const key = managedKeyByColumn.get(sheetColumn);
        byIndex.set(index, key === STATUS_KEY ? statusColumnProperty(index, name) : textColumnProperty(index, name));
    }

    const properties = [...byIndex.values()].sort((a, b) => (a.columnIndex ?? 0) - (b.columnIndex ?? 0));
    return { properties, changed };
}

const MAX_TABLE_NAME_LENGTH = 100;

function isReservedTableName(name: string): boolean {
    const upper = name.toUpperCase();
    if (upper === "TRUE" || upper === "FALSE") return true;
    // A1 and R1C1 notation would be parsed as cell references instead of a table.
    if (/^[A-Z]{1,3}\d+$/.test(upper)) return true;
    if (/^R\d*C\d*$/i.test(name)) return true;
    return false;
}

/** Google Sheets table names may only use letters, digits, spaces, and underscores. */
export function sanitizeTableName(base: string): string {
    let name = base
        .normalize("NFC")
        .replace(/[^\p{L}\p{N} _]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();

    if (!name) name = "Applications";
    if (!/^\p{L}/u.test(name)) name = `Table ${name}`;
    if (isReservedTableName(name)) name = `Table ${name}`;

    name = name.slice(0, MAX_TABLE_NAME_LENGTH).trim();
    return name || "Applications";
}

export function uniqueTableName(base: string, usedNames: Set<string>): string {
    const sanitized = sanitizeTableName(base);
    if (!usedNames.has(sanitized.toLowerCase())) return sanitized;
    for (let n = 2; n < 1000; n++) {
        const suffix = `_${n}`;
        const candidate = sanitized.slice(0, MAX_TABLE_NAME_LENGTH - suffix.length).trimEnd() + suffix;
        if (!usedNames.has(candidate.toLowerCase())) return candidate;
    }
    const suffix = `_${crypto.randomUUID().slice(0, 6)}`;
    return sanitized.slice(0, MAX_TABLE_NAME_LENGTH - suffix.length).trimEnd() + suffix;
}

export function addTableRequest(
    name: string,
    range: TableRange,
    columnProperties: TableColumnProperties[],
): { addTable: { table: SheetTable } } {
    return {
        addTable: {
            table: { name, range, columnProperties },
        },
    };
}

export function updateTableRangeRequest(tableId: string, range: TableRange) {
    return {
        updateTable: {
            table: { tableId, range },
            fields: "range",
        },
    };
}

export function insertTableRowsRequest(sheetId: number, startIndex: number, length: number) {
    return {
        insertDimension: {
            range: { sheetId, dimension: "ROWS", startIndex, endIndex: startIndex + length },
            inheritFromBefore: false,
        },
    };
}

export function replyAddedTableId(response: { replies?: Record<string, unknown>[] }): string {
    const reply = response.replies?.[0] as { addTable?: { table?: { tableId?: string } } } | undefined;
    const tableId = reply?.addTable?.table?.tableId;
    if (typeof tableId !== "string" || tableId === "") {
        throw new Error("Google Sheets did not return the new table id");
    }
    return tableId;
}
