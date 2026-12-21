<script lang="ts">
    import type { Locale } from "@i18n/config";
    import { translate } from "@i18n/index";
    import type { MessageKey } from "@i18n/index";

    const {
        linkedUrl,
        locale,
        onLink,
        onManage,
    }: {
        linkedUrl: string | null;
        locale: Locale;
        onLink: () => void;
        onManage: () => void;
    } = $props();
    const t = (key: MessageKey) => translate(locale, key);
</script>

<div class="flex items-center gap-2 self-end">
    {#if linkedUrl}
        <a class="btn-secondary gap-2" href={linkedUrl} target="_blank" rel="noopener noreferrer">
            <span class="material-symbols-outlined" aria-hidden="true">table</span>
            {t("sheet.openButton")}
        </a>
        <button
            type="button"
            class="icon-button h-12 w-12 border border-diia-bright-grey"
            aria-label={t("sheet.options")}
            title={t("sheet.options")}
            onclick={onManage}
        >
            <span class="material-symbols-outlined" aria-hidden="true">more_vert</span>
        </button>
    {:else}
        <button type="button" class="btn-secondary gap-2" onclick={onLink}>
            <span class="material-symbols-outlined" aria-hidden="true">table</span>
            {t("sheet.linkButton")}
        </button>
    {/if}
</div>
