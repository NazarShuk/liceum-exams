<script lang="ts">
    import { actions } from "astro:actions";
    import { onDestroy, onMount, tick } from "svelte";
    import type { Locale } from "@i18n/config";
    import { translate, translateMessage } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";
    import type { SheetState, SheetWarning } from "@lib/sheets/types";

    const {
        campaignId,
        locale,
        onClose,
        onLinkedChange,
    }: {
        campaignId: number;
        locale: Locale;
        onClose: () => void;
        onLinkedChange: (url: string | null) => void;
    } = $props();
    const t = (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params);

    type SheetActionResult = { data?: SheetState; error?: { message?: string } | null };

    let state = $state<SheetState | null>(null);
    let loading = $state(true);
    let busy = $state<string | null>(null);
    let errorMessage = $state("");
    let banner = $state("");
    let attachUrl = $state("");
    let dialogElement = $state<HTMLDivElement>();
    let opener: HTMLElement | null = null;

    const oauthStartUrl = () => `/api/google/sheets?start=1&campaign=${campaignId}`;

    function formatDate(value: string) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return value;
        return date.toLocaleString(locale === "uk" ? "uk-UA" : "en-GB", {
            dateStyle: "medium",
            timeStyle: "short",
        });
    }

    function warningText(warning: SheetWarning) {
        if (warning.code === "unknown-row") {
            return t("sheet.warning.unknown-row", { row: warning.row });
        }
        return t(`sheet.warning.${warning.code}` as MessageKey, { id: warning.applicationId });
    }

    async function init() {
        const url = new URL(window.location.href);
        if (url.searchParams.get("sheet") === "connected") banner = t("sheet.connected");
        const sheetError = url.searchParams.get("sheetError");
        if (sheetError === "notConfigured") errorMessage = t("sheet.notConfigured");
        else if (sheetError) errorMessage = t("sheet.oauthError");
        if (sheetError || url.searchParams.has("sheet")) {
            url.searchParams.delete("sheet");
            url.searchParams.delete("sheetError");
            window.history.replaceState(null, "", url.toString());
        }
        await load();
        await tick();
        dialogElement?.focus();
    }

    onMount(() => {
        opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        void init();
    });

    onDestroy(() => {
        if (opener?.isConnected) opener.focus();
    });

    function focusableElements(): HTMLElement[] {
        if (!dialogElement) return [];
        return [
            ...dialogElement.querySelectorAll<HTMLElement>(
                'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
        ].filter((element) => element.offsetParent !== null);
    }

    function handleKeydown(event: KeyboardEvent) {
        if (event.key === "Escape") {
            if (busy === null) {
                event.preventDefault();
                onClose();
            }
            return;
        }
        if (event.key !== "Tab") return;
        const items = focusableElements();
        if (items.length === 0) {
            event.preventDefault();
            dialogElement?.focus();
            return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey) {
            if (document.activeElement === first || document.activeElement === dialogElement) {
                event.preventDefault();
                last.focus();
            }
        } else if (document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    async function load() {
        loading = true;
        try {
            const result = await actions.getSheetState({ campaignId });
            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message) || t("sheet.genericError");
            } else {
                state = result.data;
            }
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("sheet.genericError");
        } finally {
            loading = false;
        }
    }

    async function run(key: string, action: () => Promise<SheetActionResult>): Promise<boolean> {
        if (busy) return false;
        busy = key;
        errorMessage = "";
        try {
            const result = await action();
            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message) || t("sheet.genericError");
                return false;
            }
            if (result.data) state = result.data;
            banner = "";
            return true;
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("sheet.genericError");
            return false;
        } finally {
            busy = null;
        }
    }

    async function createSheet() {
        const success = await run("create", () => actions.createSheet({ campaignId }));
        if (success && state?.sheet) {
            onLinkedChange(state.sheet.url);
            if (!state.sheet.lastError) onClose();
        }
    }

    async function attachSheet() {
        if (!attachUrl.trim()) return;
        const success = await run("attach", () => actions.attachSheet({ campaignId, url: attachUrl }));
        if (success && state?.sheet) {
            onLinkedChange(state.sheet.url);
            if (!state.sheet.lastError) onClose();
        }
    }

    async function disconnectSheet() {
        if (!window.confirm(t("sheet.disconnectConfirm"))) return;
        const success = await run("disconnect", () => actions.disconnectSheet({ campaignId }));
        if (success) {
            onLinkedChange(null);
            onClose();
        }
    }

    function syncNow() {
        return run("sync", () => actions.syncSheetNow({ campaignId }));
    }

    function resolveConflict(conflictId: number, choice: "site" | "sheet") {
        return run(`conflict-${conflictId}`, () => actions.resolveSheetConflict({ conflictId, choice }));
    }
</script>

<svelte:window onkeydown={handleKeydown} />

<div
    class="modal-backdrop z-60"
    role="presentation"
    onclick={(event) => {
        if (event.target === event.currentTarget && busy === null) onClose();
    }}
>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
        class="modal-panel max-h-[calc(100svh-2.5rem)] max-w-lg gap-3 overflow-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-modal-title"
        bind:this={dialogElement}
        onclick={(event) => event.stopPropagation()}
        tabindex="-1"
    >
        <div class="flex items-center justify-between gap-3">
            <h4 id="sheet-modal-title">{t("sheet.title")}</h4>
            <button
                type="button"
                class="icon-button -mr-2 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={t("common.close")}
                disabled={busy !== null}
                onclick={onClose}
            >
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
        </div>

        {#if loading}
            <p class="text-sm text-black/60">{t("common.loading")}</p>
        {:else if !state}
            <p class="text-diia-red text-sm" role="alert">
                {errorMessage || t("sheet.genericError")}
            </p>
        {:else}
            {#if banner}
                <p class="text-diia-green text-sm" role="status">{banner}</p>
            {/if}
            {#if errorMessage && state.configured}
                <p class="text-diia-red text-sm" role="alert">{errorMessage}</p>
            {/if}

            {#if !state.configured}
                <p class="text-sm text-black/70">{t("sheet.notConfigured")}</p>
            {:else if !state.sheet}
                {#if !state.connection || state.connection.status !== "active"}
                    <p class="text-sm text-black/70">
                        {state.connection ? t("sheet.revoked") : t("sheet.connectPrompt")}
                    </p>
                    <div class="flex justify-end">
                        <a class="btn-default" href={oauthStartUrl()}>
                            {state.connection ? t("sheet.reconnect") : t("sheet.connect")}
                        </a>
                    </div>
                {:else}
                    <button type="button" class="btn-default w-full" disabled={busy !== null} onclick={createSheet}>
                        {busy === "create" ? t("sheet.working") : t("sheet.create")}
                    </button>

                    <div class="border-t border-diia-bright-grey"></div>

                    <form
                        class="flex flex-col gap-3"
                        onsubmit={(event) => {
                            event.preventDefault();
                            void attachSheet();
                        }}
                    >
                        <input
                            id="sheet-attach-url"
                            class="w-full min-w-0"
                            aria-label={t("sheet.attachLabel")}
                            placeholder={t("sheet.attachPlaceholder")}
                            bind:value={attachUrl}
                        />
                        <div class="flex justify-end">
                            <button type="submit" class="btn-secondary" disabled={busy !== null || !attachUrl.trim()}>
                                {busy === "attach" ? t("sheet.working") : t("sheet.attach")}
                            </button>
                        </div>
                    </form>
                {/if}
            {:else}
                <div class="flex flex-col gap-2 rounded border border-diia-bright-grey p-3.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <a
                            class="text-liceum-blue underline"
                            href={state.sheet.url}
                            target="_blank"
                            rel="noopener noreferrer">{t("sheet.open")}</a
                        >
                        <span class="text-sm text-black/60">
                            {state.sheet.lastSyncedAt
                                ? t("sheet.lastSynced", { time: formatDate(state.sheet.lastSyncedAt) })
                                : t("sheet.neverSynced")}
                        </span>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 text-sm text-black/60">
                        {#if state.connection}
                            <span class="min-w-0 truncate">
                                {t("sheet.connectedAs", { email: state.connection.email })}
                            </span>
                        {/if}
                        {#if state.sheet.syncing}
                            <span>{t("sheet.syncing")}</span>
                        {/if}
                    </div>
                    {#if !state.connection || state.connection.status !== "active"}
                        <p class="text-diia-red text-sm" role="alert">{t("sheet.revoked")}</p>
                    {/if}
                    {#if state.sheet.lastError}
                        <p class="text-diia-red text-sm" role="alert">
                            {translateMessage(locale, state.sheet.lastError)}
                        </p>
                    {/if}
                </div>

                <div class="flex flex-wrap justify-end gap-3">
                    <button
                        type="button"
                        class="btn-default"
                        disabled={busy !== null ||
                            state.sheet.syncing ||
                            !state.connection ||
                            state.connection.status !== "active"}
                        onclick={syncNow}
                    >
                        {busy === "sync" ? t("sheet.working") : t("sheet.syncNow")}
                    </button>
                    <a class="btn-secondary" href={oauthStartUrl()}>{t("sheet.reconnect")}</a>
                    <button type="button" class="btn-danger" disabled={busy !== null} onclick={disconnectSheet}>
                        {busy === "disconnect" ? t("sheet.working") : t("sheet.disconnect")}
                    </button>
                </div>

                {#if state.sheet.summary && state.sheet.summary.warnings.length > 0}
                    <details class="rounded border border-diia-bright-grey px-3 py-2">
                        <summary class="cursor-pointer text-sm text-black/70">
                            {t("sheet.warnings")} ({state.sheet.summary.warnings.length})
                        </summary>
                        <ul class="mt-2 list-disc space-y-1 pl-5 text-sm text-black/60">
                            {#each state.sheet.summary.warnings as warning}
                                <li>{warningText(warning)}</li>
                            {/each}
                        </ul>
                    </details>
                {/if}

                {#if state.conflicts.length > 0}
                    <div class="flex flex-col gap-2">
                        <div class="flex flex-col gap-0.5">
                            <p>{t("sheet.conflicts")}</p>
                            <p class="text-sm text-black/60">{t("sheet.conflictHint")}</p>
                        </div>
                        {#each state.conflicts as conflict (conflict.id)}
                            <div class="flex flex-col gap-2 rounded border border-diia-bright-grey p-3 text-sm">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <span>
                                        {t("sheet.application", { id: conflict.applicationId })}{conflict.applicant
                                            ? `, ${conflict.applicant}`
                                            : ""}
                                    </span>
                                    <span class="text-black/60">
                                        {t(`sheet.field.${conflict.field}` as MessageKey)}
                                    </span>
                                </div>
                                <div class="grid gap-2 sm:grid-cols-2">
                                    <div class="flex flex-col gap-1 rounded bg-black/5 p-2">
                                        <span class="text-xs text-black/55">{t("sheet.websiteValue")}</span>
                                        <div class="whitespace-pre-wrap wrap-break-word">
                                            {conflict.siteValue || "-"}
                                        </div>
                                    </div>
                                    <div class="flex flex-col gap-1 rounded bg-black/5 p-2">
                                        <span class="text-xs text-black/55">{t("sheet.sheetValue")}</span>
                                        <div class="whitespace-pre-wrap wrap-break-word">
                                            {conflict.sheetValue || "-"}
                                        </div>
                                    </div>
                                </div>
                                <div class="flex flex-wrap justify-end gap-2">
                                    <button
                                        type="button"
                                        class="btn-outline"
                                        disabled={busy !== null}
                                        onclick={() => resolveConflict(conflict.id, "site")}
                                    >
                                        {t("sheet.keepWebsite")}
                                    </button>
                                    <button
                                        type="button"
                                        class="btn-outline"
                                        disabled={busy !== null}
                                        onclick={() => resolveConflict(conflict.id, "sheet")}
                                    >
                                        {t("sheet.keepSheet")}
                                    </button>
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            {/if}
        {/if}
    </div>
</div>
