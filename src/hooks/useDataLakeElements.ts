import { useMemo } from 'react';
import { useTabStore } from '../stores';
import { importedIdOf } from '../services/importedPromotion';
import type { Element } from '../types';

/**
 * The working graph's elements a view shows: all of them, or in the DataLake
 * only those carried to the working graph from the imported mass (the views
 * without a reading of the mass yet show what is highlighted there).
 */
export function useDataLakeElements(elements: Element[]): Element[] {
  const dataLake = useTabStore((s) => s.dataLake);
  // The copies of the DataLake shown only: a referential's and the dossier's are not each other's
  return useMemo(() => (dataLake ? elements.filter((el) => importedIdOf(el, dataLake) !== null) : elements), [dataLake, elements]);
}
