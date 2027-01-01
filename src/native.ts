import { Modal, Notice, TFile, setIcon, setTooltip, type App, type WorkspaceLeaf } from 'obsidian';
import { draftOf, emptyDraft, normalizeName, type Change, type Draft, type Ontology, type RawDictionary } from 'tag-ontology';
import {
  TAKE_OUT,
  aliasCollisionMessages,
  aliasTaggedNotes,
  ancestorsToExpand,
  deleteLines,
  getLocale,
  groupNonCanonical,
  groupRedundant,
  letterGroups,
  nameProblem as checkNameProblem,
  nameSuggestions,
  pickerExclusionHint,
  pickerSuggestions,
  pruneExpanded,
  relativeTime,
  rewriteNoteTag,
  t,
  tPlural,
  unsavedChanges,
  type ListKey,
} from 'tag-ontology/view';
import type { Sync3dChange } from './controls3d.ts';
import { CoreGraphHost } from './core-graph.ts';
import type { GraphMode, ToggleKey } from './graph-modes.ts';
import type TagOntologyPlugin from './main.ts';
import { TagSuggest } from './search.ts';
import type { Settings } from './settings.ts';

type LayerSettings = Pick<Settings, 'expanded' | 'showNotes' | 'showRelated' | 'layout'>;
// What the sidebar shows; the back and forward buttons move through these.
type PanelView = { kind: 'roots' } | { kind: 'tag'; tag: string } | { kind: 'check' } | { kind: 'note'; path: string } | { kind: 'group'; tag: string; source?: ExplorerPanel };
// An open form over the panel. Edits go to the draft; base is the dictionary as it was when the form opened.
// alias: text still in the alias input, not yet added with Enter. open: the field whose input its + opened.
// query: text typed in an open parent, child or related input, so a redraw keeps it.
type Mode = ({ kind: 'edit'; tag: string } | { kind: 'new' }) & { base: RawDictionary; draft: Draft; alias?: string; query?: string; open?: 'aliases' | ListKey; updateNotes?: boolean };
export const PANEL_VIEW = 'tag-ontology-panel';

// The explorer, for the sidebar's view of one of its note groups: the notes it holds, newest first, and taking some out.
export interface ExplorerPanel { groupNotes(tag: string): { path: string; mtime: number }[] | undefined; takeOut(tag: string, paths: string[]): void }
// A graph NativeGraphs drives besides the core graph tabs (standalone 2D, 3D, Explorer): it layers the shared state itself.
export interface LinkedGraph {
  isVisible?(): boolean;
  // Layer again; 'refresh' also rebuilds the graph's own data, as nothing else tells it about note edits.
  draw(operation: string): void;
  // The selection or what Focus keeps bright changed.
  paint(): void;
  // The tag is in this graph's part of the hierarchy.
  has(tag: string): boolean;
  // Bring a tag the sidebar revealed into view.
  focusOn(tag: string): void;
  // Frame everything currently shown in this graph.
  fit?(): void;
  // Re-render localized UI controls inside the linked view.
  refreshLocale?(): void;
  // Apply a 3D settings change initiated in another 3D tab.
  sync3d?(change: Sync3dChange): void;
  // A tag was renamed in the editor; called before the reload, which would otherwise look like the tag going.
  renamed?(from: string, to: string): void;
  // Re-read theme CSS colors after an accent or theme change.
  refreshTheme?(): void;
  // Flush any deferred draw or theme refresh when a hidden tab becomes visible.
  flushPending?(): void;
  // Optional standalone MindMap integration hooks for sidebar Expand sync.
  isMindMap?(): boolean;
  mindmapExpanded?(): readonly string[];
  toggleMindMapExpanded?(tag: string): void;
}

const foldTag = (value: string) => value.normalize('NFC').toLowerCase();
const samePanelView = (a: PanelView, b: PanelView): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'group' && b.kind === 'group') return foldTag(a.tag) === foldTag(b.tag) && a.source === b.source;
  if (a.kind === 'tag' && b.kind === 'tag') return foldTag(a.tag) === foldTag(b.tag);
  if (a.kind === 'note' && b.kind === 'note') return a.path.normalize('NFC') === b.path.normalize('NFC');
  return true;
};

// The draft with the alias still being typed, so typing one and pressing Save keeps it.
function typed(mode: Mode): Draft {
  const alias = mode.alias?.trim();
  return alias && !mode.draft.aliases.includes(alias) ? { ...mode.draft, aliases: [...mode.draft.aliases, alias] } : mode.draft;
}

// A question with a few answers, in the middle of the window like Obsidian's own delete confirmation.
class ChoiceModal extends Modal {
  constructor(app: App, title: string, private lines: string[], private buttons: { text: string; cls?: string; action: () => void }[]) {
    super(app);
    this.titleEl.setText(title);
  }
  onOpen() {
    if (this.lines.length) { const list = this.contentEl.createEl('ul'); for (const line of this.lines) list.createEl('li', { text: line }); }
    const row = this.contentEl.createDiv('modal-button-container');
    for (const { text, cls, action } of this.buttons) row.createEl('button', { text, cls }).addEventListener('click', () => { this.close(); action(); });
  }
  onClose() { this.contentEl.empty(); }
}

/** Coordinates the dictionary sidebar, editor forms, linked graph views, and desktop CoreGraphHost. */
export class NativeGraphs {
  private readonly core: CoreGraphHost;
  // Set on unload, so a graph still opening doesn't reveal a tag and save settings afterwards.
  private destroyed = false;
  private lastMode: GraphMode | '2d' = '2d';
  private lastActiveLeaf?: WorkspaceLeaf;
  private linked = new Set<LinkedGraph>();
  // One sidebar panel serves every graph tab: a tag's details, the dictionary check, or the root tags until either is chosen.
  private panelRoot?: HTMLElement;
  private panel?: HTMLElement;
  private graphBar?: HTMLElement;
  private openGraphLabel?: HTMLElement;
  private panelKey?: string;
  private homeKey?: string;
  private history: PanelView[] = [{ kind: 'roots' }]; private at = 0;
  private nav: Partial<Record<'back' | 'forward' | 'home' | 'add' | 'edit' | 'expand', HTMLButtonElement>> = {};
  private mode?: Mode; private saving = false; private searchBox?: HTMLInputElement;
  private searchSuggest?: TagSuggest;
  private formSuggests: TagSuggest[] = [];
  // Updates the open form's count line and Save button in place.
  private syncForm = () => {};
  private closedDetails = new Set<string>();
  private groupState?: { key: string; query: string; checked: Set<string> };
  explorer?: ExplorerPanel;

  constructor(private owner: TagOntologyPlugin) {
    this.core = new CoreGraphHost(owner, {
      selectedTag: () => this.selected,
      clickTag: (tag, double, leaf) => this.clickTag(tag, double, leaf),
      toggleExpanded: (tag, leaf) => this.toggleExpanded(tag, leaf),
      collapseAll: leaf => this.collapseAll(leaf),
      expandAll: leaf => this.expandAll(leaf),
      toggleFilter: key => this.toggleFilter(key),
      checkDictionary: () => this.checkDictionary(),
      renderPanel: () => this.renderPanel(),
      syncNav: () => this.syncNav(),
      explorer: () => this.explorer,
      setLastMode: mode => { this.lastMode = mode; },
    });
  }

  get metrics() { return this.core.metrics; }

  private get selected() { const view = this.history[this.at]; return view.kind === 'tag' ? view.tag : undefined; }
  private get checking() { return this.history[this.at].kind === 'check'; }

  private clearFormSuggests() {
    for (const suggest of this.formSuggests) suggest.close();
    this.formSuggests = [];
  }

  // Like a browser: a new view drops the forward entries.
  private go(view: PanelView) {
    if (samePanelView(this.history[this.at], view)) return;
    this.closedDetails.clear(); this.groupState = undefined;
    this.history = [...this.history.slice(0, this.at + 1), view]; this.at = this.history.length - 1;
  }

  private step(by: number) {
    this.leave(() => {
      const next = Math.min(Math.max(this.at + by, 0), this.history.length - 1);
      if (next !== this.at) { this.closedDetails.clear(); this.groupState = undefined; this.at = next; }
      this.showSelection();
    });
  }

  // Every way to show something else in the sidebar goes through here, so an open form is never left behind.
  // Unsaved edits are only dropped when the user says so.
  private leave(next: () => void) {
    // A save or delete that is writing can't be called off, and it moves the sidebar itself when it ends.
    if (this.saving) return;
    const mode = this.mode, changes = mode?.kind === 'edit' ? unsavedChanges(mode.base, mode.tag, typed(mode)) : 0;
    if (mode?.kind !== 'edit' || !changes) { this.clearFormSuggests(); this.mode = undefined; next(); return; }
    new ChoiceModal(this.owner.app, tPlural('sidebar.unsavedModalTitle', changes, { tag: mode.tag }), [], [
      { text: t('sidebar.keepEditing'), action: () => {} },
      { text: t('sidebar.discard'), action: () => { this.clearFormSuggests(); this.mode = undefined; next(); } },
      { text: t('common.save'), cls: 'mod-cta', action: () => { void this.save().then(saved => { if (saved) next(); }); } },
    ]).open();
  }

  attach() { this.core.attach(); }

  // Note edits only change counts and note lists; the core graph re-sends its own data for them, so only redraw for the dictionary or settings.
  refresh(redraw = true, linked = 'refresh') {
    this.core.attach();
    const model = this.owner.model!, settings = this.owner.settings;
    const kept = pruneExpanded(model, settings.expanded);
    if (kept.length !== settings.expanded.length) { settings.expanded = kept; void this.owner.saveState(); }
    this.core.refreshSessions(redraw);
    this.drawLinked(linked);
    this.renderPanel();
  }

  // Obsidian's core graph refreshes CSS colors on theme switches, not when the accent setting rewrites <body>'s style.
  recolor() {
    this.core.recolor();
    for (const view of this.linked) view.refreshTheme?.();
  }

  link(view: LinkedGraph) { this.linked.add(view); this.syncNav(); }
  unlink(view: LinkedGraph) { this.linked.delete(view); this.syncNav(); }

  activate(leaf: WorkspaceLeaf | null) {
    this.lastActiveLeaf = leaf ?? undefined;
    this.core.activate(leaf);
    for (const view of this.linked) view.flushPending?.();
    // Switching tabs can hide or show the graph, which the panel's graph button follows.
    this.syncNav();
  }

  graphMode(leaf: WorkspaceLeaf): GraphMode {
    const coreMode = this.core.graphMode(leaf);
    if (coreMode) return coreMode;
    const viewType = leaf.view.getViewType();
    if (viewType === 'tag-ontology-graph') {
      const standalone = leaf.view as unknown as { currentMode?: () => GraphMode };
      if (typeof standalone.currentMode === 'function') return standalone.currentMode();
    }
    if (viewType === 'tag-ontology-3d') return '3d';
    if (viewType === 'tag-ontology-explorer') return 'explorer';
    return this.owner.settings.layout;
  }

  get lastGraphMode(): GraphMode | '2d' { return this.lastMode; }

  async switchMode(leaf: WorkspaceLeaf, mode: GraphMode | '2d'): Promise<void> {
    if (leaf.view.getViewType() === 'tag-ontology-graph') {
      const standalone = leaf.view as unknown as { switchMode?: (target: GraphMode | '2d') => Promise<void> };
      if (typeof standalone.switchMode === 'function') {
        this.lastMode = mode === '3d' || mode === 'explorer' ? mode : '2d';
        await standalone.switchMode(mode);
        this.syncNav();
        return;
      }
    }
    await this.core.switchMode(leaf, mode);
  }

  // One graph failing to draw mustn't keep the others or the sidebar from updating.
  drawLinked(operation: string) {
    for (const view of this.linked) {
      try { view.draw(operation); } catch (error) { console.error('Tag Ontology:', error); }
    }
  }

  // Fast-path Focus update for open 2D sessions when only focusMode changes.
  repaint2d() { this.core.repaint2d(); }

  // Fast-path node weight update for open 2D sessions when only sizing settings change.
  reweight2d() { this.core.reweight2d(); }

  // Forward a 3D settings panel change to every other open 3D/2D linked view.
  sync3d(source: LinkedGraph, change: Sync3dChange) {
    for (const view of this.linked) {
      if (view === source) continue;
      try { view.sync3d?.(change); } catch (error) { console.error('Tag Ontology:', error); }
    }
  }

  // Called by the sidebar view whenever Obsidian opens it.
  mount(el: HTMLElement) {
    this.searchSuggest?.close();
    this.searchSuggest = undefined;
    this.clearFormSuggests();
    this.panelRoot = el;
    this.panelKey = undefined;
    this.homeKey = undefined;
    el.empty(); el.addClass('tag-ontology-sidebar');
    const bar = el.createDiv('tag-ontology-nav');
    this.nav.back = this.navButton(bar, 'arrow-left', t('sidebar.back'), () => this.step(-1));
    this.nav.forward = this.navButton(bar, 'arrow-right', t('sidebar.forward'), () => this.step(1));
    this.nav.home = this.navButton(bar, 'home', t('sidebar.home'), () => this.leave(() => {
      this.core.clearCenterTimer();
      this.go({ kind: 'roots' });
      this.showSelection();
      this.core.fitShown();
      for (const view of this.linked) if (view.isVisible?.() !== false) view.fit?.();
    }));
    bar.createDiv('tag-ontology-spacer');
    this.nav.add = this.navButton(bar, 'plus', t('sidebar.newTag'), () => this.mode?.kind === 'new' ? this.cancel() : this.leave(() => this.startNew()));
    this.nav.edit = this.navButton(bar, 'pencil', t('sidebar.editTag'), () => this.mode?.kind === 'edit' ? this.cancel() : this.leave(() => this.startEdit()));
    // With no graph on screen, expanding would change a graph nobody sees, so the button opens one instead.
    this.nav.expand = this.navButton(bar, 'circle-small', t('sidebar.expandInGraph'), () => {
      const tag = this.selected;
      if (!this.graphShown()) { void this.owner.openView().then(() => { if (!this.destroyed && tag && this.owner.model?.entries.has(tag)) this.reveal(tag); }); return; }
      if (tag) {
        this.toggleExpanded(tag);
        this.core.markMovedExceptMindmap();
      }
    });
    this.nav.expand.addClass('tag-ontology-expand');
    const placeholder = t('sidebar.searchPlaceholder');
    const search = this.searchBox = el.createEl('input', { type: 'search', placeholder, attr: { 'aria-label': placeholder } });
    this.searchSuggest = new TagSuggest(this.owner.app, search, query => this.owner.model?.suggest(query) ?? [], tag => this.reveal(tag));
    search.addEventListener('keydown', e => {
      // An open popover handles Enter first and clears the input; this covers a closed popover (e.g. after Escape).
      // Enter that commits an IME composition (e.g. Korean) is not a submit; Obsidian's own suggest skips it too.
      if (e.key !== 'Enter' || e.isComposing || !search.value.trim()) return;
      const [first] = this.owner.model?.suggest(search.value) ?? [];
      if (!first) { new Notice(t('notice.noMatchingTag')); return; }
      search.value = '';
      this.reveal(first.tag);
    });
    this.panel = el.createDiv('tag-ontology-panel');
    this.graphBar = el.createDiv('tag-ontology-graph-bar');
    this.graphBar.hidden = true;
    const openBtn = this.graphBar.createEl('button', { cls: 'tag-ontology-open-graph', attr: { type: 'button' } });
    const openIcon = openBtn.createSpan('tag-ontology-open-graph-icon');
    setIcon(openIcon, 'git-fork');
    this.openGraphLabel = openBtn.createSpan({ text: t('sidebar.openGraph') });
    openBtn.addEventListener('click', () => { void this.owner.openView(); });
    // Obsidian mounts again when the tab is reopened; an open form comes back with it.
    if (this.mode) this.drawForm(); else this.renderPanel();
  }

  unmount(el?: HTMLElement) {
    if (el && this.panelRoot !== el) return;
    this.searchSuggest?.close();
    this.searchSuggest = undefined;
    this.clearFormSuggests();
    this.panelRoot = undefined;
    this.panel = undefined;
    this.graphBar = undefined;
    this.openGraphLabel = undefined;
    this.searchBox = undefined;
    this.nav = {};
    this.panelKey = undefined;
    this.homeKey = undefined;
  }

  refreshLocale() {
    for (const [button, key] of [
      ['back', 'sidebar.back'], ['forward', 'sidebar.forward'], ['home', 'sidebar.home'], ['add', 'sidebar.newTag'], ['edit', 'sidebar.editTag'],
    ] as const) {
      if (this.nav[button]) setTooltip(this.nav[button], t(key), { placement: 'bottom' });
    }
    if (this.searchBox) {
      const placeholder = t('sidebar.searchPlaceholder');
      this.searchBox.setAttribute('placeholder', placeholder);
      this.searchBox.setAttribute('aria-label', placeholder);
    }
    this.syncNav();
    if (this.mode) this.drawForm(false);
    else this.renderPanel();
    const refreshed = new Set<object>();
    for (const view of this.linked) { refreshed.add(view); view.refreshLocale?.(); }
    this.core.refreshLocale(refreshed);
  }

  // The panel is a sidebar tab the user can drag to either side; Obsidian reuses it wherever it is.
  // Only user actions create it: after a plugin reload Obsidian restores the old tab late, so creating one
  // while attaching would leave two.
  showPanel(reveal: boolean) {
    void this.owner.app.workspace.ensureSideLeaf(PANEL_VIEW, 'left', { reveal });
  }

  get savedExpanded(): string[] { return this.owner.settings.expanded; }

  private graphShown() {
    return this.core.hasShownGraph() || [...this.linked].some(view => view.isVisible?.());
  }

  private standaloneMindMapFor(leaf?: WorkspaceLeaf): LinkedGraph | undefined {
    const targetLeaf = leaf ?? this.lastActiveLeaf;
    const explicitCore = targetLeaf ? this.core.sessionFor(targetLeaf) : undefined;
    if (explicitCore) return undefined;
    const targetIsStandalone = targetLeaf?.view?.getViewType?.() === 'tag-ontology-graph';
    if (!targetIsStandalone && this.core.activeSession()) return undefined;
    return this.activeStandaloneMindMap();
  }

  private activeStandaloneMindMap(): LinkedGraph | undefined {
    return [...this.linked].find(view => view.isVisible?.() !== false && view.isMindMap?.());
  }

  // Graph state is shared by every graph tab, like the core graph's own options.
  private update(patch: Partial<LayerSettings>, operation: string, leaf?: WorkspaceLeaf) {
    const session = this.core.activeSession(leaf);
    const local = !!patch.expanded && session?.choice === 'mindmap' && session.mode === '2d';
    if (local && patch.expanded && session) {
      this.core.setMindmapExpanded(session, patch.expanded, operation);
      return;
    }
    Object.assign(this.owner.settings, patch);
    void this.owner.saveState();
    this.core.renderAll(operation);
    this.drawLinked(operation);
    this.renderPanel();
  }

  get selectedTag() { return this.selected; }

  // A click on a dictionary tag in any graph: select it, and on a double click expand or collapse it.
  clickTag(tag: string, double: boolean, leaf?: WorkspaceLeaf) {
    if (leaf) this.lastActiveLeaf = leaf;
    this.core.activeSession(leaf);
    this.core.clearCenterTimer();
    this.leave(() => {
      this.go({ kind: 'tag', tag });
      if (double) this.toggleExpanded(tag, leaf);
      else this.showSelection();
      // Only 2D core-graph tabs have a session to move; the sidebar comes forward from any graph.
      this.core.afterClickTag(tag, double, leaf);
      this.showPanel(true);
    });
  }

  // The 3D view shows its toolbar before a dictionary has loaded; until one has, there is nothing to expand or collapse.
  collapseAll(leaf?: WorkspaceLeaf) { if (this.owner.model) this.update({ expanded: [] }, 'roots', leaf); }
  expandAll(leaf?: WorkspaceLeaf) { if (this.owner.model) this.update({ expanded: [...this.owner.model.entries.keys()] }, 'expand-all', leaf); }
  toggleFilter(key: ToggleKey) { this.update({ [key]: !this.owner.settings[key] }, 'filter'); }
  // The explorer's note and group cards show here, like a tag.
  showNote(path: string) { this.leave(() => { this.go({ kind: 'note', path }); this.showSelection(); this.showPanel(true); }); }
  showGroup(tag: string, source = this.explorer) { this.leave(() => { this.go({ kind: 'group', tag, source }); this.showSelection(); this.showPanel(true); }); }
  // A renamed note keeps the sidebar views of it, back and forward included.
  noteRenamed(from: string, to: string) {
    const target = from.normalize('NFC');
    this.history = this.history.map(view => view.kind === 'note' && view.path.normalize('NFC') === target ? { kind: 'note', path: to } : view);
    this.renderPanel();
  }
  checkDictionary() { this.leave(() => { this.go({ kind: 'check' }); this.renderPanel(); this.showPanel(true); }); }

  // A double click and the panel button do the same thing. Collapsing leaves the tags below it expanded, so they come back as they were.
  private toggleExpanded(tag: string, leaf?: WorkspaceLeaf) {
    const standalone = this.standaloneMindMapFor(leaf);
    if (standalone?.toggleMindMapExpanded) {
      standalone.toggleMindMapExpanded(tag);
      this.renderPanel();
      return;
    }
    const session = this.core.activeSession(leaf);
    // Read the live state: Expand all or another tab may have changed it since the bar was drawn.
    const live = session?.choice === 'mindmap' && session.mode === '2d' ? session.mindmapExpanded : this.owner.settings.expanded;
    this.update({ expanded: live.includes(tag) ? live.filter(item => item !== tag) : [...live, tag] }, 'expand:' + tag, leaf);
  }

  private reveal(tag: string) {
    if (this.mode) { this.leave(() => this.reveal(tag)); return; }
    // Suggestions can outlive a dictionary reload that removed the tag.
    if (!this.owner.model?.entries.has(tag)) { new Notice(t('notice.tagGone')); return; }
    this.go({ kind: 'tag', tag });
    // Expansion is shared by every graph tab; with no graph open it is saved for the next one.
    const linked = [...this.linked];
    if ((this.core.hasSessions() || linked.length > 0) && !this.core.hasTagInRange(tag) && !linked.some(view => view.has(tag))) {
      new Notice(t('notice.notInGraph')); this.showSelection(); return;
    }
    // An expanded ancestor can still sit under a collapsed one, so walk every ancestor.
    const session = this.core.activeSession();
    const baseExpanded = session?.mode === '2d' ? this.core.settingsFor(session).expanded : this.owner.settings.expanded;
    this.update({ expanded: ancestorsToExpand(this.owner.model, baseExpanded, tag) }, 'reveal');
    // Center the chosen tag in every open graph; with no graph open there is nothing to move.
    this.core.centerAll(tag);
    for (const view of this.linked) if (view.isVisible?.() !== false) view.focusOn(tag);
  }

  // Shows the selected tag in the panel and in every graph without layering the graphs again.
  private showSelection() {
    this.renderPanel();
    this.core.paintAll();
    for (const view of this.linked) view.paint();
  }

  renderPanel() {
    this.syncNav();
    // An open form is never rebuilt here: refreshes come with every note edit and would drop what is being typed.
    if (this.mode) return;
    this.clearFormSuggests();
    const panel = this.panel, model = this.owner.model, error = this.owner.error;
    if (!panel || panel.isConnected === false) return;
    if (this.missing()) {
      this.closedDetails.clear(); this.groupState = undefined;
      this.panelKey = undefined; this.homeKey = undefined;
      panel.empty(); this.notFound(panel); return;
    }
    if (!model && !error) return;
    const settings = this.owner.settings;
    const tint = this.owner.tagColor(this.selected);
    const view = this.history[this.at];
    const nextKind = this.checking ? 'check'
      : this.selected && model?.entries.has(this.selected) ? `tag:${this.selected}`
      : model && view.kind === 'note' && this.owner.app.vault.getAbstractFileByPath(view.path) instanceof TFile ? `note:${view.path}`
      : model && view.kind === 'group' && (view.source ?? this.explorer)?.groupNotes(view.tag) ? `group:${view.tag}`
      : model ? 'home' : 'error';
    if (nextKind === 'home' && model) {
      const hierarchyKey = settings.customColors && settings.hierarchyColors
        ? [...model.entries].map(([tag, entry]) => [tag, entry.broader ?? []])
        : [...model.entries.keys()];
      const homeKey = JSON.stringify([
        error ?? '',
        model.entries.size === 0,
        model.entries.size === 0 ? this.owner.dictionaryPath : '',
        model.entries.size === 0 ? model.unregistered.size : 0,
        model.roots,
        hierarchyKey,
        settings.customColors,
        settings.hierarchyColors,
        settings.customColors && settings.hierarchyColors ? settings.hierarchyPalette : [],
        settings.customColors ? settings.tagColor : '',
        settings.customColors && !settings.tagColor ? this.owner.tagColor() : '',
        settings.tagListStyle,
        getLocale(),
      ]);
      if (this.panelKey === 'home' && this.homeKey === homeKey) {
        panel.setCssProps({ '--tag-ontology-color': tint });
        panel.toggleClass('tag-ontology-tinted', settings.customColors);
        return;
      }
      this.homeKey = homeKey;
    } else {
      this.homeKey = undefined;
    }
    const scrollTop = panel.scrollTop;
    const sameView = this.panelKey === nextKind;
    this.panelKey = nextKind;
    panel.empty();
    if (error) this.loadError(panel, error);
    if (!model) { if (sameView && typeof scrollTop === 'number') panel.scrollTop = scrollTop; return; }
    panel.setCssProps({ '--tag-ontology-color': tint });
    // The sidebar's tags match the graph's whenever custom colors are on; the title has its own setting.
    panel.toggleClass('tag-ontology-tinted', settings.customColors);
    if (this.checking) this.inventory(panel, model);
    else if (this.selected && model.entries.has(this.selected)) this.inspect(panel, model, this.selected);
    else if (view.kind === 'note' && this.owner.app.vault.getAbstractFileByPath(view.path) instanceof TFile) this.noteView(panel, model, view.path);
    else if (view.kind === 'group' && (view.source ?? this.explorer)?.groupNotes(view.tag)) {
      const source = (view.source ?? this.explorer)!;
      this.groupView(panel, view.tag, source.groupNotes(view.tag)!, source);
    }
    else { this.closedDetails.clear(); this.groupState = undefined; this.home(panel, model); }
    if (sameView && typeof scrollTop === 'number') panel.scrollTop = scrollTop;
    else if (!sameView && typeof panel.scrollTop === 'number') panel.scrollTop = 0;
  }

  private home(panel: HTMLElement, model: Ontology) {
    if (model.entries.size === 0) {
      panel.createEl('h4', { text: t('sidebar.startTitle') });
      panel.createEl('p', { text: t('sidebar.startBody', { path: this.owner.dictionaryPath }) });
      const buttons = panel.createDiv('tag-ontology-group-buttons');
      const add = buttons.createEl('button', { text: t('sidebar.addFirstTag'), cls: 'mod-cta' });
      add.disabled = this.owner.error !== undefined;
      add.addEventListener('click', () => this.leave(() => this.startNew()));
      const count = model.unregistered.size;
      if (count > 0) {
        buttons.createEl('button', { text: t('sidebar.reviewFound', { count }) })
          .addEventListener('click', () => this.checkDictionary());
      }
      panel.createEl('hr');
    }
    panel.createEl('h4', { text: t('sidebar.rootTags', { count: model.roots.length }) });
    this.tagLinks(panel, model.roots);
    panel.createEl('hr');
    panel.createEl('h4', { text: t('sidebar.allTags', { count: model.entries.size }) });
    const all = panel.createDiv('tag-ontology-all');
    for (const [letter, group] of letterGroups([...model.entries.keys()])) {
      all.createDiv({ text: letter, cls: 'tag-ontology-all-letter' });
      this.tagLinks(all, group);
    }
  }

  private missing() {
    return this.owner.dictionaryFound === false;
  }

  // Creating is left to the user: a file that is still syncing looks missing too, and it shows up here on its own when it arrives.
  private notFound(panel: HTMLElement) {
    panel.createEl('h4', { text: t('sidebar.notFoundTitle') });
    panel.createEl('p', { text: t('sidebar.notFoundBody', { path: this.owner.dictionaryPath }) });
    const create = panel.createEl('button', { text: t('sidebar.createEmpty'), cls: 'mod-cta' });
    create.addEventListener('click', () => { create.disabled = true; void this.owner.createDictionary().finally(() => { create.disabled = false; }); });
  }

  // A dictionary that stops loading leaves the last version that loaded on show, under the reason; fixing the file reloads it.
  private loadError(panel: HTMLElement, error: string) {
    panel.createEl('h4', { text: t('sidebar.loadErrorTitle') });
    panel.createEl('p', { text: error, cls: 'tag-ontology-error' });
    panel.createEl('p', { text: t(this.owner.model ? 'sidebar.loadErrorHintWithLast' : 'sidebar.loadErrorHint'), cls: 'tag-ontology-muted' });
    if (this.owner.model) panel.createEl('hr');
  }

  private details(parent: HTMLElement, key: string, text: string): HTMLDetailsElement {
    const el = parent.createEl('details'); el.open = !this.closedDetails.has(key);
    el.addEventListener('toggle', () => { if (el.open) this.closedDetails.delete(key); else this.closedDetails.add(key); });
    el.createEl('summary', { text }); return el;
  }

  private inspect(panel: HTMLElement, model: Ontology, tag: string) {
    const entry = model.entries.get(tag)!;
    const header = panel.createDiv('tag-ontology-header');
    const { customColors, titleAccent } = this.owner.settings;
    header.createEl('h3', { text: tag, cls: customColors && titleAccent ? 'tag-ontology-accent' : undefined });
    panel.createEl('p', { text: entry.description });
    if (entry.aliases.length) {
      panel.createEl('p', { text: entry.aliases.join(' · '), cls: 'tag-ontology-muted' });
      const aliasNotes = aliasTaggedNotes(model, tag).length;
      panel.createEl('p', {
        text: aliasNotes > 0 ? tPlural('sidebar.aliasNotesHint', aliasNotes, { tag }) : t('sidebar.aliasCountHint', { tag }),
        cls: 'tag-ontology-muted tag-ontology-alias-hint',
      });
    }
    const counts = model.counts(tag), related = model.related(tag);
    panel.createEl('h4', { text: t('sidebar.directAndRollup', { direct: counts.direct, rollup: counts.rollup }) });
    for (const [key, label, tags] of [
      ['parents', t('sidebar.parentsSection', { count: (entry.broader ?? []).length }), entry.broader ?? []],
      ['children', t('sidebar.childrenSection', { count: (model.children.get(tag) ?? []).length }), model.children.get(tag) ?? []],
      ['related', t('sidebar.relatedSection', { count: related.length }), related],
    ] as const) {
      if (!tags.length) continue;
      this.tagLinks(this.details(panel, key, label), tags);
    }
    panel.createEl('hr');
    for (const [rollup, key, labelKey] of [
      [false, 'tagged-notes', 'sidebar.taggedNotesSection'],
      [true, 'descendant-notes', 'sidebar.includingDescendantsSection'],
    ] as const) {
      const paths = model.notesFor(tag, rollup);
      this.noteLinks(this.details(panel, key, t(labelKey, { count: paths.length })), paths);
    }
  }

  private noteView(panel: HTMLElement, model: Ontology, path: string) {
    panel.createEl('h3', { text: path.split('/').at(-1)!.replace(/\.md$/, '') });
    panel.createEl('p', { text: path, cls: 'tag-ontology-muted' });
    const tags = model.tagsOf(path);
    if (tags.length) this.tagLinks(panel, tags);
    panel.createEl('button', { text: t('sidebar.openNote'), cls: 'mod-cta' }).addEventListener('click', () => this.openNote(path));
  }

  // A group's notes, newest first: filter them by name, tick some to take out, or take the latest out.
  private groupView(panel: HTMLElement, tag: string, notes: { path: string; mtime: number }[], source: ExplorerPanel) {
    const state = this.groupState?.key === tag ? this.groupState : (this.groupState = { key: tag, query: '', checked: new Set() });
    const present = new Set(notes.map(note => note.path));
    for (const path of state.checked) if (!present.has(path)) state.checked.delete(path);
    panel.createEl('h3', { text: tPlural('sidebar.groupTitle', notes.length, { tag }) });
    const filterLabel = t('sidebar.filterNotes');
    const filter = panel.createEl('input', { type: 'search', placeholder: filterLabel, attr: { 'aria-label': filterLabel } });
    filter.value = state.query;
    const list = panel.createEl('ul', { cls: 'tag-ontology-group' }), now = Date.now();
    let rows: { input: HTMLInputElement; path: string }[] = [];
    const draw = () => {
      list.empty();
      const query = foldTag(filter.value.trim()), name = (path: string) => path.split('/').at(-1)!.replace(/\.md$/, '');
      rows = notes.filter(note => foldTag(name(note.path)).includes(query)).map(note => {
        const label = list.createEl('li').createEl('label');
        const input = label.createEl('input', { type: 'checkbox' });
        input.checked = state.checked.has(note.path);
        input.addEventListener('change', () => {
          if (input.checked) state.checked.add(note.path); else state.checked.delete(note.path);
        });
        label.createSpan({ text: name(note.path) });
        label.createEl('small', { text: relativeTime(note.mtime, now), cls: 'tag-ontology-muted' });
        return { input, path: note.path };
      });
    };
    filter.addEventListener('input', () => { state.query = filter.value; draw(); });
    draw();
    const buttons = panel.createDiv('tag-ontology-group-buttons');
    buttons.createEl('button', { text: t('sidebar.takeOutSelected'), cls: 'mod-cta' }).addEventListener('click', () => {
      const picked = rows.filter(row => row.input.checked).map(row => row.path);
      for (const path of picked) state.checked.delete(path);
      if (picked.length) source.takeOut(tag, picked);
    });
    buttons.createEl('button', { text: t('sidebar.takeOutLatest', { count: TAKE_OUT }) }).addEventListener('click', () => source.takeOut(tag, notes.slice(0, TAKE_OUT).map(note => note.path)));
  }

  private inventory(panel: HTMLElement, model: Ontology) {
    const found = this.owner.checkUsage();
    const section = (key: string, title: string): HTMLDetailsElement => {
      const box = this.details(panel, key, title);
      box.addClass('tag-ontology-check-section');
      return box;
    };
    const addInlineAction = (details: HTMLDetailsElement, icon: string, label: string, run: () => void) => {
      const summary = details.querySelector('summary');
      if (!summary) return;
      summary.addClass('tag-ontology-check-summary');
      const btn = summary.createEl('button', { cls: 'clickable-icon tag-ontology-check-inline-btn', attr: { type: 'button', 'aria-label': label } });
      setIcon(btn, icon);
      setTooltip(btn, label, { placement: 'left' });
      btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); run(); });
    };

    const summaryTagPill = (summary: HTMLElement, tagName: string, inDict: boolean) => {
      const pill = summary.createEl('a', { text: '#' + tagName, cls: 'tag tag-ontology-check-pill', attr: { title: '#' + tagName } });
      if (this.owner.settings.customColors) pill.setCssProps({ '--tag-ontology-tags': this.owner.tagColor(tagName) });
      if (inDict) {
        pill.setAttribute('href', '#');
        pill.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); this.reveal(tagName); });
      }
      return pill;
    };
    const renderTagSummary = (details: HTMLDetailsElement, summaryText: string, tags: { name: string; inDict: boolean }[]) => {
      const summary = details.querySelector('summary');
      if (!summary) return;
      summary.empty();
      let rest = summaryText;
      for (const item of tags) {
        const token = '#' + item.name;
        const idx = rest.indexOf(token);
        if (idx === -1) continue;
        if (idx > 0) summary.appendText(rest.slice(0, idx));
        summaryTagPill(summary, item.name, item.inDict);
        rest = rest.slice(idx + token.length);
      }
      if (rest) summary.appendText(rest);
    };

    const aliasSet = new Set([...model.entries.values()].flatMap(entry => entry.aliases.map(foldTag)));
    const unregistered = found
      ? found.unregistered
      : [...model.unregistered]
          .filter(([tag]) => !aliasSet.has(foldTag(tag)))
          .map(([tag, notes]) => ({ tag, notes, similar: [] as string[] }));
    const unregSection = section('check:unregistered', t('sidebar.notInDict', { count: unregistered.length }));
    unregSection.createEl('p', { text: t('sidebar.checkIntro'), cls: 'tag-ontology-muted' });
    for (const { tag, notes: paths, similar } of unregistered) {
      const summaryText = tPlural('sidebar.unregisteredSummary', paths.length, { tag });
      const details = this.details(unregSection, `unregistered:${tag}`, summaryText);
      renderTagSummary(details, summaryText, [{ name: tag, inDict: false }]);
      addInlineAction(details, 'plus', t('sidebar.addToDict'), () => this.startNew(tag));
      if (similar.length) details.createEl('p', { text: t('sidebar.similar', { tags: similar.map(name => '#' + name).join(', ') }), cls: 'tag-ontology-muted' });
      this.noteLinks(details, paths);
    }
    if (found) {
      const aliases = groupNonCanonical(found.nonCanonical);
      if (aliases.length) {
        const details = section('aliases', t('sidebar.aliasHeading', { count: aliases.length }));
        details.createEl('p', { text: t('sidebar.aliasIntro'), cls: 'tag-ontology-muted' });
        for (const group of aliases) {
          const summaryText = tPlural('sidebar.aliasGroupSummary', group.notes.length, { tag: group.tag, canonical: group.canonical });
          const nested = this.details(details, `alias:${group.tag}->${group.canonical}`, summaryText);
          renderTagSummary(nested, summaryText, [{ name: group.tag, inDict: false }, { name: group.canonical, inDict: true }]);
          const label = tPlural('sidebar.replaceInNotes', group.notes.length, { canonical: group.canonical });
          addInlineAction(nested, 'replace', label, () => {
            new ChoiceModal(this.owner.app, label, [
              tPlural('sidebar.replaceConfirm', group.notes.length, { tag: group.tag, canonical: group.canonical }),
            ], [
              { text: t('common.cancel'), action: () => {} },
              { text: t('common.save'), cls: 'mod-cta', action: () => {
                void this.rewriteNotes(group.notes, group.tag, group.canonical).finally(() => { void this.owner.reload(); });
              } },
            ]).open();
          });
          this.noteLinks(nested, group.notes);
        }
      }
      const broader = groupRedundant(found.redundant);
      if (broader.length) {
        const details = section('broader', t('sidebar.broaderHeading', { count: broader.length }));
        details.createEl('p', { text: t('sidebar.broaderIntro'), cls: 'tag-ontology-muted' });
        for (const group of broader) {
          const summaryText = tPlural('sidebar.broaderSummary', group.notes.length, { tag: group.tag });
          const nested = this.details(details, `broader:${group.tag}`, summaryText);
          renderTagSummary(nested, summaryText, [{ name: group.tag, inDict: true }]);
          this.noteLinks(nested, group.notes);
        }
      }
    }
    const unused = section('unused', t('sidebar.unusedHeading', { count: model.unused.length }));
    unused.createEl('p', { text: t('sidebar.unusedIntro'), cls: 'tag-ontology-muted' });
    this.tagLinks(unused, model.unused);
  }

  // Obsidian's own tag style tells tags apart from buttons and note links.
  private tagLinks(parent: HTMLElement, tags: readonly string[]) {
    const asList = this.owner.settings.tagListStyle === 'list';
    // As a list it is the same bulleted list as the note lists.
    const list = asList ? parent.createEl('ul', { cls: 'tag-ontology-tag-list' }) : parent.createDiv('tag-ontology-tags');
    for (const tag of tags) {
      const link = (asList ? list.createEl('li') : list).createEl('a', { href: '#', text: '#' + tag, cls: 'tag', attr: { title: '#' + tag } });
      if (this.owner.settings.customColors) link.setCssProps({ '--tag-ontology-tags': this.owner.tagColor(tag) });
      link.addEventListener('click', e => { e.preventDefault(); this.reveal(tag); });
    }
  }

  private noteLinks(parent: HTMLElement, paths: string[]) {
    const list = parent.createEl('ul');
    for (const path of paths) {
      const link = list.createEl('li').createEl('a', { href: '#', text: path.split('/').at(-1)!.slice(0, -3), attr: { title: path } });
      link.addEventListener('click', e => { e.preventDefault(); this.openNote(path); });
    }
  }

  private startEdit() {
    const tag = this.selected, raw = this.owner.raw;
    if (!tag || !raw || !Object.hasOwn(raw, tag)) return;
    const base = structuredClone(raw);
    this.mode = { kind: 'edit', tag, base, draft: draftOf(base, tag) };
    this.drawForm();
  }

  private cancel() {
    this.leave(() => this.showSelection());
  }

  private confirmDelete() {
    const mode = this.mode, model = this.owner.model;
    if (mode?.kind !== 'edit' || !model) return;
    const { tag, base } = mode, notes = model.counts(tag).direct;
    const parents = [...(base[tag]?.broader ?? [])];
    const lines = deleteLines(base, tag, notes);
    new ChoiceModal(this.owner.app, t('sidebar.deleteTagTitle', { tag }), lines, [
      { text: t('common.cancel'), action: () => {} },
      { text: t('common.delete'), cls: 'mod-warning', action: () => { void this.remove(tag, base, parents); } },
    ]).open();
  }

  // Deleting writes at once: a deleted tag has no draft to keep.
  private async remove(tag: string, base: RawDictionary, parents: string[]) {
    if (this.saving) return;
    this.saving = true; this.syncForm();
    try {
      if (!await this.owner.saveChange({ kind: 'delete', tag }, base)) return;
      this.clearFormSuggests();
      this.mode = undefined;
      const target = foldTag(tag);
      // The deleted tag leaves the history, and so do the neighbors that would then repeat.
      const kept = this.history.slice(0, this.at + 1).filter(view => !(view.kind === 'tag' && foldTag(view.tag) === target));
      this.history = kept.filter((view, i) => !i || !samePanelView(view, kept[i - 1]));
      if (!this.history.length) this.history = [{ kind: 'roots' }];
      this.at = this.history.length - 1;
      this.go(parents[0] ? { kind: 'tag', tag: parents[0] } : { kind: 'roots' });
      this.showSelection();
      await this.owner.reload();
    } finally { this.saving = false; this.syncForm(); }
  }

  private async rewriteNotes(paths: readonly string[], from: string, to: string): Promise<number> {
    let updated = 0;
    const failed: string[] = [];
    for (const path of paths) {
      const file = this.owner.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      let changed = false;
      try {
        await this.owner.app.vault.process(file, text => {
          const res = rewriteNoteTag(text, from, to);
          changed = res.changed;
          return res.text;
        });
        if (changed) updated++;
      } catch (error) {
        console.error('Tag Ontology:', path, error);
        failed.push(path);
      }
    }
    if (updated > 0) new Notice(tPlural('sidebar.renameNotesUpdated', updated, { from, to }));
    if (failed.length > 0) new Notice(t('notice.saveFailed', { error: failed.join(', ') }));
    return updated;
  }

  private startNew(initialName?: string) {
    const raw = this.owner.raw;
    if (!raw) return;
    const base = structuredClone(raw);
    const draft = emptyDraft();
    if (initialName) draft.name = normalizeName(initialName);
    this.mode = { kind: 'new', base, draft };
    this.drawForm();
  }

  // Obsidian's tag rules, plus kebab-case names while that setting is on.
  private nameProblem(name: string, base: RawDictionary, current?: string): string | undefined {
    return checkNameProblem(name, base, this.owner.settings.kebabNames, current);
  }

  private drawForm(focusInput = true) {
    this.clearFormSuggests();
    const panel = this.panel, mode = this.mode, model = this.owner.model;
    if (!panel || !mode || !model) return;
    this.panelKey = undefined; this.homeKey = undefined;
    panel.empty(); this.syncNav();
    const { base, draft } = mode, tag = mode.kind === 'edit' ? mode.tag : undefined, form = panel.createDiv('tag-ontology-form');
    if (tag === undefined) form.createEl('h3', { text: t('sidebar.newTagTitle') });
    const nameLabel = t('sidebar.name');
    form.createEl('label', { text: nameLabel });
    const name = form.createEl('input', { type: 'text', attr: { 'aria-label': nameLabel } });
    name.value = draft.name;
    const note = form.createDiv();
    const notes = tag === undefined ? 0 : model.counts(tag).direct;
    let updateRow: HTMLLabelElement | undefined;
    if (tag !== undefined && notes > 0) {
      updateRow = form.createEl('label', { cls: 'tag-ontology-check-row' });
      const toggle = updateRow.createEl('input', { type: 'checkbox' });
      toggle.checked = !!mode.updateNotes;
      updateRow.createSpan({ text: tPlural('sidebar.renameUpdateNotes', notes, { tag }) });
      toggle.addEventListener('change', () => { mode.updateNotes = toggle.checked; this.syncForm(); });
      updateRow.hidden = true;
    }
    name.addEventListener('input', () => { draft.name = normalizeName(name.value); this.syncForm(); });
    if (tag === undefined) {
      // Tags already used in notes come first, the most used at the top.
      this.formSuggests.push(new TagSuggest(
        this.owner.app,
        name,
        query => nameSuggestions(model, query),
        chosen => { name.value = draft.name = chosen; this.syncForm(); },
      ));
      name.addEventListener('focus', () => { if (!name.value) name.dispatchEvent(new Event('input')); });
    }
    const describe = () => {
      const descLabel = t('sidebar.description');
      form.createEl('label', { text: descLabel });
      const description = form.createEl('textarea', { attr: { 'aria-label': descLabel, rows: '3', ...tag === undefined ? { placeholder: t('common.optional') } : {} } });
      description.value = draft.description;
      description.addEventListener('input', () => { draft.description = description.value; this.syncForm(); });
    };
    let aliasWarn: HTMLElement | undefined;
    const aliases = () => {
      form.createEl('label', { text: t('sidebar.aliases') });
      const list = this.chips(form, draft.aliases, item => item, item => { draft.aliases = draft.aliases.filter(a => a !== item); });
      const aliasPlaceholder = t('sidebar.addAlias');
      const open = this.opener(list, 'aliases', aliasPlaceholder);
      if (open) {
        const alias = form.createEl('input', { type: 'text', attr: { placeholder: aliasPlaceholder } });
        alias.value = mode.alias ?? '';
        alias.addEventListener('input', () => { mode.alias = alias.value; this.syncForm(); });
        alias.addEventListener('keydown', e => {
          const value = alias.value.trim();
          if (e.key !== 'Enter' || e.isComposing || !value) return;
          if (!draft.aliases.includes(value)) draft.aliases = [...draft.aliases, value];
          mode.alias = '';
          this.drawForm();
        });
        if (focusInput) alias.focus();
      }
      aliasWarn = form.createDiv('tag-ontology-warning');
      aliasWarn.setAttribute('role', 'status');
      aliasWarn.hidden = true;
    };
    const facet = () => {
      const facetLabel = t('sidebar.facet');
      form.createEl('label', { text: facetLabel });
      const input = form.createEl('input', { type: 'text', attr: { 'aria-label': facetLabel, placeholder: t('sidebar.facetPlaceholder') } });
      input.value = draft.facet ?? '';
      input.addEventListener('input', () => {
        const facet = input.value.trim();
        if (facet) draft.facet = facet;
        else if (tag !== undefined && typeof base[tag]?.facet === 'string') draft.facet = null;
        else delete draft.facet;
        this.syncForm();
      });
    };
    const list = (kind: ListKey, label: string, placeholder: string) => { form.createEl('label', { text: label }); this.picker(form, kind, placeholder, focusInput); };
    if (tag === undefined) {
      list('parents', t('sidebar.parentsLabel'), t('sidebar.addParent'));
      if (!draft.parents.length) form.createDiv({ cls: 'tag-ontology-hint', text: t('sidebar.noParentHint') });
      list('children', t('sidebar.childrenLabel'), t('sidebar.addChild')); list('related', t('sidebar.relatedLabel'), t('sidebar.addRelated'));
      describe(); aliases(); facet();
    } else {
      describe(); aliases(); facet();
      list('parents', t('sidebar.parentsLabel'), t('sidebar.addParent')); list('children', t('sidebar.childrenLabel'), t('sidebar.addChild')); list('related', t('sidebar.relatedLabel'), t('sidebar.addRelated'));
    }
    const status = panel.createDiv('tag-ontology-count'), footer = panel.createDiv('tag-ontology-footer');
    const remove = tag === undefined ? undefined : footer.createEl('button', { text: t('common.delete'), cls: 'mod-warning' });
    remove?.addEventListener('click', () => this.confirmDelete());
    footer.createDiv('tag-ontology-spacer');
    const cancel = footer.createEl('button', { text: t('common.cancel') });
    cancel.addEventListener('click', () => this.cancel());
    const save = footer.createEl('button', { text: t(tag === undefined ? 'common.add' : 'common.save'), cls: 'mod-cta' });
    save.addEventListener('click', () => { void this.save(); });
    this.syncForm = () => {
      // A new tag's empty name is not an error yet, only not ready.
      // An unchanged name is never an error, so a key written before these rules can still be edited.
      const error = tag === undefined ? draft.name ? this.nameProblem(draft.name, base) : undefined : draft.name === tag ? undefined : this.nameProblem(draft.name, base, tag);
      const changes = mode.kind === 'edit' ? unsavedChanges(base, mode.tag, typed(mode)) : 0;
      const renamedWithNotes = tag !== undefined && foldTag(draft.name) !== foldTag(tag) && notes > 0;
      if (updateRow) updateRow.hidden = !renamedWithNotes || !!error;
      // Notes match dictionary tags ignoring case and Unicode normalization, so a case-only rename keeps them.
      const hint = tag === undefined ? t('sidebar.pickOrTypeHint')
        : renamedWithNotes && !mode.updateNotes ? tPlural('sidebar.renameKeepWarning', notes, { tag }) : '';
      note.toggleClass('tag-ontology-error', !!error); note.toggleClass('tag-ontology-hint', !error);
      note.setText(error ?? hint);
      if (aliasWarn) {
        const warnings = aliasCollisionMessages(base, typed(mode), tag);
        aliasWarn.empty();
        aliasWarn.hidden = warnings.length === 0;
        for (const warning of warnings) aliasWarn.createDiv({ text: warning });
      }
      status.setText(tPlural('sidebar.unsavedChanges', changes)); status.hidden = !changes;
      save.disabled = (tag === undefined ? !draft.name : !changes) || !!error || this.saving;
      // Neither can run while a save is writing, so their buttons say so instead of opening a dialog that does nothing.
      cancel.disabled = this.saving;
      if (remove) remove.disabled = this.saving;
    };
    this.syncForm();
  }

  // Tags use Obsidian's tag style, which it gives to links only.
  private chips(parent: HTMLElement, items: string[], text: (item: string) => string, remove: (item: string) => void, asTag = false): HTMLElement {
    const list = parent.createDiv('tag-ontology-tags');
    for (const item of items) {
      const chip = asTag ? list.createEl('a', { text: text(item), cls: 'tag tag-ontology-chip' }) : list.createSpan({ text: text(item), cls: 'tag-ontology-chip' });
      if (asTag && this.owner.settings.customColors) chip.setCssProps({ '--tag-ontology-tags': this.owner.tagColor(item) });
      const button = chip.createEl('button', { cls: 'clickable-icon tag-ontology-remove', attr: { 'aria-label': t('sidebar.removeItem', { item: text(item) }) } });
      setIcon(button, 'x');
      button.addEventListener('click', () => { remove(item); this.drawForm(); });
    }
    return list;
  }

  // Only dictionary tags can be linked, and never one that would make a cycle.
  // A field's input stays out of the way until the + after its last item is pressed, and stays open while items are added one after another.
  private opener(list: HTMLElement, key: 'aliases' | ListKey, placeholder: string): boolean {
    const mode = this.mode!, open = mode.open === key;
    const add = list.createEl('button', { cls: 'clickable-icon tag-ontology-add', attr: { 'aria-label': placeholder } });
    setIcon(add, 'plus'); add.toggleClass('is-active', open);
    add.addEventListener('click', () => {
      mode.open = open ? undefined : key;
      // A closed alias input leaves nothing half typed behind to count as a change.
      if (mode.open !== 'aliases') mode.alias = '';
      mode.query = '';
      this.drawForm();
    });
    return open;
  }

  private picker(parent: HTMLElement, kind: ListKey, placeholder: string, focusInput = true) {
    const mode = this.mode!;
    const list = this.chips(parent, mode.draft[kind], tag => '#' + tag, tag => { mode.draft[kind] = mode.draft[kind].filter(item => item !== tag); }, true);
    if (!this.opener(list, kind, placeholder)) return;
    const input = parent.createEl('input', { type: 'text', attr: { placeholder } });
    input.value = mode.query ?? '';
    this.formSuggests.push(new TagSuggest(
      this.owner.app,
      input,
      query => this.owner.model ? pickerSuggestions(this.owner.model, mode.base, mode.kind === 'edit' ? mode.tag : undefined, mode.draft, kind, query) : [],
      tag => { mode.draft[kind] = [...mode.draft[kind], tag]; mode.query = ''; this.drawForm(); },
    ));
    const hint = parent.createDiv('tag-ontology-hint');
    hint.setAttribute('role', 'status');
    const syncHint = () => {
      const message = this.owner.model
        ? pickerExclusionHint(this.owner.model, mode.base, mode.kind === 'edit' ? mode.tag : undefined, mode.draft, kind, input.value)
        : undefined;
      hint.setText(message ?? '');
      hint.hidden = !message;
    };
    input.addEventListener('input', () => { mode.query = input.value; syncHint(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) syncHint();
    });
    syncHint();
    if (focusInput) input.focus();
  }

  // Saves the open form; false leaves it open with the draft for another try.
  private async save(): Promise<boolean> {
    const mode = this.mode;
    if (!mode || this.saving) return false;
    this.saving = true; this.syncForm();
    try {
      const { base } = mode, draft = typed(mode), name = draft.name, tag = mode.kind === 'edit' ? mode.tag : name;
      // The dialog's Save reaches here without the form's checks.
      const error = mode.kind === 'edit' && name === mode.tag ? undefined : this.nameProblem(name, base, mode.kind === 'edit' ? mode.tag : undefined);
      if (error) { new Notice(error); return false; }
      const renamePaths = mode.kind === 'edit' && mode.updateNotes && foldTag(name) !== foldTag(tag)
        ? [...(this.owner.model?.notesFor(tag, false) ?? [])] : [];
      const change: Change = mode.kind === 'edit' ? { kind: 'edit', tag, draft } : { kind: 'add', draft };
      if (!await this.owner.saveChange(change, base)) return false;
      if (renamePaths.length) await this.rewriteNotes(renamePaths, tag, name);
      if (name !== tag) {
        const target = foldTag(tag);
        this.owner.settings.expanded = this.owner.settings.expanded.map(item => foldTag(item) === target ? name : item);
        this.core.renameMindmapTag(tag, name);
        void this.owner.saveState();
        this.history = this.history.map(view => view.kind === 'tag' && foldTag(view.tag) === target ? { kind: 'tag', tag: name }
          : view.kind === 'group' && foldTag(view.tag) === target ? { ...view, tag: name } : view);
        for (const view of this.linked) view.renamed?.(tag, name);
      }
      this.clearFormSuggests();
      this.mode = undefined;
      this.go({ kind: 'tag', tag: name });
      await this.owner.reload();
      this.showSelection();
      return true;
    } finally { this.saving = false; this.syncForm(); }
  }

  private navButton(parent: HTMLElement, icon: string, label: string, action: () => void) {
    const button = parent.createEl('button', { cls: 'clickable-icon' });
    setIcon(button, icon);
    setTooltip(button, label, { placement: 'bottom' });
    button.addEventListener('click', () => { if (!button.disabled) action(); });
    return button;
  }

  syncNav() {
    const { back, forward, add, edit, expand } = this.nav;
    if (!back || !forward || !add || !edit || !expand) return;
    // Searching would only leave the form, so the box steps aside while one is open.
    if (this.searchBox) this.searchBox.hidden = !!this.mode;
    const disable = (button: HTMLButtonElement, off: boolean) => { button.disabled = off; button.setAttribute('aria-disabled', String(off)); };
    disable(back, this.at === 0); disable(forward, this.at === this.history.length - 1);
    const tag = this.selected && this.owner.model?.entries.has(this.selected) ? this.selected : undefined;
    const standaloneMindMap = this.standaloneMindMapFor();
    const session = standaloneMindMap ? undefined : this.core.activeSession();
    const liveExpanded = standaloneMindMap
      ? standaloneMindMap.mindmapExpanded?.() ?? []
      : session?.mode === '2d'
        ? this.core.settingsFor(session).expanded
        : this.owner.settings.expanded;
    const expanded = tag !== undefined && liveExpanded.includes(tag);
    // The icon shows the tag's state in the graph; the button keeps the accent color whenever it can be used.
    const shown = this.graphShown();
    // Expanding only shows child tags, so a tag without any is always as open as it gets.
    const leaf = tag !== undefined && !this.owner.model!.children.get(tag)?.length;
    disable(expand, shown && (!tag || leaf)); expand.toggleClass('is-active', !shown || !!tag && !leaf);
    // Forms start from the last dictionary that loaded, so they wait while the file is missing or broken.
    const blocked = this.missing() || this.owner.error !== undefined;
    disable(add, !this.owner.model || blocked); add.toggleClass('is-active', this.mode?.kind === 'new');
    disable(edit, !tag || blocked); edit.toggleClass('is-active', this.mode?.kind === 'edit');
    setIcon(expand, !shown ? 'git-fork' : expanded || leaf ? 'waypoints' : 'circle-small');
    setTooltip(expand, t(!shown ? 'sidebar.openGraph' : leaf ? 'sidebar.noChildTags' : expanded ? 'sidebar.collapseInGraph' : 'sidebar.expandInGraph'), { placement: 'bottom' });
    if (this.openGraphLabel) this.openGraphLabel.textContent = t('sidebar.openGraph');
    if (this.graphBar) this.graphBar.hidden = shown || !this.owner.model || !!this.mode;
  }

  openNote(path: string) {
    const file = this.owner.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice(t('notice.noteMissing')); return; }
    void this.owner.app.workspace.getLeaf('tab').openFile(file).catch(error => new Notice(t('notice.openNoteFailed', { error: String(error) })));
  }

  detachAll(redraw = true) { this.core.detachAll(redraw); }

  destroy() {
    this.destroyed = true;
    this.searchSuggest?.close();
    this.searchSuggest = undefined;
    this.clearFormSuggests();
    this.core.destroy();
  }
}
