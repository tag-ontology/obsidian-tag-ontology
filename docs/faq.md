# Frequently Asked Questions (FAQ)

## Does Tag Ontology ever edit my Markdown note files?

Not unless you ask it to. Creating, renaming, reparenting, or deleting tags in the sidebar updates the dictionary JSON file (`tow/tag-dictionary.json`).

You can choose to change a tag in your notes in two places:

- **Renaming a tag:** a checkbox, off by default, also updates the notes that use the tag.
- **Dictionary check:** the pencil next to an alias replaces it in your notes with the dictionary name, after you confirm.

Both change the frontmatter `tags` and inline `#tag`s. When a frontmatter tag changes, the spacing and line breaks of the rest of that frontmatter may change too; its values stay the same.

## What happens to my notes if I rename or delete a tag in the dictionary?

- **Renaming:** Updates dictionary relationships (`broader`, `related`, aliases). Notes change only if you tick the checkbox described above. Case-only renames (`ml` → `ML`) stay linked automatically.
- **Deleting:** Before confirming, Tag Ontology previews where child tags will move, which related links change, and which notes still carry that tag.

## Why does Tag Ontology default to `tow/tag-dictionary.json` instead of `.tow/`?

Obsidian Sync does not sync dot-folders other than `.obsidian`. Storing the dictionary under visible `tow/tag-dictionary.json` works seamlessly across desktop, iOS, and Android with Obsidian Sync (while `.tow/tag-dictionary.json` and `Tag-Dictionary.json` remain supported as fallbacks).

## Does it work on mobile (iOS and Android)?

Yes. Starting in v1.0, the standalone graph views powered by `@tag-ontology/ui` work out of the box on iOS and Android with one-finger pan, two-finger pinch zoom, tap selection, double-tap expand/collapse, and long-press context menus. Only **Integrate with Obsidian core graph** is desktop-only.

## Does the plugin send telemetry or connect to the internet?

No. Tag Ontology is 100% offline, makes zero network calls, and collects zero telemetry.

## Can I share the same dictionary with VS Code and AI agents (TOW)?

Yes. [Tag Ontology for VS Code](https://github.com/tag-ontology/vscode-tag-ontology), the [`tag-ontology` CLI](https://github.com/tag-ontology/tag-ontology), and [TOW](https://github.com/tag-ontology/tag-ontology-wiki) all read the exact same `tow/tag-dictionary.json` using the shared `tag-ontology` core.
