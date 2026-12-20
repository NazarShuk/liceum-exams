export type ApplicationFieldTiming = {
    key: string;
    label: string;
    ms: number;
    visits: number;
    interactions: number;
};

export type ApplicationDiagnostics = {
    totalMs: number;
    activeMs: number;
    sessions: number;
    startedAt: string;
    completedAt: string;
    fields: ApplicationFieldTiming[];
};

export const BUILT_IN_FIELD_KEYS = [
    "studentPicker",
    "studentlastName",
    "studentfirstName",
    "studentmiddleName",
    "studentBirthDate",
    "studentTelephone",
    "parentlastName",
    "parentfirstName",
    "parentmiddleName",
    "parentBirthDate",
    "parentTelephone",
] as const;

export const MAX_DIAGNOSTICS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_DIAGNOSTICS_PAYLOAD = 64_000;
const MAX_FIELDS = 200;
const MAX_COUNT = 1_000_000;
const MAX_LABEL_LENGTH = 120;

export function applicationFieldKeys(schema: { slug: string }[]): Set<string> {
    return new Set([...BUILT_IN_FIELD_KEYS, ...schema.map((field) => `form-${field.slug}`)]);
}

function clampInt(value: unknown, min: number, max: number): number {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return min;
    return Math.min(max, Math.max(min, number));
}

/** Validates client-supplied timing data before it is stored. Returns null when unusable. */
export function parseApplicationDiagnostics(
    raw: string | null | undefined,
    validKeys: Set<string>,
    completedAt = new Date().toISOString(),
): ApplicationDiagnostics | null {
    if (!raw || raw.length > MAX_DIAGNOSTICS_PAYLOAD) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) return null;
    const input = parsed as Record<string, unknown>;

    const completedDate = new Date(completedAt);
    const totalMs = clampInt(input.totalMs, 0, MAX_DIAGNOSTICS_MS);
    const activeMs = clampInt(input.activeMs, 0, totalMs);
    const sessions = clampInt(input.sessions, 1, 10_000);

    let startedDate = typeof input.startedAt === "string" ? new Date(input.startedAt) : null;
    if (!startedDate || Number.isNaN(startedDate.getTime()) || startedDate.getTime() > completedDate.getTime()) {
        startedDate = completedDate;
    }

    const fields: ApplicationFieldTiming[] = [];
    const seen = new Set<string>();
    if (Array.isArray(input.fields)) {
        for (const item of input.fields) {
            if (fields.length >= MAX_FIELDS) break;
            if (typeof item !== "object" || item === null) continue;
            const field = item as Record<string, unknown>;
            const key = typeof field.key === "string" ? field.key.slice(0, MAX_LABEL_LENGTH) : "";
            if (!key || !validKeys.has(key) || seen.has(key)) continue;
            seen.add(key);

            const rawLabel = typeof field.label === "string" ? field.label.replace(/\s+/g, " ").trim() : "";
            fields.push({
                key,
                label: (rawLabel || key).slice(0, MAX_LABEL_LENGTH),
                ms: clampInt(field.ms, 0, activeMs),
                visits: clampInt(field.visits, 0, MAX_COUNT),
                interactions: clampInt(field.interactions, 0, MAX_COUNT),
            });
        }
    }
    fields.sort((a, b) => b.ms - a.ms);

    return {
        totalMs,
        activeMs,
        sessions,
        startedAt: startedDate.toISOString(),
        completedAt: completedDate.toISOString(),
        fields,
    };
}
