<script lang="ts">
    import { actions } from "astro:actions";
    import { onMount } from "svelte";
    import type { Locale } from "@i18n/config";
    import { translate, translateMessage } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";
    import type { SheetState, SheetWarning } from "@lib/sheets/types";

    const { campaignId, locale }: { campaignId: number; locale: Locale } = $props();
    const t = (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params);

    type SheetActionResult = { data?: SheetState; error?: { message?: string } | null };

    let state = $state<SheetState | null>(null);
    let loading = $state(true);
    let busy = $state<string | null>(null);
    let errorMessage = $state("");
    let banner = $state("");
    let attachUrl = $state("");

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

    onMount(async () => {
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
    });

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

    function createSheet() {
        return run("create", () => actions.createSheet({ campaignId }));
    }

    async function attachSheet() {
        if (!attachUrl.trim()) return;
        const success = await run("attach", () => actions.attachSheet({ campaignId, url: attachUrl }));
        if (success) attachUrl = "";
    }

    function onAttachKeydown(event: KeyboardEvent) {
        if (event.key === "Enter") {
            event.preventDefault();
            void attachSheet();
        }
    }

    async function disconnectSheet() {
        if (!window.confirm(t("sheet.disconnectConfirm"))) return;
        await run("disconnect", () => actions.disconnectSheet({ campaignId }));
    }

    function syncNow() {
        return run("sync", () => actions.syncSheetNow({ campaignId }));
    }

    function resolveConflict(conflictId: number, choice: "site" | "sheet") {
        return run(`conflict-${conflictId}`, () => actions.resolveSheetConflict({ conflictId, choice }));
    }
</script>

<section class="card mt-6 flex flex-col gap-3">
    <div class="flex flex-col gap-1">
        <h3>{t("sheet.title")}</h3>
        <p class="text-sm text-black/60">{t("sheet.description")}</p>
    </div>

    {#if loading}
        <p class="text-sm text-black/60">{t("common.loading")}</p>
    {:else if state}
        {#if !state.configured}
            <p class="text-sm text-black/70">{t("sheet.notConfigured")}</p>
        {:else}
            {#if banner}
                <p class="text-diia-green text-sm" role="status">{banner}</p>
            {/if}
            {#if errorMessage}
                <p class="text-diia-red text-sm" role="alert">{errorMessage}</p>
            {/if}

            {#if !state.connection || state.connection.status !== "active"}
                {#if state.connection}
                    <p class="text-diia-red text-sm">{t("sheet.revoked")}</p>
                {/if}
                <a class="btn-default w-fit" href={`/api/google/sheets?start=1&campaign=${campaignId}`}>
                    {state.connection ? t("sheet.reconnect") : t("sheet.connect")}
                </a>
            {:else}
                <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>{t("sheet.connectedAs", { email: state.connection.email })}</span>
                    <a class="text-liceum-blue underline" href={`/api/google/sheets?start=1&campaign=${campaignId}`}>
                        {t("sheet.reconnect")}
                    </a>
                </div>

                {#if state.sheet}
                    <div class="flex flex-wrap items-center gap-3">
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
                        {#if state.sheet.syncing}
                            <span class="text-sm text-black/60">{t("sheet.syncing")}</span>
                        {/if}
                    </div>

                    {#if state.sheet.lastError}
                        <p class="text-diia-red text-sm" role="alert">
                            {translateMessage(locale, state.sheet.lastError)}
                        </p>
                    {/if}

                    <div class="flex flex-wrap gap-2">
                        <button
                            type="button"
                            class="btn-default"
                            disabled={busy !== null || state.sheet.syncing}
                            onclick={syncNow}
                        >
                            {busy === "sync" ? t("sheet.working") : t("sheet.syncNow")}
                        </button>
                        <button type="button" class="btn-danger" disabled={busy !== null} onclick={disconnectSheet}>
                            {busy === "disconnect" ? t("sheet.working") : t("sheet.disconnect")}
                        </button>
                    </div>

                    {#if state.sheet.summary}
                        <p class="text-sm text-black/60">
                            {t("sheet.lastRun", {
                                pushed: state.sheet.summary.pushed,
                                pulled: state.sheet.summary.pulled,
                                conflicts: state.sheet.summary.conflicts,
                            })}
                        </p>
                        {#if state.sheet.summary.warnings.length > 0}
                            <div class="flex flex-col gap-1">
                                <h4 class="text-sm">{t("sheet.warnings")}</h4>
                                <ul class="list-disc pl-5 text-sm text-black/60">
                                    {#each state.sheet.summary.warnings as warning}
                                        <li>{warningText(warning)}</li>
                                    {/each}
                                </ul>
                            </div>
                        {/if}
                    {/if}

                    {#if state.conflicts.length > 0}
                        <div class="flex flex-col gap-2">
                            <h4>{t("sheet.conflicts")}</h4>
                            <p class="text-sm text-black/60">{t("sheet.conflictHint")}</p>
                            {#each state.conflicts as conflict (conflict.id)}
                                <div class="flex flex-col gap-2 rounded border border-diia-bright-grey p-3">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <strong>
                                            {t("sheet.application", { id: conflict.applicationId })}{conflict.applicant
                                                ? `, ${conflict.applicant}`
                                                : ""}
                                        </strong>
                                        <span class="text-sm text-black/60">
                                            {t(`sheet.field.${conflict.field}` as MessageKey)}
                                        </span>
                                    </div>
                                    <div class="grid gap-2 sm:grid-cols-2">
                                        <div class="flex flex-col gap-1 rounded bg-black/5 p-2">
                                            <span class="text-xs text-black/60">{t("sheet.websiteValue")}</span>
                                            <div class="whitespace-pre-wrap break-words text-sm">
                                                {conflict.siteValue || "-"}
                                            </div>
                                        </div>
                                        <div class="flex flex-col gap-1 rounded bg-black/5 p-2">
                                            <span class="text-xs text-black/60">{t("sheet.sheetValue")}</span>
                                            <div class="whitespace-pre-wrap break-words text-sm">
                                                {conflict.sheetValue || "-"}
                                            </div>
                                        </div>
                                    </div>
                                    <div class="flex flex-wrap gap-2">
                                        <button
                                            type="button"
                                            class="btn-default"
                                            disabled={busy !== null}
                                            onclick={() => resolveConflict(conflict.id, "site")}
                                        >
                                            {t("sheet.keepWebsite")}
                                        </button>
                                        <button
                                            type="button"
                                            class="btn-default"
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
                {:else}
                    <p class="text-sm text-black/70">{t("sheet.noSheet")}</p>
                    <button type="button" class="btn-default w-fit" disabled={busy !== null} onclick={createSheet}>
                        {busy === "create" ? t("sheet.working") : t("sheet.create")}
                    </button>
                    <div class="flex flex-col gap-1">
                        <label class="text-sm" for="sheet-attach-url">{t("sheet.orAttach")}</label>
                        <div class="flex flex-wrap gap-2">
                            <input
                                id="sheet-attach-url"
                                class="min-w-0 flex-1"
                                placeholder={t("sheet.attachPlaceholder")}
                                bind:value={attachUrl}
                                onkeydown={onAttachKeydown}
                            />
                            <button
                                type="button"
                                class="btn-default"
                                disabled={busy !== null || !attachUrl.trim()}
                                onclick={attachSheet}
                            >
                                {busy === "attach" ? t("sheet.working") : t("sheet.attach")}
                            </button>
                        </div>
                    </div>
                {/if}
            {/if}
        {/if}
    {:else}
        <p class="text-diia-red text-sm" role="alert">{errorMessage || t("sheet.genericError")}</p>
    {/if}
</section>
