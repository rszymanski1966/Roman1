# Kuchenny Zamiennik

A personal database of proven ingredient substitutes for home cooks. When an ingredient is missing, or has to be
replaced because of a diet or an allergy, you look it up by name, optionally narrow it to a dish category, and see
your own substitutes with the swap ratio and notes (change of taste or colour), with the best one highlighted.

**Live:** https://kuchenny-zamiennik.rszymanski.workers.dev (sign up with e-mail and password)

Built as the final project of the 10xDevs course, on top of the [10x Astro Starter](https://github.com/przeprogramowani/10x-astro-starter) template.

## Features

| Area           | What the user can do                                                                                                                                        | Where in the code                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access control | Sign up and sign in with e-mail and password. Every user sees and changes only their own ingredients and substitutes; signed-out users are sent to sign-in. | `src/middleware.ts`, `src/pages/auth/`, `src/pages/api/auth/`; Row Level Security on every table in `supabase/migrations/`                         |
| Create         | Add an ingredient in a category (from a fixed list) with a substitute, its ratio and notes.                                                                 | `src/pages/ingredients/new.astro`, `src/pages/api/ingredients.ts`                                                                                  |
| Read / search  | List substitutes per ingredient; search by name (whole name or prefix), optionally filtered by category.                                                    | `src/pages/ingredients/index.astro`, `src/lib/search-view.ts`, `src/lib/list-view.ts`                                                              |
| Update         | Edit a substitute (name, ratio, notes) and rename an ingredient.                                                                                            | `src/pages/ingredients/edit-*.astro`, `src/pages/api/substitutes/update.ts`, `src/pages/api/ingredients/rename.ts`                                 |
| Delete         | Delete a substitute, or an ingredient with all its substitutes after a confirmation page that shows the full reach of the delete.                           | `src/pages/ingredients/delete-*.astro`, `src/pages/api/substitutes/delete.ts`, `src/pages/api/ingredients/delete.ts`                               |
| Business logic | Mark one substitute as the best for an ingredient + category; marking another one swaps the mark atomically and the list shows the recommended one first.   | `public.set_best_substitute` in `supabase/migrations/20261011201658_best_substitute.sql`, `setBestSubstitute` in `src/lib/services/substitutes.ts` |
| Data integrity | Names are normalised (case, spaces), so the same ingredient or substitute cannot be added twice under a slightly different spelling.                        | `src/lib/entry-fields.ts`, `supabase/migrations/20261123120000_name_invariants.sql`                                                                |

## Project documents

The product and engineering decisions live in `context/`:

- [`context/foundation/prd.md`](context/foundation/prd.md) — problem, user stories, functional requirements, business logic, access control
- [`context/foundation/roadmap.md`](context/foundation/roadmap.md) — milestone M-01 and its slices S-01…S-05 (all done)
- [`context/foundation/tech-stack.md`](context/foundation/tech-stack.md) and [`context/foundation/infrastructure.md`](context/foundation/infrastructure.md) — stack and deployment platform choice
- [`context/foundation/test-plan.md`](context/foundation/test-plan.md) — risk map, phased test rollout, quality gates, how to add a test
- [`context/deployment/deploy-plan.md`](context/deployment/deploy-plan.md) — first deployment to Cloudflare Workers
- [`context/archive/`](context/archive/) — every finished change with its research, plan and review

## Tests

Each test suite addresses a risk from the risk map in `context/foundation/test-plan.md` §2 and names it in its header. The HTTP suites sign in as real (throwaway) users and post the same forms the browser does, against a running app:

| Risk (test-plan §2)                                             | Suites                                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| #1 Delete removes more than it should, or without confirmation  | `tests/http/delete-confirmation.test.ts`, `tests/services/delete.test.ts`, `supabase/tests/delete-entries.sql` |
| #2 A user sees, edits or deletes another user's data (IDOR)     | `tests/http/isolation.test.ts`, `supabase/tests/rls-isolation.sql`                                             |
| #3 A migration loses or corrupts production data                | `tests/migrations/migrations.test.ts`                                                                          |
| #4 Search returns wrong results                                 | `tests/http/search.test.ts`, `tests/services/search.test.ts`, `tests/unit/search-match.test.ts`                |
| #5 Running the tests wipes the developer's local data           | `tests/harness/`                                                                                               |
| #6 The "best" mark is wrong (two best, lost mark, race on swap) | `tests/services/best.test.ts`, `tests/services/best-concurrency.test.ts`, `supabase/tests/best-substitute.sql` |
| #7 Bad input gives a 500 or saves a duplicate                   | `tests/http/validation.test.ts`, `tests/services/names.test.ts`, `tests/unit/entry-fields.test.ts`             |

CI (`.github/workflows/ci.yml`) runs lint, unit tests and the build, then all integration suites against a local Supabase stack and a dev server, plus the end-to-end smoke test. A push to `main` deploys only after both jobs pass.

## Tech Stack

- [Astro](https://astro.build/) v7 - Modern web framework with server-first rendering
- [React](https://react.dev/) v19 - UI library for interactive components
- [TypeScript](https://www.typescriptlang.org/) v6 - Type-safe JavaScript
- [Tailwind CSS](https://tailwindcss.com/) v4 with [shadcn/ui](https://ui.shadcn.com/) - Utility-first CSS and components
- [Supabase](https://supabase.com/) - Postgres with Row Level Security, and authentication
- [Cloudflare Workers](https://workers.cloudflare.com/) - Edge deployment runtime
- [Vitest](https://vitest.dev/) and pgTAP - Tests

## Prerequisites

- Node.js v22.22.3 (as specified in `.nvmrc`)
- npm (comes with Node.js)
- Docker, for the local Supabase stack

## Getting Started

1. Clone the repository:

```bash
git clone https://github.com/rszymanski1966/Roman1.git
cd Roman1
```

2. Install dependencies:

```bash
npm install
```

3. Set up Supabase and configure environment variables — see [Supabase Configuration](#supabase-configuration) below.

4. Create a `.dev.vars` file for local Cloudflare dev secrets:

```bash
cp .env.example .dev.vars
```

5. Run the development server:

```bash
npm run dev
```

## Available Scripts

- `npm run dev` - Start development server (Cloudflare workerd runtime)
- `npm run build` - Build for production
- `npm run preview` - Preview production build
- `npm run lint` - Run ESLint with type-checked rules
- `npm run lint:fix` - Auto-fix ESLint issues
- `npm run format` - Run Prettier
- `npm run test:unit` - Run the Vitest unit tests (pure search, view, name and sign-in field rules); no Supabase stack or dev server needed
- `npm run test:hooks` - Prove the Claude Code hooks in `.claude/settings.json` on throwaway git repos in the OS temp dir; no Supabase stack or dev server needed (about 1 min)
- `npm test` - Run the Vitest unit tests plus the service and harness tests against the local Supabase stack, then the migration tests in a second run (needs `npx supabase start`; the race test and the migration tests connect to Postgres directly via `DB_URL` from `npx supabase status`)
- `npm run test:migrations` - Run the migration tests only: every migration newer than the baseline goes through the Supabase CLI onto throwaway `mig_test_*` databases with synthetic data (needs `npx supabase start`, no dev server; about 40 s). Run it before every `npx supabase db push`, see [Database migrations](#database-migrations)
- `npm run test:http` - Run the Vitest HTTP tests (account isolation, delete confirmation, search mode cookie and states, bad input sent past the form to every POST endpoint) against a running `npm run dev`
- `npm run test:sweep` - Delete leftover throwaway test and smoke accounts from the local database (leftover `mig_test_*` databases are dropped by the next `npm run test:migrations`)
- `npm run lint:db-access` - Check that the app reaches the database only as the signed-in user (no service-role key, no `security definer`)
- `npx supabase test db` - Run the pgTAP database tests in `supabase/tests/` (each file rolls back its changes)

How to add a test: `context/foundation/test-plan.md` §6.

## Project Structure

```md
.
├── src/
│ ├── middleware.ts # Resolves the user, guards protected routes
│ ├── layouts/ # Astro layouts
│ ├── pages/ # Astro pages (auth/, ingredients/)
│ │ └── api/ # Form-post endpoints (auth/, ingredients/, substitutes/)
│ ├── components/ # UI components (Astro & React), ui/ = shadcn
│ ├── lib/ # Supabase client, auth, input rules, logging
│ │ └── services/ # Business logic (substitutes.ts)
│ └── styles/ # Design tokens (global.css)
├── supabase/
│ ├── migrations/ # Schema, RLS policies, functions
│ └── tests/ # pgTAP tests
├── tests/ # Vitest: unit, services, http, migrations, harness, hooks
├── context/ # PRD, roadmap, test plan, infrastructure, change history
├── public/ # Public assets
├── wrangler.jsonc # Cloudflare Workers config
```

## Supabase Configuration

This project uses [Supabase](https://supabase.com/) for authentication. Environment variables are declared via Astro's `astro:env` schema and are treated as **server-only secrets** — they are never exposed to the client.

### First-time setup (local, no cloud project needed)

Requires [Docker](https://www.docker.com/) and ~7 GB RAM.

1. Create your `.env` file:

```bash
cp .env.example .env
```

2. Initialize the local Supabase project (creates a `supabase/` config folder):

```bash
npx supabase init
```

3. Start the local stack (downloads Docker images on first run):

```bash
npx supabase start
```

4. Copy the credentials printed by the CLI into your `.env` and `.dev.vars`:

```
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_KEY=<anon key from CLI output>
```

5. To stop the stack when done:

```bash
npx supabase stop
```

The local Studio UI is available at `http://localhost:54323`.

### Database migrations

The database schema lives in `supabase/migrations/`: tables with Row Level Security, plus the seeded `categories` list. To apply the migrations the local database does not have yet (after a pull, or one you just wrote), run the command below. It applies only the pending migrations and keeps your local data.

```bash
npx supabase migration up
```

Do not use `supabase db reset` on the local stack: it drops the local database with all your data. No test or check in this project needs it.

For a hosted Supabase project, link it once:

```bash
npx supabase link --project-ref <project-ref>
```

Push the migrations **before** deploying code that depends on them. CI deploys only the Worker, not the database, and runs no migration check, so go through these steps by hand, in this order:

1. With the local stack running (`npx supabase start`), test every migration that is not on production yet. It applies each migration newer than `BASELINE_MIGRATION` (in `tests/migrations/expectations.ts`) onto a throwaway copy of synthetic data and fails if the data changes in a way the migration did not declare. A migration that is meant to change data declares that change in that file (see `context/foundation/test-plan.md` §6.5).

   ```bash
   npm run test:migrations
   ```

2. Preview the push. It lists the migrations it would apply; they must be the ones the test listed under "migracje pod testem". If it lists an older one, the baseline is ahead of production and that migration was not tested.

   ```bash
   npx supabase db push --dry-run
   ```

3. Push, then check that every local migration is also on the remote database:

   ```bash
   npx supabase db push
   npx supabase migration list
   ```

4. In `tests/migrations/expectations.ts`, move `BASELINE_MIGRATION` to the last pushed version and delete the declarations of the pushed versions (the test fails on a declaration that is not newer than the baseline). If the pushed migrations changed the schema of the tables in `tests/migrations/fixture.sql`, update the fixture in the same commit. Then run `npm run test:migrations` again.

### Using a cloud Supabase project instead

If you prefer to use a hosted Supabase project, add these variables to your `.env` and `.dev.vars` files:

| Variable       | Description                                                |
| -------------- | ---------------------------------------------------------- |
| `SUPABASE_URL` | Project URL from Supabase dashboard → Settings → API       |
| `SUPABASE_KEY` | `anon` public key from Supabase dashboard → Settings → API |

```
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_KEY=<anon-key>
```

### Email confirmation in local development

By default Supabase requires email confirmation before a user can sign in. To skip this during local development:

1. Open the Supabase dashboard for your project
2. Go to **Authentication → Email → Confirm email**
3. Toggle it **off**

Users can then sign in immediately after sign-up without clicking a confirmation link.

### Auth routes

| Route                 | Description                                                             |
| --------------------- | ----------------------------------------------------------------------- |
| `/auth/signin`        | Email/password sign-in form                                             |
| `/auth/signup`        | Email/password sign-up form                                             |
| `/auth/confirm-email` | Post-signup "check your inbox" page                                     |
| `/dashboard`          | Example protected page (redirects to `/auth/signin` if unauthenticated) |

Route protection is handled in `src/middleware.ts`. Add paths to the `PROTECTED_ROUTES` array there to require authentication.

## Deployment

This project deploys to [Cloudflare Workers](https://workers.cloudflare.com/).

1. Build the project:

```bash
npm run build
```

2. Deploy with Wrangler:

```bash
npx wrangler deploy
```

Set `SUPABASE_URL` and `SUPABASE_KEY` as secrets in your Cloudflare dashboard or via `npx wrangler secret put`.

## CI

The `CI` workflow runs on every push and PR to `main`, in three jobs:

- `checks`: `astro sync` → lint → lint:ui → lint:db-access → `test:unit` → `test:hooks` → build. No Supabase stack.
- `integration`: starts the local Supabase stack on the runner (only the services the tests need), writes `.dev.vars` from `npx supabase status` with every key masked in the log, then runs `npm test` → `npx supabase test db` → `npm run dev` in the background → `test:http` → smoke. On failure, it uploads the dev server log as an artifact. On the runner only, it raises the auth limit `sign_in_sign_ups` from 30 to 300, because one full run makes about 29 sign-ups and sign-ins. The committed `supabase/config.toml` stays at 30.
- `deploy`: runs only on a push to `main` and only after `checks` and `integration` pass. It builds the Worker and deploys it to Cloudflare Workers via `cloudflare/wrangler-action`. PRs never deploy. CI does not push database migrations; see [Database migrations](#database-migrations).

A ruleset on `main` requires a pull request with green `checks` and `integration` before merge. Repository admins can bypass it.

Locally, Claude Code runs the agent hooks from `.claude/settings.json`. After every edit of a `.ts`/`.tsx` file, they run the related `unit` tests and report a failure back to the agent. At the end of each turn, while the working tree has uncommitted TypeScript changes, they run `npm run test:unit` and only notify you when it is red. `npm run test:hooks` proves these hooks. They don't replace CI.

Configure these repository secrets in GitHub: `SUPABASE_URL` and `SUPABASE_KEY` (build step), `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (deploy step).

A second workflow, `roadmap-sync`, runs when `context/foundation/roadmap.md` changes on `main`. It is a one-way sync, from the roadmap to GitHub issues. For each `S-NN`/`F-NN` row in the roadmap's "At a glance" table, it sets the `status:<status>` label on the issue titled `[S-NN] …`, and closes that issue once the status is `done`. It never writes to the repo and never reopens issues. It needs no extra secrets (built-in `GITHUB_TOKEN`). Preview it locally without changing anything:

```bash
GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner>/<repo> DRY_RUN=1 node scripts/roadmap-sync.mjs
```

## License

MIT
