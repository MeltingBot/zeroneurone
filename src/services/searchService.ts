import MiniSearch from 'minisearch';
import type { Asset, Comment, Element, Link, SearchDocument, SearchResult, Property } from '../types';
import { getCountryByCode, getCountryName } from '../data/countries';
import { useProgressStore } from '../stores/progressStore';
import { FIELD_BOOST, SEARCH_FIELDS } from './regexSearch';
import { RegexSearchRunner, type RegexSearchOutcome } from './regexSearchRunner';

/** Activity bar task shown while a large dossier is being indexed */
export const SEARCH_INDEX_TASK = 'searchIndex';

/** Indexing time per slice before yielding, well under a 50 ms long task */
const SLICE_MS = 25;

/** Lets the page render and handle input between two indexing slices */
function yieldToPage(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

type SyncArgs = [elements: Element[], links: Link[], assets: Asset[], comments: Comment[]];

class SearchService {
  private index: MiniSearch<SearchDocument>;
  private currentDossierId: string | null = null;

  constructor() {
    this.index = this.createIndex();
  }

  private createIndex(): MiniSearch<SearchDocument> {
    return new MiniSearch<SearchDocument>({
      fields: [...SEARCH_FIELDS],
      storeFields: ['id', 'type', 'label', 'dossierId'],
      searchOptions: {
        boost: FIELD_BOOST,
        fuzzy: 0.2,
        prefix: true,
      },
    });
  }

  // Track indexed document IDs for incremental updates
  private indexedIds = new Set<string>();
  // Map elementId → concatenated extractedText from its assets
  private assetTextMap = new Map<string, string>();
  // Map element/link id → concatenated content of its comments
  private commentTextMap = new Map<string, string>();
  // What each indexed document was built from: an unchanged one is not
  // re-indexed (a move or a layout re-syncs every element, but changes none
  // of the indexed text). Same object and asset text → skipped outright;
  // otherwise the document content is compared.
  private indexedFrom = new Map<string, { source: Element | Link; assetText: string; commentText: string; content: string; doc: SearchDocument }>();
  /** Bumped when the indexed documents change: the regex worker then gets them again */
  private docsVersion = 0;
  private regexRunner = new RegexSearchRunner();
  /** Apart from Ctrl+K's: a query's probe and a search do not cancel each other */
  private probeRunner = new RegexSearchRunner();

  /** Bumped by every full load and by clear(): a load that sees another value stops */
  private loadGeneration = 0;
  private loading = false;
  /** Latest sync asked for while a full load runs, applied when it ends */
  private pendingSync: SyncArgs | null = null;

  /**
   * Load and index all elements and links for a dossier (full rebuild).
   * Use syncIncremental() for subsequent updates.
   *
   * Indexes in slices of about SLICE_MS, yielding to the page in between: a
   * large dossier no longer freezes the screen while it opens. A small one
   * fits in the first slice and is indexed before this returns. Until the
   * promise resolves, search answers from the documents indexed so far.
   */
  async loadDossier(
    dossierId: string,
    elements: Element[],
    links: Link[],
    assets: Asset[] = [],
    comments: Comment[] = [],
  ): Promise<void> {
    const generation = ++this.loadGeneration;
    this.loading = true;
    this.pendingSync = null;
    if (this.currentDossierId !== dossierId) {
      this.index = this.createIndex();
      this.indexedIds.clear();
      this.indexedFrom.clear();
      this.docsVersion++;
      this.currentDossierId = dossierId;
    }

    this.buildAssetTextMap([...elements, ...links], assets);
    this.buildCommentTextMap(comments);

    let sliceStart = performance.now();
    const total = elements.length + links.length;
    for (let i = 0; i < total; i++) {
      if (i < elements.length) {
        const element = elements[i];
        this.indexElement(element);
        this.indexedIds.add(element.id);
      } else {
        const link = links[i - elements.length];
        this.indexLink(link);
        this.indexedIds.add(link.id);
      }
      if (i < total - 1 && performance.now() - sliceStart > SLICE_MS) {
        // Shown only when the load spans several slices: a small dossier
        // never flashes the activity bar
        const percent = Math.round((100 * (i + 1)) / total);
        const progress = useProgressStore.getState();
        if (!progress.tasks[SEARCH_INDEX_TASK]) progress.start(SEARCH_INDEX_TASK, 'activity.searchIndex', percent);
        else if (progress.tasks[SEARCH_INDEX_TASK].percent !== percent) progress.update(SEARCH_INDEX_TASK, percent);
        await yieldToPage();
        // Another load, or clear(), took over meanwhile
        if (generation !== this.loadGeneration) return;
        sliceStart = performance.now();
      }
    }

    this.loading = false;
    useProgressStore.getState().end(SEARCH_INDEX_TASK);
    // Set by syncIncremental() during the awaits above
    const pending = this.pendingSync as SyncArgs | null;
    this.pendingSync = null;
    if (pending) this.syncIncremental(...pending);
  }

  /**
   * Incrementally sync the search index with the current elements/links.
   * Detects adds, removes, and updates. During a full load, only the latest
   * call is kept, and applied once the load ends.
   */
  syncIncremental(elements: Element[], links: Link[], assets: Asset[] = [], comments: Comment[] = []): void {
    if (this.loading) {
      this.pendingSync = [elements, links, assets, comments];
      return;
    }
    this.buildAssetTextMap([...elements, ...links], assets);
    this.buildCommentTextMap(comments);
    const currentIds = new Set<string>();

    // Process elements: add/update
    for (const element of elements) {
      currentIds.add(element.id);
      // Always re-index (MiniSearch handles discard internally)
      this.indexElement(element);
    }

    // Process links: add/update
    for (const link of links) {
      currentIds.add(link.id);
      this.indexLink(link);
    }

    // Remove documents no longer present
    for (const id of this.indexedIds) {
      if (!currentIds.has(id)) {
        try { this.index.discard(id); } catch { /* already gone */ }
        this.indexedFrom.delete(id);
        this.docsVersion++;
      }
    }

    this.indexedIds = currentIds;
  }

  /**
   * Index or re-index a single element
   */
  indexElement(element: Element): void {
    const assetText = this.assetTextMap.get(element.id) || '';
    const commentText = this.commentTextMap.get(element.id) || '';
    const previous = this.indexedFrom.get(element.id);
    if (previous && previous.source === element && previous.assetText === assetText && previous.commentText === commentText) return;
    this.indexDocument(this.elementToDocument(element), element, assetText, commentText);
  }

  /**
   * Index or re-index a single link
   */
  indexLink(link: Link): void {
    const assetText = this.assetTextMap.get(link.id) || '';
    const commentText = this.commentTextMap.get(link.id) || '';
    const previous = this.indexedFrom.get(link.id);
    if (previous && previous.source === link && previous.assetText === assetText && previous.commentText === commentText) return;
    this.indexDocument(this.linkToDocument(link), link, assetText, commentText);
  }

  /** (Re-)index a document, unless its content is what is already indexed. */
  private indexDocument(doc: SearchDocument, source: Element | Link, assetText: string, commentText: string): void {
    const content = JSON.stringify(doc);
    const previous = this.indexedFrom.get(doc.id);
    if (previous?.content === content) {
      this.indexedFrom.set(doc.id, { source, assetText, commentText, content, doc });
      return;
    }
    if (previous || this.index.has(doc.id)) {
      try {
        this.index.discard(doc.id);
      } catch {
        // Document didn't exist, that's fine
      }
    }
    this.index.add(doc);
    this.indexedFrom.set(doc.id, { source, assetText, commentText, content, doc });
    this.docsVersion++;
  }

  /**
   * Search the index
   */
  search(query: string, limit = 20, mode: 'fuzzy' | 'exact' = 'fuzzy'): SearchResult[] {
    if (!query.trim()) {
      return [];
    }

    // Exact: no typo, every word required; only the word being typed (the
    // last one) may be a prefix, so results show up while typing
    const results = mode === 'exact'
      ? this.index.search(query, {
          fuzzy: false,
          prefix: (_term: string, i: number, terms: string[]) => i === terms.length - 1,
          combineWith: 'AND',
        })
      : this.index.search(query);

    return results.slice(0, limit).map((result) => ({
      id: result.id,
      type: result.type as 'element' | 'link',
      score: result.score,
      matches: result.match,
    }));
  }

  /**
   * Search with a regular expression, which the index cannot answer: every
   * indexed document is read, in a worker stopped past a delay (an expression
   * that backtracks without end would otherwise freeze the page).
   */
  searchRegex(re: RegExp, limit = 20): Promise<RegexSearchOutcome> {
    return this.regexRunner.run(() => Array.from(this.indexedFrom.values(), (entry) => entry.doc), this.docsVersion, re, limit);
  }

  /**
   * Whether a regex runs within the delay over the dossier's indexed text: a
   * query (MATCHES), which applies it on the page, tries it here first.
   * 'cancelled' when a newer probe took its place.
   */
  async probeRegex(re: RegExp): Promise<'safe' | 'slow' | 'cancelled'> {
    const outcome = await this.probeRunner.run(() => Array.from(this.indexedFrom.values(), (entry) => entry.doc), this.docsVersion, re, 1);
    return outcome.status === 'done' ? 'safe' : outcome.status === 'timeout' ? 'slow' : 'cancelled';
  }

  /**
   * Get suggestions based on partial query
   */
  suggest(query: string, limit = 5): string[] {
    if (!query.trim()) {
      return [];
    }

    return this.index.autoSuggest(query).slice(0, limit).map((s) => s.suggestion);
  }

  /**
   * Clear the entire index
   */
  clear(): void {
    this.loadGeneration++;
    this.loading = false;
    this.pendingSync = null;
    useProgressStore.getState().end(SEARCH_INDEX_TASK);
    this.index = this.createIndex();
    this.indexedIds.clear();
    this.indexedFrom.clear();
    this.docsVersion++;
    this.regexRunner.dispose();
    this.probeRunner.dispose();
    this.currentDossierId = null;
  }

  /**
   * Format a property for indexing, including country names for country-type properties
   */
  private formatPropertyForIndex(p: Property): string {
    const value = String(p.value ?? '');
    // If it's a country property, also add the country name
    if (p.type === 'country' && value) {
      const country = getCountryByCode(value);
      if (country) {
        // Index with country name in French (fallback) for search
        return `${p.key} ${value} ${getCountryName(country.code, 'fr')}`;
      }
    }
    return `${p.key} ${value}`;
  }

  private buildCommentTextMap(comments: Comment[]): void {
    this.commentTextMap.clear();
    for (const comment of comments) {
      if (!comment.content) continue;
      const previous = this.commentTextMap.get(comment.targetId);
      this.commentTextMap.set(comment.targetId, previous ? `${previous} ${comment.content}` : comment.content);
    }
  }

  /** Text extracted from the files of each element and link, by owner id */
  private buildAssetTextMap(owners: readonly (Element | Link)[], assets: Asset[]): void {
    this.assetTextMap.clear();
    if (assets.length === 0) return;
    const assetById = new Map(assets.map((a) => [a.id, a]));
    for (const owner of owners) {
      if (!owner.assetIds?.length) continue;
      const texts: string[] = [];
      for (const assetId of owner.assetIds) {
        const asset = assetById.get(assetId);
        if (asset?.extractedText) texts.push(asset.extractedText);
      }
      if (texts.length > 0) this.assetTextMap.set(owner.id, texts.join(' '));
    }
  }

  private elementToDocument(element: Element): SearchDocument {
    return {
      id: element.id,
      type: 'element',
      dossierId: element.dossierId,
      label: element.label,
      notes: element.notes,
      tags: element.tags.join(' '),
      properties: element.properties
        .map((p) => this.formatPropertyForIndex(p))
        .join(' '),
      extractedText: this.assetTextMap.get(element.id) || '',
      comments: this.commentTextMap.get(element.id) || '',
      events: (element.events ?? [])
        .map((event) => [event.label, event.description, event.source].filter(Boolean).join(' '))
        .join(' '),
    };
  }

  private linkToDocument(link: Link): SearchDocument {
    return {
      id: link.id,
      type: 'link',
      dossierId: link.dossierId,
      label: link.label,
      notes: link.notes,
      tags: link.tags?.join(' ') ?? '',
      properties: link.properties
        .map((p) => this.formatPropertyForIndex(p))
        .join(' '),
      extractedText: this.assetTextMap.get(link.id) || '',
      comments: this.commentTextMap.get(link.id) || '',
      events: '',
    };
  }
}

export const searchService = new SearchService();
