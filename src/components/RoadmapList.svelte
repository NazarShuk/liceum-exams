<script lang="ts">
    import { actions } from "astro:actions";
    import { onMount, tick } from "svelte";
    import { localizePath } from "@i18n/config";
    import type { Locale } from "@i18n/config";
    import type { RoadmapStepView } from "@lib/roadmap";
    import type { CampaignEmbedData } from "@lib/markdown";
    import { translate, translateMessage } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";
    import RoadmapStepEditor from "./RoadmapStepEditor.svelte";

    const {
        steps,
        campaigns,
        completedIds,
        isAuthenticated,
        isAdmin,
        initialEditorStepId,
        locale,
    }: {
        steps: RoadmapStepView[];
        campaigns: CampaignEmbedData[];
        completedIds: number[];
        isAuthenticated: boolean;
        isAdmin: boolean;
        initialEditorStepId: number | "new" | null;
        locale: Locale;
    } = $props();
    const t = (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params);

    let stepItems = $state<RoadmapStepView[]>([...steps]);
    let completed = $state<number[]>([...completedIds]);
    let pendingIds = $state<number[]>([]);
    let savingIds = $state<number[]>([]);
    let errorMessage = $state("");
    let selectedStep = $state<RoadmapStepView | null>(null);
    let dialogElement = $state<HTMLDivElement | undefined>();
    let lastTrigger: HTMLElement | null = null;

    let editorStepId = $state<number | "new" | null>(initialEditorStepId);
    let editorDialogElement = $state<HTMLDivElement | undefined>();
    let stepEditor = $state<{ hasUnsavedChanges: () => boolean } | undefined>();
    let lastEditorTrigger: HTMLElement | null = null;

    const progressSteps = $derived(stepItems.filter((step) => !step.hidden));
    const completedCount = $derived(progressSteps.filter((step) => completed.includes(step.id)).length);
    const percent = $derived(progressSteps.length > 0 ? Math.round((completedCount / progressSteps.length) * 100) : 0);
    const allDone = $derived(progressSteps.length > 0 && completedCount === progressSteps.length);
    const editingStep = $derived(
        typeof editorStepId === "number" ? stepItems.find((step) => step.id === editorStepId) : undefined,
    );

    onMount(() => {
        if (initialEditorStepId !== null) {
            tick().then(() => editorDialogElement?.focus());
        }
    });

    async function toggleStep(stepId: number) {
        if (!isAuthenticated || pendingIds.includes(stepId)) return;

        const next = !completed.includes(stepId);
        pendingIds = [...pendingIds, stepId];
        errorMessage = "";
        completed = next ? [...completed, stepId] : completed.filter((id) => id !== stepId);
        const revert = () => {
            completed = next ? completed.filter((id) => id !== stepId) : [...completed, stepId];
        };
        try {
            const result = await actions.toggleRoadmapProgress({ stepId, completed: next });
            if (result.error) {
                revert();
                errorMessage = translateMessage(locale, result.error.message);
            }
        } catch (error) {
            revert();
            errorMessage = error instanceof Error ? error.message : t("roadmap.progressFailed");
        } finally {
            pendingIds = pendingIds.filter((id) => id !== stepId);
        }
    }

    async function moveStep(stepId: number, direction: "up" | "down") {
        if (savingIds.includes(stepId)) return;

        const index = stepItems.findIndex((item) => item.id === stepId);
        const targetIndex = direction === "up" ? index - 1 : index + 1;
        if (index === -1 || targetIndex < 0 || targetIndex >= stepItems.length) return;

        savingIds = [...savingIds, stepId];
        errorMessage = "";
        try {
            const result = await actions.moveRoadmapStep({ stepId, direction });
            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message);
                return;
            }
            const next = [...stepItems];
            [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
            stepItems = next;
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("admin.roadmap.moveFailed");
        } finally {
            savingIds = savingIds.filter((id) => id !== stepId);
        }
    }

    async function openModal(step: RoadmapStepView, event: MouseEvent) {
        lastTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
        selectedStep = step;
        await tick();
        dialogElement?.focus();
    }

    function closeModal() {
        selectedStep = null;
        lastTrigger?.focus();
        lastTrigger = null;
    }

    function replaceLocation(path: string) {
        if (typeof window !== "undefined") {
            window.history.replaceState(null, "", localizePath(locale, path));
        }
    }

    async function openEditor(stepId: number | "new", trigger?: HTMLElement | null) {
        lastEditorTrigger = trigger ?? null;
        selectedStep = null;
        editorStepId = stepId;
        replaceLocation(stepId === "new" ? "/roadmap/editor?step=" : `/roadmap/editor?step=${stepId}`);
        await tick();
        editorDialogElement?.focus();
    }

    function handleEditorLink(event: MouseEvent, stepId: number | "new") {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        openEditor(stepId, event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
    }

    function closeEditor(force = false) {
        if (editorStepId === null) return;
        if (!force && stepEditor?.hasUnsavedChanges() && !window.confirm(t("roadmapEditor.unsavedConfirm"))) {
            return;
        }
        editorStepId = null;
        replaceLocation("/roadmap");
        lastEditorTrigger?.focus();
        lastEditorTrigger = null;
    }

    function handleSaved(step: RoadmapStepView) {
        const exists = stepItems.some((item) => item.id === step.id);
        stepItems = exists ? stepItems.map((item) => (item.id === step.id ? step : item)) : [...stepItems, step];
        closeEditor(true);
    }

    function handleDeleted(stepId: number) {
        stepItems = stepItems.filter((item) => item.id !== stepId);
        completed = completed.filter((id) => id !== stepId);
        closeEditor(true);
    }

    function handleKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        if (editorStepId !== null) {
            closeEditor();
        } else if (selectedStep) {
            closeModal();
        }
    }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if !isAuthenticated}
    <div class="card mb-8 flex flex-wrap items-center justify-between gap-4">
        <p class="max-w-2xl text-black/70">{t("roadmap.signInPrompt")}</p>
        <a href="/api/google?start=1" class="btn-default" data-astro-reload data-astro-prefetch="false">
            {t("auth.signInWithGoogle")}
            {"->"}
        </a>
    </div>
{:else if progressSteps.length > 0}
    <div class="card mb-8 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-black/70">
                {t("roadmap.progress", { completed: completedCount, total: progressSteps.length })}
            </p>
            <span class="badge badge-tag">{percent}%</span>
        </div>
        <div
            class="h-2.5 w-full overflow-hidden rounded-full bg-diia-bright-grey"
            role="progressbar"
            aria-label={t("roadmap.progressLabel")}
            aria-valuemin="0"
            aria-valuemax={progressSteps.length}
            aria-valuenow={completedCount}
        >
            <div class="progress-fill h-full rounded-full bg-liceum-green" style={`width: ${percent}%`}></div>
        </div>
        {#if allDone}
            <p class="text-diia-green" role="status">{t("roadmap.allDone")}</p>
        {/if}
    </div>
{/if}

{#if errorMessage}
    <p class="mb-4 text-diia-red" role="alert">{errorMessage}</p>
{/if}

{#if stepItems.length === 0 && !isAdmin}
    <p class="text-black/70">{t("roadmap.empty")}</p>
{:else}
    <ol class="roadmap-track list-colors flex flex-col">
        {#each stepItems as step, index (step.id)}
            {@const isCompleted = completed.includes(step.id)}
            {@const isPending = pendingIds.includes(step.id)}
            {@const onRight = index % 2 === 1}
            {@const hasConnector = index < stepItems.length - 1 || isAdmin}
            <li id={`step-${step.id}`} class="roadmap-step scroll-mt-20">
                <div class={`flex w-full ${onRight ? "md:justify-end" : "md:justify-start"}`}>
                    <article
                        class={`card flex min-h-48 w-full flex-col p-6 sm:min-h-56 md:w-[46%] ${step.hidden ? "border-dotted opacity-75" : ""}`}
                        style={`--card-accent: var(--color-${isCompleted ? "liceum-green" : "liceum-blue"})`}
                    >
                        <div class="flex flex-wrap items-start justify-between gap-3">
                            <div class="flex min-w-0 items-start gap-3">
                                <span
                                    class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 {isCompleted
                                        ? 'border-liceum-green bg-liceum-green/15 text-liceum-green'
                                        : 'border-liceum-blue bg-liceum-blue/10 text-liceum-blue'}"
                                    aria-hidden="true"
                                >
                                    {#if isCompleted}
                                        <span class="material-symbols-outlined text-[22px]">check_circle</span>
                                    {:else}
                                        <span class="font-normal">{index + 1}</span>
                                    {/if}
                                </span>
                                <div class="min-w-0">
                                    <div class="flex flex-wrap items-center gap-2">
                                        {#if step.dateLabel}
                                            <span class="badge badge-tag">{step.dateLabel}</span>
                                        {/if}
                                        {#if step.hidden}
                                            <span class="badge badge-muted">{t("admin.roadmap.hiddenBadge")}</span>
                                        {/if}
                                    </div>
                                    <h3 class="mt-1 text-balance">{step.title}</h3>
                                </div>
                            </div>
                            {#if isAuthenticated}
                                <label class="flex shrink-0 cursor-pointer items-center gap-2 text-sm text-black/70">
                                    <input
                                        type="checkbox"
                                        checked={isCompleted}
                                        disabled={isPending}
                                        aria-label={t("roadmap.toggleStep", { title: step.title })}
                                        onchange={() => toggleStep(step.id)}
                                    />
                                    <span>{isCompleted ? t("roadmap.completed") : t("roadmap.markComplete")}</span>
                                </label>
                            {/if}
                        </div>
                        <p class="mt-2 whitespace-pre-line text-black/70">{step.description}</p>
                        <div class="mt-auto flex flex-wrap items-center gap-2 pt-4">
                            <button
                                type="button"
                                class="btn-outline"
                                aria-haspopup="dialog"
                                onclick={(event) => openModal(step, event)}
                            >
                                {t("roadmap.details")}
                            </button>
                            {#if isAdmin}
                                <a
                                    href={localizePath(locale, `/roadmap/editor?step=${step.id}`)}
                                    class="btn-outline"
                                    onclick={(event) => handleEditorLink(event, step.id)}
                                >
                                    <span class="material-symbols-outlined text-[18px]" aria-hidden="true"> edit </span>
                                    {t("common.edit")}
                                </a>
                                <button
                                    type="button"
                                    class="icon-button disabled:pointer-events-none disabled:opacity-40"
                                    disabled={index === 0 || savingIds.includes(step.id)}
                                    aria-label={t("admin.roadmap.moveUp")}
                                    title={t("admin.roadmap.moveUp")}
                                    onclick={() => moveStep(step.id, "up")}
                                >
                                    <span class="material-symbols-outlined" aria-hidden="true"> arrow_upward </span>
                                </button>
                                <button
                                    type="button"
                                    class="icon-button disabled:pointer-events-none disabled:opacity-40"
                                    disabled={index === stepItems.length - 1 || savingIds.includes(step.id)}
                                    aria-label={t("admin.roadmap.moveDown")}
                                    title={t("admin.roadmap.moveDown")}
                                    onclick={() => moveStep(step.id, "down")}
                                >
                                    <span class="material-symbols-outlined" aria-hidden="true"> arrow_downward </span>
                                </button>
                            {/if}
                        </div>
                    </article>
                </div>
                {#if hasConnector}
                    <div class="roadmap-connector" aria-hidden="true">
                        <svg class="hidden h-36 w-full md:block" viewBox="0 0 1000 100" preserveAspectRatio="none">
                            <path
                                d={onRight ? "M 770 0 C 770 58, 230 42, 230 100" : "M 230 0 C 230 58, 770 42, 770 100"}
                                fill="none"
                                stroke="currentColor"
                                stroke-width="3"
                                stroke-linecap="round"
                                stroke-dasharray="8 12"
                                vector-effect="non-scaling-stroke"
                                class="text-liceum-blue/60"
                            />
                        </svg>
                        <div class="flex h-20 justify-center md:hidden">
                            <span class="h-full border-l-2 border-dashed border-liceum-blue/40"></span>
                        </div>
                    </div>
                {/if}
            </li>
        {/each}
        {#if isAdmin}
            {@const addOnRight = stepItems.length % 2 === 1}
            <li class="roadmap-step">
                <div class={`flex w-full ${addOnRight ? "md:justify-end" : "md:justify-start"}`}>
                    <a
                        href={localizePath(locale, "/roadmap/editor?step=")}
                        class="card-dashed min-h-40 w-full gap-2 md:w-[46%]"
                        onclick={(event) => handleEditorLink(event, "new")}
                    >
                        <span class="material-symbols-outlined text-[28px] text-liceum-blue" aria-hidden="true">
                            add_circle
                        </span>
                        <h4>{t("roadmap.addStep")}</h4>
                    </a>
                </div>
            </li>
        {/if}
    </ol>
{/if}

{#if selectedStep}
    <div
        class="modal-backdrop z-60"
        role="presentation"
        onclick={(event) => {
            if (event.target === event.currentTarget) closeModal();
        }}
    >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
            class="modal-panel max-h-[calc(100svh-2.5rem)] max-w-2xl overflow-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="roadmap-step-modal-title"
            tabindex="-1"
            bind:this={dialogElement}
            onclick={(event) => event.stopPropagation()}
        >
            <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                    {#if selectedStep.dateLabel}
                        <span class="badge badge-tag mb-2">{selectedStep.dateLabel}</span>
                    {/if}
                    <h3 id="roadmap-step-modal-title" class="text-balance">{selectedStep.title}</h3>
                </div>
                <button type="button" class="icon-button -mr-2" aria-label={t("common.close")} onclick={closeModal}>
                    <span class="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
            </div>
            <p class="whitespace-pre-line text-black/70">{selectedStep.description}</p>
            {#if selectedStep.detailsHtml}
                <!-- Details are admin-authored Markdown rendered through Carta on the server. -->
                <div class="markdown-body">{@html selectedStep.detailsHtml}</div>
            {/if}
        </div>
    </div>
{/if}

{#if isAdmin && editorStepId !== null}
    <div
        class="modal-backdrop z-60"
        role="presentation"
        onclick={(event) => {
            if (event.target === event.currentTarget) closeEditor();
        }}
    >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
            class="flex h-[calc(100svh-2.5rem)] w-full max-w-[95%] flex-col overflow-hidden rounded border-2 border-liceum-blue bg-card sm:max-w-4xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="roadmap-editor-title"
            tabindex="-1"
            bind:this={editorDialogElement}
            onclick={(event) => event.stopPropagation()}
        >
            <header
                class="flex shrink-0 flex-row items-center justify-between gap-4 border-b border-diia-bright-grey px-4 py-3 sm:px-6"
            >
                <h3 id="roadmap-editor-title">
                    {editingStep ? t("admin.roadmap.editorTitle") : t("admin.roadmap.new")}
                </h3>
                <button type="button" class="icon-button" aria-label={t("common.close")} onclick={() => closeEditor()}>
                    <span class="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
            </header>
            <div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                {#key editorStepId}
                    <RoadmapStepEditor
                        bind:this={stepEditor}
                        loadedStep={editingStep}
                        {campaigns}
                        {locale}
                        onSaved={handleSaved}
                        onDeleted={handleDeleted}
                        onCancel={() => closeEditor()}
                    />
                {/key}
            </div>
        </div>
    </div>
{/if}

<style>
    .progress-fill {
        transition: width 300ms ease;
    }

    @media (prefers-reduced-motion: reduce) {
        .progress-fill {
            transition: none;
        }
    }
</style>
