# KkInstafix maintenance principles

Keep the Telegram bot dependable, quick to use, and inexpensive to operate. Apply these principles to the Python bot, the Cloudflare Worker, provider integrations, storage, and releases.

## Preserve working behaviour

- Start with a concrete need such as a user-reported failure, a security fix, a support deadline, measurable operating cost, or a requested improvement. Reuse the existing implementation and make the smallest change that solves the problem.
- Before changing a shared path, trace its callers, stored data, and recovery paths. Confirm behaviour with existing tests, representative Telegram updates, and reproducible examples. If the purpose of old code is unclear, establish what depends on it before removing it.
- Treat existing commands, callback buttons, saved chat settings, backups, and URL semantics as compatibility commitments. Check the affected workflows, including captions, edits, inline mode, replies, multi-link posts, opt-outs, and functional values such as timestamps or carousel positions. Preserve existing user workflows unless an agreed change requires a transition.
- Keep experienced users' fast paths such as typed commands and the inline Retry button. Add discoverability through the existing help and menus where it saves work. Judge interface changes by what they take to complete a real task.

## Keep costs and dependencies under control

- Keep the Telegram bot identity, settings, and recovery tools under the owner's control. Prefer project-owned logic for link cleanup, routing, and fallback decisions. Keep external preview providers replaceable and preserve the original destination when a preview cannot be built.
- Change provider defaults on evidence from representative public posts. Check usable preview metadata or media and, where possible, rendering in a designated Telegram test chat. Treat timeouts and access blocks as inconclusive without corroboration. Account for legacy provider keys and saved preferences when retiring a provider.
- Keep the production Worker and D1 within the project's free-tier budgets. Account for CPU, requests, subrequests, database reads and writes, storage, and worst-case retries. Prefer bounded on-demand work and reuse the existing configuration, quota, and fallback mechanisms. Paid services require an explicit decision from the owner.

## Release changes in small, recoverable steps

- Fix the specific failure in place when practical. When a replacement is justified, migrate in stages and use existing staging and rollback procedures. Verify representative workflows and failure paths before retiring the previous implementation.
- For changes that touch delivery or data, check replay and partial failures. Preserve the source message when delivery is uncertain. Use the existing backup, migration, and operation-recovery mechanisms to protect settings and avoid duplicate side effects.
- Run the checks relevant to the change. For runtime releases, follow the release runbook, test the exact build through Telegram in staging, and identify the previous deployable version and how to restore it. Verify the build and behaviour after promotion.
- Record compatibility assumptions, provider decisions, and rollback steps where maintainers already look for them. Keep old behaviour protected by focused regression tests when existing coverage misses a relevant case.
