# AGENTS.md

Guidance for coding agents working in this repository.

## Project

Enrollment portal for the Lyceum of Zhytomyr Polytechnic. Applicants and parents submit and track applications; admins manage campaigns, profiles, forms, applications, groups, users, and news.

Stack:

- Astro 7 with server output and the Cloudflare adapter
- Svelte 5 islands (runes syntax) and Tailwind CSS 4
- Cloudflare Workers, D1, R2, Analytics Engine, rate limiters, and Cron Triggers
- Drizzle ORM 1.x (release candidate) on SQLite/D1
- Node >= 22.12

There is no automated test suite or linter. Validate changes with `npm run check` and `npm run build`.

## Commands

- `npm run dev` starts Astro dev. Cron Triggers do not fire in dev.
- `npm run check` runs `astro check` for types, Svelte, and Astro diagnostics.
- `npm run build` produces `dist/`, including the Cloudflare Worker.
- `npm run format` and `npm run format:check` use Prettier.
- `npm run db:generate -- --name <migration_name>` creates a Drizzle migration.
- `npm run db:apply` applies migrations to the local D1 database.
- `npm run db:apply:remote` applies migrations to production D1.
- `npm run db:studio` opens Drizzle Studio against the local database.

Run `npx astro sync` if `astro:actions` types look stale after adding or renaming actions.

## Layout

- `src/pages/`: routes and API endpoints. Admin pages live in `src/pages/admin/`.
- `src/actions/`: Astro actions, one file per domain, registered in `src/actions/index.ts`.
- `src/components/`: Svelte components and islands.
- `src/lib/`: server-side domain logic. Keep business rules here instead of duplicating them in pages and actions.
- `src/db/schema.ts`: Drizzle table definitions. `src/db/relations.ts` defines relational query relations.
- `src/i18n/messages/uk.ts` and `en.ts`: all user-facing strings.
- `src/middleware.ts`: locale routing, session loading, `/cabinet` and `/admin` guards.
- `src/worker.ts`: custom Worker entrypoint that wraps the Astro handler and exports the `scheduled` handler.
- `migrations/`: generated D1 migrations. Do not hand-edit generated SQL or snapshots unless fixing a mistake immediately after generation.
- `worker-configuration.d.ts`, `.astro/`, and `dist/` are generated. Prefer editing source files.

## Database

- Use `getDrizzle()` from `src/db/drizzle.ts`.
- Relational queries use `db.query.<table>.findFirst({ where: { ... }, with: { ... } })`. Use `and`, `eq`, `inArray`, and similar helpers for SQL-style queries.
- Timestamps stored as text often use SQLite `CURRENT_TIMESTAMP` format (`YYYY-MM-DD HH:MM:SS` in UTC). Parse it explicitly when using `Date`.
- `applications.answers` is a JSON object keyed by form field slug. File answers are `{ key: string }`.
- `applications.status` is constrained by `APPLICATION_STATUSES` in `src/lib/status.ts`; notes are limited to 5000 characters.
- Add tables or columns in `src/db/schema.ts`, then generate a migration. Update both local and remote D1 for deployment.

## Actions and auth

- Actions use `defineAction` with zod input and throw `ActionError` with translation keys as messages. Resolve keys on the client with `translateMessage`.
- Admin-only actions must check `context.locals.user?.role === "admin"` themselves. Page guards do not protect actions.
- Middleware only guards `/cabinet` and `/admin` pages. Actions and `/api` routes are not guarded there and must check the session and role themselves.
- Log failures with `logErrorEvent` and successful admin mutations with `logEvent` from `src/lib/analytics.ts`.
- Rate-limit actions that can be abused, using `enforceRateLimit` or `rateLimit`.
- Google sign-in uses a JWT session cookie signed with `JWT_SECRET` (`src/actions/auth.ts`, `src/pages/api/google.ts`).

## i18n and UI

- Ukrainian is the default locale at `/`; English uses `/en`. Middleware handles the rewrite, so pages exist only once.
- `uk.ts` defines the message keys. `en.ts` is typed against `keyof typeof uk`, so every new key must be added to both files.
- Use `useTranslations(locale)` or `translate(locale, key)` on the server and in Svelte. Do not leave user-facing text hardcoded.
- Use `localizePath(locale, path)` for links.
- Svelte components use Svelte 5 runes (`$props`, `$state`, `$derived`, `onclick`). Follow the existing Tailwind and class conventions (`card`, `btn-default`, `btn-danger`, etc.).
- Prefer plain, direct sentences in code comments, docs, and UI copy. Avoid em dashes.

## Cloudflare specifics

- Import bindings from `cloudflare:workers` with `import { env } from "cloudflare:workers"`.
- `wrangler.jsonc` points `main` at `src/worker.ts`. Keep the `fetch` handler from `@astrojs/cloudflare/handler` and the `scheduled` handler when editing it.
- Build output in `dist/server` is what Wrangler deploys. The cron runs `runScheduledSheetSync()` every two minutes.
- `context.locals.cfContext.waitUntil(...)` is available in pages, actions, and API routes for background work. This is how website changes trigger an immediate Sheets sync.
- New secrets or vars may need typings in `src/env.d.ts`; do not commit `.env`.
- New cron or trigger changes can take up to about 15 minutes to start firing after deployment.

## Google Sheets sync

Campaigns can be linked to one Google spreadsheet. One tab per form is managed by the app and laid out like a Google Forms response sheet.

- `src/lib/sheets/sync.ts`: layout management, three-way merge, lease and pending loop.
- `src/lib/sheets/google.ts`: token refresh and Sheets REST calls.
- `src/lib/sheets/layout.ts`: column keys, ordering, metadata, and batch requests.
- `src/lib/sheets/tables.ts`: Google Sheets Table helpers (range, column properties, add/update requests).
- `src/lib/sheets/merge.ts`: pure conflict and validation helpers for editable fields.
- `src/lib/sheets/trigger.ts`: marks a campaign pending and runs a background sync after website actions.
- `src/actions/sheet.ts`: admin connect, attach, sync, disconnect, and conflict resolution actions.
- `src/components/SheetLinkButton.svelte` and `SheetModal.svelte`: the Google Sheets control on the admin applications table. Unlinked campaigns show "Link a sheet" (setup modal); linked campaigns show "Open in Google Sheets" and a three-dot options button that opens the manage modal.
- `src/pages/api/google/sheets.ts`: admin OAuth flow with the `spreadsheets` scope. It always returns to the applications page with the campaign selected and the modal reopened.

Important invariants:

- Only `Status` and `Notes` are editable in the sheet. Every other managed column is read-only and rewritten from the website. User formatting, comments, extra columns, and extra tabs must never be overwritten.
- The sync owns only managed cells. Columns are located through developer metadata, with header text as fallback.
- Each managed tab is a Google Sheets Table (`addTable`) covering the managed columns. Its id is stored in `sheet_tabs.table_id`; rows are added inside the table or inserted at its end with the table range updated. Do not overwrite table `rowsProperties` or custom user column properties. The Status column uses a `DROPDOWN` table column type.
- Table metadata arrives through `spreadsheets.get` only when the field mask includes `sheets.tables`.
- Row, column, and sheet developer metadata is not returned by `spreadsheets.get`. Always read it with `developerMetadata:search` (`searchDeveloperMetadata` in `google.ts`). This was a production bug that exhausted the metadata storage quota.
- Deduplicate developer metadata by sheet, campaign, form, and key before creating more.
- Website writes happen in the background and set `campaign_sheets.sync_pending`. `syncCampaign` clears the flag before reading and only releases its lease if the flag is still clear, so edits made during a run trigger one more pass.
- Sheet-to-website changes rely on the two-minute cron and the manual "Sync now" button. There is no Apps Script or webhook.
- The connection refresh token is encrypted with `SHEETS_TOKEN_KEY`.
- Values are written to the spreadsheet with `RAW` input to avoid formula interpretation. Notes must stay within 5000 characters and statuses must be in `APPLICATION_STATUSES`.

When adding website mutations that affect sheet data, call `requestSheetSync(campaignIds, context.locals.cfContext)` after the write. Group and teacher changes are intentionally not synced.

## Misc

- Preserve the clean separation between pure helpers and Cloudflare-bound code so helpers can be exercised with Node.
- Prefer reusing existing helpers: `cleanText`, `cleanInput`, `cleanList`, `deleteFormIfUnused`, `formatAnswer`, `cellToString`, `logEvent`, `logErrorEvent`, and the status helpers.
- Before finishing, run `npm run check` and, for changes touching the Worker entry, routes, or dependencies, `npm run build`.

# Design guide

Visual and UI conventions for this project. The goal is a calm, official, accessible portal in the spirit of Diia, using the lyceum palette and the e-Ukraine typeface.

## Principles

- Prefer clarity and calm over decoration. Pages are mostly text, cards, forms, and tables.
- Use design tokens from `src/styles/global.css`, not raw hex values.
- Design for both light and dark themes from the start.
- Use existing component classes before adding new CSS.
- Every interface must work in Ukrainian and English and on mobile and desktop.
- Keep copy plain and direct. Avoid em dashes.

## Design tokens

Tokens are defined in `@theme` in `src/styles/global.css` and exposed as Tailwind colors.

| Token | Use |
| --- | --- |
| `page` | Page background |
| `card` | Card and panel surface |
| `black` | Primary text, flips in dark mode |
| `white` | Header, sidebar, and raised surfaces, flips in dark mode |
| `liceum-blue` | Primary brand accent, links, outlines, focus rings |
| `liceum-green`, `liceum-orange`, `liceum-red` | Card accents and semantic highlights |
| `liceum-grey` | Muted brand gray |
| `diia-blue` | Links, info and accepted status |
| `diia-green` | Success text and pending status |
| `diia-red`, `diia-scarlet` | Errors, destructive states, validation |
| `diia-bright-grey` | Borders, dividers, hover fills |
| `diia-grey` | Placeholders and disabled text |
| `diia-gorse` | Pinned or highlighted backgrounds |
| `overlay` | Modal and backdrop base color |
| `on-brand` | Text on solid brand buttons |
| `brand-blue`, `brand-red` | Fixed button fills that do not flip with the theme |

Important rules:

- Theme-aware colors use CSS `light-dark()`. `:root` sets `color-scheme: light` and `.dark` sets `color-scheme: dark`, so tokens adapt automatically.
- Colors under "Fixed colors for solid accent surfaces" are intentionally theme-independent. Keep using `text-on-brand` on `bg-brand-blue` and `bg-brand-red`.
- For tinted text or backgrounds, use opacity modifiers such as `text-black/70`, `text-black/60`, `bg-black/5`, `bg-liceum-blue/10`, or `hover:bg-liceum-blue/5`.
- Error text uses `text-diia-red` or `text-diia-scarlet`. Success text uses `text-diia-green` or `text-liceum-green`.

## Typography

- Typeface: e-Ukraine, loaded through Astro fonts. Weights are light, regular, and bold.
- The global rule makes text light by default with `16px/24px` at large screens. Do not add heavier weights without a reason.
- Headings use the global `h1` to `h4` scales. Use semantic heading elements rather than restyling paragraphs.
- Body copy is the default. Secondary text uses `text-black/60` or `text-black/70` and often `text-sm`.
- Long-form content uses `.markdown-body` (rendered Carta previews and public news) and `.news-article` (full news page). Use these classes for article content instead of inventing new prose styles.
- Code uses the monospace stack defined for `.markdown-body` and `.carta-font-code`.

## Layout

`src/layouts/Layout.astro` provides the page shell: sticky header, sidebar, theme and language controls, and the main content area.

- Header height is 4rem. The desktop sidebar is sticky below it.
- Main padding is `px-4 py-4 sm:px-6 sm:py-5 lg:px-8 lg:py-6`. Pass `noPadding` to `Layout` only for full-bleed screens like the applications table.
- Headings sit at the top of a page with a small bottom spacing, typically `mb-4`.
- Form and page sections are usually vertical flex stacks with `gap-4`. Toolbars and action rows use `flex flex-wrap items-center gap-2` or `gap-3`.
- Use `min-w-0` on flex children that contain long text or tables.
- Content should be fluid. Avoid fixed pixel widths except for intentional controls like the mobile sidebar or small icon buttons.

## Components

Shared classes live in `@layer components` in `src/styles/global.css`. Reuse them.

### Buttons

- `.btn-default`: primary action, solid brand blue, pill shape.
- `.btn-danger`: destructive primary action, solid brand red.
- `.btn-secondary`: secondary action, outlined in brand blue.
- `.btn-outline` and `.btn-outline-danger`: compact outline buttons for table rows and dense admin controls.
- `.icon-button` and `.icon-button-danger`: round icon-only actions. Always include an `aria-label`.
- `.back-link`: quiet back navigation link.

Buttons already handle disabled styling, active press scale, and focus rings. Do not recreate those states with one-off utilities.

### Surfaces

- `.card`: bordered surface with rounded corners, padding, and a `--card-accent` border color. Default accent is brand blue.
- `.card-dashed`: dashed interactive "add" surface.
- `.list-colors`: apply to a list of `.card` elements to rotate blue, green, and orange accents with a light tinted background.
- Use `border border-diia-bright-grey` for simple dividers and inner panels when a full card is too heavy.
- Use `rounded` or small radius for inner panels and conflict boxes. Large pill radii are for buttons and badges.

### Badges and status

- `.badge` is the base pill, usually with `.badge-tag`, `.badge-muted`, or `.badge-pinned`.
- Status badges are generated by `statusClass` and `statusLabel` in `src/lib/status.ts`. Do not hardcode status colors in pages.
- The `attention` status gets a pulsing dot through `.status-attention`. Reduced-motion users see a static dot.

### Forms

Global element styles cover text inputs, textareas, selects, checkboxes, and radios. Do not restyle them from scratch.

- Inputs and selects sit on a transparent background with a blue bottom border and no full outline.
- Placeholders use `diia-grey`.
- Validation errors use `aria-invalid="true"`, which switches the border and text to the error color.
- Checkboxes and radios are custom-styled. Use real inputs and labels for accessibility.
- Show validation or action errors near the control or form, with `role="alert"` and error color. Use `role="status"` for saved confirmations.
- Disable submit buttons while requests are in flight and change the label to a working state where it helps.

### Modals

- Use `.modal-backdrop` and `.modal-panel` for standard modal dialogs.
- Large editors (profile, form, group) use a full-height responsive dialog with a sticky header and a scrollable body. Match that pattern for complex editors.
- Modal content should stop click propagation from the backdrop, close on backdrop click where appropriate, and have an accessible label (`aria-labelledby`).

### Tables and admin screens

- Admin tables are desktop-heavy and scroll inside a fixed-height container. Check `ApplicationsTable.svelte` and existing admin pages before introducing a new table pattern.
- Wrap toolbars above tables and keep filters and primary actions in a consistent row.
- For long admin forms, keep related controls grouped in a `.card` or a bordered panel with a clear heading.

## Icons

- Icons use Material Symbols Outlined.
- The icon set is subset through the `icons` array in `src/layouts/Layout.astro`. Add any new icon name to that array, or it will render as text.
- Use `<span class="material-symbols-outlined" aria-hidden="true">name</span>` for decorative icons and provide a text or `aria-label` alternative for icon-only controls.

## Theme and motion

- Theme is toggled by `ThemeToggle`, stored in `localStorage`, and initialized before paint in `Layout.astro`.
- Dark mode changes tokens, not component classes. If a component needs explicit dark behavior, check whether a token should be adjusted instead.
- Respect `prefers-reduced-motion`: existing global rules disable smooth scrolling and the attention pulse. New animations should do the same.
- Keep motion short and functional: hover color changes, 300ms sidebar transform, subtle scale on button press.

## Accessibility

- Every control needs a visible label or an `aria-label`.
- Keep focus styles visible. Existing buttons use focus-visible outlines; if you add custom controls, include a focus-visible outline.
- Do not rely on color alone for status or errors. Pair color with text, an icon, or a badge.
- Use semantic HTML: headings for hierarchy, buttons for actions, links for navigation, lists for lists.
- Interactive elements need keyboard access. Avoid clickable `div` elements without keyboard handling.

## Bilingual and responsive checks

Before finishing UI work, check:

- Light and dark themes.
- Ukrainian at `/` and English at `/en`.
- Narrow mobile width and desktop width.
- Long translated labels, especially in buttons and filters.
- Keyboard focus order and visible focus rings.

