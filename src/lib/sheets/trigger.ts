import { inArray } from "drizzle-orm";
import { getDrizzle } from "@db/drizzle";
import { campaignSheets } from "@db/schema";
import { logErrorEvent } from "@lib/analytics";
import { syncCampaign } from "./sync";

/**
 * Marks the connected campaigns as changed and pushes them to Google Sheets
 * after the current response. Safe to call for unconnected campaigns.
 */
export function requestSheetSync(
    campaignIds: (number | null | undefined)[],
    cfContext: ExecutionContext | undefined,
): void {
    if (!cfContext) return;
    const ids = [...new Set(campaignIds.filter((id): id is number => typeof id === "number" && id > 0))];
    if (ids.length === 0) return;

    cfContext.waitUntil(
        (async () => {
            try {
                const db = getDrizzle();
                const linked = await db
                    .select({ campaignId: campaignSheets.campaignId })
                    .from(campaignSheets)
                    .where(inArray(campaignSheets.campaignId, ids));
                if (linked.length === 0) return;

                const linkedIds = linked.map((row) => row.campaignId);
                await db
                    .update(campaignSheets)
                    .set({ syncPending: true })
                    .where(inArray(campaignSheets.campaignId, linkedIds));

                for (const campaignId of linkedIds) {
                    try {
                        const result = await syncCampaign(campaignId);
                        if (!result.ok && result.error !== "sheet.error.busy") {
                            logErrorEvent({
                                source: "server",
                                type: "sheet_sync_failed",
                                message: `${campaignId}:${result.error}`,
                            });
                        }
                    } catch (error) {
                        console.error("Background sheet sync failed", campaignId, error);
                        logErrorEvent({
                            source: "server",
                            type: "sheet_sync_exception",
                            message: error instanceof Error ? error.message : String(error),
                        });
                    }
                }
            } catch (error) {
                console.error("Could not schedule sheet sync", error);
                logErrorEvent({
                    source: "server",
                    type: "sheet_sync_schedule_failed",
                    message: error instanceof Error ? error.message : String(error),
                });
            }
        })(),
    );
}
