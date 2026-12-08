/**
 * Whether the ids React Flow reports as selected are exactly the rendered
 * part of the selection in the store. React Flow only knows what it renders
 * (edges off screen are not), so a selection made elsewhere comes back
 * truncated: writing that echo back would drop the rest of the selection.
 */
export function isRenderedPartOf(
  reportedIds: readonly string[],
  storeSelected: ReadonlySet<string>,
  renderedIds: ReadonlySet<string>,
): boolean {
  let renderedSelected = 0;
  for (const id of storeSelected) if (renderedIds.has(id)) renderedSelected++;
  return reportedIds.length === renderedSelected && reportedIds.every((id) => storeSelected.has(id));
}

/** The links an edge stands for: those of its merged line (utils/linkBundles), or its own. */
export function edgeLinkIds(edge: { id: string; data?: unknown }): readonly string[] {
  return (edge.data as { bundle?: { ids: string[] } } | undefined)?.bundle?.ids ?? [edge.id];
}

/**
 * The links React Flow reports selected, named as the store names them. A merged line is one edge,
 * under the id of its first link: selected while any of its links is, it stands for those of them the
 * store holds (one picked from its list is not the edge's id). None selected: the line itself.
 */
export function reportedLinkIds(edges: readonly { id: string; data?: unknown }[], storeSelected: ReadonlySet<string>): string[] {
  return edges.flatMap((e) => {
    const held = edgeLinkIds(e).filter((id) => storeSelected.has(id));
    return held.length > 0 ? held : [e.id];
  });
}
