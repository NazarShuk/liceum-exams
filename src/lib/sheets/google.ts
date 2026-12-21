import { env } from "cloudflare:workers";
import { decryptToken } from "./crypto";

const SHEETS_API = "https://sheets.googleapis.com/v4";

export function spreadsheetUrl(spreadsheetId: string): string {
    return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}

export type SheetGridProperties = {
    rowCount?: number;
    columnCount?: number;
    frozenRowCount?: number;
};

export type SheetProperties = {
    sheetId: number;
    title: string;
    index?: number;
    gridProperties?: SheetGridProperties;
};

export type GridRange = {
    sheetId?: number;
    startRowIndex?: number;
    endRowIndex?: number;
    startColumnIndex?: number;
    endColumnIndex?: number;
};

export type TableColumnProperties = {
    columnIndex?: number;
    columnName?: string;
    columnType?: string;
    dataValidationRule?: {
        condition?: {
            type?: string;
            values?: { userEnteredValue?: string }[];
        };
    };
};

export type SheetTable = {
    tableId?: string;
    name?: string;
    range?: GridRange;
    rowsProperties?: Record<string, unknown>;
    columnProperties?: TableColumnProperties[];
};

export type SheetInfo = {
    properties: SheetProperties;
    tables?: SheetTable[];
};

export type DeveloperMetadataLocation = {
    locationType?: string;
    sheetId?: number;
    dimensionRange?: {
        sheetId?: number;
        dimension?: "ROWS" | "COLUMNS";
        startIndex?: number;
        endIndex?: number;
    };
};

export type DeveloperMetadata = {
    metadataId?: number;
    metadataKey?: string;
    metadataValue?: string;
    location?: DeveloperMetadataLocation;
    visibility?: string;
};

export type SpreadsheetMeta = {
    spreadsheetId: string;
    properties?: {
        title?: string;
        timeZone?: string;
    };
    sheets?: SheetInfo[];
    developerMetadata?: DeveloperMetadata[];
};

export type CellValue = string | number | boolean | null;

/** Google rejected or revoked the stored grant; the admin needs to reconnect. */
export class SheetsAuthError extends Error {
    readonly code = "sheet.error.revoked";
}

export class SheetsConfigError extends Error {
    readonly code = "sheet.error.notConfigured";
}

export class SheetsApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

type TokenResponse = {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
};

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export async function getAccessToken(connection: { userId: number; refreshToken: string }): Promise<string> {
    if (!env.GOOGLE_CLIENT_SECRET) throw new SheetsConfigError("GOOGLE_CLIENT_SECRET is not configured");

    const cacheKey = `${connection.userId}:${connection.refreshToken.slice(-24)}`;
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.token;

    let refreshToken: string;
    try {
        refreshToken = await decryptToken(connection.refreshToken);
    } catch (error) {
        throw new SheetsConfigError(error instanceof Error ? error.message : "Could not decrypt Google token");
    }

    const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            client_id: env.GOOGLE_CLIENT_ID,
            client_secret: env.GOOGLE_CLIENT_SECRET,
            refresh_token: refreshToken,
            grant_type: "refresh_token",
        }),
    });
    const data = (await response.json().catch(() => ({}))) as TokenResponse;
    if (!response.ok || !data.access_token) {
        if (data.error === "invalid_grant") {
            tokenCache.delete(cacheKey);
            throw new SheetsAuthError(data.error_description || "Google access was revoked");
        }
        if (data.error === "invalid_client" || data.error === "unauthorized_client") {
            throw new SheetsConfigError(data.error_description || "Google OAuth client is not configured for Sheets");
        }
        throw new Error(`Google token refresh failed (${response.status})`);
    }

    const expiresIn = data.expires_in ?? 3600;
    tokenCache.set(cacheKey, {
        token: data.access_token,
        expiresAt: Date.now() + Math.max(60, expiresIn - 120) * 1000,
    });
    return data.access_token;
}

export async function exchangeOAuthCode(code: string, redirectUri: string) {
    if (!env.GOOGLE_CLIENT_SECRET) throw new SheetsConfigError("GOOGLE_CLIENT_SECRET is not configured");
    const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            client_id: env.GOOGLE_CLIENT_ID,
            client_secret: env.GOOGLE_CLIENT_SECRET,
            code,
            grant_type: "authorization_code",
            redirect_uri: redirectUri,
        }),
    });
    const data = (await response.json().catch(() => ({}))) as TokenResponse;
    if (!response.ok || !data.access_token) {
        throw new Error(data.error_description || data.error || `Google sign-in failed (${response.status})`);
    }
    return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
    };
}

export async function fetchGoogleEmail(accessToken: string): Promise<string> {
    const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error(`Google userinfo failed (${response.status})`);
    const data = (await response.json()) as { email?: string };
    return data.email ?? "";
}

async function api<T>(url: string, accessToken: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
        ...init,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            ...(init?.headers ?? {}),
        },
    });
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new SheetsApiError(
            `Google Sheets API error (${response.status}): ${body.slice(0, 300)}`,
            response.status,
        );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
}

export async function getSpreadsheet(spreadsheetId: string, accessToken: string): Promise<SpreadsheetMeta> {
    const fields = "properties(title,timeZone),sheets.properties,sheets.tables";
    const query = new URLSearchParams({ fields });
    return api<SpreadsheetMeta>(
        `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}?${query}`,
        accessToken,
    );
}

/**
 * Row, column, and sheet metadata are not included in `spreadsheets.get`;
 * they can only be listed through the search endpoint.
 */
export async function searchDeveloperMetadata(
    spreadsheetId: string,
    accessToken: string,
    keys: string[],
): Promise<DeveloperMetadata[]> {
    const response = await api<{ matchedDeveloperMetadata?: { developerMetadata?: DeveloperMetadata }[] }>(
        `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/developerMetadata:search`,
        accessToken,
        {
            method: "POST",
            body: JSON.stringify({
                dataFilters: keys.map((metadataKey) => ({ developerMetadataLookup: { metadataKey } })),
            }),
        },
    );
    const seen = new Set<number>();
    const result: DeveloperMetadata[] = [];
    for (const match of response.matchedDeveloperMetadata ?? []) {
        const metadata = match.developerMetadata;
        if (!metadata) continue;
        if (metadata.metadataId != null) {
            if (seen.has(metadata.metadataId)) continue;
            seen.add(metadata.metadataId);
        }
        result.push(metadata);
    }
    return result;
}

export async function createSpreadsheet(
    accessToken: string,
    title: string,
    initialSheetTitle?: string,
    timeZone = "Europe/Kyiv",
): Promise<SpreadsheetMeta> {
    return api<SpreadsheetMeta>(`${SHEETS_API}/spreadsheets`, accessToken, {
        method: "POST",
        body: JSON.stringify({
            properties: { title, timeZone },
            ...(initialSheetTitle ? { sheets: [{ properties: { title: initialSheetTitle } }] } : {}),
        }),
    });
}

export async function batchGetValues(
    spreadsheetId: string,
    accessToken: string,
    ranges: string[],
): Promise<CellValue[][][]> {
    if (ranges.length === 0) return [];
    const query = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE", majorDimension: "ROWS" });
    for (const range of ranges) query.append("ranges", range);
    const response = await api<{ valueRanges?: { values?: CellValue[][] }[] }>(
        `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`,
        accessToken,
    );
    return ranges.map((_, index) => response.valueRanges?.[index]?.values ?? []);
}

export async function batchUpdateValues(
    spreadsheetId: string,
    accessToken: string,
    data: { range: string; values: CellValue[][] }[],
): Promise<void> {
    if (data.length === 0) return;
    await api(`${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, accessToken, {
        method: "POST",
        body: JSON.stringify({ valueInputOption: "RAW", data }),
    });
}

export async function batchUpdate(
    spreadsheetId: string,
    accessToken: string,
    requests: unknown[],
): Promise<{ replies?: Record<string, unknown>[] }> {
    if (requests.length === 0) return {};
    return api(`${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, accessToken, {
        method: "POST",
        body: JSON.stringify({ requests }),
    });
}
