import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { transform } from 'esbuild';
import { Ontology } from 'tag-ontology';
import * as view from 'tag-ontology/view';
import * as controls3d from '../src/controls3d.ts';
import * as settings from '../src/settings.ts';

interface FakeEl {
  classes: Set<string>;
  classList: { contains(c: string): boolean };
  attrs: Record<string, string>;
  children: FakeEl[];
  hidden: boolean;
  textContent: string;
  offsetHeight: number;
  doc: { body: object };
  events: Map<string, () => void>;
  isShown(): boolean;
  empty(): void;
  addClass(cls: string): void;
  removeClass(cls: string): void;
  toggleClass(cls: string, on: boolean): void;
  createDiv(cls?: string): FakeEl;
  createEl(tag: string, opts?: { cls?: string }): FakeEl;
  insertBefore(child: FakeEl): FakeEl;
  setAttribute(k: string, v: string): void;
  setText(text: string): void;
  addEventListener(type: string, fn: () => void): void;
  all(): FakeEl[];
}

function fakeEl(shown: () => boolean, doc = { body: {} }): FakeEl {
  const el: FakeEl = {
    classes: new Set(),
    classList: { contains: c => el.classes.has(c) },
    attrs: {},
    children: [],
    hidden: false,
    textContent: '',
    offsetHeight: 0,
    doc,
    events: new Map(),
    isShown: shown,
    empty() { this.children.length = 0; },
    addClass(cls: string) { for (const c of cls.split(/\s+/)) if (c) this.classes.add(c); },
    removeClass(cls: string) { for (const c of cls.split(/\s+/)) if (c) this.classes.delete(c); },
    toggleClass(cls: string, on: boolean) { if (on) this.classes.add(cls); else this.classes.delete(cls); },
    createDiv(cls?: string) {
      const child = fakeEl(shown, doc);
      if (cls) child.addClass(cls);
      this.children.push(child);
      return child;
    },
    createEl(_tag: string, opts?: { cls?: string }) {
      const child = fakeEl(shown, doc);
      if (opts?.cls) child.addClass(opts.cls);
      this.children.push(child);
      return child;
    },
    insertBefore(child: FakeEl) { this.children.unshift(child); return child; },
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    setText(text: string) { this.textContent = text; },
    addEventListener(type: string, fn: () => void) { this.events.set(type, fn); },
    all() { return [this, ...this.children.flatMap(child => child.all())]; },
  };
  return el;
}

async function loadGraph2D(isMobile = false) {
  const code = await transform(readFileSync(new URL('../src/graph2d.ts', import.meta.url), 'utf8'), {
    loader: 'ts',
    format: 'esm',
    target: 'es2022',
  });
  const notices: string[] = [];
  const context = createContext({
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const calls = {
    graph2dUpdates: [] as { resetData?: boolean; fitOnUpdate?: boolean }[],
    graph2dThemes: 0,
    controlsHidden: [] as boolean[],
    mindmapCalls: [] as { draw: unknown; suggest?: (q: string) => { tag: string }[]; choose?: (tag?: string) => void; onMove?: () => void }[],
    mindmapFocused: [] as string[],
    mindmapFits: 0,
    embeddedLocaleCalls: 0,
    embeddedResizes: 0,
    embeddedFits: 0,
  };

  class FakeForceGraph2DCanvas {
    update(input: { resetData?: boolean; fitOnUpdate?: boolean }) { calls.graph2dUpdates.push(input); }
    setVisible() {}
    setSelection() {}
    hasTag() { return true; }
    centerTag() {}
    fit() {}
    canRecenter() { return false; }
    refreshTheme() { calls.graph2dThemes++; }
    destroy() {}
  }

  class FakeGraphControls {
    sync() {}
    syncSettings() {}
    setHidden(hidden: boolean) { calls.controlsHidden.push(hidden); }
    refreshLocale() {}
    destroy() {}
  }

  class FakeGraphLegend {
    render() {}
    destroy() {}
  }

  class FakeMindMap {
    el = fakeEl(() => true);
    constructor(
      _parent: unknown,
      _select: unknown,
      _toggle: unknown,
      start: { suggest(q: string): { tag: string }[]; choose(tag?: string): void; onMove?(): void },
    ) {
      calls.mindmapCalls.push({ draw: undefined, suggest: start.suggest, choose: start.choose, onMove: start.onMove });
    }
    draw(data: unknown) { calls.mindmapCalls.at(-1)!.draw = data; }
    paint() {}
    fit() { calls.mindmapFits++; }
    requestFit() {}
    focusOn(id: string) { calls.mindmapFocused.push(id); }
    refreshLocale() {}
    destroy() {}
  }

  class FakeEmbedded {
    load() {}
    async open() {}
    unload() {}
    setVisible() {}
    refreshLocale() { calls.embeddedLocaleCalls++; }
    onResize() { calls.embeddedResizes++; }
    fit() { calls.embeddedFits++; }
  }

  const module = new SourceTextModule(code.code, { context });
  await module.link(specifier => {
    const exports: Record<string, unknown> = specifier === 'obsidian' ? {
      Component: class { register() {} registerEvent() {} },
      ItemView: class {},
      Notice: class { constructor(message: string) { notices.push(message); } },
      Platform: { isMobile },
      setTooltip(el: FakeEl, label: string) { el.attrs['aria-label'] = label; },
    }
      : specifier === '@tag-ontology/ui/graph2d' ? { ForceGraph2DCanvas: FakeForceGraph2DCanvas }
      : specifier === '@tag-ontology/ui/controls' ? { GraphControls: FakeGraphControls, GraphLegend: FakeGraphLegend }
      : specifier === './ui-adapter.ts' ? { createObsidianGraphAdapter: () => ({}), syncObsidianLegendTooltips() {} }
      : specifier === './controls3d.ts' ? { ...controls3d }
      : specifier === './mindmap.ts' ? { MindMap: FakeMindMap }
      : specifier === './graph3d.ts' ? { Graph3DCanvas: FakeEmbedded }
      : specifier === './explorer.ts' ? { ExplorerCanvas: FakeEmbedded }
      : specifier === './graph-modes.ts' ? {
          GRAPH_TOGGLES: [['showNotes', 'file-text', 'graph.toggle.notes'], ['showRelated', 'link', 'graph.toggle.related']],
          modeEnabled: () => true,
          graphModeBar: () => () => {},
          overlayIconButton(parent: FakeEl, icon: string, label: (() => string) | undefined, action: () => void, labels: (() => void)[]) {
            const btn = parent.createEl('button', { cls: 'clickable-icon tag-ontology-icon' });
            btn.attrs.icon = icon;
            if (label) { const sync = () => { btn.attrs['aria-label'] = label(); }; sync(); labels.push(sync); }
            btn.addEventListener('click', action);
            return btn;
          },
        }
      : specifier === 'tag-ontology/view' ? { ...view }
      : {};
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
    }, { context });
  });
  await module.evaluate();

  const StandaloneGraphCanvas = (module.namespace as unknown as {
    StandaloneGraphCanvas: new(root: FakeEl, owner: object, leaf: object) => {
      open(): void;
      onResize(): void;
      flushPending(): void;
      onunload(): void;
      switchMode(mode: string): Promise<void>;
      draw(op: string): void;
      has(tag: string): boolean;
      focusOn(tag: string): void;
      fit(): void;
      refreshTheme(): void;
      refreshLocale(): void;
      isMindMap(): boolean;
      mindmapExpanded(): readonly string[];
      toggleMindMapExpanded(tag: string): void;
    };
  }).StandaloneGraphCanvas;
  return { StandaloneGraphCanvas, calls, notices };
}

test('StandaloneGraphCanvas preserves 2D state on note edits, resets on dictionaryPath change, caches base, and defers hidden updates', async () => {
  const { StandaloneGraphCanvas, calls } = await loadGraph2D();
  let shown = true;
  let graphDataCalls = 0;
  const root = fakeEl(() => shown);
  const owner = {
    dictionaryPath: 'tow/tag-dictionary.json',
    model: new Ontology({ root: { description: '', broader: [] } }, []),
    settings: { ...settings.DEFAULT_SETTINGS, layout: 'force' as const },
    loadMetrics: { noteCount: 1 },
    saveState() {},
    saveStateSoon() {},
    tagColor: () => '#112233',
    graphData() { graphDataCalls++; return { nodes: { '#root': { type: 'tag', links: {} } } }; },
    app: { workspace: { on: () => {} } },
    native: {
      selectedTag: undefined as string | undefined,
      link() {}, unlink() {}, collapseAll() {}, expandAll() {}, toggleFilter() {}, checkDictionary() {}, clickTag() {}, openNote() {}, sync3d() {}, syncNav() {},
    },
  };
  const canvas = new StandaloneGraphCanvas(root, owner, {});
  canvas.open();
  assert.equal(calls.graph2dUpdates.length, 1);
  assert.equal(calls.graph2dUpdates[0]!.resetData, false);
  assert.equal(graphDataCalls, 1);

  // Settings redraw reuses cached base graphData.
  canvas.draw('settings');
  assert.equal(graphDataCalls, 1);

  // New Ontology instance with same dictionaryPath must NOT resetData.
  owner.model = new Ontology({ root: { description: 'updated', broader: [] } }, []);
  canvas.draw('refresh');
  assert.equal(calls.graph2dUpdates.at(-1)!.resetData, false);
  assert.equal(graphDataCalls, 2);

  // Switching dictionaryPath triggers resetData even via draw('settings').
  owner.dictionaryPath = 'other.json';
  canvas.draw('settings');
  assert.equal(calls.graph2dUpdates.at(-1)!.resetData, true);
  assert.equal(graphDataCalls, 3);

  // Subsequent refresh on the same path does not reset again.
  canvas.draw('refresh');
  assert.equal(calls.graph2dUpdates.at(-1)!.resetData, false);

  // Hidden draw and refreshTheme are deferred until onResize().
  shown = false;
  const updatesBefore = calls.graph2dUpdates.length;
  canvas.draw('refresh');
  canvas.refreshTheme();
  assert.equal(calls.graph2dUpdates.length, updatesBefore);
  assert.equal(calls.graph2dThemes, 0);
  shown = true;
  canvas.onResize();
  assert.equal(calls.graph2dUpdates.length, updatesBefore + 1);
  assert.equal(calls.graph2dThemes, 0, 'queued draw supersedes redundant theme refresh');

  // Embedded 3D refreshLocale and fit are not doubled by StandaloneGraphCanvas.
  await canvas.switchMode('3d');
  canvas.refreshLocale();
  canvas.fit();
  assert.equal(calls.embeddedLocaleCalls, 0);
  assert.equal(calls.embeddedFits, 0);
  canvas.onResize();
  assert.equal(calls.embeddedResizes, 1);
});

test('StandaloneGraphCanvas MindMap parity and mobile expand-all notice', async () => {
  const { StandaloneGraphCanvas, calls, notices } = await loadGraph2D(true);
  const raw: Record<string, { description: string; broader?: string[] }> = {
    root: { description: '', broader: [] },
    child: { description: '', broader: ['root'] },
  };
  for (let i = 0; i < 405; i++) raw[`unplaced-${i}`] = { description: '' };
  const model = new Ontology(raw, []);
  const root = fakeEl(() => true);
  let navSyncs = 0;
  const owner = {
    dictionaryPath: 'tow/tag-dictionary.json',
    model,
    settings: { ...settings.DEFAULT_SETTINGS, layout: 'mindmap' as const },
    loadMetrics: { noteCount: 3 },
    saveState() {},
    saveStateSoon() {},
    tagColor: () => '#112233',
    graphData() { return { nodes: { '#root': { type: 'tag', links: {} }, '#child': { type: 'tag', links: {} } } }; },
    app: { workspace: { on: () => {} } },
    native: {
      selectedTag: 'child' as string | undefined,
      link() {}, unlink() {}, collapseAll() {}, expandAll() {}, toggleFilter() {}, checkDictionary() {}, clickTag() {}, openNote() {}, sync3d() {},
      syncNav() { navSyncs++; },
    },
  };
  const canvas = new StandaloneGraphCanvas(root, owner, {});
  canvas.open();

  // Controls remain visible in mindmap mode.
  assert.equal(calls.controlsHidden.at(-1), false);
  // has(tag) returns true for placed tags even before a mindmap root is chosen.
  assert.equal(canvas.isMindMap(), true);
  assert.equal(canvas.has('root'), true);
  assert.equal(canvas.has('child'), true);

  // Choose root, toggle expand via sidebar hook, verify recenter shows on user pan.
  const mm = calls.mindmapCalls.at(-1)!;
  assert.ok(mm.suggest);
  mm.choose!('root');
  assert.ok(navSyncs > 0);
  canvas.toggleMindMapExpanded('root');
  assert.deepEqual([...canvas.mindmapExpanded()], ['root']);
  canvas.focusOn('child');
  const recenter = root.all().find(el => el.classes.has('tag-ontology-recenter'))!;
  assert.equal(recenter.hidden, true);
  mm.onMove!();
  assert.equal(recenter.hidden, false);

  // Mobile expand-all notice has no trailing empty separators.
  await canvas.switchMode('force');
  const expandBtn = root.all().find(el => el.attrs.icon === 'chevrons-up-down')!;
  expandBtn.events.get('click')?.();
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0]!, /·\s*·|·\s*$/);
});
