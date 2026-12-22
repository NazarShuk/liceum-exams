<script lang="ts">
    import { tick } from "svelte";
    import type { Carta } from "carta-md";
    import type { CampaignEmbedData, CampaignPickerController } from "@lib/markdown";
    import type { Locale } from "@i18n/config";
    import { translate, translatePlural } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";

    const {
        carta,
        campaigns,
        locale,
        picker,
    }: {
        carta: Carta;
        campaigns: CampaignEmbedData[];
        locale: Locale;
        picker: CampaignPickerController;
    } = $props();
    const t = (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params);

    const availableCampaigns = $derived(campaigns.filter((campaign) => campaign.profiles.length > 0));
    let isOpen = $state(false);
    let query = $state("");
    let searchInput = $state<HTMLInputElement | undefined>();

    const filteredCampaigns = $derived.by(() => {
        const needle = query.trim().toLowerCase();
        if (!needle) return availableCampaigns;
        return availableCampaigns.filter((campaign) => campaign.title.toLowerCase().includes(needle));
    });

    $effect(() =>
        picker.subscribe(() => {
            query = "";
            isOpen = true;
        }),
    );

    $effect(() => {
        if (!isOpen) return;
        tick().then(() => searchInput?.focus());
    });

    function close() {
        isOpen = false;
        carta.input?.textarea.focus();
    }

    function insertCampaign(campaign: CampaignEmbedData) {
        const input = carta.input;
        if (!input) return;

        const line = input.getLine();
        const insertion = `${line.value.trim() ? "\n\n" : ""}:::campaign{id=${campaign.id}}\n\n`;
        const position = line.end + insertion.length;
        input.insertAt(line.end, insertion);
        input.textarea.setSelectionRange(position, position);
        input.update();
        isOpen = false;
        input.textarea.focus();
    }

    function handleKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || !isOpen) return;
        event.preventDefault();
        close();
    }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if isOpen}
    <div
        class="modal-backdrop z-70"
        role="presentation"
        onclick={(event) => {
            if (event.target === event.currentTarget) close();
        }}
    >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
            class="modal-panel max-h-[calc(100svh-2.5rem)] max-w-lg overflow-hidden"
            role="dialog"
            aria-modal="true"
            aria-labelledby="campaign-picker-title"
            onclick={(event) => event.stopPropagation()}
        >
            <div class="flex items-start justify-between gap-4">
                <h3 id="campaign-picker-title" class="text-balance">{t("editor.campaignPickerTitle")}</h3>
                <button type="button" class="icon-button -mr-2" aria-label={t("common.close")} onclick={close}>
                    <span class="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
            </div>

            {#if availableCampaigns.length > 0}
                <input
                    type="search"
                    class="w-full"
                    placeholder={t("editor.campaignPickerSearch")}
                    aria-label={t("editor.campaignPickerSearch")}
                    bind:value={query}
                    bind:this={searchInput}
                />
            {/if}

            {#if availableCampaigns.length === 0}
                <p class="text-black/60">{t("editor.campaignPickerEmpty")}</p>
            {:else if filteredCampaigns.length === 0}
                <p class="text-black/60">{t("common.noResults")}</p>
            {:else}
                <ul class="flex max-h-96 flex-col gap-2 overflow-y-auto">
                    {#each filteredCampaigns as campaign (campaign.id)}
                        <li>
                            <button
                                type="button"
                                class="flex w-full cursor-pointer flex-row items-center justify-between gap-3 rounded border-2 border-diia-bright-grey bg-card px-4 py-3 text-left transition-colors hover:border-liceum-blue focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-liceum-blue"
                                onclick={() => insertCampaign(campaign)}
                            >
                                <span class="flex min-w-0 flex-col">
                                    <span class="font-normal wrap-break-word">{campaign.title}</span>
                                    <span class="text-sm text-black/60">
                                        {translatePlural(
                                            locale,
                                            campaign.profiles.length,
                                            "application.profileCount",
                                        )}
                                    </span>
                                </span>
                                <span class="material-symbols-outlined shrink-0 text-liceum-blue" aria-hidden="true">
                                    add_circle
                                </span>
                            </button>
                        </li>
                    {/each}
                </ul>
            {/if}
        </div>
    </div>
{/if}
