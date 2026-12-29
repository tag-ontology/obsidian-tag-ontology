import { Component, ItemView, Notice, Platform, setTooltip, type WorkspaceLeaf } from 'obsidian';
import type { ContextMenuItem, SharedGraphSettingsPatch, SharedGraphState, SharedGraphStatePatch } from '@tag-ontology/ui/adapter';
import { GraphControls, GraphLegend } from '@tag-ontology/ui/controls';
import { ForceGraph2DCanvas } from '@tag-ontology/ui/graph2d';
import {
  buildMindMapData,
  computeMindMapBright,
  fitInsets as computeFitInsets,
  mindmapAncestorsToExpand,
  t,
  tPlural,
  type FitInsets,
  type GraphNode2D,
  type MindMapData as SharedMindMapData,
  type NativeData,
} from 'tag-ontology/view';
import { GRAPH_TOGGLES, graphModeBar, modeEnabled, overlayIconButton, type GraphMode, type ToggleKey } from './graph-modes.ts';
import { ExplorerCanvas } from './explorer.ts';
import { Graph3DCanvas } from './graph3d.ts';
import type TagOntologyPlugin from './main.ts';
import { MindMap } from './mindmap.ts';
import type { LinkedGraph } from './native.ts';
import { applySettingsPatch, applyStatePatch, sharedGraphState } from './controls3d.ts';
import { createObsidianGraphAdapter, syncObsidianLegendTooltips } from './ui-adapter.ts';

export const VIEW_GRAPH = 'tag-ontology-graph';

const MOBILE_EXPAND_WARN_LIMIT = 400;

const is2DMode = (mode: GraphMode): boolean =>
  mode === 'force' || mode === 'tree' || mode === 'tree-horizontal';

/** Standalone Tag Ontology graph tab hosting the shared 2D canvas plus embedded MindMap, 3D, and Explorer modes. */
export class Graph2DView extends ItemView {
  private canvas?: StandaloneGraphCanvas;
  constructor(leaf: WorkspaceLeaf, private owner: TagOntologyPlugin) { super(leaf); }
  getViewType(): string { return VIEW_GRAPH; }
  getDisplayText(): string { return t('views.graph2dTitle'); }
  getIcon(): string { return 'git-fork'; }

  async onOpen(): Promise<void> {
    this.canvas = this.addChild(new StandaloneGraphCanvas(this.contentEl, this.owner, this.leaf));
    this.canvas.open();
    await Promise.resolve();
  }

  onResize(): void {
    this.canvas?.onResize();
  }

  onClose(): Promise<void> {
    if (this.canvas) this.removeChild(this.canvas);
    this.canvas = undefined;
    return Promise.resolve();
  }

  currentMode(): GraphMode {
    return this.canvas?.currentMode() ?? this.owner.settings.layout;
  }

  async switchMode(mode: GraphMode | '2d'): Promise<void> {
    await this.canvas?.switchMode(mode);
  }
}

export class StandaloneGraphCanvas extends Component implements LinkedGraph {
  private readonly adapter;
  private graph2d?: ForceGraph2DCanvas;
  private controls?: GraphControls;
  private legend?: GraphLegend;
  private mindmap?: MindMap;
  private mindmapRoot?: string;
  private mindmapExpandedList: string[] = [];
  private mindmapAnchor?: string;
  private mindmapData?: SharedMindMapData;
  private mindmapMoved = false;
  private mindmapCenteredTag?: string;

  private overlay?: HTMLElement;
  private toolsEl?: HTMLElement;
  private actionsEl?: HTMLElement;
  private recenterEl?: HTMLElement;
  private legendEl?: HTMLElement;
  private statusEl?: HTMLElement;
  private changeRootBtn?: HTMLElement;
  private toggles: Partial<Record<ToggleKey, HTMLElement>> = {};
  private labels: (() => void)[] = [];
  private syncModes = () => {};

  private mode: GraphMode;
  private last2dChoice: 'force' | 'tree' | 'tree-horizontal' | 'mindmap';
  private canvases = new Map<'3d' | 'explorer', { root: HTMLElement; graph: Graph3DCanvas | ExplorerCanvas; ready: Promise<void> }>();
  private closed = false;
  private lastDictionaryPath?: string;
  private base?: NativeData;
  private baseKey?: string;
  private pendingDraw?: string;
  private pendingRecolor = false;

  constructor(
    private readonly contentEl: HTMLElement,
    private readonly owner: TagOntologyPlugin,
    private readonly leaf: WorkspaceLeaf,
  ) {
    super();
    this.adapter = createObsidianGraphAdapter(owner, contentEl);
    this.last2dChoice = owner.settings.layout;
    this.mode = modeEnabled(owner.settings, owner.settings.layout) ? owner.settings.layout : 'force';
  }

  open(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('tag-ontology-standalone');

    this.graph2d = new ForceGraph2DCanvas(root, this.adapter, {
      onClickTag: (tag, double) => {
        this.owner.native.clickTag(tag, double, this.leaf);
      },
      onOpenNote: path => {
        this.owner.native.openNote(path);
      },
      onStatusChange: text => {
        if (this.statusEl && is2DMode(this.mode)) this.statusEl.setText(text);
      },
      onMoveChange: () => {
        this.syncRecenter();
      },
      getFitInsets: () => this.fitInsets(),
      getNodeContextMenu: node => this.nodeContextMenu(node),
    });

    const overlay = (this.overlay = root.createDiv('tag-ontology-overlay'));
    const tools = (this.toolsEl = overlay.createDiv('tag-ontology-tools'));
    const actions = (this.actionsEl = overlay.createDiv('tag-ontology-actions'));
    const recenter = (this.recenterEl = overlay.createDiv('tag-ontology-recenter'));
    recenter.hidden = true;
    const legendEl = (this.legendEl = overlay.createDiv('tag-ontology-legend'));
    const status = (this.statusEl = overlay.createDiv('tag-ontology-status'));
    status.setAttribute('role', 'status');

    overlayIconButton(actions, 'chevrons-down-up', () => t('graph.collapseAll'), () => {
      if (this.mode === 'mindmap') {
        this.mindmapExpandedList = [];
        this.mindmap?.requestFit();
        this.draw('mindmap-collapse');
        this.owner.native.syncNav?.();
        return;
      }
      this.owner.native.collapseAll(this.leaf);
    }, this.labels, 'top');
    overlayIconButton(actions, 'chevrons-up-down', () => t('graph.expandAll'), () => {
      if (this.mode === 'mindmap') {
        if (!this.owner.model || !this.mindmapRoot) return;
        this.mindmapExpandedList = [this.mindmapRoot, ...this.owner.model.descendants(this.mindmapRoot)];
        this.mindmap?.requestFit();
        this.draw('mindmap-expand');
        this.owner.native.syncNav?.();
        return;
      }
      if (Platform?.isMobile && this.owner.model && this.owner.model.entries.size > MOBILE_EXPAND_WARN_LIMIT) {
        new Notice(t('graph.statusCounts', {
          visible: this.owner.model.placed.size,
          total: this.owner.model.placed.size,
          notes: tPlural('sidebar.suggestionNotes', this.owner.loadMetrics.noteCount),
          roots: tPlural('graph.countRoots', this.owner.model.roots.length),
        }));
      }
      this.owner.native.expandAll(this.leaf);
    }, this.labels, 'top');
    overlayIconButton(actions, 'scan', () => t('graph.fit'), () => {
      this.fit();
    }, this.labels, 'top');
    overlayIconButton(recenter, 'locate-fixed', () => t('graph.centerSelected'), () => {
      const selected = this.owner.native.selectedTag;
      if (selected) this.focusOn(selected);
    }, this.labels, 'top');

    const changeRoot = (this.changeRootBtn = overlayIconButton(actions, 'home', () => t('graph.changeStartTag'), () => {
      this.mindmapRoot = undefined;
      this.mindmapExpandedList = [];
      this.mindmapMoved = false;
      this.mindmapCenteredTag = undefined;
      this.draw('mindmap-root');
      this.owner.native.syncNav?.();
    }, this.labels, 'top'));
    changeRoot.addClass('tag-ontology-after-divider');
    changeRoot.hidden = true;

    for (const [key, icon] of GRAPH_TOGGLES) {
      const button = overlayIconButton(tools, icon, undefined, () => {
        if (key === 'showNotes' && this.mode !== 'force') return;
        this.owner.native.toggleFilter(key);
      }, this.labels);
      button.addClass('tag-ontology-toggle');
      this.toggles[key] = button;
    }
    tools.createDiv('tag-ontology-separator');
    overlayIconButton(tools, 'book-open-check', () => t('graph.dictionaryCheck'), () => {
      this.owner.native.checkDictionary();
    }, this.labels);
    tools.createDiv('tag-ontology-separator');
    this.syncModes = graphModeBar(tools, this.owner, this.leaf);

    this.legend = new GraphLegend(legendEl, this.adapter, {
      choosePalette: key => { void this.owner.choosePalette(key); },
      setColor: (depth, color) => { void this.owner.setPaletteColor(depth, color); },
      savePalette: () => { this.owner.promptSavePalette(); },
    }, { useAdapterMenu: true });

    this.controls = new GraphControls(root, this.adapter, {
      onPatch: patch => { this.applyControlPatch(patch); },
      onSettingsPatch: patch => { void this.applySettingsPatch(patch); },
    }, { showVaultFilters: true });

    this.registerEvent(this.owner.app.workspace.on('css-change', () => { this.refreshTheme(); }));
    if (typeof MutationObserver === 'function' && (typeof document === 'undefined' || root.doc !== document)) {
      const accentWatch = new MutationObserver(() => { this.refreshTheme(); });
      accentWatch.observe(root.doc.body, { attributes: true, attributeFilter: ['style'] });
      this.register(() => accentWatch.disconnect());
    }
    this.owner.native.link(this);
    this.draw('initial');
  }

  onResize(): void {
    if (this.mode === '3d' || this.mode === 'explorer') {
      this.canvases.get(this.mode)?.graph.onResize?.();
      return;
    }
    this.flushPending();
  }

  flushPending(): void {
    if (!this.isVisible()) return;
    if (this.pendingDraw) {
      const operation = this.pendingDraw;
      this.pendingDraw = undefined;
      this.pendingRecolor = false;
      this.draw(operation);
      return;
    }
    if (this.pendingRecolor) this.refreshTheme();
  }

  onunload(): void {
    this.closed = true;
    this.owner.native.unlink(this);
    for (const entry of this.canvases.values()) {
      entry.graph.unload();
      entry.root.remove();
    }
    this.canvases.clear();
    this.mindmap?.destroy();
    this.mindmap = undefined;
    this.controls?.destroy();
    this.controls = undefined;
    this.legend?.destroy();
    this.legend = undefined;
    this.graph2d?.destroy();
    this.graph2d = undefined;
    this.base = undefined;
    this.baseKey = undefined;
    this.pendingDraw = undefined;
    this.pendingRecolor = false;
    this.lastDictionaryPath = undefined;
    this.contentEl.removeClass('tag-ontology-standalone');
    this.contentEl.removeClass('has-embedded-graph');
    this.contentEl.removeClass('is-mindmap');
  }

  currentMode(): GraphMode {
    return this.mode;
  }

  isMindMap(): boolean {
    return this.mode === 'mindmap';
  }

  mindmapExpanded(): readonly string[] {
    return this.mindmapExpandedList;
  }

  toggleMindMapExpanded(tag: string): void {
    this.mindmapAnchor = this.mindmapData?.resolved?.idOf.get(tag);
    this.mindmapExpandedList = this.mindmapExpandedList.includes(tag)
      ? this.mindmapExpandedList.filter(item => item !== tag)
      : [...this.mindmapExpandedList, tag];
    this.draw('mindmap-toggle');
    this.owner.native.syncNav?.();
  }

  isVisible(): boolean {
    return !this.closed && this.contentEl.isShown();
  }

  async switchMode(target: GraphMode | '2d'): Promise<void> {
    if (this.closed) return;
    const mode: GraphMode = target === '2d' ? this.last2dChoice : target;
    if (!modeEnabled(this.owner.settings, mode)) return;
    // Entering the mind map frames it again, as in VS Code; the view left behind may be far off or the tree may have changed.
    if (mode === 'mindmap' && this.mode !== 'mindmap') {
      this.mindmapMoved = false;
      this.mindmap?.requestFit();
    }
    this.mode = mode;
    if (mode !== '3d' && mode !== 'explorer') {
      this.last2dChoice = mode;
      this.owner.settings.layout = mode;
      void this.owner.saveState();
      this.showMode();
      this.draw('layout');
      this.owner.native.syncNav?.();
      return;
    }

    let entry = this.canvases.get(mode);
    if (!entry) {
      const root = this.contentEl.createDiv('tag-ontology-mode');
      const graph = mode === '3d'
        ? new Graph3DCanvas(root, this.owner, this.leaf)
        : new ExplorerCanvas(root, this.owner, this.leaf);
      entry = { root, graph, ready: Promise.resolve() };
      this.canvases.set(mode, entry);
      graph.load();
      entry.ready = graph.open();
    }
    this.showMode();
    try {
      await entry.ready;
    } catch (error) {
      if (this.closed || this.canvases.get(mode) !== entry) return;
      entry.graph.unload();
      entry.root.remove();
      this.canvases.delete(mode);
      if (this.mode === mode) this.mode = this.last2dChoice;
      new Notice(t('notice.openGraphFailed', { error: String(error) }));
    }
    if (!this.closed) {
      this.showMode();
      this.owner.native.syncNav?.();
    }
  }

  draw(operation: string): void {
    if (this.closed) return;
    const settings = this.owner.settings;
    for (const [mode, entry] of this.canvases) {
      if (mode === '3d' ? !settings.enable3d : !settings.enableExplorer) {
        entry.graph.unload();
        entry.root.remove();
        this.canvases.delete(mode);
        if (this.mode === mode) this.mode = 'force';
      }
    }
    if (!modeEnabled(settings, this.mode)) {
      this.mode = 'force';
      this.last2dChoice = 'force';
    }
    this.showMode();

    const model = this.owner.model;
    this.legend?.render(settings);
    if (this.legendEl) syncObsidianLegendTooltips(this.legendEl);
    this.controls?.sync(this.buildSharedState());
    this.controls?.syncSettings(settings);
    this.syncToolbar();

    if (this.mode === '3d' || this.mode === 'explorer') {
      return;
    }

    if (!this.isVisible()) {
      this.pendingDraw = this.pendingDraw === 'refresh' || operation === 'refresh' ? 'refresh' : operation;
      return;
    }
    this.pendingDraw = undefined;
    this.pendingRecolor = false;

    if (!model) {
      this.statusEl?.setText(this.owner.error ?? t('sidebar.notFoundTitle'));
      this.syncRecenter();
      return;
    }

    const dictionaryPath = this.owner.dictionaryPath;
    const resetData = this.lastDictionaryPath !== undefined && this.lastDictionaryPath !== dictionaryPath;
    this.lastDictionaryPath = dictionaryPath;

    const filters = settings.filters3d;
    const baseKey = `${filters.attachments}:${filters.existingOnly}`;
    if (resetData || operation === 'refresh' || !this.base || this.baseKey !== baseKey) {
      this.baseKey = baseKey;
      this.base = this.owner.graphData({
        attachments: filters.attachments,
        existingOnly: filters.existingOnly,
      });
    }

    if (this.mode === 'mindmap') {
      this.drawMindMap(this.base);
      return;
    }

    this.graph2d?.update({
      model,
      base: this.base,
      settings,
      state: this.buildSharedState(),
      selectedTag: this.owner.native.selectedTag ?? null,
      resetData,
      fitOnUpdate: operation === 'roots' || operation === 'expand-all',
    });
    this.syncRecenter();
  }

  paint(): void {
    if (this.closed) return;
    const selected = this.owner.native.selectedTag ?? null;
    if (is2DMode(this.mode)) {
      this.graph2d?.setSelection(selected);
    } else if (this.mode === 'mindmap' && this.owner.model && this.mindmapData) {
      const bright = computeMindMapBright({
        model: this.owner.model,
        data: this.mindmapData.data,
        resolved: this.mindmapData.resolved,
        settings: this.owner.settings,
        selectedTag: selected,
      });
      const selectedId = selected ? this.mindmapData.resolved?.idOf.get(selected) : undefined;
      this.mindmap?.paint(selectedId, bright);
    }
    this.syncRecenter();
  }

  has(tag: string): boolean {
    if (is2DMode(this.mode)) return this.graph2d?.hasTag(tag) ?? false;
    if (this.mode === 'mindmap') {
      return Boolean(this.mindmapRoot ? this.mindmapData?.resolved?.range.has(tag) : this.owner.model?.placed.has(tag));
    }
    return false;
  }

  focusOn(tag: string): void {
    if (this.closed) return;
    if (is2DMode(this.mode)) {
      this.graph2d?.centerTag(tag);
      this.syncRecenter();
      return;
    }
    if (this.mode === 'mindmap' && this.owner.model && this.mindmapRoot && this.mindmapData?.resolved?.range.has(tag)) {
      this.mindmapCenteredTag = tag;
      this.mindmapMoved = false;
      const expanded = mindmapAncestorsToExpand(this.owner.model, this.mindmapExpandedList, this.mindmapRoot, tag);
      if (expanded.length !== this.mindmapExpandedList.length) {
        this.mindmapExpandedList = expanded;
        this.draw('mindmap-reveal');
      }
      const id = this.mindmapData?.resolved?.idOf.get(tag);
      if (id) this.mindmap?.focusOn(id);
      this.syncRecenter();
    }
  }

  fit(): void {
    if (this.closed) return;
    if (is2DMode(this.mode)) {
      this.graph2d?.fit();
      this.syncRecenter();
    } else if (this.mode === 'mindmap') {
      this.mindmapMoved = true;
      this.mindmapCenteredTag = undefined;
      this.mindmap?.fit();
      this.syncRecenter();
    }
  }

  refreshTheme(): void {
    if (this.closed) return;
    if (!this.isVisible()) {
      this.pendingRecolor = true;
      return;
    }
    this.pendingRecolor = false;
    this.graph2d?.refreshTheme();
  }

  refreshLocale(): void {
    if (this.closed) return;
    for (const update of this.labels) update();
    this.syncToolbar();
    this.legend?.render(this.owner.settings);
    if (this.legendEl) syncObsidianLegendTooltips(this.legendEl);
    this.controls?.refreshLocale();
    this.mindmap?.refreshLocale();
    this.draw('locale');
  }

  renamed(from: string, to: string): void {
    if (this.mindmapRoot === from) this.mindmapRoot = to;
    this.mindmapExpandedList = [...new Set(this.mindmapExpandedList.map(item => (item === from ? to : item)))];
  }

  private showMode(): void {
    const embedded = this.mode === '3d' || this.mode === 'explorer';
    this.contentEl.toggleClass('has-embedded-graph', embedded);
    this.contentEl.toggleClass('is-mindmap', this.mode === 'mindmap');
    if (this.overlay) this.overlay.hidden = embedded;
    this.controls?.setHidden(embedded);
    this.graph2d?.setVisible(is2DMode(this.mode));
    if (this.mindmap) this.mindmap.el.hidden = this.mode !== 'mindmap';
    if (this.changeRootBtn) this.changeRootBtn.hidden = this.mode !== 'mindmap' || !this.mindmapRoot;
    for (const [mode, entry] of this.canvases) {
      entry.root.hidden = mode !== this.mode;
      entry.graph.setVisible(mode === this.mode);
    }
    this.syncModes();
  }

  private drawMindMap(base: NativeData): void {
    const model = this.owner.model;
    if (!model) return;
    if (this.mindmapRoot && !model.placed.has(this.mindmapRoot)) {
      this.mindmapRoot = undefined;
      this.mindmapExpandedList = [];
      this.mindmapMoved = false;
      this.mindmapCenteredTag = undefined;
    }
    const data = buildMindMapData({
      model,
      base,
      settings: this.owner.settings,
      root: this.mindmapRoot,
      expanded: this.mindmapExpandedList,
      showRelated: this.owner.settings.showRelated,
      selectedTag: this.owner.native.selectedTag ?? null,
      filters: { search: this.owner.settings.filters3d.search, orphans: this.owner.settings.filters3d.orphans },
      anchor: this.mindmapAnchor,
      fallbackAccent: this.owner.tagColor(),
    });
    this.mindmapAnchor = undefined;
    this.mindmapData = data;
    const bright = computeMindMapBright({
      model,
      data: data.data,
      resolved: data.resolved,
      settings: this.owner.settings,
      selectedTag: this.owner.native.selectedTag ?? null,
    });
    if (!this.mindmap) {
      this.mindmap = new MindMap(
        this.contentEl,
        tag => { this.owner.native.clickTag(tag, false, this.leaf); },
        tag => { this.toggleMindMapExpanded(tag); },
        {
          app: this.owner.app,
          suggest: query => (this.owner.model?.suggest(query, 20) ?? []).filter(item => this.owner.model?.placed.has(item.tag)).slice(0, 10),
          choose: tag => {
            if (!tag || !this.owner.model?.placed.has(tag)) return;
            this.mindmapRoot = tag;
            this.mindmapExpandedList = [];
            this.mindmapMoved = false;
            this.mindmapCenteredTag = undefined;
            this.draw('mindmap-root');
            this.owner.native.syncNav?.();
          },
          color: tag => (this.owner.settings.customColors ? this.owner.tagColor(tag) : undefined),
          onMove: () => {
            if (this.mode === 'mindmap' && !this.mindmapMoved) {
              this.mindmapMoved = true;
              this.syncRecenter();
            }
          },
        },
      );
      if (this.overlay) this.contentEl.insertBefore(this.mindmap.el, this.overlay);
    }
    this.mindmap.el.hidden = false;
    this.mindmap.draw({
      root: data.root,
      roots: data.roots,
      startFrom: data.startFrom,
      nodes: data.nodes,
      edges: data.edges,
      selected: data.selectedId,
      anchor: data.anchor,
      bright,
    });
    if (this.changeRootBtn) this.changeRootBtn.hidden = !this.mindmapRoot;
    this.statusEl?.setText(data.statusText);
    this.syncRecenter();
  }

  private buildSharedState(): SharedGraphState {
    return sharedGraphState(this.owner.settings, this.mode);
  }

  private applyControlPatch(patch: SharedGraphStatePatch): void {
    const changes = applyStatePatch(this.owner.settings, patch);
    this.owner.saveStateSoon();
    this.draw('settings');
    const canonical = changes.includes('reset') ? 'reset'
      : changes.includes('filters') ? 'filters'
      : changes.includes('forces') ? 'forces'
      : changes[0];
    if (canonical) this.owner.native.sync3d(this, canonical);
  }

  private async applySettingsPatch(patch: SharedGraphSettingsPatch): Promise<void> {
    applySettingsPatch(this.owner.settings, patch);
    await this.owner.saveSettings(true, false);
  }

  /** Apply a settings panel change made in another graph tab (2D or 3D). */
  sync3d(): void {
    this.draw('settings');
  }

  private nodeContextMenu(node: GraphNode2D): ContextMenuItem[] {
    if (node.tag) {
      const tag = node.tag;
      const expanded = this.owner.settings.expanded.includes(tag);
      const hasChildren = (this.owner.model?.children.get(tag)?.length ?? 0) > 0;
      const items: ContextMenuItem[] = [];
      if (hasChildren) {
        items.push({
          label: t(expanded ? 'sidebar.collapseInGraph' : 'sidebar.expandInGraph'),
          icon: expanded ? 'chevrons-down-up' : 'chevrons-up-down',
          action: () => { this.owner.native.clickTag(tag, true, this.leaf); },
        });
      }
      items.push({
        label: t('graph.centerSelected'),
        icon: 'locate-fixed',
        action: () => { this.focusOn(tag); },
      });
      return items;
    }
    if (node.type === '' || node.type === 'attachment') {
      return [{
        label: t('sidebar.openNote'),
        icon: 'file-text',
        action: () => { this.owner.native.openNote(node.id); },
      }];
    }
    return [];
  }

  private syncToolbar(): void {
    const s = this.owner.settings;
    for (const [key, , nameKey] of GRAPH_TOGGLES) {
      const button = this.toggles[key];
      if (!button) continue;
      const disabled = key === 'showNotes' && this.mode !== 'force';
      button.toggleClass('is-active', s[key] && !disabled);
      button.setAttribute('aria-pressed', String(s[key] && !disabled));
      button.setAttribute('aria-disabled', String(disabled));
      setTooltip(button, disabled ? t('graph.notesHiddenInTree') : t(s[key] ? 'graph.toggleShown' : 'graph.toggleHidden', { name: t(nameKey) }), { placement: 'right' });
    }
    this.syncModes();
  }

  private syncRecenter(): void {
    if (!this.recenterEl) return;
    if (is2DMode(this.mode)) {
      this.recenterEl.hidden = !(this.graph2d?.canRecenter(this.owner.native.selectedTag ?? null) ?? false);
      return;
    }
    if (this.mode === 'mindmap') {
      const tag = this.owner.native.selectedTag;
      const visible = Boolean(tag && this.mindmapRoot && this.mindmapData?.resolved?.visible.has(tag));
      this.recenterEl.hidden = !visible || (!this.mindmapMoved && this.mindmapCenteredTag === tag);
      return;
    }
    this.recenterEl.hidden = true;
  }

  private fitInsets(): FitInsets {
    return computeFitInsets({
      compact: this.overlay?.classList.contains('is-compact') ?? false,
      legendHidden: Boolean(this.legendEl?.hidden),
      toolsHeight: this.toolsEl?.offsetHeight || 0,
      statusHeight: this.statusEl?.offsetHeight || 0,
      actionsHeight: this.actionsEl?.offsetHeight || 0,
    });
  }
}
