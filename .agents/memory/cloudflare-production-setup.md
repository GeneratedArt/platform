---
name: Cloudflare production setup
description: Durable constraints for the GeneratedArt site Worker, API Worker, DNS, and D1 deployment.
---

The site is the `generatedart` Worker with static assets, deployed by Workers Builds; there is no Cloudflare Pages project. The deployed `generatedart-api` Worker predates `workers/api` in this repository. The production D1 database has a legacy schema and migration ledger that differs from the current repository migrations. Do not force the current migration sequence or deploy newer Worker code until the schema is reconciled safely.

**Why:** Wrangler stopped on a duplicate `license` column before applying the remaining migrations, demonstrating that the production database is not a clean instance of the repository's migration history.

**How to apply:** Treat D1 reconciliation as a prerequisite for future API deployments. Preserve existing data, use additive migrations or a verified replacement strategy, and verify the Worker endpoints after deployment.

Workers Builds currently uses Ruby 3.4, where Jekyll's `csv` dependency and safe_yaml's `base64` dependency must be declared explicitly rather than assumed to be available from the standard library. Keep the repository's build hook self-diagnosing and run `bundle install` before `bundle exec jekyll build`.

**Why:** Cloudflare builds failed during Jekyll startup with missing `csv`, then missing `base64`, while the same repository worked under the local Ruby toolchain.

**How to apply:** Keep `csv` and `base64` in the root Gemfile/lockfile and use `scripts/cf-build.sh` for Cloudflare's custom build command so Ruby, Bundler, dependency, and generated-site failures are visible in build output.