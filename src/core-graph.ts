import { GraphLegend } from '@tag-ontology/ui/controls';
import { ItemView, Notice, setTooltip, type WorkspaceLeaf } from 'obsidian';
import {
  buildLayer,
  computeTagWeights,
  edgeKey,
  focusIdsForMode,
  isDefaultTagSizing,
  mindmapPositions,
  t,
  tPlural,
  treePositions,
  type EdgeKind,
  type NativeData,
  type NodeColor,
  type Resolved,
} from 'tag-ontology/view';
import { ExplorerCanvas } from './explorer.ts';
import { GRAPH_TOGGLES, graphModeBar, modeEnabled, overlayIconButton, type GraphMode, type ToggleKey } from './graph-modes.ts';
import { Graph3DCanvas } from './graph3d.ts';
import type TagOntologyPlugin from './main.ts';
import { MindMap, type MindMapData } from './mindmap.ts';
import type { ExplorerPanel } from './native.ts';
import type { Settings } from './settings.ts';
import { createObsidianGraphAdapter, syncObsidianLegendTooltips } from './ui-adapter.ts';

interface Texture { constructor: { from(canvas: HTMLCanvasElement): Texture }; destroy(): void }
interface NativeLink {
  source: { id: string }; target: { id: string };
  line?: { texture: Texture }; render: () => void;
}
interface NativeRenderer {
  setData: (data: NativeData) => unknown;
  onNodeClick: (event: MouseEvent, id: string, type: string) => void;
  changed(): void; resetPan(): void; testCSS?: () => void;
  width: number; height: number; scale: number; targetScale: number; panX?: number; panY?: number;
  setScale(scale: number): void; setPan(x: number, y: number): void;
  fShowArrow: boolean;
  getHighlightNode: () => unknown;
  worker: { postMessage: (message: Record<string, unknown>) => void };
  workerResults: unknown;
  nodes: { id: string; x: number; y: number; fx: number | null; fy: number | null; color: unknown; weight?: number; render?: () => void; getSize?: () => number }[];
  links: NativeLink[];
}
type RendererNode = NativeRenderer['nodes'][number];
interface GraphEngine { getOptions(): Record<string, unknown>; setOptions(options: Record<string, unknown>): void; onOptionsChange(): void }
interface NativeView extends ItemView { renderer: NativeRenderer; dataEngine?: GraphEngine; update(): void }

export interface Session {
  leaf: WorkspaceLeaf; view: NativeView; renderer: NativeRenderer; active: boolean;
  original: NativeRenderer['setData']; wrapped: NativeRenderer['setData'];
  click: NativeRenderer['onNodeClick']; ownClick?: NativeRenderer['onNodeClick'];
  hovered: NativeRenderer['getHighlightNode']; ownHighlight?: NativeRenderer['getHighlightNode'];
  // What Focus keeps bright, the selected tag's node, and what getHighlightNode() answers for the node or link drawing now.
  focusIds?: Set<string>; focusNode?: RendererNode; drawing?: unknown;
  overlay: HTMLElement; status: HTMLElement; legend: HTMLElement; legendControl?: GraphLegend; changeRoot?: HTMLElement; mindmap?: MindMap; mindmapAnchor?: string; mindmapRoot?: string;
  // The engine's latest data, already filtered by the core graph; every render layers it again.
  base?: NativeData; resolved?: Resolved;
  // The layered data last sent to the renderer, with the colors it gave each node.
  data?: NativeData;
  kinds: Map<string, EdgeKind>;
  links: Map<NativeLink, { render: () => void; texture?: Texture; typed: boolean }>;
  nodeRenders: Map<RendererNode, () => void>;
  baseWeights: Map<RendererNode, number | undefined>;
  texture?: Texture; layout?: string;
  pendingRender?: boolean; pendingRecolor?: boolean;
  staticPositions?: { key: string; positions: Map<string, { x: number; y: number }> };
  choice: Settings['layout']; mindmapExpanded: string[];
  viewports: Map<Settings['layout'], { scale: number; targetScale: number; x: number; y: number; positions: Map<string, { x: number; y: number }> }>;
  toggles: Partial<Record<ToggleKey, HTMLElement>>;
  labels: (() => void)[];
  syncStatus?: () => void;
  mode: '2d' | '3d' | 'explorer'; nativePaused?: boolean; syncModes(): void;
  canvases: Map<'3d' | 'explorer', { root: HTMLElement; graph: Graph3DCanvas | ExplorerCanvas; ready: Promise<void> }>;
  // The tag the last click picked, and when the first press of the current click sequence began.
  lastTag?: { tag: string; at: number }; firstDown?: number; pressCount: number;
  press: (event: MouseEvent) => void; double: () => void;
  fitFrame?: number; watchFrame?: number; stopFit: () => void; stopInput: () => void; stopWatch?: () => void; repin: () => void; grab: () => void;
  recenter?: HTMLElement; centeredTag?: string; centeredView?: { scale: number; x: number; y: number }; moved?: boolean;
  // Where a tree layout put each node, for a dragged one to return to.
  home: Map<string, { x: number; y: number }>;
}

export interface CoreGraphCallbacks {
  selectedTag(): string | undefined;
  clickTag(tag: string, double: boolean, leaf?: WorkspaceLeaf): void;
  toggleExpanded(tag: string, leaf?: WorkspaceLeaf): void;
  collapseAll(leaf?: WorkspaceLeaf): void;
  expandAll(leaf?: WorkspaceLeaf): void;
  toggleFilter(key: ToggleKey): void;
  checkDictionary(): void;
  renderPanel(): void;
  syncNav(): void;
  explorer(): ExplorerPanel | undefined;
  setLastMode(mode: GraphMode | '2d'): void;
}

// Stands in for the highlighted node while Focus fades something: no node links to this id.
const FADED = { id: '\0focus' };
// Screen radius a revealed tag is zoomed to: a small child tag zooms in further than a large parent.
// A smallest node (8) lands at scale 2, a root with 16 children at about 1.3.
const REVEAL_SIZE = 16;
// How long the camera takes to glide to a revealed tag.
const REVEAL_MS = 350;
// How long a single click on a 2D node waits for a second click before it moves the camera (Cytoscape's default).
const SINGLE_CLICK_WAIT_MS = 250;
const FOLLOW_MS = 2000;

const sameSet = (a?: Set<string>, b?: Set<string>) => a === b || (!!a && !!b && a.size === b.size && [...a].every(id => b.has(id)));
// The renderer's color format. The core graph redraws for every node whose color is a different object, so each color is made once.
const colors = new Map<string, NodeColor>();
const hexColor = (hex: string): NodeColor => colors.get(hex) ?? colors.set(hex, { a: 1, rgb: parseInt(hex.slice(1), 16) }).get(hex)!;
const viewOf = (r: NativeRenderer) => ({ scale: r.scale, x: r.panX ?? 0, y: r.panY ?? 0 });
const foldTag = (value: string) => value.normalize('NFC').toLowerCase();

/** Manages desktop monkey-patching of Obsidian's built-in core Graph view sessions. */
export class CoreGraphHost {
  private sessions = new Map<WorkspaceLeaf, Session>();
  private failed = new WeakSet<WorkspaceLeaf>();
  private current?: Session;
  private centerTimer?: number;
  private destroyed = false;
  metrics: { operation: string; ms: number; nodes: number; visible: boolean }[] = [];

  constructor(
    private readonly owner: TagOntologyPlugin,
    private readonly callbacks: CoreGraphCallbacks,
  ) {}

  attach(): void {
    if (!this.owner.useCoreGraph()) {
      this.detachAll(true);
      this.callbacks.syncNav();
      return;
    }
    const leaves = this.owner.app.workspace.getLeavesOfType('graph');
    for (const [id, session] of this.sessions) {
      if (!leaves.includes(session.leaf) || session.leaf.view !== session.view) this.detach(id, false);
    }
    if (!this.owner.model) return;
    for (const leaf of leaves) {
      // A background tab is restored as a placeholder with no renderer yet; the layout change that loads it attaches it.
      if (this.sessions.has(leaf) || this.failed.has(leaf) || leaf.isDeferred) continue;
      const view = leaf.view as unknown as NativeView, r = view.renderer;
      if (!r || typeof r.setData !== 'function' || typeof r.onNodeClick !== 'function'
        || !r.worker || !Array.isArray(r.nodes) || !Array.isArray(r.links)) {
        new Notice(t('notice.attachCoreFailed'));
        this.failed.add(leaf);
        continue;
      }
      // The toolbar, the legend and view actions row, and the status line stack in the overlay's grid, so a status line that
      // wraps pushes the rest up instead of covering it.
      const overlay = view.contentEl.createDiv('tag-ontology-overlay'), tools = overlay.createDiv('tag-ontology-tools');
      const actions = overlay.createDiv('tag-ontology-actions'), recenter = overlay.createDiv('tag-ontology-recenter'), legend = overlay.createDiv('tag-ontology-legend');
      recenter.hidden = true;
      const status = overlay.createDiv('tag-ontology-status'); status.setAttribute('role', 'status');
      const adapter = createObsidianGraphAdapter(this.owner, view.contentEl);
      const legendControl = new GraphLegend(legend, adapter, {
        setColor: (depth, color) => { void this.owner.setPaletteColor(depth, color); },
        choosePalette: key => { void this.owner.choosePalette(key); },
        savePalette: () => this.owner.promptSavePalette(),
      }, { useAdapterMenu: true });
      const session: Session = {
        leaf, view, renderer: r, active: true, original: r.setData, wrapped: () => {}, choice: this.owner.settings.layout, mindmapExpanded: [], viewports: new Map(),
        click: r.onNodeClick, hovered: r.getHighlightNode, overlay, status, legend, legendControl, recenter, kinds: new Map(), links: new Map(), nodeRenders: new Map(), baseWeights: new Map(), toggles: {}, labels: [], mode: '2d', syncModes: () => {}, canvases: new Map(), stopFit: () => {}, stopInput: () => {}, press: () => {}, double: () => {}, repin: () => {}, grab: () => {}, home: new Map(), pressCount: 0,
      };
      session.stopFit = () => {
        if (session.fitFrame !== undefined) window.cancelAnimationFrame(session.fitFrame);
        if (session.watchFrame !== undefined) window.cancelAnimationFrame(session.watchFrame);
        session.fitFrame = session.watchFrame = undefined;
      };
      // User input stops a camera move, and a single click's move still waiting to start: it must not override a pan or zoom.
      session.stopInput = () => { session.stopFit(); window.clearTimeout(this.centerTimer); };
      for (const event of ['pointerdown', 'wheel', 'keydown']) view.contentEl.addEventListener(event, session.stopInput, { capture: true });
      const checkCamera = (watchUntil = 0) => {
        if (session.watchFrame !== undefined) { window.cancelAnimationFrame(session.watchFrame); session.watchFrame = undefined; }
        if (!session.active || session.choice === 'mindmap' || session.moved || session.fitFrame !== undefined || !session.centeredView) return;
        const view = viewOf(r);
        if (view.scale !== session.centeredView.scale || view.x !== session.centeredView.x || view.y !== session.centeredView.y) {
          session.moved = true; this.syncRecenter(session); return;
        }
        if (watchUntil && performance.now() < watchUntil) session.watchFrame = window.requestAnimationFrame(() => checkCamera(watchUntil));
      };
      const onCameraInput = () => checkCamera(performance.now() + 250);
      const onPointerMove = (event: unknown) => { if ((event as { buttons?: number } | undefined)?.buttons) onCameraInput(); };
      for (const event of ['wheel', 'pointerup', 'keydown']) view.contentEl.addEventListener(event, onCameraInput, { capture: true });
      view.contentEl.addEventListener('pointermove', onPointerMove, { capture: true });
      session.stopWatch = () => {
        for (const event of ['wheel', 'pointerup', 'keydown']) view.contentEl.removeEventListener(event, onCameraInput, { capture: true });
        view.contentEl.removeEventListener('pointermove', onPointerMove, { capture: true });
      };
      // On release the core graph unpins the node under the pointer, and the drag has restarted its simulation, which would
      // then carry the node off. The tree layouts pin it again and ease it back to its place with a slight overshoot, like
      // a spring; grabbing it again stops that. The core graph hears the release on the window in the capture phase, so
      // listening on the same window after it catches a release anywhere, such as over the sidebar. A drag starts with a
      // press on the graph, so each press listens on the window the graph is in then, which follows a tab moved to a popout.
      session.repin = () => {
        if (!session.active || session.choice === 'force' || session.choice === 'mindmap') return;
        const released = r.nodes.filter(node => node.fx === null).map(node => ({ node, x: node.x, y: node.y, home: session.home.get(node.id) ?? node }));
        if (!released.length) return;
        for (const { node } of released) { node.fx = node.x; node.fy = node.y; }
        this.follow(session, progress => {
          const k = 1 + 2.2 * (progress - 1) ** 3 + 1.2 * (progress - 1) ** 2;
          for (const { node, x, y, home } of released) {
            node.x = node.fx = progress < 1 ? x + (home.x - x) * k : home.x;
            node.y = node.fy = progress < 1 ? y + (home.y - y) * k : home.y;
          }
          r.changed();
        }, 450);
      };
      session.grab = () => view.contentEl.win.addEventListener('pointerup', session.repin, { once: true });
      view.contentEl.addEventListener('pointerdown', session.grab, { capture: true });
      session.wrapped = data => {
        if (!session.active) return session.original.call(r, data);
        const first = !session.base;
        session.base = data;
        return this.render(session, first ? 'initial' : 'update');
      };
      r.setData = session.wrapped;
      // A click acts at once and moves the camera, so the second click of a double click can land off the node. The
      // browser's dblclick follows the system's double-click time and distance around the first click (like Windows'
      // double-click rectangle), not what is under the pointer, so it decides the double click here.
      session.ownClick = r.onNodeClick = (event, id, type) => {
        const tag = session.active ? session.resolved?.tagOf.get(id) : undefined;
        if (!tag) { session.click.call(r, event, id, type); return; }
        // The second press of a double click belongs to the tag the first one picked; the camera has moved, so it may be on
        // another node, which must not take the selection. The dblclick that follows handles it.
        if (session.pressCount >= 2) return;
        session.lastTag = { tag, at: performance.now() };
        this.callbacks.clickTag(tag, false, leaf);
      };
      session.press = event => {
        session.pressCount = event.detail;
        if (event.detail === 1) session.firstDown = performance.now();
      };
      view.contentEl.addEventListener('mousedown', session.press, { capture: true });
      session.double = () => {
        const last = session.lastTag;
        // Only a double click whose first click picked a tag.
        if (!session.active || !last || session.firstDown === undefined || last.at < session.firstDown) return;
        session.lastTag = undefined;
        this.callbacks.clickTag(last.tag, true, leaf);
      };
      view.contentEl.addEventListener('dblclick', session.double);
      // Node and link drawing fade everything not linked to the node this returns. With focus on and nothing hovered or dragged,
      // the selected tag and its own links draw as if it were hovered, the rest of what Focus keeps bright as if nothing were,
      // and everything else sees a node nothing links to, so it fades.
      session.ownHighlight = r.getHighlightNode = () => session.hovered.call(r) || (!session.focusIds ? null : session.drawing === undefined ? FADED : session.drawing);
      // A column of round icon buttons keeps the core graph settings on the right uncovered; the view actions sit in a row at the bottom.
      overlayIconButton(actions, 'chevrons-down-up', () => t('graph.collapseAll'), () => this.callbacks.collapseAll(leaf), session.labels, 'top');
      overlayIconButton(actions, 'chevrons-up-down', () => t('graph.expandAll'), () => this.callbacks.expandAll(leaf), session.labels, 'top');
      overlayIconButton(actions, 'scan', () => t('graph.fit'), () => { session.stopInput(); this.fit(session); }, session.labels, 'top');
      overlayIconButton(recenter, 'locate-fixed', () => t('graph.centerSelected'), () => {
        const selected = this.callbacks.selectedTag();
        if (selected) this.centerOn(session, selected);
      }, session.labels, 'top');
      // The mind map's way back to its starting-tag picker sits with the view actions, shown only while a branch is open.
      session.changeRoot = overlayIconButton(actions, 'home', () => t('graph.changeStartTag'), () => {
        this.resetMindMapRoot(session, undefined);
      }, session.labels, 'top');
      session.changeRoot.addClass('tag-ontology-after-divider');
      for (const [key, icon] of GRAPH_TOGGLES) {
        session.toggles[key] = overlayIconButton(tools, icon, undefined, () => {
          if (key === 'showNotes' && session.choice !== 'force') return;
          this.callbacks.toggleFilter(key);
        }, session.labels);
        session.toggles[key].addClass('tag-ontology-toggle');
      }
      tools.createDiv('tag-ontology-separator');
      overlayIconButton(tools, 'book-open-check', () => t('graph.dictionaryCheck'), () => this.callbacks.checkDictionary(), session.labels);
      tools.createDiv('tag-ontology-separator');
      session.syncModes = graphModeBar(tools, this.owner, leaf);
      this.syncToolbar(session);
      this.sessions.set(leaf, session);
      view.contentEl.addClass('tag-ontology-native');
      // Obsidian ships with the Tags filter off; turn it on once for a fresh install, then leave it to the user.
      if (this.owner.firstRun && view.dataEngine) {
        this.owner.firstRun = false;
        const options = view.dataEngine.getOptions();
        if (!options.showTags) { options.showTags = true; view.dataEngine.setOptions(options); view.dataEngine.onOptionsChange(); }
        void this.owner.saveState();
      }
      // Ask the engine to send its data again so the first render goes through the layer.
      // Sync Obsidian's CSS graph colors too in case body accent variables settled after the graph renderer opened.
      this.recolorSession(session);
      if (session.active) try { view.update(); } catch (error) { this.fail(leaf, error); }
    }
    this.callbacks.syncNav();
  }

  // The tab goes back to the core graph and stays with it until the plugin loads again.
  private fail(leaf: WorkspaceLeaf, error: unknown): void {
    this.failed.add(leaf); this.detach(leaf, true);
    new Notice(t('notice.detachedGraph', { error: String(error) }));
  }

  refreshSessions(redraw: boolean): void {
    const settings = this.owner.settings;
    for (const session of this.sessions.values()) {
      for (const [mode, entry] of session.canvases) if (mode === '3d' ? !settings.enable3d : !settings.enableExplorer) {
        entry.graph.unload(); entry.root.remove(); session.canvases.delete(mode);
        if (session.mode === mode) session.mode = '2d';
      }
      // A tab showing a turned-off tree goes to force, whatever layout another tab picked last.
      if (!modeEnabled(settings, session.choice)) { session.choice = 'force'; if (session.mode === '2d') this.render(session, 'layout'); }
      this.showMode(session);
    }
    if (redraw) for (const session of this.sessions.values()) this.render(session, 'refresh');
  }

  recolor(): void {
    for (const session of [...this.sessions.values()]) this.recolorSession(session);
  }

  private recolorSession(session: Session): void {
    if (session.mode !== '2d' || session.choice === 'mindmap') { session.pendingRecolor = true; return; }
    session.pendingRecolor = false;
    if (typeof session.renderer.testCSS !== 'function') return;
    try { session.renderer.testCSS(); } catch (error) { this.fail(session.leaf, error); }
  }

  activate(leaf: WorkspaceLeaf | null): void {
    const session = leaf ? this.sessions.get(leaf) : undefined;
    if (session) this.current = session;
  }

  sessionFor(leaf: WorkspaceLeaf): Session | undefined {
    return this.sessions.get(leaf);
  }

  graphMode(leaf: WorkspaceLeaf): GraphMode | undefined {
    const session = this.sessions.get(leaf);
    if (!session) return undefined;
    return session.mode !== '2d' ? session.mode : session.choice;
  }

  async switchMode(leaf: WorkspaceLeaf, mode: GraphMode | '2d'): Promise<void> {
    const session = this.sessions.get(leaf);
    if (!session) {
      if (leaf.view.getViewType() === 'graph') new Notice(t('notice.graphNotReady'));
      else await this.owner.openView(mode, false, leaf);
      return;
    }
    if (mode === '2d') mode = session.choice;
    if (!modeEnabled(this.owner.settings, mode)) return;
    this.callbacks.setLastMode(mode === '3d' || mode === 'explorer' ? mode : '2d');
    this.current = session;
    session.stopFit();
    if (mode !== '3d' && mode !== 'explorer') {
      session.mode = '2d';
      if (session.choice !== mode) {
        const r = session.renderer;
        session.viewports.set(session.choice, { scale: r.scale, targetScale: r.targetScale, x: r.panX ?? 0, y: r.panY ?? 0,
          positions: new Map(r.nodes.map(node => [node.id, { x: node.x, y: node.y }])) });
        session.choice = mode;
        this.owner.settings.layout = mode;
        void this.owner.saveState();
        this.render(session, 'layout');
      }
      this.showMode(session);
      return;
    }
    session.mode = mode;
    let entry = session.canvases.get(mode);
    if (!entry) {
      const root = session.view.contentEl.createDiv('tag-ontology-mode');
      const graph = mode === '3d' ? new Graph3DCanvas(root, this.owner, leaf) : new ExplorerCanvas(root, this.owner, leaf);
      entry = { root, graph, ready: Promise.resolve() };
      session.canvases.set(mode, entry); graph.load();
      entry.ready = graph.open();
    }
    this.showMode(session);
    try { await entry.ready; }
    catch (error) {
      if (!session.active || session.canvases.get(mode) !== entry) return;
      entry.graph.unload(); entry.root.remove(); session.canvases.delete(mode);
      if (session.mode === mode) session.mode = '2d';
      new Notice(t('notice.openGraphFailed', { error: String(error) }));
    }
    if (session.active) this.showMode(session);
  }

  private showMode(session: Session): void {
    const explorer = this.callbacks.explorer();
    if (session.mode === '2d' && session.pendingRender) {
      session.pendingRender = false; this.render(session, 'refresh');
      if (!session.active) return;
    }
    if (session.mode === '2d' && session.pendingRecolor && session.choice !== 'mindmap') {
      this.recolorSession(session);
      if (!session.active) return;
    }
    if (session.mode !== '2d' && !session.nativePaused) {
      session.stopFit(); session.nativePaused = true;
      session.renderer.worker.postMessage({ run: false });
    } else if (session.mode === '2d' && session.nativePaused) {
      session.nativePaused = false;
      if (session.choice === 'force') session.renderer.worker.postMessage({ run: true });
      if (session.choice !== 'mindmap') session.renderer.changed();
    }
    session.view.contentEl.toggleClass('has-embedded-graph', session.mode !== '2d');
    if (session.mindmap) session.mindmap.el.hidden = session.mode !== '2d' || session.choice !== 'mindmap';
    for (const [mode, entry] of session.canvases) {
      entry.root.hidden = mode !== session.mode;
      entry.graph.setVisible(mode === session.mode);
    }
    session.syncModes();
    this.callbacks.syncNav();
    if (this.callbacks.explorer() !== explorer) this.callbacks.renderPanel();
  }

  repaint2d(): void {
    for (const session of this.sessions.values()) this.paint(session);
  }

  reweight2d(): void {
    for (const session of this.sessions.values()) {
      if (session.choice === 'mindmap') continue;
      if (this.applyWeights(session) && session.mode === '2d') session.renderer.changed();
    }
  }

  renderAll(operation: string): void {
    for (const session of this.sessions.values()) this.render(session, operation);
  }

  paintAll(): void {
    for (const session of this.sessions.values()) this.paint(session);
  }

  hasShownGraph(): boolean {
    return [...this.sessions.values()].some(session => session.view.contentEl.isShown());
  }

  hasSessions(): boolean {
    return this.sessions.size > 0;
  }

  hasTagInRange(tag: string): boolean {
    return [...this.sessions.values()].some(session => session.resolved?.range.has(tag));
  }

  fitShown(): void {
    for (const session of this.sessions.values()) {
      if (session.view.contentEl.isShown()) {
        session.stopInput();
        this.fit(session);
      }
    }
  }

  markMovedExceptMindmap(): void {
    for (const session of this.sessions.values()) {
      if (session.choice !== 'mindmap') {
        session.moved = true;
        this.syncRecenter(session);
      }
    }
  }

  clearCenterTimer(): void {
    window.clearTimeout(this.centerTimer);
  }

  afterClickTag(tag: string, double: boolean, leaf?: WorkspaceLeaf): void {
    const session = leaf && this.sessions.get(leaf);
    if (session) {
      session.stopFit();
      session.centeredTag = tag;
      session.centeredView = viewOf(session.renderer);
      session.moved = false;
      this.syncRecenter(session);
    }
    if (session && double) this.centerOn(session, tag);
    else if (session) this.centerTimer = window.setTimeout(() => { if (!this.destroyed) this.centerOn(session, tag); }, SINGLE_CLICK_WAIT_MS);
  }

  centerAll(tag: string): void {
    for (const session of this.sessions.values()) this.centerOn(session, tag);
  }

  activeSession(leaf?: WorkspaceLeaf): Session | undefined {
    const active = leaf ?? this.owner.app.workspace.getActiveViewOfType(ItemView)?.leaf;
    const session = (active ? this.sessions.get(active) : undefined) ?? (this.current?.active ? this.current : this.sessions.values().next().value);
    if (session) this.current = session;
    return session;
  }

  settingsFor(session: Session): Settings {
    return { ...this.owner.settings, layout: session.choice,
      expanded: session.choice === 'mindmap' ? session.mindmapExpanded : this.owner.settings.expanded };
  }

  setMindmapExpanded(session: Session, expanded: string[], operation: string): void {
    session.mindmapExpanded = [...expanded];
    void this.owner.saveState();
    this.render(session, operation);
    this.callbacks.renderPanel();
  }

  private resetMindMapRoot(session: Session, tag?: string): void {
    session.mindmapRoot = tag;
    this.setMindmapExpanded(session, [], 'mindmap-root');
    if (tag !== undefined) session.mindmap?.fit();
  }

  renameMindmapTag(from: string, to: string): void {
    const target = foldTag(from);
    for (const session of this.sessions.values()) {
      session.mindmapExpanded = session.mindmapExpanded.map(item => foldTag(item) === target ? to : item);
      if (session.mindmapRoot && foldTag(session.mindmapRoot) === target) session.mindmapRoot = to;
    }
  }

  refreshLocale(refreshed = new Set<object>()): void {
    for (const session of this.sessions.values()) {
      for (const update of session.labels) update();
      this.syncToolbar(session);
      if (session.data) this.drawLegend(session);
      session.syncStatus?.();
      session.mindmap?.refreshLocale();
      for (const entry of session.canvases.values()) {
        if (refreshed.has(entry.graph)) continue;
        refreshed.add(entry.graph);
        entry.graph.refreshLocale();
      }
    }
  }

  // Every redraw comes through here: native updates, refreshes and the user's own actions. One that fails can leave the
  // renderer half updated, so only that tab lets go, and the others still draw.
  private render(session: Session, operation: string): unknown {
    if (session.mode !== '2d') { session.pendingRender = true; return; }
    session.pendingRender = false;
    if (session.pendingRecolor && session.choice !== 'mindmap') {
      this.recolorSession(session);
      if (!session.active) return;
    }
    try { return this.draw(session, operation); }
    catch (error) { this.fail(session.leaf, error); }
  }

  private drawLegend(session: Session): void {
    session.legendControl?.render(this.settingsFor(session));
    syncObsidianLegendTooltips(session.legend);
  }

  private draw(session: Session, operation: string): unknown {
    const model = this.owner.model, settings = this.settingsFor(session);
    if (!model || !session.active || !session.base) return;
    if (operation !== 'update' && operation !== 'refresh') session.stopFit();
    if (session.mindmapRoot && !model.placed.has(session.mindmapRoot)) session.mindmapRoot = undefined;
    this.drawLegend(session);
    const start = performance.now();
    // The tree layouts show the tag hierarchy alone; the saved Notes choice applies again in Force.
    const layer = buildLayer(session.base, model, { root: settings.layout === 'mindmap' ? session.mindmapRoot : undefined, expanded: new Set(settings.expanded), showNotes: settings.showNotes && settings.layout === 'force', showRelated: settings.showRelated,
      hierarchyColors: settings.customColors && settings.hierarchyColors, hierarchyPalette: settings.hierarchyPalette,
      tagColor: settings.customColors ? hexColor(this.owner.tagColor()) : undefined });
    // Links draw their style from the kinds every frame, and a link that only changes kind is no change to the core graph.
    const restyled = layer.kinds.size !== session.kinds.size || [...layer.kinds].some(([key, kind]) => session.kinds.get(key) !== kind);
    session.resolved = layer.resolved; session.kinds = layer.kinds; session.data = layer.data;
    const r = session.renderer, worker = r.worker, post = worker.postMessage;
    // A tree pins every node, so the reheat the core graph sends with new nodes or links would only simulate positions
    // nobody sees. The worker still gets the nodes and links, for Force to start from.
    if (settings.layout !== 'force' || session.mode !== '2d') worker.postMessage = (message: Record<string, unknown>) => {
      const rest = { ...message }; delete rest.alpha; delete rest.run; post.call(worker, rest);
    };
    const prevWeights = new Map(r.nodes.map(n => [n.id, n.weight]));
    let result: unknown;
    try { result = session.original.call(r, layer.data); } finally { worker.postMessage = post; }
    session.baseWeights.clear();
    const weighted = this.applyWeights(session);
    const weightsChanged = weighted && (r.nodes.length !== prevWeights.size || r.nodes.some(n => prevWeights.get(n.id) !== n.weight));
    this.paint(session);
    if ((restyled || weightsChanged) && settings.layout !== 'mindmap') r.changed();
    this.styleLinks(session);
    this.styleNodes(session);
    // Native updates (metadata changes, file opens) re-enter here; refitting on them would discard the user's zoom.
    const layoutChanged = session.layout !== settings.layout;
    if (settings.layout !== 'force' && session.layout === 'force') r.worker.postMessage({ run: false });
    session.layout = settings.layout;
    if (settings.layout !== 'force') this.staticLayout(session);
    // Taking over from a tree releases its pins and restarts the simulation from the tree's positions. Otherwise the core
    // graph reheats by itself when nodes or links change, and reheating on every update would shake a settled graph.
    else if (layoutChanged) {
      for (const node of r.nodes) {
        node.fx = null; node.fy = null;
        const saved = session.viewports.get('force')?.positions.get(node.id);
        if (saved) { node.x = saved.x; node.y = saved.y; }
      }
      if (session.mode === '2d') r.worker.postMessage({ nodes: Object.fromEntries(r.nodes.map(n => [n.id, [n.x, n.y]])), alpha: 0.3, run: true });
    }
    session.view.contentEl.toggleClass('is-mindmap', settings.layout === 'mindmap');
    if (settings.layout === 'mindmap') this.syncMindMap(session);
    if (session.mindmap) session.mindmap.el.hidden = settings.layout !== 'mindmap';
    if (session.changeRoot) session.changeRoot.hidden = settings.layout !== 'mindmap' || !session.mindmapRoot;
    this.syncToolbar(session);
    const viewport = layoutChanged ? session.viewports.get(settings.layout) : undefined;
    if (viewport) {
      session.moved = true; session.centeredView = undefined;
      r.setScale(viewport.scale); r.targetScale = viewport.targetScale; r.setPan(viewport.x, viewport.y); if (settings.layout !== 'mindmap') r.changed();
    } else if (layoutChanged || operation === 'initial' || operation === 'roots' || operation === 'expand-all') this.fit(session);
    if (settings.layout === 'force' && (operation === 'initial' || operation === 'roots')) this.follow(session, () => this.fit(session));
    this.syncRecenter(session);
    const notes = Object.values(layer.data.nodes).filter(n => n.type !== 'tag').length;
    // The core graph's Tags filter is off by default, which leaves nothing to layer the dictionary onto.
    const tagsShown = Object.values(session.base.nodes).some(n => n.type === 'tag');
    session.syncStatus = () => {
      session.status.textContent = settings.layout === 'mindmap' && !session.mindmapRoot
        ? t('graph.statusMindmapPick')
        : tagsShown
          ? t('graph.statusCounts', {
              visible: layer.resolved.visible.size,
              total: model.placed.size,
              notes: tPlural('sidebar.suggestionNotes', notes),
              roots: tPlural('graph.countRoots', model.roots.length),
            })
          : t('graph.statusTurnOnTags');
    };
    session.syncStatus();
    this.metrics.push({ operation, ms: performance.now() - start, nodes: Object.keys(layer.data.nodes).length, visible: document.visibilityState === 'visible' });
    this.metrics = this.metrics.slice(-50);
    return result;
  }

  private applyWeights(session: Session): boolean {
    const model = this.owner.model, settings = this.settingsFor(session);
    if (!model || !session.active || !session.base || !session.data || !session.resolved) return false;
    if (settings.layout === 'mindmap') return false;
    const r = session.renderer;
    const current = new Set(r.nodes);
    for (const node of session.baseWeights.keys()) if (!current.has(node)) session.baseWeights.delete(node);
    const weights = isDefaultTagSizing(settings.tagSizeMode, settings.tagSizeBasis)
      ? undefined
      : computeTagWeights({
          model,
          base: session.base,
          layered: session.data,
          resolved: session.resolved,
          expanded: new Set(settings.expanded),
          mode: settings.tagSizeMode,
          basis: settings.tagSizeBasis,
        });
    const uniformNotes = !settings.noteLinkSize;
    let weighted = false;
    for (const node of r.nodes) {
      if (!session.baseWeights.has(node)) session.baseWeights.set(node, node.weight);
      const baseWeight = session.baseWeights.get(node);
      const isTag = session.data.nodes[node.id]?.type === 'tag';
      const nextWeight = isTag
        ? (weights ? (weights.get(node.id) ?? baseWeight) : baseWeight)
        : (uniformNotes ? 0 : baseWeight);
      if (node.weight !== nextWeight) {
        node.weight = nextWeight;
        weighted = true;
      }
    }
    return weighted;
  }

  private styleLinks(session: Session): void {
    const r = session.renderer, current = new Set(r.links);
    for (const link of session.links.keys()) if (!current.has(link)) session.links.delete(link);
    for (const link of r.links) {
      const key = edgeKey(link.source.id, link.target.id), hasKind = session.kinds.has(key), saved = session.links.get(link);
      // Ordinary note links need no per-frame wrapper while Focus is inactive.
      if (!session.focusIds && !hasKind) {
        if (saved) {
          link.render = saved.render;
          if (link.line && saved.texture) link.line.texture = saved.texture;
          session.links.delete(link);
        }
        continue;
      }
      if (saved) {
        if (saved.typed === hasKind) continue;
        link.render = saved.render;
        if (link.line && saved.texture) link.line.texture = saved.texture;
        session.links.delete(link);
      }
      const original: { render: () => void; texture?: Texture; typed: boolean } = { render: link.render, texture: link.line?.texture, typed: hasKind };
      session.links.set(link, original);
      if (!hasKind) {
        link.render = () => {
          const ids = session.focusIds, center = session.focusNode;
          const inFocus = !!ids && ids.has(link.source.id) && ids.has(link.target.id);
          session.drawing = !ids ? undefined
            : !inFocus ? FADED
            : center && (link.source.id === center.id || link.target.id === center.id) ? center
            : link.source;
          try { original.render.call(link); } finally { session.drawing = undefined; }
        };
        continue;
      }
      // A link keeps its endpoints, so build the key once instead of on every frame.
      link.render = () => {
        if (!original.texture && link.line) original.texture = link.line.texture;
        const kind = session.kinds.get(key);
        if (link.line && kind === 'related') {
          if (!session.texture) {
            const canvas = createEl('canvas', { attr: { width: 256, height: 2 } });
            const ctx = canvas.getContext('2d')!; ctx.fillStyle = 'white';
            for (let x = 0; x < 256; x += 16) ctx.fillRect(x, 0, 9, 2);
            session.texture = link.line.texture.constructor.from(canvas);
          }
          link.line.texture = session.texture;
        } else if (link.line && original.texture) link.line.texture = original.texture;
        // Hierarchy direction is the meaning of the edge, so it ignores the user's arrow setting; other links follow it.
        // The core graph fades arrows out below scale 0.3; up to 0.35 they are under 5% opacity, yet drawing a thousand of
        // them took a fifth of each frame in a fully expanded vault.
        const arrows = r.fShowArrow, ids = session.focusIds, center = session.focusNode;
        r.fShowArrow = kind === 'broader' ? r.scale > 0.35 : kind === 'related' ? false : arrows;
        const inFocus = !!ids && ids.has(link.source.id) && ids.has(link.target.id);
        session.drawing = !ids ? undefined
          : !inFocus ? FADED
          : center && (link.source.id === center.id || link.target.id === center.id) ? center
          : link.source;
        try { original.render.call(link); } finally { r.fShowArrow = arrows; session.drawing = undefined; }
      };
    }
  }

  // Like links, each node draws while getHighlightNode() answers for it, so Focus can keep any set of nodes bright.
  private styleNodes(session: Session): void {
    const current = new Set(session.renderer.nodes);
    for (const node of session.nodeRenders.keys()) if (!current.has(node)) session.nodeRenders.delete(node);
    for (const node of session.renderer.nodes) {
      if (!session.focusIds) {
        const saved = session.nodeRenders.get(node);
        if (saved) { node.render = saved; session.nodeRenders.delete(node); }
        continue;
      }
      const original = node.render;
      if (!original || session.nodeRenders.has(node)) continue;
      session.nodeRenders.set(node, original);
      node.render = () => {
        const ids = session.focusIds;
        session.drawing = !ids ? undefined : node.id === session.focusNode?.id ? node : ids.has(node.id) ? null : FADED;
        try { original.call(node); } finally { session.drawing = undefined; }
      };
    }
  }

  private staticLayout(session: Session): void {
    const r = session.renderer, model = this.owner.model!, { visible, idOf } = session.resolved!, settings = this.settingsFor(session);
    const ids = [...visible].map(tag => idOf.get(tag)!), inTree = new Set(ids), expanded = new Set(settings.expanded);
    const edges = [...visible].flatMap(tag => (model.entries.get(tag)!.broader ?? []).filter(parent => visible.has(parent) && (settings.layout !== 'mindmap' || expanded.has(parent)))
      .map(parent => [idOf.get(parent)!, idOf.get(tag)!] as [string, string]));
    // Notes are hidden here, so the only other nodes are tags the hierarchy doesn't place; the layout puts them in its corner.
    const outside = r.nodes.map(node => node.id).filter(id => !inTree.has(id));
    const key = JSON.stringify([settings.layout, ids, edges, outside]);
    if (session.staticPositions?.key !== key) session.staticPositions = { key, positions: settings.layout === 'mindmap' ? mindmapPositions(ids, edges, outside)
      : treePositions(ids, edges, settings.layout === 'tree-horizontal', outside) };
    const positions = session.staticPositions.positions;
    r.workerResults = null; session.home.clear();
    let moved = false;
    for (const node of r.nodes) {
      const p = positions.get(node.id)!;
      // The renderer treats fx = 0 as unpinned, so keep coordinates off exact zero.
      const x = p.x + .01, y = p.y + .01;
      session.home.set(node.id, { x, y });
      if (node.x === x && node.y === y && node.fx === x && node.fy === y) continue;
      node.x = node.fx = x; node.y = node.fy = y; moved = true;
    }
    // Native updates that change nothing re-enter here, and a redraw runs about a second of frames.
    if (moved && settings.layout !== 'mindmap') r.changed();
  }

  private syncMindMap(session: Session): void {
    const model = this.owner.model!, resolved = session.resolved!, expanded = new Set(session.mindmapExpanded);
    const selected = this.callbacks.selectedTag();
    session.mindmap ??= new MindMap(session.view.contentEl, tag => this.callbacks.clickTag(tag, false, session.leaf), tag => {
      session.mindmapAnchor = session.resolved?.idOf.get(tag);
      this.callbacks.toggleExpanded(tag, session.leaf);
    }, {
      app: this.owner.app,
      color: tag => this.owner.settings.customColors ? this.owner.tagColor(tag) : undefined,
      suggest: query => (this.owner.model?.suggest(query, 20) ?? []).filter(item => this.owner.model?.placed.has(item.tag)).slice(0, 10),
      choose: tag => {
        if (tag && !this.owner.model?.placed.has(tag)) return;
        this.resetMindMapRoot(session, tag);
      },
      onMove: () => { if (session.choice === 'mindmap' && !session.moved) { session.moved = true; this.syncRecenter(session); } },
    });
    const nodes: MindMapData['nodes'] = session.renderer.nodes.map(node => {
      const tag = resolved.tagOf.get(node.id), raw = node.color;
      const rgb = raw && typeof raw === 'object' && 'rgb' in raw && typeof raw.rgb === 'number' ? raw.rgb : undefined;
      return {
        id: node.id, tag, name: tag ?? node.id, x: node.x, y: node.y,
        color: rgb === undefined ? undefined : '#' + rgb.toString(16).padStart(6, '0'),
        expandable: !!tag && (model.children.get(tag) ?? []).some(child => resolved.range.has(child)),
        expanded: !!tag && expanded.has(tag),
      };
    });
    const ids = new Set(nodes.map(node => node.id)), edges: MindMapData['edges'] = [];
    for (const [source, node] of Object.entries(session.data!.nodes)) for (const target of Object.keys(node.links)) {
      const related = session.kinds.get(edgeKey(source, target)) === 'related';
      const parent = resolved.tagOf.get(source);
      if (!related && parent && !expanded.has(parent)) continue;
      if (ids.has(source) && ids.has(target)) edges.push({ source, target, related });
    }
    session.mindmap.draw({ root: session.mindmapRoot, roots: model.roots, startFrom: selected && model.placed.has(selected) ? selected : undefined, nodes: session.mindmapRoot ? nodes : [], edges: session.mindmapRoot ? edges : [], anchor: session.mindmapAnchor, selected: selected ? resolved.idOf.get(selected) : undefined, bright: session.focusIds });
    session.mindmapAnchor = undefined;
  }

  // Moves a tag to the middle of a 2D graph, zoomed in by its node's size.
  private centerOn(session: Session, tag: string): void {
    if (session.mode !== '2d') return;
    const id = session.resolved?.idOf.get(tag), r = session.renderer;
    if (!id) return;
    session.centeredTag = tag; session.centeredView = viewOf(r); session.moved = false; this.syncRecenter(session);
    if (session.choice === 'mindmap' && session.mindmap) { session.mindmap.focusOn(id); return; }
    // One eased camera move: the node glides from where it is to the middle while the zoom goes to where the node is
    // REVEAL_SIZE on screen. Scale and pan are both set here every frame, so the core graph's own zoom easing never pulls
    // the other way (after a pinch its targetScale can still hold an older, smaller zoom). It starts from the zoom on screen
    // and never zooms out. After the move the node stays centered while the force layout settles, and the zoom follows
    // its size, which changes when expanding changes its links.
    const ratio = session.view.contentEl.win?.devicePixelRatio ?? devicePixelRatio, from = r.scale, node0 = r.nodes.find(n => n.id === id);
    if (!node0) return;
    const startX = node0.x * from + (r.panX ?? 0), startY = node0.y * from + (r.panY ?? 0);
    const center = (progress: number) => {
      const node = r.nodes.find(n => n.id === id);
      if (!node) return;
      const size = node.getSize?.(), to = Math.max(from, size ? REVEAL_SIZE / size : from);
      const t = 1 - (1 - Math.min(1, progress * FOLLOW_MS / REVEAL_MS)) ** 3, scale = from + (to - from) * t;
      const x = startX + (r.width * ratio / 2 - startX) * t, y = startY + (r.height * ratio / 2 - startY) * t;
      r.targetScale = scale; r.setScale(scale);
      r.setPan(x - node.x * scale, y - node.y * scale);
      session.centeredView = viewOf(r);
      r.changed();
    };
    this.follow(session, center);
  }

  private syncRecenter(session: Session): void {
    if (!session.recenter) return;
    const tag = this.callbacks.selectedTag(), visible = !!tag && !!session.resolved?.visible.has(tag) && (session.choice !== 'mindmap' || !!session.mindmapRoot);
    session.recenter.hidden = !visible || (!session.moved && session.centeredTag === tag);
  }

  // Node and link drawing read what Focus keeps bright every frame, so a new selection needs no new data. A redraw runs
  // about a second of frames, so it is only asked for when that changed.
  private paint(session: Session): void {
    const settings = this.owner.settings, model = this.owner.model, tag = this.callbacks.selectedTag(), resolved = session.resolved, data = session.data;
    // A selected tag collapsed out of sight has nothing to keep bright, so nothing fades.
    const bright = model && tag && resolved?.visible.has(tag) && data
      ? focusIdsForMode({ model, base: session.base, layered: data, resolved, tag, mode: settings.focusMode })
      : undefined;
    if (session.choice === 'mindmap') session.mindmap?.paint(tag ? resolved?.idOf.get(tag) : undefined, bright);
    const center = bright ? session.renderer.nodes.find(node => node.id === resolved!.idOf.get(tag!)) : undefined;
    if (!sameSet(bright, session.focusIds) || center !== session.focusNode) { session.focusIds = bright; session.focusNode = center; this.styleLinks(session); this.styleNodes(session); if (session.choice !== 'mindmap') session.renderer.changed(); }
    this.syncRecenter(session);
  }

  // Toolbar state lives in the shared settings so every graph tab shows the same values.
  private syncToolbar(session: Session): void {
    const settings = this.settingsFor(session);
    for (const [key, , nameKey] of GRAPH_TOGGLES) {
      const button = session.toggles[key];
      if (!button) continue;
      const disabled = key === 'showNotes' && settings.layout !== 'force';
      button.toggleClass('is-active', settings[key] && !disabled); button.setAttribute('aria-pressed', String(settings[key] && !disabled));
      button.setAttribute('aria-disabled', String(disabled));
      const text = disabled ? t('graph.notesHiddenInTree') : t(settings[key] ? 'graph.toggleShown' : 'graph.toggleHidden', { name: t(nameKey) });
      setTooltip(button, text, { placement: 'right' });
    }
    session.syncModes();
  }

  // Repeats a move every frame for a while (two seconds while the force layout settles) and passes how far along it is,
  // ending on 1; any user input stops it.
  private follow(session: Session, move: (progress: number) => void, ms = FOLLOW_MS): void {
    session.stopFit();
    const started = performance.now();
    const frame = () => {
      if (!session.active) return;
      const progress = Math.min(1, (performance.now() - started) / ms);
      move(progress);
      session.fitFrame = progress < 1 ? window.requestAnimationFrame(frame) : undefined;
    };
    session.fitFrame = window.requestAnimationFrame(frame);
  }

  private fit(session: Session): void {
    if (session.mode !== '2d') return;
    session.moved = true; session.centeredView = undefined; this.syncRecenter(session);
    if (session.choice === 'mindmap' && session.mindmap) { session.mindmap.fit(); return; }
    const r = session.renderer;
    if (!r.width || !r.height || !r.nodes.length) return;
    // One pass rather than Math.min(...xs): spreading a graph of about 125,000 nodes into one call overflows the stack.
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const { x, y } of r.nodes) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    const ratio = session.view.contentEl.win?.devicePixelRatio ?? devicePixelRatio;
    const scale = Math.min(1.4, r.width * ratio / (right - left + 220), r.height * ratio / (bottom - top + 220));
    r.targetScale = scale; r.setScale(scale);
    r.setPan(r.width * ratio / 2 - (left + right) / 2 * scale, r.height * ratio / 2 - (top + bottom) / 2 * scale);
    r.changed();
  }

  private detach(id: WorkspaceLeaf, redraw: boolean): void {
    const s = this.sessions.get(id); if (!s) return;
    s.active = false;
    for (const { graph, root } of s.canvases.values()) { graph.unload(); root.remove(); }
    s.canvases.clear();
    s.stopFit();
    s.stopWatch?.();
    for (const event of ['pointerdown', 'wheel', 'keydown']) s.view.contentEl.removeEventListener(event, s.stopInput, { capture: true });
    s.view.contentEl.removeEventListener('pointerdown', s.grab, { capture: true });
    s.view.contentEl.removeEventListener('mousedown', s.press, { capture: true });
    s.view.contentEl.removeEventListener('dblclick', s.double);
    s.view.contentEl.win.removeEventListener('pointerup', s.repin);
    if (s.renderer.setData === s.wrapped) s.renderer.setData = s.original;
    if (s.renderer.onNodeClick === s.ownClick) s.renderer.onNodeClick = s.click;
    if (s.renderer.getHighlightNode === s.ownHighlight) s.renderer.getHighlightNode = s.hovered;
    for (const [node, render] of s.nodeRenders) node.render = render;
    s.baseWeights.clear();
    for (const [link, original] of s.links) {
      link.render = original.render;
      if (link.line && original.texture) link.line.texture = original.texture;
    }
    s.mindmap?.destroy();
    s.texture?.destroy();
    s.legendControl?.destroy();
    s.overlay.remove(); s.view.contentEl.removeClass('tag-ontology-native'); s.view.contentEl.removeClass('is-mindmap'); s.view.contentEl.removeClass('has-embedded-graph');
    this.sessions.delete(id);
    if (redraw) {
      for (const node of s.renderer.nodes) { node.fx = null; node.fy = null; }
      s.view.update();
    }
  }

  detachAll(redraw = true): void {
    for (const id of [...this.sessions.keys()]) this.detach(id, redraw);
  }

  destroy(): void {
    this.destroyed = true;
    window.clearTimeout(this.centerTimer);
    this.detachAll(true);
  }
}
