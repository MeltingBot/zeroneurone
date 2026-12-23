import { storage } from '../db/storage';
import type { Element, ElementId, Link } from '../types';

/**
 * Elements and links built by an import, kept in memory and written in one
 * transaction at the end: an import that fails halfway leaves nothing behind.
 */
export class ImportedRows {
  private elements = new Map<ElementId, Element>();
  private links: Link[] = [];

  addElement(element: Element): void {
    this.elements.set(element.id, element);
  }

  addLink(link: Link): void {
    this.links.push(link);
  }

  /** An element added earlier in this import */
  element(id: ElementId): Element | undefined {
    return this.elements.get(id);
  }

  async write(): Promise<void> {
    await storage().insertByDossier({ elements: [...this.elements.values()], links: this.links });
  }
}
