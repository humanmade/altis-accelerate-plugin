# Review

## What failure looks like here
- Visitor analytics leaking PII, or tracking that ignores consent and preview gates.
- A/B test or personalised content landing in the wrong variant, or outside every variant, so the wrong audience sees it.
- Block editor changes that break undo, dirty a post without a user edit, or behave differently in the pattern editor, the post editor (pattern embedded in a page) and the site editor.
- ClickHouse queries built from unescaped input.
- React bundled directly instead of coming from `@wordpress/element`.

## Always check
- Variant selection uses a preference that stores a block index (`altis/global-blocks`, `<postId>:variant`); any change that adds or moves root blocks can shift it.
- Block editor effects: arrays from `getBlocks()` filters are new each render, so effects must be idempotent and must not dispatch when there is nothing to do.
- `__unstableMarkNextChangeAsNotPersistent` must be followed by an action that is sure to dispatch, or the flag lands on the user's next change.
- New UI uses Tailwind classes, not new `styled-components`; brand colour via `text-brand` / `bg-brand` / `$acc-brand`, never hardcoded.
- Text files end with a newline.

## Paths that need a person
- `.github/workflows/` (CI, release, public repo sync)
- `inc/analytics/` and consent handling
- `inc/experiments/` (significance maths)
- `bin/make-zip.sh` and anything that changes what ships

## Skip
- `build/`, `vendor/`, `node_modules/`, `plugins/`, `package-lock.json`, `composer.lock`

## Nits
Cap 3. Only flag nits that affect behaviour, accessibility or the conventions in `AGENTS.md`.

## Learned
- 2026-11-13: A `blockEditor.__unstableCanInsertBlockType` filter keyed on the pattern's `blockType` was rejected because WP 6.7 memoises `canInsertBlockType` on block-editor state only; don't suggest it again.
