// Index inversé d'un segment (BIGDATA.md §5) : dictionnaire de termes trié, et pour chaque terme
// la liste croissante des lignes qui le contiennent. La tokenisation est fournie par l'appelant,
// pour que les résultats suivent exactement la même règle que la référence comparée.

export interface InvertedIndex {
  /** Termes triés. */
  readonly terms: string[];
  /** `offsets[t]..offsets[t+1]` : lignes du terme t dans `postings`. */
  readonly offsets: Uint32Array;
  readonly postings: Uint32Array;
}

export class InvertedIndexBuilder {
  private lists = new Map<string, number[]>();
  private lastRow = -1;

  /** Les lignes doivent arriver dans l'ordre croissant ; `tokens` sans doublon. */
  add(row: number, tokens: Iterable<string>): void {
    if (row <= this.lastRow) throw new RangeError(`Lignes non croissantes : ${row} après ${this.lastRow}`);
    this.lastRow = row;
    for (const t of tokens) {
      let l = this.lists.get(t);
      if (l === undefined) this.lists.set(t, (l = []));
      l.push(row);
    }
  }

  finish(): InvertedIndex {
    const terms = [...this.lists.keys()].sort();
    const offsets = new Uint32Array(terms.length + 1);
    let total = 0;
    terms.forEach((t, i) => {
      total += this.lists.get(t)!.length;
      offsets[i + 1] = total;
    });
    const postings = new Uint32Array(total);
    terms.forEach((t, i) => postings.set(this.lists.get(t)!, offsets[i]!));
    this.lists = new Map();
    return { terms, offsets, postings };
  }
}

/** Lignes contenant le terme (vide s'il est absent). */
export function postingsOf(idx: InvertedIndex, term: string): Uint32Array {
  let lo = 0;
  let hi = idx.terms.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (idx.terms[mid]! < term) lo = mid + 1;
    else hi = mid;
  }
  if (lo === idx.terms.length || idx.terms[lo] !== term) return new Uint32Array(0);
  return idx.postings.subarray(idx.offsets[lo]!, idx.offsets[lo + 1]!);
}
