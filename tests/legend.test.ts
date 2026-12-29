import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { build, transform } from 'esbuild';
import * as view from 'tag-ontology/view';
import { DEFAULT_SETTINGS, type Settings } from '../src/settings.ts';

class DomEl {
  tagName: string;
  ownerDocument: FakeDoc;
  children: DomEl[] = [];
  parentElement?: DomEl;
  attrs: Record<string, string> = {};
  text = '';
  value = '';
  css: Record<string, string> = {};
  style: { setProperty(k: string, v: string): void };
  events = new Map<string, () => void>();
  classes: Set<string>;
  classList: {
    add(...names: string[]): void;
    remove(...names: string[]): void;
    toggle(cls: string, force?: boolean): boolean;
    contains(cls: string): boolean;
  };
  hidden = false;
  isConnected = true;
  offsetWidth = 0;
  offsetHeight = 0;
  clientHeight = 0;
  scrollHeight = 0;
  private measure?: (el: DomEl) => void;

  constructor(tagName: string, doc: FakeDoc, cls = '', measure?: (el: DomEl) => void, text = '') {
    this.tagName = tagName;
    this.ownerDocument = doc;
    this.classes = new Set(cls.split(/\s+/).filter(Boolean));
    this.measure = measure;
    this.text = text;
    this.style = { setProperty: (k: string, v: string) => { this.css[k] = v; } };
    this.classList = {
      add: (...names) => { for (const name of names) if (name) this.classes.add(name); },
      remove: (...names) => { for (const name of names) this.classes.delete(name); },
      toggle: (name, force) => {
        const on = force ?? !this.classes.has(name);
        if (on) this.classes.add(name); else this.classes.delete(name);
        return on;
      },
      contains: name => this.classes.has(name),
    };
  }

  get className(): string { return [...this.classes].join(' '); }
  set className(cls: string) {
    this.classes.clear();
    for (const part of cls.split(/\s+/)) if (part) this.classes.add(part);
  }
  get textContent(): string { return this.text; }
  set textContent(v: string) { this.text = v ?? ''; }
  get firstChild(): DomEl | null { return this.children[0] ?? null; }
  appendChild(child: DomEl) {
    child.parentElement = this;
    this.children.push(child);
    this.measure?.(child);
    return child;
  }
  removeChild(child: DomEl) {
    this.children = this.children.filter(c => c !== child);
    child.parentElement = undefined;
    return child;
  }
  empty() { this.children = []; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  getBoundingClientRect() { return { left: 10, bottom: 20, top: 0, width: 24 }; }
  addEventListener(type: string, fn: () => void) { this.events.set(type, fn); }
  all(): DomEl[] { return [this, ...this.children.flatMap(child => child.all())]; }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): DomEl[] {
    const names = selector.split(',').map(part => part.trim().replace(/^\./, ''));
    return this.all().slice(1).filter(el => names.some(name => el.classes.has(name)));
  }
}

interface FakeDoc {
  defaultView: { getComputedStyle(el: DomEl): Record<string, string>; ResizeObserver?: unknown };
  body: DomEl;
  createElement(tag: string): DomEl;
}

function createResizeSpy() {
  const observed: DomEl[] = [];
  let observers = 0;
  let disconnects = 0;
  let trigger = () => {};
  class SpyResizeObserver {
    constructor(cb: () => void) { observers++; trigger = cb; }
    observe(target: DomEl) { observed.push(target); }
    disconnect() { disconnects++; }
  }
  return {
    ResizeObserver: SpyResizeObserver,
    observed,
    counts: () => ({ observers, disconnects }),
    trigger: () => trigger(),
  };
}

interface RecordedMenu {
  items: { title: string; heading: boolean; checked: boolean; separatorBefore: boolean; icon?: string; action(): void }[];
  position?: { x: number; y: number; width?: number; overlap?: boolean };
  doc?: FakeDoc;
  onHideCb?: () => void;
}

async function setup(usePopoutRo = false) {
  const ro = createResizeSpy();
  const popoutRo = createResizeSpy();
  const styles = new WeakMap<DomEl, Record<string, string>>();
  const doc: FakeDoc = {
    defaultView: {
      getComputedStyle: (el: DomEl) => styles.get(el) ?? { rowGap: '0' },
      ResizeObserver: usePopoutRo ? popoutRo.ResizeObserver : undefined,
    },
    body: undefined as unknown as DomEl,
    createElement(tag: string) { return new DomEl(tag, doc, '', measureLegend); },
  };
  doc.body = new DomEl('body', doc);

  const context = createContext({
    getComputedStyle: (el: DomEl) => styles.get(el) ?? { rowGap: '0' },
    ResizeObserver: ro.ResizeObserver,
  });
  const menus: RecordedMenu[] = [];
  class Menu {
    private record: RecordedMenu = { items: [] };
    private nextSep = false;
    addItem(fn: (item: {
      setTitle(t: string): unknown;
      setIsLabel(v: boolean): unknown;
      setChecked(v: boolean): unknown;
      setIcon(icon: string): unknown;
      onClick(cb: () => void): unknown;
    }) => void) {
      const entry: RecordedMenu['items'][number] = { title: '', heading: false, checked: false, separatorBefore: this.nextSep, action: () => {} };
      this.nextSep = false;
      const item = {
        setTitle: (t: string) => { entry.title = t; return item; },
        setIsLabel: (v: boolean) => { entry.heading = v; return item; },
        setChecked: (v: boolean) => { entry.checked = v; return item; },
        setIcon: (icon: string) => { entry.icon = icon; return item; },
        onClick: (cb: () => void) => { entry.action = cb; return item; },
      };
      fn(item);
      this.record.items.push(entry);
      return this;
    }
    addSeparator() { this.nextSep = true; return this; }
    onHide(cb: () => void) { this.record.onHideCb = cb; return this; }
    showAtPosition(position: RecordedMenu['position'], targetDoc?: FakeDoc) {
      this.record.position = position;
      this.record.doc = targetDoc;
      menus.push(this.record);
    }
  }

  const controlsBundle = await build({
    entryPoints: [fileURLToPath(new URL('../node_modules/@tag-ontology/ui/src/controls/legend.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    external: ['tag-ontology/view'],
  });
  const adapterCode = await transform(readFileSync(new URL('../src/ui-adapter.ts', import.meta.url), 'utf8'), { loader: 'ts', target: 'es2022', format: 'esm' });
  const viewMod = new SyntheticModule(Object.keys(view), function () {
    for (const [k, v] of Object.entries(view)) this.setExport(k, v);
  }, { context });
  await viewMod.link(() => { throw new Error('unexpected'); });
  await viewMod.evaluate();

  const legendMod = new SourceTextModule(controlsBundle.outputFiles[0]!.text, { context });
  await legendMod.link(specifier => {
    if (specifier === 'tag-ontology/view') return viewMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await legendMod.evaluate();

  const adapterMod = new SourceTextModule(adapterCode.code, { context });
  await adapterMod.link(specifier => {
    const exports: Record<string, unknown> = specifier === 'obsidian'
      ? {
          Menu,
          Platform: { isMobile: false },
          setIcon(el: DomEl, icon: string) { el.attrs.icon = icon; },
          setTooltip(el: DomEl, label: string, opts?: { placement?: string }) {
            el.attrs['aria-label'] = label;
            if (opts?.placement) el.attrs['data-tooltip-position'] = opts.placement;
          },
        }
      : specifier === '@tag-ontology/ui/adapter' ? { readDefaultGraphTheme: () => ({}) }
      : specifier === './search.ts' ? { TagSuggest: class { close() {} } }
      : specifier === 'tag-ontology/view' ? { ...view }
      : {};
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
  });
  await adapterMod.evaluate();

  const GraphLegend = (legendMod.namespace as {
    GraphLegend: new(
      el: DomEl,
      adapter: object,
      callbacks: { choosePalette(k: string): void; setColor(d: number, c: string): void; savePalette(): void },
      opts?: { useAdapterMenu?: boolean },
    ) => { render(settings: Settings): void; destroy(): void };
  }).GraphLegend;
  const { createObsidianGraphAdapter, syncObsidianLegendTooltips } = adapterMod.namespace as {
    createObsidianGraphAdapter(owner: object, container?: DomEl): object;
    syncObsidianLegendTooltips(el: DomEl): void;
  };

  const measureLegend = (el: DomEl) => {
    if (el.classes.has('tag-ontology-legend-levels')) el.clientHeight = 147;
  };
  const overlay = new DomEl('div', doc, 'tag-ontology-overlay');
  styles.set(overlay, { rowGap: '12px' });
  const tools = overlay.appendChild(new DomEl('div', doc, 'tag-ontology-tools'));
  styles.set(tools, { rowGap: '8px' });
  const layouts = tools.appendChild(new DomEl('div', doc, 'tag-ontology-layouts'));
  const buttons: DomEl[] = [];
  for (let i = 0; i < 3; i++) {
    const b = tools.appendChild(new DomEl('button', doc, 'tag-ontology-icon'));
    b.offsetHeight = b.offsetWidth = 34;
    buttons.push(b);
  }
  for (let i = 0; i < 2; i++) {
    const sep = tools.appendChild(new DomEl('div', doc, 'tag-ontology-separator'));
    sep.offsetWidth = 20; sep.offsetHeight = 1;
  }
  for (let i = 0; i < 6; i++) {
    const b = layouts.appendChild(new DomEl('button', doc, 'tag-ontology-icon'));
    b.offsetHeight = b.offsetWidth = 34;
    buttons.push(b);
  }
  const legendEl = overlay.appendChild(new DomEl('div', doc, 'tag-ontology-legend', measureLegend));
  legendEl.offsetHeight = 193; legendEl.clientHeight = 191;
  const actions = overlay.appendChild(new DomEl('div', doc, 'tag-ontology-actions')); actions.offsetHeight = 46;
  const status = overlay.appendChild(new DomEl('div', doc, 'tag-ontology-status')); status.offsetHeight = 16;

  const syncLegendBoxes = (saveButton: boolean, listRows: number) => {
    const list = legendEl.querySelector('.tag-ontology-legend-levels');
    if (list) list.scrollHeight = listRows * 18.375;
    const chrome = saveButton ? 80 : 46;
    legendEl.scrollHeight = (legendEl.hidden ? 0 : chrome - 2) + (list?.clientHeight ?? 0);
  };

  const chosen: string[] = [];
  const edited: [number, string][] = [];
  let saved = 0;
  const adapter = createObsidianGraphAdapter({ app: {}, native: { openNote() {} } }, overlay);
  const legend = new GraphLegend(legendEl, adapter, {
    choosePalette: k => { chosen.push(k); },
    setColor: (d, c) => { edited.push([d, c]); },
    savePalette: () => { saved++; },
  }, { useAdapterMenu: true });
  const render = (s: Settings) => { legend.render(s); syncObsidianLegendTooltips(legendEl); };

  return {
    doc, overlay, buttons, legendEl, legend, render, menus, ro, popoutRo, chosen, edited, saved: () => saved,
    syncLegendBoxes,
  };
}

test('GraphLegend with Obsidian adapter switches compact mode from measured overlay bounds', async () => {
  const t = await setup();
  const base: Settings = { ...DEFAULT_SETTINGS, customColors: true, hierarchyColors: true };
  t.overlay.clientHeight = 640;
  t.render(base);
  t.syncLegendBoxes(false, 8);
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), false, 'tall pane keeps vertical toolbar');

  t.overlay.clientHeight = 520;
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), true, 'medium pane compacts before crushing the 8-level legend');

  t.render({ ...base, hierarchyColors: false });
  assert.equal(t.overlay.classList.contains('is-compact'), false, 'hiding legend keeps vertical toolbar at 520px');

  t.overlay.clientHeight = 460;
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), true);

  for (const button of t.buttons.slice(0, 3)) button.hidden = true;
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), false);
  for (const button of t.buttons.slice(0, 3)) button.hidden = false;

  const shortPalette = ['#112233', '#445566', '#778899'];
  t.overlay.clientHeight = 540;
  t.render({ ...base, hierarchyPalette: shortPalette });
  t.syncLegendBoxes(false, 3);
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), false);

  const longPalette = Array.from({ length: 16 }, () => '#112233');
  t.overlay.clientHeight = 640;
  t.render({ ...base, hierarchyPalette: longPalette });
  t.syncLegendBoxes(false, 16);
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), false);

  t.render({ ...base, hierarchyPalettePreset: 'custom', customHierarchyPalette: base.hierarchyPalette });
  const list = t.legendEl.querySelector('.tag-ontology-legend-levels')!;
  list.clientHeight = 0; t.legendEl.offsetHeight = 46; t.legendEl.clientHeight = 44;
  t.syncLegendBoxes(true, 8);
  t.overlay.clientHeight = 640;
  t.ro.trigger();
  assert.equal(t.overlay.classList.contains('is-compact'), true);
  assert.equal(t.ro.observed.length, 4);
  t.legend.destroy();
  assert.deepEqual(t.ro.counts(), { observers: 1, disconnects: 1 });
});

test('GraphLegend uses popout ResizeObserver, native Menu with headings/checkmarks/doc, and Korean tooltips', async () => {
  const base: Settings = { ...DEFAULT_SETTINGS, customColors: true, hierarchyColors: true };
  const popout = await setup(true);
  popout.overlay.clientHeight = 300;
  popout.render(base);
  assert.deepEqual(popout.ro.counts(), { observers: 0, disconnects: 0 });
  assert.deepEqual(popout.popoutRo.counts(), { observers: 1, disconnects: 0 });

  popout.overlay.classList.toggle('is-compact', false);
  popout.overlay.isConnected = false;
  popout.popoutRo.trigger();
  assert.equal(popout.overlay.classList.contains('is-compact'), false, 'ignores disconnected overlay');
  popout.overlay.isConnected = true;
  popout.popoutRo.trigger();
  assert.equal(popout.overlay.classList.contains('is-compact'), true);

  const pickerBtn = popout.legendEl.querySelector('.tag-ontology-legend-palette')!;
  assert.equal(pickerBtn.attrs['aria-expanded'], 'false');
  pickerBtn.events.get('click')?.();
  assert.equal(pickerBtn.attrs['aria-expanded'], 'true');
  const menu = popout.menus.at(-1)!;
  assert.equal(menu.doc, popout.doc, 'passes popout ownerDocument to Menu.showAtPosition');
  assert.deepEqual(JSON.parse(JSON.stringify(menu.position)), { x: 10, y: 20, width: 24, overlap: true });
  assert.ok(menu.items.some(item => item.heading), 'renders group headings with setIsLabel');
  assert.equal(menu.items.filter(item => item.checked).length, 1, 'marks the active palette checked');
  assert.ok(menu.items.some(item => item.separatorBefore && item.icon === 'bookmark-plus'));
  menu.onHideCb?.();
  assert.equal(pickerBtn.attrs['aria-expanded'], 'false');

  // Swatch hover suppresses parent tooltip while picker omits aria-label.
  const swatchPicker = popout.legendEl.querySelector('.tag-ontology-legend-picker')!;
  assert.equal(swatchPicker.attrs['aria-label'], undefined);
  swatchPicker.events.get('mouseover')?.();
  assert.equal(popout.legendEl.attrs['aria-label'], undefined);
  swatchPicker.events.get('mouseout')?.();
  assert.equal(popout.legendEl.attrs['aria-label'], 'Hierarchy depth colors');

  try {
    view.setLocale('ko');
    const custom: Settings = { ...base, hierarchyPalettePreset: 'custom', workingPaletteSource: '', customHierarchyPalette: ['#111111', '#222222'], hierarchyPalette: ['#111111', '#222222'] };
    popout.render(custom);
    assert.equal(popout.legendEl.attrs['aria-label'], '계층 깊이 색상');
    assert.equal(popout.legendEl.attrs['aria-description'], '루트는 0단계입니다. 1단계 이상은 마지막 색상을 사용합니다.');
    const koPicker = popout.legendEl.querySelector('.tag-ontology-legend-palette')!;
    assert.equal(koPicker.attrs['aria-label'], '팔레트: 작업 사본 · 저장 안 됨');
    koPicker.events.get('click')?.();
    assert.ok(popout.menus.at(-1)!.items.some(item => item.title === '사본 저장…'));
    assert.equal(popout.legendEl.querySelector('.tag-ontology-legend-save')!.attrs['aria-label'], '팔레트를 다른 이름으로 저장…');
    assert.deepEqual(JSON.parse(JSON.stringify(popout.legendEl.querySelectorAll('.tag-ontology-sr').map(el => el.text))), ['루트 · 0', '1단계 이상']);
  } finally {
    view.setLocale('en');
    popout.legend.destroy();
  }
  assert.deepEqual(popout.popoutRo.counts(), { observers: 1, disconnects: 1 });
});
