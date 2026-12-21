import { ActionError, defineAction } from "astro:actions";
import { z } from "astro/zod";
import { and, eq } from "drizzle-orm";
import { getDrizzle } from "@db/drizzle";
import { roadmapProgress, roadmapSteps } from "@db/schema";
import { logErrorEvent, logEvent } from "@lib/analytics";
import { enforceRateLimit } from "@lib/rate-limit";
import { cleanText } from "@lib/inputs";

type Db = ReturnType<typeof getDrizzle>;

const stepOrder = { position: "asc" as const, id: "asc" as const };

async function compactPositions(db: Db) {
    const steps = await db.query.roadmapSteps.findMany({
        orderBy: stepOrder,
        columns: { id: true, position: true },
    });
    for (const [index, step] of steps.entries()) {
        if (step.position !== index) {
            await db.update(roadmapSteps).set({ position: index }).where(eq(roadmapSteps.id, step.id));
        }
    }
}

export const submitRoadmapStepEdit = defineAction({
    accept: "json",
    input: z.object({
        stepId: z.number().int().positive().optional(),
        title: z.string().trim().min(1, "errors.roadmapTitleRequired").max(200, "errors.roadmapTitleTooLong"),
        description: z
            .string()
            .trim()
            .min(1, "errors.roadmapDescriptionRequired")
            .max(1000, "errors.roadmapDescriptionTooLong"),
        details: z.string().max(20000, "errors.roadmapDetailsTooLong").optional(),
        dateLabel: z.string().max(120, "errors.roadmapDateTooLong").optional(),
        hidden: z.boolean().optional(),
    }),
    handler: async (input, context) => {
        try {
            if (!context.locals.user || context.locals.user.role !== "admin") {
                throw new ActionError({ code: "UNAUTHORIZED" });
            }

            const title = cleanText(input.title);
            const description = cleanText(input.description);
            if (!title) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.roadmapTitleRequired" });
            }
            if (!description) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.roadmapDescriptionRequired" });
            }

            const db = getDrizzle();
            const values = {
                title,
                description,
                ...(input.details !== undefined ? { details: input.details.trim() } : {}),
                ...(input.dateLabel !== undefined ? { dateLabel: cleanText(input.dateLabel) } : {}),
                ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
            };

            let stepId = input.stepId;
            if (stepId) {
                const existing = await db.query.roadmapSteps.findFirst({ where: { id: stepId } });
                if (!existing) {
                    throw new ActionError({ code: "BAD_REQUEST", message: "errors.roadmapStepNotFound" });
                }
                await db.update(roadmapSteps).set(values).where(eq(roadmapSteps.id, stepId));
            } else {
                const last = await db.query.roadmapSteps.findFirst({
                    orderBy: { position: "desc" },
                    columns: { position: true },
                });
                const [created] = await db
                    .insert(roadmapSteps)
                    .values({ ...values, position: (last?.position ?? -1) + 1 })
                    .returning({ id: roadmapSteps.id });
                stepId = created.id;
            }

            const savedStep = await db.query.roadmapSteps.findFirst({
                where: { id: stepId },
                columns: {
                    id: true,
                    title: true,
                    description: true,
                    details: true,
                    dateLabel: true,
                    hidden: true,
                },
            });
            if (!savedStep) {
                throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
            }

            logEvent({
                type: input.stepId ? "roadmap_step_update" : "roadmap_step_create",
                user: context.locals.user,
                path: context.url?.pathname,
                target: "roadmap_step",
                targetId: stepId,
            });
            return { success: true, stepId, step: savedStep };
        } catch (error) {
            if (error instanceof ActionError) throw error;
            console.error(error);
            logErrorEvent({
                source: "user",
                type: "roadmap_step_save_failed",
                path: context.url?.pathname,
                userId: context.locals.user?.id,
                message: error instanceof Error ? error.message : String(error),
            });
            throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
        }
    },
});

export const deleteRoadmapStep = defineAction({
    accept: "json",
    input: z.object({
        stepId: z.number().int().positive(),
    }),
    handler: async (input, context) => {
        try {
            if (!context.locals.user || context.locals.user.role !== "admin") {
                throw new ActionError({ code: "UNAUTHORIZED" });
            }

            const db = getDrizzle();
            const existing = await db.query.roadmapSteps.findFirst({ where: { id: input.stepId } });
            if (!existing) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.roadmapStepNotFound" });
            }

            await db.delete(roadmapSteps).where(eq(roadmapSteps.id, input.stepId));
            await compactPositions(db);

            logEvent({
                type: "roadmap_step_delete",
                user: context.locals.user,
                path: context.url?.pathname,
                target: "roadmap_step",
                targetId: input.stepId,
            });
            return { success: true };
        } catch (error) {
            if (error instanceof ActionError) throw error;
            console.error(error);
            logErrorEvent({
                source: "user",
                type: "roadmap_step_delete_failed",
                path: context.url?.pathname,
                userId: context.locals.user?.id,
                message: error instanceof Error ? error.message : String(error),
            });
            throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
        }
    },
});

export const moveRoadmapStep = defineAction({
    accept: "json",
    input: z.object({
        stepId: z.number().int().positive(),
        direction: z.enum(["up", "down"]),
    }),
    handler: async (input, context) => {
        try {
            if (!context.locals.user || context.locals.user.role !== "admin") {
                throw new ActionError({ code: "UNAUTHORIZED" });
            }

            const db = getDrizzle();
            const steps = await db.query.roadmapSteps.findMany({
                orderBy: stepOrder,
                columns: { id: true },
            });
            const index = steps.findIndex((step) => step.id === input.stepId);
            if (index === -1) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.roadmapStepNotFound" });
            }

            const targetIndex = input.direction === "up" ? index - 1 : index + 1;
            if (targetIndex < 0 || targetIndex >= steps.length) return { success: true };

            const reordered = [...steps];
            [reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]];
            for (const [position, step] of reordered.entries()) {
                await db.update(roadmapSteps).set({ position }).where(eq(roadmapSteps.id, step.id));
            }

            logEvent({
                type: "roadmap_step_move",
                user: context.locals.user,
                path: context.url?.pathname,
                target: "roadmap_step",
                targetId: input.stepId,
                detail: input.direction,
            });
            return { success: true };
        } catch (error) {
            if (error instanceof ActionError) throw error;
            console.error(error);
            logErrorEvent({
                source: "user",
                type: "roadmap_step_move_failed",
                path: context.url?.pathname,
                userId: context.locals.user?.id,
                message: error instanceof Error ? error.message : String(error),
            });
            throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
        }
    },
});

export const toggleRoadmapProgress = defineAction({
    accept: "json",
    input: z.object({
        stepId: z.number().int().positive(),
        completed: z.boolean(),
    }),
    handler: async (input, context) => {
        const user = context.locals.user;
        try {
            if (!user) {
                throw new ActionError({ code: "UNAUTHORIZED", message: "errors.notAuthorized" });
            }
            await enforceRateLimit("AUTH_LIMITER", `roadmap-progress:${user.id}`);

            const db = getDrizzle();
            const step = await db.query.roadmapSteps.findFirst({
                where: { id: input.stepId, hidden: false },
                columns: { id: true },
            });
            if (!step) {
                throw new ActionError({ code: "BAD_REQUEST", message: "errors.roadmapStepNotFound" });
            }

            if (input.completed) {
                await db
                    .insert(roadmapProgress)
                    .values({ userId: user.id, stepId: input.stepId })
                    .onConflictDoNothing();
            } else {
                await db
                    .delete(roadmapProgress)
                    .where(and(eq(roadmapProgress.userId, user.id), eq(roadmapProgress.stepId, input.stepId)));
            }

            logEvent({
                type: input.completed ? "roadmap_step_complete" : "roadmap_step_reopen",
                user,
                path: context.url?.pathname,
                target: "roadmap_step",
                targetId: input.stepId,
            });
            return { success: true, completed: input.completed };
        } catch (error) {
            if (error instanceof ActionError) throw error;
            console.error(error);
            logErrorEvent({
                source: "user",
                type: "roadmap_progress_failed",
                path: context.url?.pathname,
                userId: user?.id,
                message: error instanceof Error ? error.message : String(error),
            });
            throw new ActionError({ code: "INTERNAL_SERVER_ERROR" });
        }
    },
});
