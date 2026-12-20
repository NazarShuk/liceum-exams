export type SheetEditableField = "status" | "notes";

export type SheetColumn = {
    key: string;
    title: string;
    editable?: boolean;
    hidden?: boolean;
};

export type SheetWarning =
    | { code: "invalid-status" | "invalid-notes" | "concurrent-edit"; applicationId: number }
    | { code: "readonly-edited"; applicationId: number; column: string }
    | { code: "unknown-row"; row: number; value?: string };

export type SheetRunSummary = {
    at: string;
    pushed: number;
    pulled: number;
    conflicts: number;
    warnings: SheetWarning[];
};

export type SheetSyncResult = { ok: true; summary: SheetRunSummary; changed: boolean } | { ok: false; error: string };

export type SheetConnectionState = {
    email: string;
    status: "active" | "revoked";
};

export type SheetConflictState = {
    id: number;
    applicationId: number;
    applicant: string | null;
    field: SheetEditableField;
    siteValue: string;
    sheetValue: string;
    detectedAt: string;
};

export type SheetState = {
    configured: boolean;
    connection: SheetConnectionState | null;
    sheet: {
        spreadsheetId: string;
        url: string;
        lastSyncedAt: string | null;
        lastError: string | null;
        syncing: boolean;
        summary: SheetRunSummary | null;
    } | null;
    conflicts: SheetConflictState[];
};
