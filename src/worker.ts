import { handle } from "@astrojs/cloudflare/handler";
import { runScheduledSheetSync } from "./lib/sheets/sync";

export default {
    fetch: handle,
    async scheduled(_controller, _env, ctx) {
        ctx.waitUntil(runScheduledSheetSync());
    },
} satisfies ExportedHandler<Env>;
