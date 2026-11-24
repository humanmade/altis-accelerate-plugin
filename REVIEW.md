# Review

## What failure looks like here
- Visitor analytics leaking PII, or tracking that ignores consent and preview gates.
- A/B test or personalised content landing in the wrong variant, or outside every variant, so the wrong audience sees it.
- Targeted copy leaking into excerpts, feeds or `<noscript>` output.
- Variant index drift: results, winner and weights are indexed by template order, so anything that reorders or drops variants corrupts results.
- Abilities (`inc/abilities/`) writing block content that differs from what the editor writes for the same action.
- Block editor changes that break undo, dirty a post without a user edit, or behave differently in the pattern editor, the post editor (pattern embedded in a page) and the site editor.
- ClickHouse queries built from unescaped input.
- React bundled directly instead of coming from `@wordpress/element`.

## Always check
- Variant selection uses a preference that stores a block index (`altis/global-blocks`, `<postId>:variant`); any change that adds or moves root blocks can shift it.
- Block editor effects: arrays from `getBlocks()` filters are new each render, so effects must be idempotent and must not dispatch when there is nothing to do.
- `__unstableMarkNextChangeAsNotPersistent` must be followed by an action that is sure to dispatch, or the flag lands on the user's next change.
- Editor parity: compare ability-made blocks with what `src/global-blocks/blocks/global/components/Header.tsx` and `VariantRow.tsx` produce. The editor treats index 0 as the personalization fallback and hides its audience picker by index, not by the flag.
- Front-end selection in `src/experiments.js` when variant markup or attributes change.
- Server render in `inc/global-blocks/namespace.php` and `inc/global-blocks/variant/namespace.php`.
- Fallback resolution: `GlobalBlocks\is_fallback_variant()` (flag and no audience) decides the fallback for the variant render (`data-fallback` + `<noscript>`), `get_fallback_variant()` and the read abilities. New code that asks "is this the fallback" uses it, never the raw flag.
- No client names or domains anywhere: PRs sync to the public mirror `humanmade/altis-accelerate-plugin` (`sync-public-repo.yml`).
- New UI uses Tailwind classes, not new `styled-components`; brand colour via `text-brand` / `bg-brand` / `$acc-brand`, never hardcoded.
- Text files end with a newline.

## Paths that need a person
- `.github/workflows/` (CI, release, public repo sync)
- `inc/analytics/` and consent handling
- `inc/experiments/` (significance maths)
- `inc/abilities/ab-test-recovery.php` and anything that writes recovery receipts
- `bin/make-zip.sh` and anything that changes what ships

## Skip
- `build/`, `vendor/`, `node_modules/`, `plugins/`, `package-lock.json`, `composer.lock`

## Nits
Cap 3. Only flag nits that affect behaviour, accessibility or the conventions in `AGENTS.md`.

## Learned
- 2026-11-19: The renderer and read abilities apply the same rule through `is_fallback_variant()`; a flagged variant with an audience renders as an ordinary targeted template, and get-variants reports stored state (no `ensure_fallback()`).
- 2026-11-19: A `fallback` flag on a variant with an audience is invalid; `ensure_fallback()` strips it and flags the first untargeted variant instead.
- 2026-11-18: Ability guards on the fallback (update can't set an audience on it, remove needs an untargeted replacement) must resolve the fallback with `ensure_fallback()` on the loaded set first, so unflagged older sets are covered. `add-variant` refuses a pattern with no variants (`no_variants`) rather than replacing its content.
- 2026-11-18: `Variants\save_variant_blocks()` runs `ensure_fallback()` on every ability write, so new ability write paths get the fallback flag without setting it by hand.
- 2026-11-18: Rob decided no data migration for older ability-made tests without a fallback flag; they get one on their next ability save. Not a finding. This does not cover remove on an unflagged set: the remove guard must treat the implicit fallback (`get_fallback_variant()` rules) as the fallback.
- 2026-11-18: The PHPCS `testVersion` setting is handled in separate PRs; out of scope for ability PRs.
- 2026-11-13: A `blockEditor.__unstableCanInsertBlockType` filter keyed on the pattern's `blockType` was rejected because WP 6.7 memoises `canInsertBlockType` on block-editor state only; don't suggest it again.
