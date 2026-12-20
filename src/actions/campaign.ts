import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { and, eq, inArray } from "drizzle-orm";
import { getDrizzle } from "@db/drizzle";
import { campaigns, campaignsToProfiles, applications, profiles } from "@db/schema";
import { deleteFormIfUnused } from "@lib/forms";
import { logEvent } from "@lib/analytics";
import { requestSheetSync } from "@lib/sheets/trigger";

const dateInput = z.string().refine((value) => {
    if (value === "") return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "errors.invalidDate");

export const submitCampaignEdit = defineAction({
    accept: "json",
    input: z.object({
        campaignId: z.number().int().positive().optional(),
        title: z.string().trim().min(1, "errors.campaignTitleRequired"),
        beginsAt: dateInput,
        endsAt: dateInput,
        profileIds: z.array(z.number().int().positive()),
        allowMultipleProfiles: z.boolean(),
    }),
    handler: async (input, context) => {
        try {
            if (!context.locals.user || context.locals.user.role !== "admin") {
                throw new ActionError({ code: "UNAUTHORIZED" });
            }

            const db = getDrizzle();
            const profileIds = [...new Set(input.profileIds)];
            const existingProfiles = profileIds.length
                ? await db.select({ id: profiles.id }).from(profiles).where(inArray(profiles.id, profileIds))
                : [];

            if (existingProfiles.length !== profileIds.length) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.profilesNotFound" });
            }

            const values = {
                title: input.title,
                // Calendar days are stored as UTC; the end date covers its whole day.
                // shortcut: dates are UTC, not Kyiv time, add a timezone once campaigns run by the hour
                beginsAt: input.beginsAt ? new Date(`${input.beginsAt}T00:00:00.000Z`) : null,
                endsAt: input.endsAt ? new Date(`${input.endsAt}T23:59:59.999Z`) : null,
                allowMultipleProfiles: input.allowMultipleProfiles,
            };

            const currentAssignments = input.campaignId
                ? await db
                      .select({ profileId: campaignsToProfiles.profileId })
                      .from(campaignsToProfiles)
                      .where(eq(campaignsToProfiles.campaignId, input.campaignId))
                : [];
            const currentProfileIds = currentAssignments.map(({ profileId }) => profileId);
            const removedProfileIds = currentProfileIds.filter((id) => !profileIds.includes(id));
            const addedProfileIds = profileIds.filter((id) => !currentProfileIds.includes(id));

            // Validate everything before writing so a bad profile cannot leave a half-saved campaign.
            for (const profileId of addedProfileIds) {
                const existingAssignment = await db.query.campaignsToProfiles.findFirst({
                    where: { profileId: profileId },
                });
                if (existingAssignment) {
                    throw new ActionError({ code: "BAD_REQUEST", message: "errors.profileAlreadyInCampaign" });
                }
            }

            let campaignId = input.campaignId;
            if (campaignId) {
                const existingCampaign = await db.query.campaigns.findFirst({
                    where: { id: campaignId },
                });
                if (!existingCampaign) {
                    throw new ActionError({ code: "BAD_REQUEST", message: "errors.campaignNotFound" });
                }
                await db.update(campaigns).set(values).where(eq(campaigns.id, campaignId));
            } else {
                const [createdCampaign] = await db.insert(campaigns).values(values).returning({ id: campaigns.id });
                campaignId = createdCampaign.id;
            }

            if (removedProfileIds.length) {
                await db
                    .delete(campaignsToProfiles)
                    .where(
                        and(
                            eq(campaignsToProfiles.campaignId, campaignId),
                            inArray(campaignsToProfiles.profileId, removedProfileIds),
                        ),
                    );

                for (const profileId of removedProfileIds) {
                    // Keep profiles that have applications as history; drop the rest so they do not float around.
                    const applicationCount = await db.$count(applications, eq(applications.profileId, profileId));
                    if (applicationCount > 0) continue;

                    const removedProfile = await db.query.profiles.findFirst({ where: { id: profileId } });
                    await db.delete(profiles).where(eq(profiles.id, profileId));
                    if (removedProfile?.formId) {
                        await deleteFormIfUnused(db, removedProfile.formId);
                    }
                }
            }
            for (const profileId of addedProfileIds) {
                await db.insert(campaignsToProfiles).values({ campaignId, profileId });
            }

            logEvent({
                type: input.campaignId ? "campaign_update" : "campaign_create",
                user: context.locals.user,
                path: context.url?.pathname,
                target: "campaigns",
                targetId: campaignId,
            });
            requestSheetSync([campaignId], context.locals.cfContext);
            return { success: true, campaignId };
        } catch (error) {
            if (error instanceof ActionError) throw error;
            console.error(error);
            throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
        }
    },
});

export const deleteCampaign = defineAction({
    accept: "json",
    input: z.object({
        campaignId: z.number().int().positive(),
    }),
    handler: async (input, context) => {
        try {
            if (!context.locals.user || context.locals.user.role !== "admin") {
                throw new ActionError({ code: "UNAUTHORIZED" });
            }

            const db = getDrizzle();
            const existingCampaign = await db.query.campaigns.findFirst({
                where: { id: input.campaignId },
            });
            if (!existingCampaign) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.campaignNotFound" });
            }

            const campaignProfiles = await db
                .select({ id: profiles.id, formId: profiles.formId })
                .from(campaignsToProfiles)
                .innerJoin(profiles, eq(profiles.id, campaignsToProfiles.profileId))
                .where(eq(campaignsToProfiles.campaignId, input.campaignId));

            await db.delete(campaigns).where(eq(campaigns.id, input.campaignId));

            // Drop profiles with no application history so they and their forms do not float around.
            for (const profile of campaignProfiles) {
                const applicationCount = await db.$count(applications, eq(applications.profileId, profile.id));
                if (applicationCount > 0) continue;

                await db.delete(profiles).where(eq(profiles.id, profile.id));
                if (profile.formId) await deleteFormIfUnused(db, profile.formId);
            }

            logEvent({
                type: "campaign_delete",
                user: context.locals.user,
                path: context.url?.pathname,
                target: "campaigns",
                targetId: input.campaignId,
            });
            return { success: true };
        } catch (error) {
            if (error instanceof ActionError) throw error;
            console.error(error);
            throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
        }
    },
});
