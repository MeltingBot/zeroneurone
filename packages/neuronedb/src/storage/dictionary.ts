// Dictionnaire de chaînes vers des entiers denses (ids des nœuds d'un segment d'arêtes).

/** Dictionnaire de chaînes vers des entiers denses, dans l'ordre d'apparition. */
export class Dictionary {
  readonly ids: Map<string, number>;
  readonly values: string[];

  constructor(values: string[] = []) {
    this.values = values;
    this.ids = new Map(values.map((s, i) => [s, i]));
  }

  intern(s: string): number {
    let id = this.ids.get(s);
    if (id === undefined) {
      id = this.values.length;
      this.ids.set(s, id);
      this.values.push(s);
    }
    return id;
  }
}
