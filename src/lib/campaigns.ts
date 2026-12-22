import { getDrizzle } from "@db/drizzle";
import type { CampaignEmbedData } from "@lib/markdown";

/** Campaigns and their profiles available to the `:::campaign{id=...}` Markdown directive. */
export async function loadCampaignEmbedData(): Promise<CampaignEmbedData[]> {
    const db = getDrizzle();
    const campaigns = await db.query.campaigns.findMany({
        columns: { id: true, title: true },
        with: {
            profiles: {
                columns: { id: true, title: true, description: true },
            },
        },
        orderBy: { id: "asc" },
    });

    return campaigns.map((campaign) => ({
        id: campaign.id,
        title: campaign.title,
        profiles: campaign.profiles.map((profile) => ({
            id: profile.id,
            title: profile.title,
            description: profile.description,
        })),
    }));
}
