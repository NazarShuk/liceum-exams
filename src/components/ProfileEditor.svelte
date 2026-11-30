<script lang="ts">
    import { actions } from "astro:actions";
    import { onMount } from "svelte";
    import type { forms as formsType, profiles } from "@db/schema";
    import FormEditor from "./FormEditor.svelte";
    import type { Locale } from "@i18n/config";
    import { translate, translateMessage } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";

    type Profile = typeof profiles.$inferSelect;
    type Form = typeof formsType.$inferSelect;

    const {
        loadedProfile,
        availableForms,
        campaignId,
        locale,
        onSaved,
        onDeleted,
        onFormSaved,
        onFormDeleted,
    }: {
        loadedProfile: Profile | undefined;
        availableForms: Form[];
        campaignId?: number;
        locale: Locale;
        onSaved?: (profile: Profile) => void;
        onDeleted?: (profileId: number) => void;
        onFormSaved?: (form: Form) => void;
        onFormDeleted?: (formId: number) => void;
    } = $props();
    const t = (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params);

    // svelte-ignore state_referenced_locally
    let forms = $state<Form[]>([...availableForms]);
    // A form id that is not in the list points at a deleted form; treat it as "no form" instead of a blank editor.
    // svelte-ignore state_referenced_locally
    const initialFormId =
        loadedProfile?.formId && availableForms.some(({ id }) => id === loadedProfile.formId)
            ? loadedProfile.formId
            : null;
    // svelte-ignore state_referenced_locally
    let editingFormId = $state<number | "new" | null>(initialFormId);
    let editingForm = $derived(
        typeof editingFormId === "number" ? forms.find(({ id }) => id === editingFormId) : undefined,
    );
    // While creating a new form, an existing one can be used as a starting point. It is cloned with
    // id 0 so saving creates a new form instead of editing the original.
    let copySourceId = $state<number | "">("");
    let copySourceForm = $derived.by(() => {
        const source = forms.find(({ id }) => id === copySourceId);
        if (!source) return undefined;
        return {
            ...source,
            id: 0,
            title: source.title + t("formEditor.copySuffix"),
            description: source.description ?? "",
            schema: source.schema.map((field) => ({ ...field, options: [...(field.options ?? [])] })),
        };
    });
    let formEditor = $state<
        { save: (ownerProfileId?: number) => Promise<boolean>; isDirty: () => boolean } | undefined
    >();

    let profile = $state({
        // svelte-ignore state_referenced_locally
        id: loadedProfile?.id ?? -1,
        // svelte-ignore state_referenced_locally
        title: loadedProfile?.title ?? "",
        // svelte-ignore state_referenced_locally
        description: loadedProfile?.description ?? "",
        // svelte-ignore state_referenced_locally
        formId: initialFormId,
    });

    let formSelect = $state<HTMLSelectElement | undefined>();

    function syncFormSelect() {
        if (!formSelect) return;
        formSelect.value = profile.formId == null ? "" : String(profile.formId);
    }

    $effect(() => {
        // resync whenever the selected form or the option list changes
        profile.formId;
        forms.length;
        syncFormSelect();
    });

    function handleFormSelect(event: Event) {
        if (!(event.currentTarget instanceof HTMLSelectElement)) return;
        const select = event.currentTarget;
        if (select.value === "-1") {
            syncFormSelect();
            copySourceId = "";
            editingFormId = "new";
            return;
        }
        profile.formId = select.value === "" ? null : Number(select.value);
        copySourceId = "";
        editingFormId = profile.formId;
    }
    let loading = $state(false);
    let errorMessage = $state("");
    let saved = $state(false);
    let savedSnapshot = $state("");
    const currentSnapshot = () =>
        JSON.stringify({
            title: profile.title,
            description: profile.description,
            formId: profile.formId,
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

    function handleFormSaved(updated: Form) {
        const exists = forms.some(({ id }) => id === updated.id);
        forms = exists ? forms.map((form) => (form.id === updated.id ? updated : form)) : [...forms, updated];
        profile.formId = updated.id;
        copySourceId = "";
        editingFormId = updated.id;
        onFormSaved?.(updated);
        // The action links the form to this profile too, so keep the profile snapshot in sync.
        savedSnapshot = JSON.stringify({ ...JSON.parse(savedSnapshot), formId: updated.id });
    }

    function handleFormDeleted(formId: number) {
        forms = forms.filter((form) => form.id !== formId);
        if (profile.formId === formId) profile.formId = null;
        if (copySourceId === formId) copySourceId = "";
        editingFormId = null;
        onFormDeleted?.(formId);
        // The action already unlinks the form, so the deleted id must not keep the profile marked dirty.
        savedSnapshot = JSON.stringify({ ...JSON.parse(savedSnapshot), formId: null });
    }

    async function persistProfile(notify = true): Promise<boolean> {
        try {
            const result = await actions.submitProfileEdit({
                profileId: profile.id > 0 ? profile.id : undefined,
                campaignId,
                title: profile.title,
                description: profile.description,
                formId: profile.formId,
            });

            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message);
                return false;
            }

            profile.id = result.data.profileId;
            // The server may drop a form that no longer exists; keep the select in sync.
            profile.formId = result.data.formId;
            if (notify) {
                onSaved?.({
                    id: profile.id,
                    title: profile.title,
                    description: profile.description,
                    formId: profile.formId,
                });
            }
            return true;
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("profileEditor.saveFailed");
            return false;
        }
    }

    async function saveAll() {
        if (loading) return;

        loading = true;
        errorMessage = "";
        saved = false;

        try {
            const editor = editingFormId !== null ? formEditor : undefined;

            // A new profile must exist before its new form can be linked to it.
            if (profile.id <= 0 && editor) {
                if (!(await persistProfile(false))) return;
            }

            if (editor && !(await editor.save(profile.id > 0 ? profile.id : undefined))) return;

            if (!(await persistProfile(true))) return;

            saved = true;
            savedSnapshot = currentSnapshot();
        } finally {
            loading = false;
        }
    }

    export function hasUnsavedChanges(): boolean {
        return currentSnapshot() !== savedSnapshot || (editingFormId !== null && !!formEditor?.isDirty());
    }

    async function deleteProfile() {
        if (loading || profile.id <= 0) return;
        if (!window.confirm(t("profileEditor.deleteConfirm"))) return;

        loading = true;
        errorMessage = "";
        try {
            const result = await actions.deleteProfile({ profileId: profile.id });
            if (result.error) {
                errorMessage = translateMessage(locale, result.error.message);
            } else {
                onDeleted?.(profile.id);
            }
        } catch (error) {
            errorMessage = error instanceof Error ? error.message : t("profileEditor.deleteFailed");
        } finally {
            loading = false;
        }
    }
</script>

<div class="grid gap-6 lg:grid-cols-5 lg:items-start">
    <div class="flex flex-col gap-5 lg:col-span-2">
        <input class="w-full" placeholder={t("profileEditor.namePlaceholder")} bind:value={profile.title} />
        <textarea
            class="w-full"
            placeholder={t("profileEditor.descriptionPlaceholder")}
            bind:value={profile.description}></textarea>

        <label class="flex flex-col gap-2">
            {t("profileEditor.form")}
            <select class="w-full" bind:this={formSelect} onchange={handleFormSelect}>
                <option value="">{t("profileEditor.noForm")}</option>
                {#each forms as form (form.id)}
                    <option value={form.id}>
                        {form.title}
                    </option>
                {/each}
                <option value={-1}>{t("profileEditor.createForm")}</option>
            </select>
        </label>

        {#if errorMessage}
            <p class="text-diia-red" role="alert">{errorMessage}</p>
        {/if}
        <p class="text-diia-green {!saved ? 'invisible' : ''}" role="status">{t("common.saved")}</p>

        <div class="flex flex-row gap-5">
            <button
                type="button"
                class="btn-default {loading ? 'opacity-50' : ''}"
                disabled={loading || !profile.title.trim()}
                onclick={saveAll}
            >
                {loading ? t("common.saving") : t("common.save")}
            </button>
            {#if profile.id > 0}
                <button
                    type="button"
                    class="btn-default bg-brand-red! {loading ? 'opacity-50' : ''}"
                    disabled={loading}
                    onclick={deleteProfile}
                >
                    {t("profileEditor.deleteProfile")}
                </button>
            {/if}
        </div>
    </div>

    {#if editingFormId !== null}
        <section class="card flex flex-col gap-5 bg-white lg:col-span-3">
            <h3>{editingForm ? t("profileEditor.profileForm") : t("profileEditor.newForm")}</h3>
            {#key editingFormId}
                <FormEditor
                    bind:this={formEditor}
                    loadedForm={editingForm ?? copySourceForm}
                    profileId={profile.id > 0 ? profile.id : undefined}
                    {locale}
                    onSaved={handleFormSaved}
                    onDeleted={handleFormDeleted}
                />
            {/key}
        </section>
    {:else}
        <section class="card flex flex-col items-start gap-5 bg-white lg:col-span-3">
            <h3>{t("profileEditor.profileForm")}</h3>
            <p class="opacity-75">{t("profileEditor.noFormSelected")}</p>
            <div class="flex flex-wrap items-end gap-3">
                {#if forms.length > 0}
                    <label class="flex flex-col gap-1">
                        {t("profileEditor.startFrom")}
                        <select class="w-full" bind:value={copySourceId}>
                            <option value="">{t("profileEditor.blankForm")}</option>
                            {#each forms as form (form.id)}
                                <option value={form.id}>{form.title}</option>
                            {/each}
                        </select>
                    </label>
                {/if}
                <button type="button" class="btn-default" onclick={() => (editingFormId = "new")}>
                    {t("profileEditor.createFormButton")}
                </button>
            </div>
        </section>
    {/if}
</div>
