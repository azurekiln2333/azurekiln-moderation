# Admin Console Frontend (`public/admin`)

Zero-dependency, CSP-strict ES module SPA mounted by `src/admin-ui/index.js` at `/admin/`.

## Architecture

- **Shell**: `index.html` + `admin.css` + `js/main.js` — inset layout: header and light sidebar on the tinted canvas, the working area in one rounded panel with the version in its footer; theme toggle, account dropdown, accessible modal host, and toast stack.
- **Design language** (`admin.css`): blue-white palette, one blue accent, green / amber / red only for pass / review / block, one 8px corner radius (`--radius`), no shadows, no decorative status dots, page heads with title and actions only. System fonts only (CSP allows no external assets).
- **Auth stage**: `js/stage.js` — canvas animation on the login/setup pages: sample content drifts through a moderation gate and comes out passed, marked for review, or redacted. Decorative only (`aria-hidden`), honours `prefers-reduced-motion`, stops when detached.
- **API Client**: `js/api.js` — sole owner of `/admin/api/*` URLs, `same-origin` session cookies, and `X-CSRF-Token` write headers.
- **Views** (`js/views/`):
  - `auth.js` — one-time setup (`/init`), local + AzureKiln OAuth2/OIDC SSO login (`/login`), and password rotation (`/password`).
  - `dashboard.js` — operational overview, pending queue/report counters, recent audit feed, and SDK integration snippet.
  - `apps.js` — application lifecycle, one-time key reveal, key inspection, rotation with grace window, and revocation.
  - `keywords.js`, `ip-rules.js`, `scenes.js`, `reviews.js`, `reports.js`, `audit.js` — tenant-scoped moderation controls and system audit view.
  - `admins.js` — administrator accounts, roles (`super`, `admin`, `viewer`), email assignment, and SSO subject binding.
  - `settings.js` — database-backed runtime settings (`publicOrigin`, `keyGraceMs`, `sessionTtlMs`, `sessionIdleMs`) and AzureKiln OAuth2 / OIDC SSO configuration + live discovery/JWKS test.
