import { attachment } from "@cartamd/plugin-attachment";
import { Carta, type Plugin } from "carta-md";
import type { Element, Root } from "hast";
import { ALLOWED_UPLOAD_TYPES } from "@lib/uploads";
import { translate } from "@i18n/index";
import type { Locale } from "@i18n/config";
import HrIcon from "@components/icons/HrIcon.svelte";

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

export function createCarta(locale: Locale) {
    return new Carta({
        extensions: [safeLinks, horizontalRule(locale), newsAttachment],
        sanitizer: false,
    });
}

/** Ukrainian instance used for server-side rendering of stored news. */
export const carta = createCarta("uk");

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
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[#>*_~`|-]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLength);
}
