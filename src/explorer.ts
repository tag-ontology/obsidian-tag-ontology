import { Component, ItemView, type WorkspaceLeaf } from 'obsidian';
import { GraphLegend } from '@tag-ontology/ui/controls';
import { ExplorerGraphCanvas } from '@tag-ontology/ui/explorer';
import { t, type DatedNote } from 'tag-ontology/view';
import { graphModeBar, overlayIconButton } from './graph-modes.ts';
import type TagOntologyPlugin from './main.ts';
import type { ExplorerPanel, LinkedGraph } from './native.ts';
import { createObsidianGraphAdapter, syncObsidianLegendTooltips } from './ui-adapter.ts';

export const VIEW_EXPLORER = 'tag-ontology-explorer';

// Keep previously saved workspace tabs readable; new mode switches stay inside the graph tab.
export class ExplorerView extends ItemView {
  private canvas?: ExplorerCanvas;
  constructor(leaf: WorkspaceLeaf, private owner: TagOntologyPlugin) { super(leaf); }
  getViewType() { return VIEW_EXPLORER; }
  getDisplayText() { return t('views.explorerTitle'); }
  getIcon() { return 'waypoints'; }
  async onOpen() {
    if (!this.owner.settings.enableExplorer) { this.leaf.detach(); return; }
    this.canvas = this.addChild(new ExplorerCanvas(this.contentEl, this.owner, this.leaf));
    this.canvas.setVisible(true); await this.canvas.open();
  }
  onResize() { this.canvas?.onResize(); }
  onClose() { if (this.canvas) this.removeChild(this.canvas); return Promise.resolve(); }
}

// Thin Obsidian host wrapper around the shared `@tag-ontology/ui/explorer` canvas.
// Shares the sidebar with the other graphs through NativeGraphs, but not their expansion or focus.
export class ExplorerCanvas extends Component implements LinkedGraph, ExplorerPanel {
  private inner?: ExplorerGraphCanvas;
  private status?: HTMLElement;
  private legend?: GraphLegend;
  private legendEl?: HTMLElement;
  private recenter?: HTMLElement;
  private labels: (() => void)[] = [];
  private syncModes = () => {};
  private visible = false;
  private opened = false;
  private pendingDraw?: string;
  private pendingRecolor = false;
  private get app() { return this.owner.app; }
  constructor(readonly contentEl: HTMLElement, private owner: TagOntologyPlugin, private leaf: WorkspaceLeaf) { super(); }

  open(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass('tag-ontology-explorer');

    const adapter = createObsidianGraphAdapter(this.owner, root);
    this.inner = new ExplorerGraphCanvas(root, adapter, {
      onClickTag: tag => {
        this.owner.native.clickTag(tag, false, this.leaf);
        this.syncRecenter();
      },
      onShowNote: path => this.owner.native.showNote(path),
      onOpenNote: path => this.owner.native.openNote(path),
      onShowGroup: tag => this.owner.native.showGroup(tag, this),
      onGroupsChange: () => { this.owner.native.renderPanel(); },
      onStatusChange: text => { if (this.status) this.status.textContent = text; },
      onMoveChange: () => { this.syncRecenter(); },
    });

    const overlay = root.createDiv('tag-ontology-overlay');
    const tools = overlay.createDiv('tag-ontology-tools');
    const actions = overlay.createDiv('tag-ontology-actions');
    const recenter = this.recenter = overlay.createDiv('tag-ontology-recenter');
    recenter.hidden = true;
    this.labels = [];
    const legendEl = this.legendEl = overlay.createDiv('tag-ontology-legend');
    this.legend = new GraphLegend(legendEl, adapter, {
      setColor: (depth, color) => { void this.owner.setPaletteColor(depth, color); },
      choosePalette: key => { void this.owner.choosePalette(key); },
      savePalette: () => this.owner.promptSavePalette(),
    }, { useAdapterMenu: true });
    this.legend.render(this.owner.settings);
    syncObsidianLegendTooltips(legendEl);
    this.status = overlay.createDiv('tag-ontology-status');
    this.status.setAttribute('role', 'status');

    // The same buttons in the same places as the graph modes, so switching modes moves nothing; unused ones stay disabled.
    const unused = (button: HTMLElement) => { button.setAttribute('aria-disabled', 'true'); return button; };
    unused(overlayIconButton(actions, 'chevrons-down-up', () => t('explorer.notUsed'), () => {}, this.labels, 'top'));
    unused(overlayIconButton(actions, 'chevrons-up-down', () => t('explorer.notUsed'), () => {}, this.labels, 'top'));
    overlayIconButton(actions, 'scan', () => t('graph.fit'), () => this.fit(), this.labels, 'top');
    overlayIconButton(actions, 'home', () => t('explorer.clearCanvas'), () => {
      this.inner?.clearCanvas();
      this.owner.native.renderPanel();
    }, this.labels, 'top').addClass('tag-ontology-after-divider');
    overlayIconButton(recenter, 'locate-fixed', () => t('graph.centerSelected'), () => {
      const tag = this.owner.native.selectedTag;
      if (tag) this.inner?.centerOn(tag);
    }, this.labels, 'top');
    for (const icon of ['file-text', 'link']) {
      unused(overlayIconButton(tools, icon, () => t('explorer.notUsed'), () => {}, this.labels)).addClass('tag-ontology-toggle');
    }
    tools.createDiv('tag-ontology-separator');
    overlayIconButton(tools, 'book-open-check', () => t('graph.dictionaryCheck'), () => this.owner.native.checkDictionary(), this.labels);
    tools.createDiv('tag-ontology-separator');
    this.syncModes = graphModeBar(tools, this.owner, this.leaf);

    this.owner.native.link(this);
    this.registerEvent(this.app.workspace.on('css-change', () => this.recolor()));
    // Popout windows need their own body observer; main window accent updates flow through native.recolor().
    if (typeof MutationObserver === 'function' && (typeof document === 'undefined' || this.contentEl.doc !== document)) {
      const accentWatch = new MutationObserver(() => this.recolor());
      accentWatch.observe(this.contentEl.doc.body, { attributes: true, attributeFilter: ['style'] });
      this.register(() => accentWatch.disconnect());
    }
    // A renamed note keeps its card, its place in a group and its sidebar view; deleted ones go on the refresh that follows.
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.owner.native.noteRenamed(oldPath, file.path);
      this.inner?.renameNote(oldPath, file.path);
    }));

    this.opened = true;
    this.inner.setVisible(this.visible);
    this.draw('refresh');
    this.paint();
    if (this.status) this.status.textContent = this.inner.statusText();
    return Promise.resolve();
  }

  onResize(): void {
    if (this.isVisible()) this.owner.native.explorer = this;
    this.flushPending();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.inner?.setVisible(visible);
    if (visible) this.onResize();
    else if (this.owner.native.explorer === this) this.owner.native.explorer = undefined;
    this.syncModes();
  }

  isVisible(): boolean { return this.visible && (this.contentEl.isShown?.() ?? true); }

  flushPending(): void {
    if (!this.isVisible()) return;
    if (this.pendingDraw) {
      const operation = this.pendingDraw;
      this.pendingDraw = undefined;
      this.draw(operation);
      return;
    }
    if (this.pendingRecolor) this.recolor();
  }

  onunload(): void {
    this.opened = false;
    this.pendingDraw = undefined;
    this.pendingRecolor = false;
    this.labels = [];
    this.legend?.destroy();
    this.legend = undefined;
    this.legendEl = undefined;
    this.owner.native.unlink(this);
    this.inner?.destroy();
    this.inner = undefined;
    if (this.owner.native.explorer === this) this.owner.native.explorer = undefined;
    this.owner.native.renderPanel();
    this.contentEl.empty();
  }

  draw(operation: string): void {
    this.syncModes();
    this.legend?.render(this.owner.settings);
    if (this.legendEl) syncObsidianLegendTooltips(this.legendEl);
    if ((operation !== 'refresh' && operation !== 'settings') || !this.inner || !this.owner.model) return;
    if (this.opened && !this.isVisible()) {
      this.pendingDraw = this.pendingDraw === 'refresh' || operation === 'refresh' ? 'refresh' : operation;
      return;
    }
    this.pendingDraw = undefined;
    this.pendingRecolor = false;
    const documents: DatedNote[] = this.app.vault.getMarkdownFiles().map(file => ({ path: file.path, mtime: file.stat.mtime }));
    this.inner.update({
      sourceKey: this.app.vault.getName(),
      model: this.owner.model,
      documents,
      settings: this.owner.settings,
      fallbackAccent: this.owner.tagColor(),
    });
    this.inner.setSelected(this.owner.native.selectedTag ?? null);
    this.syncRecenter();
  }

  refreshLocale(): void {
    for (const update of this.labels) update();
    this.syncModes();
    this.legend?.render(this.owner.settings);
    if (this.legendEl) syncObsidianLegendTooltips(this.legendEl);
    this.inner?.refreshLocale();
  }

  paint(): void {
    this.inner?.setSelected(this.owner.native.selectedTag ?? null);
    this.syncRecenter();
  }

  private syncRecenter(): void {
    if (!this.recenter) return;
    this.recenter.hidden = !(this.inner?.canRecenter(this.owner.native.selectedTag ?? null) ?? false);
  }

  has(tag: string): boolean { return !!this.owner.model?.entries.has(tag); }
  focusOn(tag: string): void { this.inner?.addTag(tag); }
  fit(): void { this.inner?.fit(); }
  renamed(from: string, to: string): void { this.inner?.renameTag(from, to); }
  groupNotes(tag: string): DatedNote[] | undefined { return this.inner?.groupNotes(tag); }
  takeOut(tag: string, paths: string[]): void { this.inner?.takeOut(tag, paths); }

  refreshTheme(): void { this.recolor(); }

  private recolor(): void {
    if (!this.inner) return;
    if (this.opened && !this.isVisible()) { this.pendingRecolor = true; return; }
    this.pendingRecolor = false;
    this.inner.refreshTheme();
  }
}
