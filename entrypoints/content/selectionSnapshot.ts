export interface SelectionSnapshot {
  text: string;
  range: Range;
}

/** Walk through shadow hosts as well as ordinary DOM parents. */
export function getComposedParent(node: Node): Node | null {
  return node.parentNode || (node as ShadowRoot).host || null;
}

/** Keep roots scoped to the current pointer interaction, without scanning the page. */
export function collectSelectionShadowRoots(
  path: EventTarget[],
  roots: Set<ShadowRoot>
): void {
  for (const target of path) {
    const node = target as Node;
    const root = node.nodeType === 11 ? node : node.getRootNode?.();
    if (root && (root as ShadowRoot).host && (root as ShadowRoot).mode === "open") {
      roots.add(root as ShadowRoot);
    }
  }
}

/** Resolve real selection endpoints before checking collapse, exclusion, or geometry. */
export function readSelectionSnapshot(
  doc: Document,
  win: Window,
  shadowRoots: Iterable<ShadowRoot> = []
): SelectionSnapshot | undefined {
  const selection = win.getSelection();
  if (!selection) return undefined;

  const roots = new Set(shadowRoots);
  for (const endpoint of [selection.anchorNode, selection.focusNode]) {
    let node = endpoint;
    while (node) {
      collectSelectionShadowRoots([node], roots);
      const root = node.getRootNode?.() as ShadowRoot | undefined;
      node = root?.host || null;
    }
  }

  if (typeof selection.getComposedRanges === "function") {
    try {
      const [composed, ...otherRanges] = selection.getComposedRanges({
        shadowRoots: [...roots],
      });
      if (!composed || otherRanges.length) return undefined;
      if (
        composed.startContainer === composed.endContainer &&
        composed.startOffset === composed.endOffset
      ) return undefined;

      const range = doc.createRange();
      range.setStart(composed.startContainer, composed.startOffset);
      range.setEnd(composed.endContainer, composed.endOffset);
      if (range.collapsed) return undefined;
      const text = (selection.toString() || range.toString()).trim();
      return text ? { text, range } : undefined;
    } catch {
      // Older implementations may reject the options object; retain native selection support.
    }
  }

  if (selection.isCollapsed || selection.rangeCount !== 1) return undefined;
  const text = selection.toString().trim();
  return text ? { text, range: selection.getRangeAt(0) } : undefined;
}
