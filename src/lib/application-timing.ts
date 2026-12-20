import type { ApplicationDiagnostics, ApplicationFieldTiming } from "@lib/application-diagnostics";

// A gap longer than this without any user input is no longer counted as active time.
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const SAVE_INTERVAL_MS = 5_000;
const STALE_STATE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TOTAL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_COUNT = 1_000_000;

type StoredField = { ms: number; visits: number; interactions: number };

type StoredState = {
    v: 1;
    startedAt: string;
    updatedAt: number;
    totalMs: number;
    activeMs: number;
    sessions: number;
    fields: Record<string, StoredField>;
};

export type ApplicationTimingOptions = {
    storageKey: string;
    root: HTMLElement;
    fieldKeyOf: (target: EventTarget | null) => string | null;
    fieldLabelOf: (key: string) => string;
    idleTimeoutMs?: number;
};

export type ApplicationTiming = {
    snapshot: () => ApplicationDiagnostics;
    complete: () => void;
    destroy: () => void;
};

function clampNumber(value: unknown, min: number, max: number): number {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    return Math.min(max, Math.max(min, number));
}

function freshState(nowMs: number): StoredState {
    return {
        v: 1,
        startedAt: new Date(nowMs).toISOString(),
        updatedAt: nowMs,
        totalMs: 0,
        activeMs: 0,
        sessions: 0,
        fields: {},
    };
}

function loadState(storageKey: string, nowMs: number): StoredState {
    try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return freshState(nowMs);
        const parsed = JSON.parse(raw) as Partial<StoredState>;
        if (
            !parsed ||
            parsed.v !== 1 ||
            typeof parsed.startedAt !== "string" ||
            Number.isNaN(new Date(parsed.startedAt).getTime()) ||
            typeof parsed.updatedAt !== "number" ||
            nowMs - parsed.updatedAt > STALE_STATE_MS
        ) {
            return freshState(nowMs);
        }

        const fields: Record<string, StoredField> = {};
        if (parsed.fields && typeof parsed.fields === "object") {
            for (const [key, value] of Object.entries(parsed.fields)) {
                if (!value || typeof value !== "object") continue;
                const field = value as Partial<StoredField>;
                fields[key] = {
                    ms: clampNumber(field.ms, 0, MAX_TOTAL_MS),
                    visits: clampNumber(field.visits, 0, MAX_COUNT),
                    interactions: clampNumber(field.interactions, 0, MAX_COUNT),
                };
            }
        }
        const totalMs = clampNumber(parsed.totalMs, 0, MAX_TOTAL_MS);
        const activeMs = clampNumber(parsed.activeMs, 0, totalMs);
        return {
            v: 1,
            startedAt: parsed.startedAt,
            updatedAt: parsed.updatedAt,
            totalMs,
            activeMs,
            sessions: clampNumber(parsed.sessions, 0, 10_000),
            fields,
        };
    } catch {
        return freshState(nowMs);
    }
}

export function createApplicationTiming(options: ApplicationTimingOptions): ApplicationTiming {
    const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    const { storageKey, root } = options;
    const startMs = Date.now();
    const state = loadState(storageKey, startMs);
    state.sessions = Math.min(state.sessions + 1, 10_000);

    let lastTick = startMs;
    let lastActivity = startMs;
    let currentField: string | null = null;
    let stopped = false;
    let engaged = isEngaged();

    function ensureField(key: string): StoredField {
        let field = state.fields[key];
        if (!field) {
            field = { ms: 0, visits: 0, interactions: 0 };
            state.fields[key] = field;
        }
        return field;
    }

    function isEngaged(): boolean {
        return document.visibilityState === "visible" && document.hasFocus();
    }

    function tick(now = Date.now()) {
        if (stopped) return;
        const start = lastTick;
        if (now <= start) {
            if (now < start) lastTick = now;
            return;
        }
        lastTick = now;

        const delta = now - start;
        state.totalMs = Math.min(MAX_TOTAL_MS, state.totalMs + delta);

        if (!engaged) return;
        // Only the part of the interval before the idle cutoff counts as active.
        const activeEnd = Math.min(now, lastActivity + idleTimeoutMs);
        const activeStart = Math.max(start, lastActivity);
        const activeDelta = Math.max(0, activeEnd - activeStart);
        if (activeDelta <= 0) return;

        state.activeMs = Math.min(state.totalMs, state.activeMs + activeDelta);
        if (currentField) ensureField(currentField).ms += activeDelta;
    }

    function save() {
        if (stopped) return;
        state.updatedAt = Date.now();
        try {
            localStorage.setItem(storageKey, JSON.stringify(state));
        } catch {
            // storage can be unavailable (private mode, quota); timing still works in memory
        }
    }

    function onActivity() {
        const now = Date.now();
        tick(now);
        lastActivity = now;
    }

    function onFocusIn(event: FocusEvent) {
        const key = options.fieldKeyOf(event.target);
        if (!key || key === currentField) return;
        const now = Date.now();
        tick(now);
        currentField = key;
        ensureField(key).visits += 1;
        lastActivity = now;
    }

    function onFocusOut(event: FocusEvent) {
        if (!currentField) return;
        if (options.fieldKeyOf(event.relatedTarget) === currentField) return;
        tick();
        currentField = null;
    }

    function onValueEvent(event: Event) {
        // `change` on text-like inputs duplicates the `input` event fired while typing.
        if (event.type === "change") {
            if (!(event.target instanceof HTMLInputElement) || event.target.type !== "file") return;
        }
        const key = options.fieldKeyOf(event.target);
        if (!key) return;
        ensureField(key).interactions += 1;
    }

    function onStateChange() {
        // The event fires after the state changed, so tick with the previous state first.
        tick();
        engaged = isEngaged();
        if (document.visibilityState !== "visible") save();
    }

    function onPageHide() {
        tick();
        save();
    }

    const activityEvents = ["pointerdown", "keydown", "touchstart", "scroll", "input", "change", "focusin"] as const;
    for (const name of activityEvents) {
        document.addEventListener(name, onActivity, { capture: true, passive: true });
    }
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    root.addEventListener("input", onValueEvent);
    root.addEventListener("change", onValueEvent);
    document.addEventListener("visibilitychange", onStateChange);
    window.addEventListener("blur", onStateChange);
    window.addEventListener("focus", onStateChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);

    const interval = window.setInterval(() => {
        tick();
        save();
    }, SAVE_INTERVAL_MS);

    function cleanup() {
        window.clearInterval(interval);
        for (const name of activityEvents) {
            document.removeEventListener(name, onActivity, { capture: true });
        }
        root.removeEventListener("focusin", onFocusIn);
        root.removeEventListener("focusout", onFocusOut);
        root.removeEventListener("input", onValueEvent);
        root.removeEventListener("change", onValueEvent);
        document.removeEventListener("visibilitychange", onStateChange);
        window.removeEventListener("blur", onStateChange);
        window.removeEventListener("focus", onStateChange);
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("beforeunload", onPageHide);
    }

    function snapshot(): ApplicationDiagnostics {
        const now = Date.now();
        tick(now);
        const fields: ApplicationFieldTiming[] = Object.entries(state.fields)
            .map(([key, field]) => ({
                key,
                label: options.fieldLabelOf(key),
                ms: Math.round(field.ms),
                visits: field.visits,
                interactions: field.interactions,
            }))
            .sort((a, b) => b.ms - a.ms);
        return {
            totalMs: Math.round(state.totalMs),
            activeMs: Math.round(Math.min(state.activeMs, state.totalMs)),
            sessions: state.sessions,
            startedAt: state.startedAt,
            completedAt: new Date(now).toISOString(),
            fields,
        };
    }

    function complete() {
        if (stopped) return;
        stopped = true;
        cleanup();
        try {
            localStorage.removeItem(storageKey);
        } catch {
            // ignore storage failures
        }
    }

    function destroy() {
        if (stopped) return;
        tick();
        save();
        stopped = true;
        cleanup();
    }

    return { snapshot, complete, destroy };
}
