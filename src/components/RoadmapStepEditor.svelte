<script lang="ts">
    import { actions } from "astro:actions";
    import { onMount } from "svelte";
    import { MarkdownEditor } from "carta-md";
    import { createCarta } from "@lib/markdown";
    import type { CampaignEmbedData } from "@lib/markdown";
    import type { RoadmapStepData, RoadmapStepView } from "@lib/roadmap";
    import { localizePath } from "@i18n/config";
    import type { Locale } from "@i18n/config";
    import { translate, translateMessage } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";

    const {
        loadedStep,
        campaigns,
        locale,
        onSaved,
        onDeleted,
        onCancel,
    }: {
        loadedStep: RoadmapStepData | undefined;
        campaigns: CampaignEmbedData[];
        locale: Locale;
        onSaved?: (step: RoadmapStepView) => void;
        onDeleted?: (stepId: number) => void;
        onCancel?: () => void;
    } = $props();
    const t = (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params);
    const carta = createCarta(locale, { campaigns });

    let item = $state({
        // svelte-ignore state_referenced_locally
        id: loadedStep?.id ?? -1,
        // svelte-ignore state_referenced_locally
        title: loadedStep?.title ?? "",
        // svelte-ignore state_referenced_locally
        description: loadedStep?.description ?? "",
        // svelte-ignore state_referenced_locally
        details: loadedStep?.details ?? "",
        // svelte-ignore state_referenced_locally
        dateLabel: loadedStep?.dateLabel ?? "",
        // svelte-ignore state_referenced_locally
        hidden: loadedStep?.hidden ?? false,
    });
    let loading = $state(false);
    let errorMessage = $state("");
    let saved = $state(false);
    let savedSnapshot = $state("");
    const currentSnapshot = () =>
        JSON.stringify({
            title: item.title,
            description: item.description,
            details: item.details,
            dateLabel: item.dateLabel,
            hidden: item.hidden,
        });

    savedSnapshot = currentSnapshot();

    onMount(() => {
        const preventLeavingWithUnsavedChanges = (event: BeforeUnloadEvent) => {
            if (currentSnapshot() !== savedSnapshot) {
                event.preventDefault();
                event.returnValue = "";
            }
        };

        window.addEventListener("beforeunload", preventLeavingWithUnsavedChanges);
        return () => window.removeEventListener("beforeunload", preventLeavingWithUnsavedChanges);
    });

    export function hasUnsavedChanges() {
        return currentSnapshot() !== savedSnapshot;
    }

    function toView(step: RoadmapStepData): RoadmapStepView {
        return {
            ...step,
            detailsHtml: step.details.trim() ? carta.renderSSR(step.details) : "",
        };
    }

    async function saveStep() {
        if (loading) return;

        loading = true;
        errorMessage = "";
        saved = false;

        try {
            const result = await actions.submitRoadmapStepEdit({
                stepId: item.id > 0 ? item.id : undefined,
                title: item.title,
                description: item.description,
                details: item.details,
                dateLabel: item.dateLabel,
                hidden: item.hidden,
            });

            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message);
                return;
            }

            const step = result.data.step;
            if (!step) {
                errorMessage = t("roadmapEditor.saveFailed");
                return;
            }
            item.id = step.id;
            item.title = step.title;
            item.description = step.description;
            item.details = step.details;
            item.dateLabel = step.dateLabel;
            item.hidden = step.hidden;
            saved = true;
            savedSnapshot = currentSnapshot();
            onSaved?.(toView(step));
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("roadmapEditor.saveFailed");
        } finally {
            loading = false;
        }
    }

    async function deleteStep() {
        if (loading || item.id <= 0) return;
        if (!window.confirm(t("roadmapEditor.deleteConfirm"))) return;

        loading = true;
        errorMessage = "";
        try {
            const result = await actions.deleteRoadmapStep({ stepId: item.id });
            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message);
            } else {
                onDeleted?.(item.id);
            }
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("roadmapEditor.deleteFailed");
        } finally {
            loading = false;
        }
    }
</script>

<div class="flex flex-col gap-4">
    <label class="flex flex-col gap-1">
        {t("roadmapEditor.titleLabel")}
        <input class="w-full" placeholder={t("roadmapEditor.titlePlaceholder")} bind:value={item.title} />
    </label>

    <label class="flex flex-col gap-1">
        {t("roadmapEditor.dateLabel")}
        <input class="w-full" placeholder={t("roadmapEditor.datePlaceholder")} bind:value={item.dateLabel} />
    </label>

    <label class="flex flex-col gap-1">
        {t("roadmapEditor.descriptionLabel")}
        <textarea
            class="w-full"
            rows="3"
            placeholder={t("roadmapEditor.descriptionPlaceholder")}
            bind:value={item.description}></textarea>
    </label>

    <div class="flex flex-col gap-1">
        <span>{t("roadmapEditor.detailsLabel")}</span>
        <MarkdownEditor {carta} bind:value={item.details} />
        <p class="text-sm text-black/60">{t("roadmapEditor.detailsHint")}</p>
    </div>

    <label class="flex items-center gap-2">
        <input type="checkbox" bind:checked={item.hidden} />
        {t("roadmapEditor.hide")}
    </label>

    <p class="text-diia-green {saved && item.id > 0 ? '' : 'invisible'}" role="status">{t("common.saved")}</p>

    <div class="flex flex-row flex-wrap items-center gap-3">
        <button
            type="button"
            class="btn-default"
            disabled={loading || !item.title.trim() || !item.description.trim()}
            onclick={saveStep}
        >
            {loading ? t("common.saving") : t("common.save")}
        </button>
        {#if onCancel}
            <button type="button" class="btn-secondary" disabled={loading} onclick={onCancel}>
                {t("common.cancel")}
            </button>
        {/if}
        {#if item.id > 0}
            <button type="button" class="btn-danger" disabled={loading} onclick={deleteStep}>
                {t("roadmapEditor.delete")}
            </button>
        {/if}
    </div>

    {#if item.id > 0 && !item.hidden}
        <a
            href={`${localizePath(locale, "/roadmap")}#step-${item.id}`}
            target="_blank"
            rel="noopener"
            class="w-fit text-liceum-blue hover:underline"
        >
            {t("roadmapEditor.viewOnSite")}
        </a>
    {/if}

    <p class="text-diia-red" role="alert">
        {#if errorMessage}
            {errorMessage}
        {/if}
    </p>
</div>
