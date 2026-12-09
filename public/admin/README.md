# Admin Console Frontend (`public/admin`)

Zero-dependency, CSP-strict ES module SPA mounted by `src/admin-ui/index.js` at `/admin/`.

## Architecture

- **Shell**: `index.html` + `admin.css` + `js/main.js` — collapsible ink-black rail, sticky top bar with tenant switcher, theme toggle, account dropdown, accessible modal host, and toast stack.
- **Design language** (`admin.css`): "Porcelain & Kiln" — warm paper / charcoal surfaces, a single cobalt accent, glaze signal colours (jade = pass, ochre = review, cinnabar = block), square geometry, condensed display numerals, system fonts only (CSP allows no external assets).
- **Auth stage**: `js/stage.js` — canvas animation on the login/setup pages: sample content drifts through a "kiln gate" and comes out passed, marked for review, or redacted. Decorative only (`aria-hidden`), honours `prefers-reduced-motion`, stops when detached.
- **API Client**: `js/api.js` — sole owner of `/admin/api/*` URLs, `same-origin` session cookies, and `X-CSRF-Token` write headers.
- **Views** (`js/views/`):
  - `auth.js` — one-time setup (`/init`), local + AzureKiln OAuth2/OIDC SSO login (`/login`), and password rotation (`/password`).
  - `dashboard.js` — operational overview, pending queue/report counters, recent audit feed, and SDK integration snippet.
  - `apps.js` — application lifecycle, one-time key reveal, key inspection, rotation with grace window, and revocation.
  - `keywords.js`, `ip-rules.js`, `scenes.js`, `reviews.js`, `reports.js`, `audit.js` — tenant-scoped moderation controls and system audit view.
  - `admins.js` — administrator accounts, roles (`super`, `admin`, `viewer`), email assignment, and SSO subject binding.
  - `settings.js` — database-backed runtime settings (`publicOrigin`, `keyGraceMs`, `sessionTtlMs`, `sessionIdleMs`) and AzureKiln OAuth2 / OIDC SSO configuration + live discovery/JWKS test.
