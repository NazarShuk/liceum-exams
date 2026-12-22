import { attachment } from "@cartamd/plugin-attachment";
import { Carta, type Plugin } from "carta-md";
import type { Element, ElementContent, Properties, Root, RootContent, Text } from "hast";
import { ALLOWED_UPLOAD_TYPES } from "@lib/uploads";
import { translate } from "@i18n/index";
import type { Locale } from "@i18n/config";
import HrIcon from "@components/icons/HrIcon.svelte";
import CampaignProfilesIcon from "@components/icons/CampaignProfilesIcon.svelte";
import CampaignPicker from "@components/CampaignPicker.svelte";

export interface CampaignEmbedProfile {
    id: number;
    title: string;
    description: string | null;
}

export interface CampaignEmbedData {
    id: number;
    title: string;
    profiles: CampaignEmbedProfile[];
}

export interface CartaOptions {
    /** Campaigns available to the `:::campaign{id=...}` Markdown directive. */
    campaigns?: CampaignEmbedData[];
}

/** Lets the toolbar button open the campaign picker rendered inside the editor. */
export interface CampaignPickerController {
    open: () => void;
    subscribe: (listener: () => void) => () => void;
}

// Raw HTML is dropped by Carta's remark-rehype pipeline; block unsafe URLs like the old marked setup did.
const isUnsafeUrl = (url: string) => !/^(https?:|mailto:|#|\/|\.)/i.test(url);

function walk(node: Root | Element) {
    for (const child of node.children) {
        if (child.type !== "element") continue;

        for (const key of ["href", "src"] as const) {
            const value = child.properties[key];
            if (typeof value === "string" && isUnsafeUrl(value)) {
                child.properties[key] = "#";
            }
        }

        walk(child);
    }
}

const safeLinks: Plugin = {
    transformers: [
        {
            execution: "sync",
            type: "rehype",
            transform: ({ processor }) => {
                processor.use(() => (tree: Root) => walk(tree));
            },
        },
    ],
};

const horizontalRule = (locale: Locale): Plugin => ({
    icons: [
        {
            id: "horizontalRule",
            label: translate(locale, "editor.horizontalRule"),
            component: HrIcon,
            action: (input) => {
                const line = input.getLine();
                const insertion = `${line.value.trim() ? "\n\n" : ""}---\n\n`;
                const position = line.end + insertion.length;
                input.insertAt(line.end, insertion);
                input.textarea.setSelectionRange(position, position);
            },
        },
    ],
});

const campaignProfilesIcon = (locale: Locale, picker: CampaignPickerController): Plugin => ({
    icons: [
        {
            id: "campaignProfiles",
            label: translate(locale, "editor.campaignProfiles"),
            component: CampaignProfilesIcon,
            action: () => picker.open(),
        },
    ],
});

const campaignPickerExtension = (
    locale: Locale,
    campaigns: CampaignEmbedData[],
    picker: CampaignPickerController,
): Plugin => ({
    components: [
        {
            component: CampaignPicker,
            props: { campaigns, locale, picker },
            parent: "editor",
        },
    ],
});

function parseCampaignDirective(text: string): number | null {
    const lines = text
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim());
    if (lines.length === 0 || lines.length > 2) return null;
    if (lines.length === 2 && lines[1] !== ":::") return null;

    let line = lines[0];
    if (line.endsWith(":::")) line = line.slice(0, -3).trim();
    if (!line.startsWith(":::campaign")) return null;

    const rest = line.slice(":::campaign".length).trim();
    const match = rest.startsWith("{")
        ? /^\{\s*id\s*=\s*["']?(\d+)["']?\s*\}$/.exec(rest)
        : /^(?:id\s*=\s*)?["']?(\d+)["']?$/.exec(rest);
    if (!match) return null;

    const id = Number(match[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function textContent(node: Element): string {
    let result = "";
    for (const child of node.children) {
        if (child.type === "text") result += child.value;
        else if (child.type === "element") {
            result += child.tagName === "br" ? "\n" : textContent(child);
        }
    }
    return result;
}

const hastElement = (tagName: string, properties: Properties, children: ElementContent[] = []): Element => ({
    type: "element",
    tagName,
    properties,
    children,
});

const hastText = (value: string): Text => ({ type: "text", value });

function renderCampaignEmbed(campaignId: number, campaign: CampaignEmbedData | undefined, locale: Locale): Element {
    if (!campaign) {
        return hastElement("p", { className: ["campaign-profiles-empty"] }, [
            hastText(translate(locale, "markdown.campaignNotFound", { id: campaignId })),
        ]);
    }
    if (campaign.profiles.length === 0) {
        return hastElement("p", { className: ["campaign-profiles-empty"] }, [
            hastText(translate(locale, "markdown.campaignEmpty")),
        ]);
    }

    const cards = campaign.profiles.map((profile) => {
        const children: ElementContent[] = [hastElement("h4", {}, [hastText(profile.title)])];
        if (profile.description?.trim()) {
            children.push(
                hastElement("p", { className: ["campaign-profile-description"] }, [hastText(profile.description)]),
            );
        }
        return hastElement("article", { className: ["card", "campaign-profile-card"] }, children);
    });
    return hastElement("div", { className: ["campaign-profiles"] }, cards);
}

function replaceCampaignEmbeds(node: Root | Element, campaigns: Map<number, CampaignEmbedData>, locale: Locale) {
    const next: RootContent[] = [];
    for (const child of node.children) {
        if (child.type === "element" && child.tagName === "p") {
            const campaignId = parseCampaignDirective(textContent(child));
            if (campaignId !== null) {
                next.push(renderCampaignEmbed(campaignId, campaigns.get(campaignId), locale));
                continue;
            }
        }
        if (child.type === "element") replaceCampaignEmbeds(child, campaigns, locale);
        next.push(child);
    }
    (node as { children: RootContent[] }).children = next;
}

const campaignEmbeds = (locale: Locale, campaigns: CampaignEmbedData[]): Plugin => {
    const campaignsById = new Map(campaigns.map((campaign) => [campaign.id, campaign]));
    return {
        transformers: [
            {
                execution: "sync",
                type: "rehype",
                transform: ({ processor }) => {
                    processor.use(() => (tree: Root) => replaceCampaignEmbeds(tree, campaignsById, locale));
                },
            },
        ],
    };
};

const newsAttachment = attachment({
    supportedMimeTypes: ALLOWED_UPLOAD_TYPES,
    upload: async (file) => {
        const body = new FormData();
        body.append("file", file);

        const response = await fetch("/api/news-attachment", { method: "POST", body });
        if (!response.ok) return null;

        const { url } = (await response.json()) as { url?: string };
        return url ?? null;
    },
});

export function createCarta(locale: Locale, options: CartaOptions = {}) {
    const campaigns = options.campaigns ?? [];
    const pickerListeners = new Set<() => void>();
    const campaignPicker: CampaignPickerController = {
        open: () => {
            for (const listener of pickerListeners) listener();
        },
        subscribe: (listener) => {
            pickerListeners.add(listener);
            return () => {
                pickerListeners.delete(listener);
            };
        },
    };

    return new Carta({
        extensions: [
            safeLinks,
            horizontalRule(locale),
            campaignProfilesIcon(locale, campaignPicker),
            campaignEmbeds(locale, campaigns),
            campaignPickerExtension(locale, campaigns, campaignPicker),
            newsAttachment,
        ],
        sanitizer: false,
    });
}

const markdownImagePattern = /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

export interface MarkdownImage {
    src: string;
    alt: string;
}

/** Returns the first image embedded in markdown content, if it has a safe URL. */
export function markdownFirstImage(content: string): MarkdownImage | null {
    const source = content.replace(/```[\s\S]*?```/g, " ");
    for (const match of source.matchAll(markdownImagePattern)) {
        const src = match[2] ?? match[3];
        if (!src || !/^(https?:|\/|\.)/i.test(src)) continue;
        return { src, alt: match[1] };
    }
    return null;
}

export function markdownExcerpt(content: string, maxLength = 160): string {
    return content
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/^\s*:::campaign.*$/gm, " ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[#>*_~`|-]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLength);
}
