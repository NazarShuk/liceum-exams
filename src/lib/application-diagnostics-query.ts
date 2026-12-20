import { gte } from "drizzle-orm";
import { getDrizzle } from "@db/drizzle";
import { applicationDiagnostics } from "@db/schema";
import { ANALYTICS_RANGES, type AnalyticsRange } from "@lib/analytics-query";

export type ApplicationFieldAverage = {
    key: string;
    label: string;
    avgMs: number;
    applications: number;
};

export type ApplicationDiagnosticsSummary = {
    completed: number;
    avgTotalMs: number;
    avgActiveMs: number;
    medianTotalMs: number;
    fields: ApplicationFieldAverage[];
};

function median(values: number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

export async function fetchApplicationDiagnostics(range: AnalyticsRange): Promise<ApplicationDiagnosticsSummary> {
    const days = ANALYTICS_RANGES[range].days;
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().replace("T", " ").slice(0, 19);
    const rows = await getDrizzle()
        .select({
            totalMs: applicationDiagnostics.totalMs,
            activeMs: applicationDiagnostics.activeMs,
            fields: applicationDiagnostics.fields,
        })
        .from(applicationDiagnostics)
        .where(gte(applicationDiagnostics.createdAt, cutoff));

    const completed = rows.length;
    let totalSum = 0;
    let activeSum = 0;
    const totals: number[] = [];
    const fieldStats = new Map<string, { label: string; totalMs: number; applications: number }>();

    for (const row of rows) {
        const total = Number(row.totalMs) || 0;
        const active = Number(row.activeMs) || 0;
        totalSum += total;
        activeSum += active;
        totals.push(total);

        const fields = Array.isArray(row.fields) ? row.fields : [];
        for (const field of fields) {
            if (!field || typeof field.key !== "string" || !field.key) continue;
            const ms = Number(field.ms) || 0;
            let stats = fieldStats.get(field.key);
            if (!stats) {
                stats = { label: field.label || field.key, totalMs: 0, applications: 0 };
                fieldStats.set(field.key, stats);
            }
            stats.totalMs += ms;
            stats.applications += 1;
        }
    }

    const fields: ApplicationFieldAverage[] = [...fieldStats.entries()]
        .map(([key, stats]) => ({
            key,
            label: stats.label || key,
            avgMs: stats.totalMs / stats.applications,
            applications: stats.applications,
        }))
        .sort((a, b) => b.avgMs - a.avgMs)
        .slice(0, 12);

    return {
        completed,
        avgTotalMs: completed ? totalSum / completed : 0,
        avgActiveMs: completed ? activeSum / completed : 0,
        medianTotalMs: median(totals),
        fields,
    };
}
