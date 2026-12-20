import { env } from "cloudflare:workers";

// Analytics Engine datasets are exposed to the Analytics SQL binding under this namespace.
const DATASET = 'events.analyticsEngine."analytic_events"';

export const ANALYTICS_RANGES = {
    "1d": { interval: "INTERVAL '1' DAY", days: 1, bucket: "hour" },
    "7d": { interval: "INTERVAL '7' DAY", days: 7, bucket: "day" },
    "30d": { interval: "INTERVAL '30' DAY", days: 30, bucket: "day" },
    "90d": { interval: "INTERVAL '90' DAY", days: 90, bucket: "day" },
} as const;

export type AnalyticsRange = keyof typeof ANALYTICS_RANGES;

export const ANALYTICS_SOURCES = ["server", "client", "user", "admin"] as const;
export type AnalyticsSource = (typeof ANALYTICS_SOURCES)[number];

export type AnalyticsEvent = {
    timestamp: string;
    type: string;
    source: string;
    path: string;
    status: string;
    message: string;
    field: string;
    value: string;
    userId: string;
};

export type AnalyticsBreakdown = { name: string; count: number };

export type AnalyticsTimelinePoint = { bucket: Date; count: number };

export type AnalyticsSummary = {
    events: number;
    types: number;
    actors: number;
    adminActions: number;
};

export type AnalyticsData = {
    summary: AnalyticsSummary;
    sources: AnalyticsBreakdown[];
    topTypes: AnalyticsBreakdown[];
    timeline: AnalyticsTimelinePoint[];
    events: AnalyticsEvent[];
};

export type AnalyticsFilters = {
    range: AnalyticsRange;
    source?: AnalyticsSource | null;
    query?: string;
    page?: number;
    pageSize?: number;
};

const SEARCH_COLUMNS = ["index1", "blob1", "blob2", "blob3", "blob4", "blob5", "blob6", "blob7"];

function toNumber(value: unknown): number {
    const number = Number(value ?? 0);
    return Number.isFinite(number) ? number : 0;
}

function toString(value: unknown): string {
    return value == null ? "" : String(value);
}

function escapeLike(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export function parseAnalyticsTimestamp(value: unknown): Date | null {
    if (typeof value === "number") {
        return new Date(value < 1e12 ? value * 1000 : value);
    }
    if (typeof value !== "string" || !value.trim()) return null;
    const text = value.trim();
    // Analytics Engine returns UTC datetimes without a timezone suffix.
    const iso = text.includes("T") ? text : `${text.replace(" ", "T")}Z`;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? null : date;
}

export function parseAnalyticsRange(value: string | null | undefined): AnalyticsRange {
    return value && Object.hasOwn(ANALYTICS_RANGES, value) ? (value as AnalyticsRange) : "7d";
}

export function parseAnalyticsSource(value: string | null | undefined): AnalyticsSource | null {
    return value && (ANALYTICS_SOURCES as readonly string[]).includes(value) ? (value as AnalyticsSource) : null;
}

function buildWhere(filters: AnalyticsFilters, params: Record<string, string>): string {
    const config = ANALYTICS_RANGES[filters.range];
    const conditions = [`timestamp >= NOW() - ${config.interval}`];

    if (filters.source) {
        conditions.push("blob1 = $source");
        params.source = filters.source;
    }

    const query = filters.query?.trim();
    if (query) {
        const pattern = `%${escapeLike(query)}%`;
        const searchConditions = SEARCH_COLUMNS.map((column, index) => {
            const key = `search${index}`;
            params[key] = pattern;
            return `${column} ILIKE $${key}`;
        });
        conditions.push(`(${searchConditions.join(" OR ")})`);
    }

    return conditions.join(" AND ");
}

function floorToBucket(date: Date, unit: "hour" | "day"): Date {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const day = date.getUTCDate();
    return unit === "hour"
        ? new Date(Date.UTC(year, month, day, date.getUTCHours()))
        : new Date(Date.UTC(year, month, day));
}

export async function fetchAnalytics(filters: AnalyticsFilters): Promise<AnalyticsData> {
    const analytics = env.ANALYTICS_SQL;
    if (!analytics) throw new Error("Analytics SQL binding is not configured");

    const config = ANALYTICS_RANGES[filters.range];
    const params: Record<string, string> = {};
    const where = buildWhere(filters, params);
    const bucketUnit = config.bucket === "hour" ? "HOUR" : "DAY";
    const pageSize = Math.min(Math.max(Math.trunc(filters.pageSize ?? 50), 1), 200);
    const page = Math.max(Math.trunc(filters.page ?? 1), 1);
    const offset = (page - 1) * pageSize;

    const [summaryResult, actorsResult, sourcesResult, typesResult, timelineResult, eventsResult] = await Promise.all([
        analytics.query<{ events: unknown; types: unknown; admin_actions: unknown }>({
            query: `
                SELECT
                    count() AS events,
                    count(DISTINCT index1) AS types,
                    countIf(blob1 = 'admin') AS admin_actions
                FROM ${DATASET}
                WHERE ${where}
            `,
            params: { ...params },
        }),
        analytics.query<{ actors: unknown }>({
            query: `
                SELECT count(DISTINCT blob7) AS actors
                FROM ${DATASET}
                WHERE ${where} AND blob7 != ''
            `,
            params: { ...params },
        }),
        analytics.query<{ name: unknown; total: unknown }>({
            query: `
                SELECT blob1 AS name, count() AS total
                FROM ${DATASET}
                WHERE ${where}
                GROUP BY blob1
                ORDER BY total DESC
                LIMIT 10
            `,
            params: { ...params },
        }),
        analytics.query<{ name: unknown; total: unknown }>({
            query: `
                SELECT index1 AS name, count() AS total
                FROM ${DATASET}
                WHERE ${where}
                GROUP BY index1
                ORDER BY total DESC
                LIMIT 10
            `,
            params: { ...params },
        }),
        analytics.query<{ bucket: unknown; total: unknown }>({
            query: `
                SELECT toStartOfInterval(timestamp, INTERVAL '1' ${bucketUnit}) AS bucket, count() AS total
                FROM ${DATASET}
                WHERE ${where}
                GROUP BY bucket
                ORDER BY bucket ASC
                LIMIT 400
            `,
            params: { ...params },
        }),
        analytics.query<{
            timestamp: unknown;
            type: unknown;
            source: unknown;
            path: unknown;
            status: unknown;
            message: unknown;
            field: unknown;
            value: unknown;
            user_id: unknown;
        }>({
            query: `
                SELECT
                    timestamp,
                    index1 AS type,
                    blob1 AS source,
                    blob2 AS path,
                    blob3 AS status,
                    blob4 AS message,
                    blob5 AS field,
                    blob6 AS value,
                    blob7 AS user_id
                FROM ${DATASET}
                WHERE ${where}
                ORDER BY timestamp DESC
                LIMIT ${pageSize} OFFSET ${offset}
            `,
            params: { ...params },
        }),
    ]);

    const summaryRow = summaryResult.data[0];
    const summary: AnalyticsSummary = {
        events: toNumber(summaryRow?.events),
        types: toNumber(summaryRow?.types),
        actors: toNumber(actorsResult.data[0]?.actors),
        adminActions: toNumber(summaryRow?.admin_actions),
    };

    const sources: AnalyticsBreakdown[] = sourcesResult.data.map((row) => ({
        name: toString(row.name),
        count: toNumber(row.total),
    }));

    const topTypes: AnalyticsBreakdown[] = typesResult.data.map((row) => ({
        name: toString(row.name),
        count: toNumber(row.total),
    }));

    const counts = new Map<number, number>();
    for (const row of timelineResult.data) {
        const bucket = parseAnalyticsTimestamp(row.bucket);
        if (!bucket) continue;
        const key = floorToBucket(bucket, config.bucket).getTime();
        counts.set(key, (counts.get(key) ?? 0) + toNumber(row.total));
    }

    const timeline: AnalyticsTimelinePoint[] = [];
    const now = new Date();
    const start = floorToBucket(new Date(now.getTime() - config.days * 24 * 60 * 60 * 1000), config.bucket);
    const end = floorToBucket(now, config.bucket);
    for (
        let cursor = start;
        cursor.getTime() <= end.getTime() && timeline.length < 400;
        cursor =
            config.bucket === "hour"
                ? new Date(cursor.getTime() + 60 * 60 * 1000)
                : new Date(cursor.getTime() + 24 * 60 * 60 * 1000)
    ) {
        timeline.push({ bucket: new Date(cursor), count: counts.get(cursor.getTime()) ?? 0 });
    }

    const events: AnalyticsEvent[] = eventsResult.data.map((row) => ({
        timestamp: toString(row.timestamp),
        type: toString(row.type),
        source: toString(row.source),
        path: toString(row.path),
        status: toString(row.status),
        message: toString(row.message),
        field: toString(row.field),
        value: toString(row.value),
        userId: toString(row.user_id),
    }));

    return { summary, sources, topTypes, timeline, events };
}
