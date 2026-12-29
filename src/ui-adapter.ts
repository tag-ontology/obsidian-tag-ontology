import { Menu, Platform, setIcon, setTooltip } from 'obsidian';
import { t } from 'tag-ontology/view';
import {
  readDefaultGraphTheme,
  type ContextMenuItem,
  type ContextMenuTrigger,
  type GraphHostAdapter,
  type ResolvedTheme,
  type TooltipPlacement,
  type UiIconName,
} from '@tag-ontology/ui/adapter';
import type TagOntologyPlugin from './main.ts';
import { TagSuggest } from './search.ts';

const legendLabels = new WeakMap<HTMLElement, string>();
const boundPickers = new WeakSet<Element>();

/** Keep Obsidian's legend tooltip working while letting Chromium's native color-picker `title` show unobstructed. */
export function syncObsidianLegendTooltips(elRoot: HTMLElement): void {
  if (elRoot.hidden) return;
  const label = t('legend.ariaLabel');
  if (legendLabels.get(elRoot) !== label || elRoot.getAttribute('data-tooltip-position') !== 'right') {
    legendLabels.set(elRoot, label);
    setTooltip(elRoot, label, { placement: 'right' });
  }
  for (const picker of Array.from(elRoot.querySelectorAll('.tag-ontology-legend-picker'))) {
    picker.removeAttribute('aria-label');
    if (boundPickers.has(picker)) continue;
    boundPickers.add(picker);
    picker.addEventListener('mouseover', () => { elRoot.removeAttribute('aria-label'); });
    picker.addEventListener('mouseout', () => { elRoot.setAttribute('aria-label', legendLabels.get(elRoot) ?? label); });
  }
}

/** Thin Obsidian host adapter bridging shared `@tag-ontology/ui` views to Obsidian native APIs and theme variables. */
export function createObsidianGraphAdapter(owner: TagOntologyPlugin, container?: HTMLElement): GraphHostAdapter {
  return {
    get isMobile(): boolean {
      return Boolean(Platform?.isMobile);
    },
    renderIcon(target: HTMLElement, name: UiIconName): void {
      setIcon(target, name === 'chevron-down' ? 'right-triangle' : name);
    },
    setTooltip(target: HTMLElement, text: string, placement: TooltipPlacement = 'right'): void {
      setTooltip(target, text, { placement });
    },
    showContextMenu(trigger: ContextMenuTrigger, items: readonly ContextMenuItem[]): void {
      const menu = new Menu();
      for (const entry of items) {
        if (entry.separatorBefore) menu.addSeparator();
        menu.addItem(item => {
          item.setTitle(entry.label);
          if (entry.heading) {
            item.setIsLabel(true);
            return;
          }
          if (entry.icon) item.setIcon(entry.icon);
          if (entry.checked) item.setChecked(true);
          item.onClick(() => { void entry.action(); });
        });
      }
      const anchor = trigger.anchor;
      const tracksExpanded = anchor?.getAttribute?.('aria-haspopup') === 'menu' || anchor?.getAttribute?.('aria-expanded') != null;
      if (anchor && tracksExpanded) {
        anchor.setAttribute('aria-expanded', 'true');
        menu.onHide(() => { anchor.setAttribute('aria-expanded', 'false'); });
      }
      const doc = anchor?.ownerDocument ?? container?.ownerDocument ?? (container as { doc?: Document } | undefined)?.doc;
      const position = anchor
        ? { x: trigger.clientX, y: trigger.clientY, width: anchor.getBoundingClientRect().width, overlap: true }
        : { x: trigger.clientX, y: trigger.clientY };
      menu.showAtPosition(position, doc);
    },
    attachSearchSuggest(input, source, choose): () => void {
      const suggest = new TagSuggest(owner.app, input, source, choose);
      return () => { suggest.close(); };
    },
    readTheme(doc: Document): ResolvedTheme {
      return readDefaultGraphTheme(doc, container);
    },
    openNote(path: string): void {
      owner.native.openNote(path);
    },
  };
}
