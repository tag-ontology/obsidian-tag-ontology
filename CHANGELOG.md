# Changelog

All notable changes to **Tag Ontology** for Obsidian are documented in this file.

## Unreleased

## 1.3.0 — 2027-01-02

Adds live alias collision warnings, alias counting guidance, and cycle-prevention hints, and excludes aliases from unregistered tag suggestions. Built on `tag-ontology` `0.11.0` and `@tag-ontology/ui` `0.2.1`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Added

- **Alias collision warnings:** Warn live in the tag edit form when an alias matches an existing canonical tag, another tag's alias, or duplicates another alias on the same tag (without blocking Save).
- **Alias counting guidance:** Show a hint on tags with aliases explaining that aliases are search-only and flagging how many notes use an alias instead of the canonical tag.
- **Cycle-prevention hints:** Show why a searched tag is excluded from the parent/child pickers when adding it would create a cycle, link to itself, or duplicate an existing link.

### Fixed

- **Alias candidates in Dictionary check and New tag:** Exclude tags that match an existing alias from the "Not in dictionary" section and New tag suggestions so they appear only under the alias section.
- **Kebab-case error message:** Clarified that kebab-case restricts names to ASCII `a–z`, `0–9`, and `-` and pointed to the setting to turn off for other scripts.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/1.2.0...1.3.0)

## 1.2.0 — 2026-12-29

Hardens bundle CSP safety, dictionary write boundaries, view synchronization, and standalone Mind Map parity while reducing redundant vault scans. Built on `tag-ontology` `0.10.0` and `@tag-ontology/ui` `0.2.0`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Changed & Performance

- **Shared depth legend with native Obsidian menus:** All graph views (2D, 3D, Explorer, and Core Graph integration) now share the `@tag-ontology/ui` `GraphLegend` backed by Obsidian's native `Menu` (including popout windows), keeping legend tooltips and swatch color pickers working consistently.
- **Fewer vault scans and rebuilds:** Reuses cached ontology instances when note tags have not changed, shares a single vault scan across open views during refreshes, and caches graph data across slider changes and Mind Map clicks.
- **Inherited core & UI improvements:**
  - `tag-ontology` `0.10.0`: faster inverted search indexing and descendant weight caching, case-insensitive `.git`/`configDir` validation, symlink/path boundary hardening, and Unicode NFC/NFD matching across layers, palettes, and settings.
  - `@tag-ontology/ui` `0.2.0`: lazy 3D thick-link cylinders, in-place dashed line updates, batched Explorer redraws, capped hidden 3D label caching, per-slider debounce timers, and popout-safe legend resize observation.

### Fixed

- **Zero runtime `<style>` injection:** Stripped and asserted removal of runtime `<style>` injections from `force-graph`, `3d-force-graph`, `three-render-objects`, and `cytoscape`, with matching rules moved to `styles.css`.
- **2D graph reset on note edits:** Standalone 2D graph no longer wipes node positions, viewport, or simulation physics on every routine note edit; it resets only when switching dictionary files.
- **Backgrounded tab synchronization:** Hidden 2D, 3D, and Explorer tabs now flush deferred data and theme updates when resized or activated.
- **Standalone Mind Map parity:** Connected the sidebar Expand button, re-center button, pre-root search, full 20-to-10 start picker filtering, and the Filters/Display panel in standalone Mind Map mode.
- **Partial note-rewrite recovery:** If updating one note fails during a tag rename or alias replacement, remaining notes still finish, failed paths are reported, and the edit form closes cleanly after the dictionary change succeeds.
- **Safe concurrent loads & writes:** Serialized hidden-path dictionary writes, prevented stale concurrent dictionary loads from overwriting newer results, re-validated dictionary paths before every write, and applied NFC matching in palette deletion rollback, group filtering, and rename checks.
- **Lifecycle & UI polish:** Fixed malformed mobile expand-all count notices, closed orphaned `TagSuggest` popovers on form redraw and unmount, deduplicated multi-change 3D Forces reset draws, synced 3D settings panel changes to open Core Graph 2D tabs, and removed redundant locale/fit calls on embedded views.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/1.1.2...1.2.0)

## 1.1.2 — 2026-12-28

Built on `tag-ontology` `0.7.2` and `@tag-ontology/ui` `0.1.6`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Fixed

- **Changing a tag in your notes could change other frontmatter:** When you renamed a tag with the "also update notes" option, or replaced an alias in **Dictionary check**, the whole frontmatter was written again. Long numbers and numbers with a leading zero lost digits (`zip: 01234` became `1234`), and spacing changed. Now only the tag itself changes.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/1.1.1...1.1.2)

## 1.1.1 — 2026-12-24

Built on `tag-ontology` `0.7.1` and `@tag-ontology/ui` `0.1.5`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Fixed

- **Graph center force:** The 2D and 3D sliders use the same nonlinear response and default center force as Obsidian’s built-in Graph view.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/1.1.0...1.1.1)

## 1.1.0 — 2026-12-20

Adds opt-in note tag rewriting on rename, polished Dictionary check quick actions, 3D drag focus parity, and switches the license to Apache-2.0. Built on `tag-ontology` `0.7.0` and `@tag-ontology/ui` `0.1.4`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Added

- **Opt-in note tag rewriting on rename:** When renaming a tag used by notes in the dictionary sidebar, an opt-in checkbox (off by default) lets you also update matching YAML frontmatter `tags` and body inline `#tag` tokens across linked notes via `app.vault.process()`, preserving comments, code blocks, math, links, HTML, BOM, and line endings.
- **Dictionary check quick actions & tag pills:** Separated the four check sections with clear collapsible headers, rendered tag names as styled `.tag` pills, added an inline `+` button to add unregistered tags directly to the dictionary, and added a confirmed inline replace action for alias spellings.

### Changed & Performance

- **License:** Switched **Tag Ontology** for Obsidian from MIT to **Apache-2.0** with a `NOTICE` file.

### Fixed

- **3D drag focus preservation:** Dragging a node in 3D graph now keeps its focus highlight and dimmed background locked until release, matching 2D graph behavior.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/1.0.1...1.1.0)

## 1.0.1 — 2026-12-20

Built on `tag-ontology` `0.6.1` and `@tag-ontology/ui` `0.1.3`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Fixed

- **Light & community theme backgrounds:** Resolved arbitrary CSS theme colors (`#fff`, `white`, `hsl(... calc(...))`, `oklch()`, `color-mix()`, `light-dark()`) via browser-computed fallback, guarded disconnected tab containers on startup, and added a `.theme-light` fallback palette so 2D, 3D, and Explorer views always match the active theme's exact background instead of falling back to dark (`#1e1e1e`).
- **3D zoomed-out focus labels:** Restricted forced zoomed-out labels in 3D view to the active focused/hovered node, matching 2D behavior so distant neighbors obey the text fade threshold.
- **2D focus draw order:** Reordered 2D rendering so unfocused (faded) nodes draw behind highlighted edges while focused/center nodes draw on top, matching Obsidian's native Graph view.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/1.0.0...1.0.1)

## 1.0.0 — 2026-12-18

**Tag Ontology 1.0.0** is the first stable release—bringing standalone interactive tag graphs and full **desktop + mobile (iOS & Android)** support to Obsidian while leaving your Markdown notes untouched. Built on `tag-ontology` `0.6.0` and `@tag-ontology/ui` `0.1.2`. Requires Obsidian `1.7.2+` (desktop & mobile).

### Highlights

- **Six interactive graph modes in one tab:** Explore your tag hierarchy across **Force**, **Vertical tree**, **Horizontal tree**, **Mind map**, **3D**, and **Ontology explorer** (Palantir-style card canvas), with right-click open-in-new-tab comparison.
- **Visual dictionary sidebar & check:** Create, edit, rename, and delete tags with multiple parents (`broader`), related links, aliases, facets, and roll-up note counts—saved to plain JSON (`tow/tag-dictionary.json`) with external-edit conflict detection and **Dictionary check** diagnostics.
- **Depth colors, focus & flexible sizing:** Color tags by hierarchy depth with customizable palettes and saved snapshots, highlight neighbors/descendants/notes across 6 unified **Focus modes**, and tune sizing and physics from a shared 3-section gear panel (**Filters**, **Display**, **Forces**).
- **11 languages & local-first privacy:** Live-localized UI across 11 languages, zero telemetry or network calls, and your Markdown notes are never modified.
- **Shared ecosystem core:** Powered by the exact same `tag-ontology` rules and `@tag-ontology/ui` graph engine used in [Tag Ontology for VS Code](https://github.com/tag-ontology/vscode-tag-ontology), the [`tag-ontology`](https://github.com/tag-ontology/tag-ontology) CLI, and [TOW](https://github.com/tag-ontology/tag-ontology-wiki) AI agent skills.

### Breaking Changes & Migration

- **Standalone 2D graph is now the default.** **Tag Ontology: Open graph** opens the standalone 2D graph view instead of patching Obsidian's built-in Graph view. Your existing tag dictionary (`tow/tag-dictionary.json`, `.tow/tag-dictionary.json`, or `Tag-Dictionary.json`) and plugin settings carry over automatically.
- **Opt-in legacy integration (desktop):** Turn on **Settings → Additional views → Integrate with Obsidian core graph** if you prefer layering the tag hierarchy onto Obsidian's built-in Graph view.

### Added

- **Standalone 2D graph view:** Powered by `@tag-ontology/ui` Canvas 2D renderer with zero dependency on Obsidian's built-in Graph view internals.
- **Mobile support (`isDesktopOnly: false`):** Full iOS & Android support with touch panning, pinch zoom, long-press context menus (10px movement tolerance and pinch cancellation), `touch-action: none` on all four stages, safe-area overlay padding, and mobile-sized touch targets.
- **Compact section-header reset icons:** Moved **Display** and **Forces** restore-defaults buttons into compact `↺` icons in their section headers (keeping **Filters**' top-level reset) with live cross-tab settings sync between 2D and 3D views.

### Changed & Performance

- **Unified `@tag-ontology/ui` across all views:** Migrated 2D, Mind map, 3D, Ontology explorer, depth legend, and shared settings controls onto `@tag-ontology/ui` `0.1.2`.
- **Rendering & mobile GPU hardening:** Batched 2D frame rendering with reused buckets, skipped shadow hit-canvas repaints during active panning/dragging, restricted zoomed-out focus labels to the active node, added viewport culling for large mind maps, and capped 3D WebGL `pixelRatio` at `2`.
- **Documentation & branding:** Refreshed brand icon, aligned all 11-language READMEs with the ecosystem philosophy, split detailed guides into `docs/usage.md` and `docs/development.md`, and added a new `1.0.0` demo.

[Full changelog](https://github.com/tag-ontology/obsidian-tag-ontology/compare/0.14.10...1.0.0)
