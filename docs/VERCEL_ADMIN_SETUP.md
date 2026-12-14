# Admin on Vercel

The admin dashboard uses a signed, HttpOnly GitHub login session (eight hours).
The private inbox separately uses Supabase Auth and database RLS.
Decap uses GitHub OAuth to edit `Enes-Balaban17/portfolio-website` on `main`.
GitHub authorization is separate from Supabase login and the Vercel Git integration.

## One-time configuration

1. Register a GitHub OAuth App at <https://github.com/settings/applications/new>.
   - Name: `Enes Balaban CMS`
   - Homepage: `https://enesbalaban.dev`
   - Authorization callback: `https://enesbalaban.dev/api/cms-auth`
2. Generate its client secret. In the Vercel project, add these **Production** environment variables:
   - `CMS_GITHUB_CLIENT_ID`: the OAuth App client ID.
   - `CMS_GITHUB_CLIENT_SECRET`: its secret; use the Sensitive setting.
3. Redeploy after changing environment variables. Do not place the secret in Git,
   browser configuration, screenshots, or chat messages.
4. Keep Vercel connected to this repository with production branch `main`.

## Editing

Open <https://enesbalaban.dev/admin/> and choose **Login with GitHub**. Then open
CMS and choose **Login with GitHub** in the editor. Authorize the app
using `Enes-Balaban17`. The server checks the GitHub account and repository write
permission before handing the editor its user token. The scope is `public_repo`
because the portfolio is public. GitHub OAuth scopes cover public repositories
generally, not just this repository. Revoke this app in GitHub settings if
editor access needs to be revoked.

The dashboard session contains only a signed owner identity and expiry, never
the GitHub access token. Signing out clears that session; sign out of Decap
separately to clear the editor's locally stored authorization. Rotating the
OAuth client secret invalidates dashboard sessions. Private messages use
`/admin/supabase-login.html`; if the Supabase project is paused or deleted,
restore it or configure the replacement before attempting inbox access.

Saving a collection or upload commits to `main` and triggers Vercel. Wait for a
successful production deployment before checking the public page. The local
Decap proxy remains available using `npx decap-server` with a local HTTP server.

## Validation and troubleshooting

- Run `npm run check` and `npm run test:cms-auth` before deployment.
- `/api/cms-auth?provider=github` should redirect to GitHub. A 503 means the
  Production OAuth variables are missing from that deployment.
- Use canonical `enesbalaban.dev` for remote login; the OAuth popup only sends
  credentials back to that exact origin.
- Restart denied/expired attempts from CMS. Cookies are HTTPS-only, HttpOnly,
  SameSite=Lax, and expire after ten minutes. PKCE and browser-bound state
  protect code exchange. Concurrent attempts replace the pending attempt.
- Supabase login alone does not grant GitHub write permission. GitHub login
  alone does not bypass the private inbox's database RLS.
- If GitHub authorization expires or is revoked, log out of Decap and sign in
  again. This broker does not persist GitHub refresh tokens.
- Test complete login, upload, save, and deployment with the owner account.
  Automated checks cannot substitute for this live authorization step.

`vercel.json` preserves admin noindex headers. The OAuth route sends no-store
headers, never logs codes or tokens, and exchanges the secret on the server.
Public pages remain static; the OAuth broker is a Vercel Function.
