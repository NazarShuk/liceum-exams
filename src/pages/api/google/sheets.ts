import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { getDrizzle } from "@db/drizzle";
import { campaignSheets, googleSheetsConnections } from "@db/schema";
import { localizePath } from "@i18n/config";
import { logErrorEvent } from "@lib/analytics";
import { rateLimit } from "@lib/rate-limit";
import { encryptToken } from "@lib/sheets/crypto";
import { exchangeOAuthCode, fetchGoogleEmail, SheetsConfigError } from "@lib/sheets/google";

const STATE_COOKIE = "sheets_oauth_state";
const SHEETS_SCOPE = "openid email https://www.googleapis.com/auth/spreadsheets";

function applicationsPath(
    locale: Parameters<typeof localizePath>[0],
    campaignId: number,
    params: Record<string, string>,
) {
    const query = new URLSearchParams({ campaign: String(campaignId), ...params });
    return `${localizePath(locale, "/admin/applications")}?${query}`;
}

export const GET = (async (context) => {
    const user = context.locals.user;
    if (!user || user.role !== "admin") return new Response(null, { status: 403 });

    if (!(await rateLimit("AUTH_LIMITER", `google-sheets:${context.clientAddress}`))) {
        logErrorEvent({ source: "server", type: "auth_google_sheets_rate_limited", path: context.url.pathname });
        return new Response(null, { status: 429 });
    }

    if (context.url.searchParams.has("start")) {
        const campaignId = Number.parseInt(context.url.searchParams.get("campaign") ?? "", 10);
        const db = getDrizzle();
        const campaign =
            Number.isInteger(campaignId) && campaignId > 0
                ? await db.query.campaigns.findFirst({ where: { id: campaignId } })
                : undefined;
        if (!campaign) return new Response(null, { status: 400 });

        if (!env.SHEETS_TOKEN_KEY || !env.GOOGLE_CLIENT_SECRET) {
            return context.redirect(
                applicationsPath(context.locals.locale, campaignId, { sheetError: "notConfigured" }),
            );
        }

        const nonce = crypto.randomUUID();
        context.cookies.set(STATE_COOKIE, `${nonce}|${campaignId}`, {
            httpOnly: true,
            secure: true,
            sameSite: "lax",
            path: "/",
            maxAge: 60 * 10,
        });
        const params = new URLSearchParams({
            client_id: env.GOOGLE_CLIENT_ID,
            redirect_uri: `${context.url.origin}/api/google/sheets`,
            response_type: "code",
            scope: SHEETS_SCOPE,
            state: nonce,
            access_type: "offline",
            prompt: "consent",
        });
        return context.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
    }

    const [nonce, campaignValue = ""] = (context.cookies.get(STATE_COOKIE)?.value ?? "").split("|");
    context.cookies.delete(STATE_COOKIE, { path: "/" });
    const campaignId = Number.parseInt(campaignValue, 10);
    const code = context.url.searchParams.get("code") || "";

    if (!nonce || nonce !== context.url.searchParams.get("state") || !code || !Number.isInteger(campaignId)) {
        logErrorEvent({ source: "server", type: "auth_google_sheets_bad_state", path: context.url.pathname });
        if (Number.isInteger(campaignId) && campaignId > 0) {
            return context.redirect(applicationsPath(context.locals.locale, campaignId, { sheetError: "oauth" }));
        }
        return new Response(null, { status: 400 });
    }

    try {
        const tokens = await exchangeOAuthCode(code, `${context.url.origin}/api/google/sheets`);
        if (!tokens.refreshToken) {
            logErrorEvent({
                source: "server",
                type: "auth_google_sheets_no_refresh_token",
                path: context.url.pathname,
            });
            return context.redirect(applicationsPath(context.locals.locale, campaignId, { sheetError: "oauth" }));
        }
        const googleEmail = await fetchGoogleEmail(tokens.accessToken);
        const encrypted = await encryptToken(tokens.refreshToken);

        const db = getDrizzle();
        await db
            .insert(googleSheetsConnections)
            .values({
                userId: user.id,
                googleEmail,
                refreshToken: encrypted,
                status: "active",
            })
            .onConflictDoUpdate({
                target: googleSheetsConnections.userId,
                set: { googleEmail, refreshToken: encrypted, status: "active" },
            });
        // Reconnecting hands the campaign's link to the admin who authorized it.
        await db
            .update(campaignSheets)
            .set({ connectionUserId: user.id })
            .where(eq(campaignSheets.campaignId, campaignId));
    } catch (error) {
        console.error("Google Sheets OAuth failed", error);
        logErrorEvent({
            source: "server",
            type: "auth_google_sheets_exception",
            path: context.url.pathname,
            message: error instanceof Error ? error.message : String(error),
        });
        const code = error instanceof SheetsConfigError ? "notConfigured" : "oauth";
        return context.redirect(applicationsPath(context.locals.locale, campaignId, { sheetError: code }));
    }

    return context.redirect(applicationsPath(context.locals.locale, campaignId, { sheet: "connected" }));
}) satisfies APIRoute;
