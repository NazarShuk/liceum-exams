[https://liceum-exams.nshis.com/](https://liceum-exams.nshis.com/)

# Liceum Exams

Єдиний портал вступу до Наукового ліцею Житомирської політехніки.

## Google Sheets sync

Admins can connect a campaign to a Google spreadsheet from the campaign editor. Each form in the campaign gets its own tab, laid out like a Google Forms response sheet, including the student and guardian details shown in the admin applications table. Status and notes sync both ways; other cells are rewritten from the website. Website changes are pushed to the sheet in the background right after they happen. Spreadsheet edits reach the website on the cron trigger every two minutes, and "Sync now" runs a sync immediately.

Setup:

1. In Google Cloud, enable the Google Sheets API, add the `https://www.googleapis.com/auth/spreadsheets` scope to the OAuth consent screen, and add `<origin>/api/google/sheets` as a redirect URI on the OAuth client used for sign-in. Register the production origin and any origin used for local testing.
2. Configure Worker secrets:
    - `GOOGLE_CLIENT_SECRET` (already used for Google sign-in)
    - `SHEETS_TOKEN_KEY`: 32 random bytes, base64 encoded (for example `openssl rand -base64 32`). It encrypts stored Google refresh tokens.
3. Apply the new D1 migration with `npm run db:apply:remote` and deploy. The Worker needs the cron trigger from `wrangler.jsonc`.

If the Google OAuth consent screen is in "Testing" mode, Google expires refresh tokens after 7 days and the admin will need to reconnect. Publishing the consent screen (or using an Internal app for a Workspace domain) avoids that.
