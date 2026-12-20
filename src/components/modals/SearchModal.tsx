import { useState, useCallback, useEffect, useRef, useMemo, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Box, Link2, X, Tag, MessageSquare, CalendarDays, Replace } from 'lucide-react';
import { useDossierStore, useSelectionStore, useViewStore, useTabStore, useUIStore } from '../../stores';
import { useShallow } from 'zustand/react/shallow';
import { useQueryStore } from '../../stores/queryStore';
import { searchService, SEARCH_INDEX_TASK } from '../../services/searchService';
import { useProgressStore } from '../../stores/progressStore';
import type { Element, ElementEvent, SearchResult } from '../../types';
import { getCountryByCode, getCountryName } from '../../data/countries';
import { formatPreciseDate } from '../../utils/dates';
import { DialogFrame } from '../common/DialogFrame';
import { canvasPosition } from '../../utils/revealElement';
import { parseRegexQuery, textMatcher, type TextMatch } from '../../utils/textMatcher';
import { planReplace, type ReplacePlan } from '../../services/graphReplace';
import { applyReplacePlan } from '../../services/graphReplaceActions';
import { toast } from '../../stores/toastStore';

type Matcher = (text: string) => TextMatch | null;

/** A window of `maxLen` characters of `text` centred on the match, ellipsis marking the cuts */
function excerpt(text: string, match: TextMatch | null, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (!match) return text.substring(0, maxLen) + '...';
  const half = Math.floor((maxLen - match.length) / 2);
  let start = Math.max(0, match.index - half);
  const end = Math.min(text.length, start + maxLen);
  if (end - start < maxLen) start = Math.max(0, end - maxLen);
  return (start > 0 ? '...' : '') + text.substring(start, end) + (end < text.length ? '...' : '');
}

interface SearchModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** First event of an element whose label, description or source holds the search */
function findMatchingEvent(element: Element | undefined, match: Matcher | null): ElementEvent | null {
  if (!element || !match) return null;
  return (element.events ?? []).find((e) =>
    [e.label, e.description, e.source].some((field) => field && match(field))) ?? null;
}

export function SearchModal({ isOpen, onClose }: SearchModalProps) {
  const { t, i18n } = useTranslation('modals');
  const searchMode = useUIStore((s) => s.searchMode);
  const setSearchMode = useUIStore((s) => s.setSearchMode);
  const [query, setQuery] = useState('');
  // Regex mode, or typed as /pattern/ or /pattern/i: a regular expression, read outside the index
  const regexMode = searchMode === 'regex';
  const regexQuery = useMemo(() => parseRegexQuery(query, regexMode), [query, regexMode]);
  const match = useMemo(() => textMatcher(query, regexMode), [query, regexMode]);
  const [results, setResults] = useState<SearchResult[]>([]);
  // The last regex search was stopped, too slow
  const [regexTimedOut, setRegexTimedOut] = useState(false);
  // The search whose answer is shown: a regex is replaced only once its search, off the page, went through
  const [settledQuery, setSettledQuery] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showTags, setShowTags] = useState(true);
  // A large dossier is indexed in slices after it opens: search again once done
  const indexing = useProgressStore((s) => SEARCH_INDEX_TASK in s.tasks);
  const inputRef = useRef<HTMLInputElement>(null);
  const { elements, links, assets, comments } = useDossierStore(useShallow((s) => ({ elements: s.elements, links: s.links, assets: s.assets, comments: s.comments })));
  // Replace: the text to put instead, and what it would change once asked (shown before it is written)
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replacement, setReplacement] = useState('');
  const [wholeWord, setWholeWord] = useState(true);
  const [matchCase, setMatchCase] = useState(false);
  // The plan shown, with what it was made from: changing any of them hides it
  const [shownPlan, setShownPlan] = useState<{ plan: ReplacePlan; made: unknown[] } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const locked = useDossierStore((s) => s.isShareReadOnly || s.isReadOnly || !!s.currentDossier?.closedAt);
  const selectedElementIds = useSelectionStore((s) => s.selectedElementIds);
  const selectedLinkIds = useSelectionStore((s) => s.selectedLinkIds);
  const inSelection = selectedElementIds.size + selectedLinkIds.size > 0;
  // Any of them changed, the graph included, and the plan shown no longer holds
  const planInputs = useMemo(
    () => [isOpen, query, replacement, regexMode, wholeWord, matchCase, selectedElementIds, selectedLinkIds, elements, links],
    [isOpen, query, replacement, regexMode, wholeWord, matchCase, selectedElementIds, selectedLinkIds, elements, links],
  );
  const replacePlan = shownPlan && shownPlan.made.every((v, i) => v === planInputs[i]) ? shownPlan.plan : null;
  // A regex says itself whether it keeps to words and capitals
  const regexReplace = regexQuery !== null;
  // Run on the page, a regex waits for its search to have gone through in time: a runaway one would freeze it
  const replaceReady = !!match && (!regexReplace || (settledQuery === query && !regexTimedOut));
  const resultsRef = useRef<HTMLDivElement>(null);

  const { selectElement, selectLink, clearSelection, setFocusedEventId } = useSelectionStore(useShallow((s) => ({ selectElement: s.selectElement, selectLink: s.selectLink, clearSelection: s.clearSelection, setFocusedEventId: s.setFocusedEventId })));
  const { requestViewportChange } = useViewStore(useShallow((s) => ({ requestViewportChange: s.requestViewportChange })));
  const canvasTabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const tabMemberSet = useTabStore((s) => s.memberSet);
  const setActiveTab = useTabStore((s) => s.setActiveTab);

  const elementsMap = useMemo(
    () => new Map(elements.map((el) => [el.id, el])),
    [elements]
  );
  const linksMap = useMemo(
    () => new Map(links.map((link) => [link.id, link])),
    [links]
  );

  // autoFocus off: the component already focuses the search input itself.

  // Focus input when opened
  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setResults([]);
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  const makeReplacePlan = useCallback((): ReplacePlan | null => {
    const { elements: els, links: lks } = useDossierStore.getState();
    const scope = inSelection ? { elementIds: selectedElementIds, linkIds: selectedLinkIds } : undefined;
    return planReplace(els, lks, query, replacement, regexMode, scope, { wholeWord, matchCase });
  }, [query, replacement, regexMode, inSelection, selectedElementIds, selectedLinkIds, wholeWord, matchCase]);

  // First press: what would change; second: write it, made again on the graph as it is now
  const handleReplace = useCallback(async () => {
    if (locked || replacing || !replaceReady) return;
    if (!replacePlan) {
      setShownPlan({ plan: makeReplacePlan() ?? { elements: [], links: [], total: 0 }, made: planInputs });
      return;
    }
    if (replacePlan.total === 0) return;
    const plan = makeReplacePlan();
    if (!plan) return;
    setReplacing(true);
    try {
      const count = await applyReplacePlan(plan);
      toast.success(t('search.replace.done', { count }));
    } catch (err) {
      toast.error(t('search.replace.failed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setReplacing(false);
      setShownPlan(null);
    }
  }, [locked, replacing, replaceReady, replacePlan, makeReplacePlan, planInputs, t]);

  // Debounced search (with ? prefix to open query panel)
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      setRegexTimedOut(false);
      return;
    }

    // ? prefix → switch to query panel
    if (query.startsWith('?')) {
      const queryText = query.slice(1).trim();
      onClose();
      useUIStore.getState().setSidePanelTab('query');
      if (queryText) {
        useQueryStore.getState().setText(queryText, { run: true });
      }
      return;
    }

    // A newer search replaces this one: its answer, if late, is dropped
    let replaced = false;
    const show = (found: SearchResult[], timedOut = false) => {
      if (replaced) return;
      setResults(found);
      setRegexTimedOut(timedOut);
      setSettledQuery(query);
      setSelectedIndex(0);
    };
    const timer = setTimeout(() => {
      if (!regexQuery) {
        show(searchService.search(query, 20, searchMode === 'exact' ? 'exact' : 'fuzzy'));
        return;
      }
      if (regexQuery.kind !== 'regex') {
        show([]);
        return;
      }
      // Off the page, stopped past a delay: a runaway expression cannot freeze it
      searchService.searchRegex(regexQuery.re, 20).then((outcome) => {
        if (outcome.status === 'cancelled') return;
        show(outcome.status === 'done' ? outcome.results : [], outcome.status === 'timeout');
      });
    }, 100);

    return () => {
      replaced = true;
      clearTimeout(timer);
    };
  }, [query, regexQuery, onClose, searchMode, indexing]);

  // Scroll selected item into view
  useEffect(() => {
    if (resultsRef.current && results.length > 0) {
      const selectedElement = resultsRef.current.children[selectedIndex] as HTMLElement;
      selectedElement?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, results.length]);

  const handleSelect = useCallback(
    (result: SearchResult) => {
      clearSelection();

      // Zoom level for showing the found element clearly
      const targetZoom = 1.0;
      // Approximate canvas size (window minus side panel ~350px)
      const canvasWidth = window.innerWidth - 350;
      const canvasHeight = window.innerHeight;

      // Switch to the right tab if element/link is not visible in current tab
      if (activeTabId) {
        const targetId = result.type === 'element'
          ? result.id
          : (() => { const lk = linksMap.get(result.id); return lk?.fromId; })();
        if (targetId && !tabMemberSet.has(targetId)) {
          const targetTab = canvasTabs.find(t => t.memberElementIds.includes(targetId));
          if (targetTab) setActiveTab(targetTab.id);
        }
      }

      const currentMode = useViewStore.getState().displayMode;

      if (result.type === 'element') {
        const element = elementsMap.get(result.id);
        if (element) {
          selectElement(element.id);
          // Found through one of its events: open the element on that event
          const event = findMatchingEvent(element, match);
          if (event) {
            setFocusedEventId(null);
            queueMicrotask(() => setFocusedEventId(event.id));
          }

          if (currentMode === 'map' && element.geo) {
            // Fly to element on map
            window.dispatchEvent(new CustomEvent('map:flyToElement', { detail: { elementId: element.id } }));
          } else if (currentMode === 'timeline') {
            // Scroll to element on timeline
            window.dispatchEvent(new CustomEvent('timeline:scrollToElement', { detail: { elementId: element.id } }));
          } else {
            // Get element center (position is top-left, add half of typical size)
            const sizeMap: Record<string, number> = { small: 40, medium: 56, large: 72 };
            const baseSize = typeof element.visual?.size === 'number'
              ? element.visual.size
              : sizeMap[element.visual?.size ?? 'medium'] ?? 56;
            const elementWidth = element.visual?.customWidth ?? baseSize;
            const elementHeight = element.visual?.customHeight ?? baseSize;
            const position = canvasPosition(element, elementsMap);
            const centerX = position.x + elementWidth / 2;
            const centerY = position.y + elementHeight / 2;
            // Center viewport on element
            requestViewportChange({
              x: -centerX * targetZoom + canvasWidth / 2,
              y: -centerY * targetZoom + canvasHeight / 2,
              zoom: targetZoom,
            });
          }
        }
      } else {
        const link = linksMap.get(result.id);
        if (link) {
          selectLink(link.id);
          // Center viewport on link midpoint
          const fromElement = elementsMap.get(link.fromId);
          const toElement = elementsMap.get(link.toId);
          if (fromElement && toElement) {
            const from = canvasPosition(fromElement, elementsMap);
            const to = canvasPosition(toElement, elementsMap);
            const midX = (from.x + to.x) / 2;
            const midY = (from.y + to.y) / 2;
            requestViewportChange({
              x: -midX * targetZoom + canvasWidth / 2,
              y: -midY * targetZoom + canvasHeight / 2,
              zoom: targetZoom,
            });
          } else if (fromElement) {
            const from = canvasPosition(fromElement, elementsMap);
            requestViewportChange({
              x: -from.x * targetZoom + canvasWidth / 2,
              y: -from.y * targetZoom + canvasHeight / 2,
              zoom: targetZoom,
            });
          }
        }
      }

      onClose();
    },
    [
      elementsMap,
      linksMap,
      selectElement,
      selectLink,
      clearSelection,
      requestViewportChange,
      onClose,
      activeTabId,
      tabMemberSet,
      canvasTabs,
      setActiveTab,
      match,
      setFocusedEventId,
    ]
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          setSelectedIndex((i) => Math.min(i + 1, results.length - 1));
          break;
        case 'ArrowUp':
          e.preventDefault();
          setSelectedIndex((i) => Math.max(i - 1, 0));
          break;
        case 'Enter':
          e.preventDefault();
          if (results[selectedIndex]) {
            handleSelect(results[selectedIndex]);
          }
          break;
        case 'Escape':
          e.preventDefault();
          onClose();
          break;
      }
    },
    [results, selectedIndex, handleSelect, onClose]
  );

  const getResultLabel = useCallback(
    (result: SearchResult): string => {
      if (result.type === 'element') {
        const el = elementsMap.get(result.id);
        return el?.label || t('search.noName');
      } else {
        const link = linksMap.get(result.id);
        if (!link) return t('search.link');
        const from = elementsMap.get(link.fromId);
        const to = elementsMap.get(link.toId);
        return link.label || `${from?.label || '?'} → ${to?.label || '?'}`;
      }
    },
    [elementsMap, linksMap, t]
  );

  const getMatchingProperty = useCallback(
    (result: SearchResult): { key: string; value: string } | null => {
      if (!match) return null;

      const properties = result.type === 'element'
        ? elementsMap.get(result.id)?.properties
        : linksMap.get(result.id)?.properties;

      if (!properties) return null;

      for (const prop of properties) {
        const valueStr = String(prop.value ?? '');

        // Check if property key or value matches query
        const keyMatches = match(prop.key) !== null;
        const valueMatches = match(valueStr) !== null;

        // For country type, also check country name
        let countryNameMatches = false;
        let country = null;
        let countryName = '';
        if (prop.type === 'country' || /^[A-Z]{2}$/i.test(valueStr)) {
          country = getCountryByCode(valueStr.toUpperCase());
          if (country) {
            countryName = getCountryName(country.code, i18n.language);
            countryNameMatches = match(countryName) !== null;
          }
        }

        if (keyMatches || valueMatches || countryNameMatches) {
          // Format country values with flag
          if (country) {
            return { key: prop.key, value: `${country.flag} ${countryName}` };
          }
          return { key: prop.key, value: valueStr };
        }
      }
      return null;
    },
    [elementsMap, linksMap, match, i18n.language]
  );

  const getResultTags = useCallback(
    (result: SearchResult): string[] => {
      if (result.type === 'element') {
        const el = elementsMap.get(result.id);
        return el?.tags || [];
      } else {
        const link = linksMap.get(result.id);
        return link?.tags || [];
      }
    },
    [elementsMap, linksMap]
  );

  // Get excerpt (notes) for a result, centered on match if query found in notes
  const getResultNotes = useCallback(
    (result: SearchResult): string | null => {
      const notes = result.type === 'element'
        ? elementsMap.get(result.id)?.notes
        : linksMap.get(result.id)?.notes;
      if (!notes) return null;
      return excerpt(notes, match?.(notes) ?? null, 100);
    },
    [elementsMap, linksMap, match]
  );

  // First comment on the result containing the query, centred on the match
  const getMatchingComment = useCallback(
    (result: SearchResult): { author: string; text: string } | null => {
      if (!match) return null;
      const comment = comments.find((c) => c.targetId === result.id && match(c.content));
      if (!comment) return null;
      const content = comment.content.replace(/\s+/g, ' ').trim();
      return { author: comment.authorName, text: excerpt(content, match(content), 100) };
    },
    [comments, match]
  );

  // First event of the element whose label, description or source holds the query
  const getMatchingEvent = useCallback(
    (result: SearchResult): { date: string; text: string } | null => {
      if (result.type !== 'element') return null;
      const event = findMatchingEvent(elementsMap.get(result.id), match);
      if (!event) return null;
      const text = [event.label, event.description].filter(Boolean).join(' — ').replace(/\s+/g, ' ').trim();
      const date = event.date instanceof Date && !Number.isNaN(event.date.getTime())
        ? formatPreciseDate(event.date, event.precision, event.approximate, i18n.language)
        : '';
      return { date, text };
    },
    [elementsMap, match, i18n.language]
  );

  // Get matching extracted text snippet from assets
  const getMatchingExtractedText = useCallback(
    (result: SearchResult): string[] | null => {
      if (result.type !== 'element' || !match) return null;
      const el = elementsMap.get(result.id);
      if (!el?.assetIds?.length) return null;

      const snippets: string[] = [];
      const maxLen = 120;

      for (const assetId of el.assetIds) {
        const asset = assets.find(a => a.id === assetId);
        if (!asset?.extractedText) continue;

        const lines = asset.extractedText.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          if (line.length === 0) continue;
          const found = match(line);
          if (!found) continue;
          snippets.push(excerpt(line, found, maxLen));
          if (snippets.length >= 3) break;
        }
        if (snippets.length >= 3) break;
      }

      return snippets.length > 0 ? snippets : null;
    },
    [elementsMap, assets, match]
  );

  // Get tab names for a result (elements only)
  const getResultTabNames = useCallback(
    (result: SearchResult): string[] => {
      if (result.type !== 'element' || canvasTabs.length === 0) return [];
      return canvasTabs
        .filter(tab => tab.memberElementIds.includes(result.id))
        .map(tab => tab.name);
    },
    [canvasTabs]
  );

  const highlightMatch = (text: string) => {
    const found = match?.(text);
    if (!found || found.length === 0) return text;
    return (
      <>
        {text.substring(0, found.index)}
        <mark className="bg-accent/25 text-text-primary rounded-sm px-0.5">{text.substring(found.index, found.index + found.length)}</mark>
        {text.substring(found.index + found.length)}
      </>
    );
  };

  if (!isOpen) return null;

  return (
    <DialogFrame
      onClose={onClose}
      layer="z-[1000]"
      placement="items-start pt-[15vh]"
      autoFocus={false}
      label={t('search.title')}
      className="bg-bg-primary rounded shadow-lg w-full max-w-xl overflow-hidden"
    >
      {/* Search input */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border-default">
        <Search size={18} className="text-text-tertiary" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('search.placeholder')}
          aria-invalid={regexQuery?.kind === 'invalid' || undefined}
          className={`flex-1 bg-transparent placeholder:text-text-tertiary focus:outline-none ${regexQuery?.kind === 'invalid' ? 'text-error' : 'text-text-primary'}`}
          data-testid="search-input"
        />
        <div className="flex items-center shrink-0 rounded border border-border-default overflow-hidden">
          {(['fuzzy', 'exact', 'regex'] as const).map((mode) => {
            // Typed between slashes, the search is a regex whatever the mode
            const active = regexQuery !== null ? mode === 'regex' : searchMode === mode;
            return (
            <button
              key={mode}
              onClick={() => { setSearchMode(mode); inputRef.current?.focus(); }}
              aria-pressed={active}
              title={t(`search.mode.${mode}Desc`)}
              className={`px-2 py-0.5 text-xs ${
                active
                  ? 'bg-bg-tertiary text-text-primary font-medium'
                  : 'text-text-tertiary hover:text-text-primary'
              }`}
            >
              {t(`search.mode.${mode}`)}
            </button>
            );
          })}
        </div>
        {!locked && (
          <button
            onClick={() => setReplaceOpen((v) => !v)}
            aria-pressed={replaceOpen}
            title={t('search.replace.toggle')}
            className={`p-1 rounded ${replaceOpen ? 'bg-bg-tertiary text-text-primary' : 'text-text-tertiary hover:text-text-primary'}`}
            data-testid="search-replace-toggle"
          >
            <Replace size={16} />
          </button>
        )}
        <button
          onClick={onClose}
          className="p-1 text-text-tertiary hover:text-text-primary"
        >
          <X size={16} />
        </button>
      </div>

      {/* Replace: labels, notes and text property values, in the selection if any */}
      {replaceOpen && !locked && (
        <div className="flex items-center gap-3 px-4 py-2 border-b border-border-default">
          <Replace size={16} className="text-text-tertiary shrink-0" />
          <input
            type="text"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void handleReplace(); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
            placeholder={t('search.replace.placeholder')}
            title={t('search.replace.fields')}
            className="flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none"
            data-testid="search-replace-input"
          />
          <div className="flex items-center shrink-0 rounded border border-border-default overflow-hidden">
            {([
              ['wholeWord', wholeWord, setWholeWord],
              ['matchCase', matchCase, setMatchCase],
            ] as const).map(([key, on, setOn]) => (
              <button
                key={key}
                onClick={() => setOn(!on)}
                disabled={regexReplace}
                aria-pressed={on && !regexReplace}
                title={t(regexReplace ? 'search.replace.regexOwnOptions' : `search.replace.${key}Desc`)}
                className={`px-2 py-0.5 text-xs disabled:opacity-40 ${on && !regexReplace ? 'bg-bg-tertiary text-text-primary font-medium' : 'text-text-tertiary hover:text-text-primary'}`}
              >
                {t(`search.replace.${key}`)}
              </button>
            ))}
          </div>
          <span className="text-xs text-text-tertiary shrink-0" title={t('search.replace.fields')}>
            {replacePlan
              ? replacePlan.total === 0
                ? t('search.replace.none')
                : t('search.replace.summary', { count: replacePlan.total, items: replacePlan.elements.length + replacePlan.links.length })
              : inSelection ? t('search.replace.scopeSelection') : t('search.replace.scopeAll')}
          </span>
          <button
            onClick={() => void handleReplace()}
            disabled={!replaceReady || replacing || replacePlan?.total === 0}
            className="shrink-0 px-2 py-0.5 text-xs rounded border border-border-default text-text-primary hover:bg-bg-tertiary disabled:opacity-40 disabled:hover:bg-transparent"
            data-testid="search-replace-apply"
          >
            {replacePlan && replacePlan.total > 0
              ? t('search.replace.confirm', { count: replacePlan.total })
              : t('search.replace.all')}
          </button>
        </div>
      )}

      {/* Results */}
      <div ref={resultsRef} className="max-h-96 overflow-y-auto">
        {query && results.length === 0 && (
          <div className="px-4 py-8 text-center text-text-tertiary">
            <p className="text-sm">{regexTimedOut ? t('search.regexTimeout') : indexing ? t('common:activity.searchIndex') : t('search.noResults', { query })}</p>
          </div>
        )}

        {results.map((result, index) => {
          const matchingProp = getMatchingProperty(result);
          const tags = getResultTags(result);
          const notes = getResultNotes(result);
          const extractedSnippets = getMatchingExtractedText(result);
          const matchingComment = matchingProp ? null : getMatchingComment(result);
          const matchingEvent = matchingProp || matchingComment ? null : getMatchingEvent(result);
          const tabNames = getResultTabNames(result);

          return (
            <button
              key={result.id}
              onClick={() => handleSelect(result)}
              data-testid="search-result"
              className={`w-full px-4 py-3 flex items-start gap-3 text-left transition-colors ${
                index === selectedIndex
                  ? 'bg-accent/10'
                  : 'hover:bg-bg-secondary'
              }`}
            >
              <div
                className={`w-8 h-8 rounded flex items-center justify-center flex-shrink-0 ${
                  result.type === 'element'
                    ? 'bg-accent/20 text-accent'
                    : 'bg-bg-tertiary text-text-secondary'
                }`}
              >
                {result.type === 'element' ? (
                  <Box size={16} />
                ) : (
                  <Link2 size={16} />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-text-primary truncate">
                  {getResultLabel(result)}
                </div>
                {/* Matching property */}
                {matchingProp && (
                  <div className="text-xs text-accent mt-0.5">
                    <span className="text-text-tertiary">{matchingProp.key}:</span> {matchingProp.value}
                  </div>
                )}
                {/* Matching comment */}
                {matchingComment && (
                  <div className="flex items-center gap-1 text-xs text-text-secondary truncate mt-0.5">
                    <MessageSquare size={10} className="shrink-0 text-text-tertiary" />
                    <span className="text-text-tertiary shrink-0">{matchingComment.author}:</span>
                    <span className="truncate">{highlightMatch(matchingComment.text)}</span>
                  </div>
                )}
                {/* Matching event */}
                {matchingEvent && (
                  <div className="flex items-center gap-1 text-xs text-text-secondary truncate mt-0.5">
                    <CalendarDays size={10} className="shrink-0 text-text-tertiary" />
                    {matchingEvent.date && <span className="text-text-tertiary shrink-0">{matchingEvent.date}:</span>}
                    <span className="truncate">{highlightMatch(matchingEvent.text)}</span>
                  </div>
                )}
                {/* Notes excerpt */}
                {notes && !matchingProp && !matchingComment && !matchingEvent && !extractedSnippets && (
                  <div className="text-xs text-text-tertiary truncate mt-0.5">
                    {highlightMatch(notes)}
                  </div>
                )}
                {/* Extracted text snippets */}
                {extractedSnippets && (
                  <div className="mt-0.5 space-y-0.5">
                    {extractedSnippets.map((snippet, i) => (
                      <div key={i} className="text-xs text-text-secondary truncate pl-2 border-l-2 border-accent/30">
                        {highlightMatch(snippet)}
                      </div>
                    ))}
                  </div>
                )}
                {/* Tags */}
                {showTags && tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1">
                    {tags.slice(0, 4).map((tag) => (
                      <span
                        key={tag}
                        className="px-1.5 py-0.5 text-[10px] bg-bg-tertiary text-text-secondary rounded"
                      >
                        {tag}
                      </span>
                    ))}
                    {tags.length > 4 && (
                      <span className="text-[10px] text-text-tertiary">
                        +{tags.length - 4}
                      </span>
                    )}
                  </div>
                )}
                {/* Tab badges */}
                {tabNames.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-0.5">
                    {tabNames.map((name) => (
                      <span
                        key={name}
                        className="px-1.5 py-0.5 text-[10px] bg-accent/10 text-accent rounded border border-accent/20"
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="text-xs text-text-tertiary">
                {result.type === 'element' ? t('search.element') : t('search.link')}
              </div>
            </button>
          );
        })}
      </div>

      {/* Footer hint */}
      {results.length > 0 && (
        <div className="px-4 py-2 border-t border-border-default text-xs text-text-tertiary flex items-center justify-between">
          <div className="flex items-center gap-4">
            <span>
              <kbd className="px-1 py-0.5 bg-bg-tertiary rounded">↑↓</kbd> {t('search.navigate')}
            </span>
            <span>
              <kbd className="px-1 py-0.5 bg-bg-tertiary rounded">↵</kbd> {t('search.select')}
            </span>
            <span>
              <kbd className="px-1 py-0.5 bg-bg-tertiary rounded">Esc</kbd> {t('search.close')}
            </span>
            <span>
              <kbd className="px-1 py-0.5 bg-bg-tertiary rounded">?</kbd> {t('search.queryHint')}
            </span>
          </div>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowTags(!showTags);
            }}
            className={`flex items-center gap-1 px-2 py-1 rounded transition-colors ${
              showTags ? 'bg-accent/10 text-accent' : 'hover:bg-bg-tertiary'
            }`}
            title={t('search.showTags')}
          >
            <Tag size={12} />
            <span>{t('common:labels.tags')}</span>
          </button>
        </div>
      )}
    </DialogFrame>
  );
}
