/**
 * The editable surface: a contenteditable root we own completely, attached
 * to a host element by the `AttachEditor` mount. Plain TypeScript on
 * purpose: input must be handled synchronously inside the browser's event
 * (beforeinput, composition, selection), which a Model → view cycle can't do
 * (spec §4.2). Everything here talks to the engine; Effect UI never renders
 * inside the root.
 *
 * Input strategy (spec §3.1, §4.4):
 * - keydown: our shortcuts (Mod-b/i/u, Mod-z, Mod-Enter, Mod-a, Tab in lists
 *   and tables, Enter/Backspace/Delete), never while composing.
 * - beforeinput: every cancelable inputType is cancelled and turned into an
 *   engine command (word deletion and spellcheck replacements use the
 *   browser's target ranges).
 * - composition (IME, dead keys, Android): the browser edits the DOM; we
 *   don't render or move the selection until compositionend, then read the
 *   block back into the model.
 * - MutationObserver: anything else that changed our DOM (Grammarly,
 *   translators, autocorrect paths without beforeinput) is read back and the
 *   block re-rendered from the model.
 */
import {
  clearFormatting,
  deleteForward,
  enter,
  goToCell,
  insertHardBreak,
  liftListItem,
  selectAll,
  sinkListItem,
  toggleBlockquote,
  toggleList,
  toggleMark,
} from "../commands/commands.ts";
import type { EditorEngine } from "../engine.ts";
import { Fragment, Mark, Slice, TextNode, createNode } from "../model/node.ts";
import type { Node } from "../model/node.ts";
import { parseDom } from "../parse/dom-parser.ts";
import {
  blocksFromHtml,
  blocksFromText,
  copySelection,
  isSpreadsheetHtml,
  linkSelectionTransaction,
  pastedUrl,
  pasteTransaction,
} from "../parse/paste.ts";
import {
  AllSelection,
  NodeSelection,
  TextSelection,
  caret,
  nearestTextPos,
} from "../state/selection.ts";
import type { Selection } from "../state/selection.ts";
import type { EditorState, Transaction } from "../state/state.ts";
import { descs, domFromPos, patch, posFromDom, renderBlock } from "./render.ts";
import type { AtomContext } from "./render.ts";

export type ViewOptions = {
  readonly label: string;
  readonly placeholder: string;
  readonly readonly: boolean;
  /** Mod-Enter. */
  readonly onSubmit?: () => void;
};

/** Its Mod key is Cmd, elsewhere Ctrl. */
export const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/u.test(navigator.platform || navigator.userAgent);

const isAndroid =
  typeof navigator !== "undefined" && /Android/u.test(navigator.userAgent);

const OWN_MIME = "application/x-ow-editor-range";

export class EditorView {
  readonly root: HTMLElement;
  private readonly doc: Document;
  private options: ViewOptions;
  private blocks: { node: Node; el: HTMLElement }[] = [];
  private rendered: EditorState | null = null;
  private composing = false;
  private compositionEndedAt = 0;
  private compositionMarks: readonly Mark[] | null = null;
  private dirtyBlocks = new Set<HTMLElement>();
  private readbackQueued = false;
  private writingSelection = false;
  private shiftHeld = false;
  private readonly observer: MutationObserver;
  private readonly cleanups: (() => void)[] = [];
  private renderPending = false;
  private pointerFocus = false;
  /** An image or card is being pressed. */
  private pressedAtom = false;
  /** The DOM selection as we last wrote it, so reading it back doesn't undo an AllSelection or NodeSelection. */
  private written: {
    an: globalThis.Node | null;
    ao: number;
    fn: globalThis.Node | null;
    fo: number;
    selection: Selection;
  } | null = null;

  constructor(
    readonly host: HTMLElement,
    readonly engine: EditorEngine,
    options: ViewOptions
  ) {
    this.doc = host.ownerDocument;
    this.options = options;
    const root = this.doc.createElement("div");
    root.className = "ow-editor";
    root.setAttribute("role", "textbox");
    root.setAttribute("aria-multiline", "true");
    root.dataset.composerEditorContent = "";
    root.setAttribute("translate", "no");
    root.setAttribute("spellcheck", "true");
    root.setAttribute("autocapitalize", "sentences");
    root.setAttribute("autocorrect", "on");
    this.root = root;
    host.append(root);
    this.applyOptions();

    this.observer = new MutationObserver((records) =>
      this.onMutations(records)
    );
    this.render(engine.state, true);
    this.observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    this.listen(root, "keydown", (e) => this.onKeyDown(e));
    this.listen(root, "keyup", (e) => {
      if (e.key === "Shift") this.shiftHeld = false;
    });
    this.listen(root, "beforeinput", (e) => this.onBeforeInput(e));
    this.listen(root, "input", () => this.scheduleReadback());
    this.listen(root, "compositionstart", () => this.onCompositionStart());
    this.listen(root, "compositionend", () => this.onCompositionEnd());
    this.listen(root, "paste", (e) => this.onPaste(e));
    this.listen(root, "copy", (e) => this.onCopy(e, false));
    this.listen(root, "cut", (e) => this.onCopy(e, true));
    this.listen(root, "dragstart", (e) => this.onDragStart(e));
    // On the whole surface, which is the drop target (rich-text-editor.ts).
    this.listen(host, "dragover", (e) => {
      if (!this.options.readonly) e.preventDefault();
    });
    this.listen(host, "drop", (e) => this.onDrop(e));
    this.listen(root, "mousedown", (e) => this.onMouseDown(e));
    // Safari takes the focus out of the text for a press on an image.
    this.listen(this.doc, "mouseup", () => {
      if (this.pressedAtom) this.focusRoot();
      this.pressedAtom = false;
    });
    this.listen(root, "focus", () => {
      if (!this.pointerFocus) this.writeSelection(true);
      this.pointerFocus = false;
    });
    this.listen(root, "pointerdown", () => {
      if (this.doc.activeElement !== root) this.pointerFocus = true;
    });
    // Leaving the text reports it at once: a Save clicked next sees it.
    this.listen(root, "blur", () => engine.flushChanges());
    this.listen(this.doc, "selectionchange", () => this.onSelectionChange());
    // Toolbar buttons of this editor keep the focus (and the phone keyboard) in the text.
    this.listen(this.doc, "mousedown", (e) => {
      const target = e.target instanceof Element ? e.target : null;

      const button = target?.closest(
        "[data-ow-editor-toolbar] button:not([data-ow-takes-focus])"
      );

      const scope = host.closest("[data-ow-rich-text]");

      if (button && scope && scope.contains(button)) e.preventDefault();
    });

    const unsubscribe = engine.subscribe((state, tr) =>
      this.onEngineChange(state, tr)
    );

    const unsubscribeAssets = engine.assets.subscribe(() =>
      this.rerenderAtoms()
    );

    const detach = engine.attachView({
      focus: () => this.focus(),
      flush: () => this.flush(),
      composing: () => this.composing,
      scrollIntoView: () => this.scrollIntoView(),
    });

    this.cleanups.push(unsubscribe, unsubscribeAssets, detach);
  }

  destroy() {
    this.flush();
    this.observer.disconnect();

    for (const cleanup of this.cleanups) cleanup();
    this.root.remove();
  }

  setOptions(options: ViewOptions) {
    if (options.readonly && !this.options.readonly) this.flush();
    this.options = options;
    this.applyOptions();
  }

  private listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void
  ) {
    // SAFETY: the browser calls a listener for `type` with that type's event.
    const listener = handler as EventListener;
    target.addEventListener(type, listener);
    this.cleanups.push(() => target.removeEventListener(type, listener));
  }

  private applyOptions() {
    const { root, options } = this;
    root.contentEditable = options.readonly ? "false" : "true";
    root.setAttribute("aria-label", options.label);

    if (options.readonly) root.setAttribute("aria-disabled", "true");
    else root.removeAttribute("aria-disabled");
    root.dataset.placeholder = options.placeholder;
    this.updatePlaceholder();
  }

  private updatePlaceholder() {
    const { doc } = this.engine.state;

    const empty =
      doc.childCount === 1 &&
      doc.firstChild?.type === "paragraph" &&
      doc.firstChild.content.size === 0;

    const show = empty && !this.options.readonly;
    this.root.classList.toggle("is-empty", show);

    if (show) {
      this.root.setAttribute("aria-placeholder", this.options.placeholder);
    } else this.root.removeAttribute("aria-placeholder");
  }

  // -------------------------------------------------------------------------
  // Rendering

  private atomContext(state: EditorState, blockStart: number) {
    const snapshot = this.engine.assets.getSnapshot();

    return {
      asset: (id) => snapshot.assets.find((asset) => asset.id === id),
      linked: (id) => snapshot.linkedAssetIds.has(id),
      remove: (id) => {
        this.engine.removeAsset(id);
      },
      selectedPos:
        state.selection.kind === "node" ? state.selection.from : null,
      blockStart,
    } satisfies AtomContext;
  }

  private onEngineChange(state: EditorState, tr: Transaction | null) {
    if (this.composing) {
      this.renderPending = true;

      return;
    }

    this.render(state, false);

    if (!tr?.getMeta("scrollIntoView") && !tr?.docChanged) return;
    this.scrollIntoView();

    // Not for an upload settling while the person reads on above.
    if (tr.getMeta("addToHistory") !== false) this.scrollPaneToText();
  }

  private render(state: EditorState, force: boolean, forceAtoms = false) {
    const previous = this.rendered;

    const docChanged =
      force || forceAtoms || !previous || previous.doc !== state.doc;

    const selectionChanged =
      !previous ||
      !previous.selection.eq(state.selection) ||
      previous.selection.kind === "node" ||
      state.selection.kind === "node";

    if (docChanged || selectionChanged) {
      const next: { node: Node; el: HTMLElement }[] = [];
      const byNode = new Map(this.blocks.map((b) => [b.node, b.el]));
      let pos = 0;
      state.doc.forEach((node, offset, index) => {
        const reuse = byNode.get(node);

        const atomsSelected =
          selectionChanged &&
          (hasAtomAt(previous, pos, node) || hasAtomAt(state, pos, node));

        const needsAtoms = forceAtoms && containsAtom(node);

        if (reuse && !force && !atomsSelected && !needsAtoms) {
          byNode.delete(node);
          next.push({ node, el: reuse });
        } else {
          const fresh = renderBlock(
            this.doc,
            node,
            0,
            this.atomContext(state, offset)
          );

          const current = this.blocks[index];

          const old =
            reuse ??
            (current && byNode.has(current.node) ? current.el : undefined);

          if (old) {
            const owner = this.blocks.find((b) => b.el === old);

            if (!owner) throw new Error("A reused element isn't a block's");
            byNode.delete(owner.node);
          }

          // SAFETY: patch returns `old` or `fresh`, both block elements.
          const el =
            old && old.nodeName === fresh.nodeName
              ? (patch(old, fresh) as HTMLElement)
              : fresh;

          next.push({ node, el });
        }

        pos += node.nodeSize;
      });
      // Put the elements in order; drop what's left.
      const keep = new Set<globalThis.Node>(next.map((b) => b.el));

      for (const child of Array.from(this.root.childNodes)) {
        if (!keep.has(child)) child.remove();
      }

      let cursor: ChildNode | null = this.root.firstChild;

      for (const { el } of next) {
        if (el === cursor) cursor = cursor.nextSibling;
        else this.root.insertBefore(el, cursor);
      }

      this.blocks = next;
      this.observer.takeRecords();
    }

    this.rendered = state;
    this.updatePlaceholder();

    if (this.root.isConnected && this.doc.activeElement === this.root) {
      this.writeSelection(false);
    }
  }

  private rerenderAtoms() {
    if (this.composing) {
      this.renderPending = true;

      return;
    }

    this.render(this.engine.state, false, true);
  }

  // -------------------------------------------------------------------------
  // Positions and selection

  private blockStart(index: number) {
    let pos = 0;

    for (const block of this.blocks.slice(0, index)) pos += block.node.nodeSize;

    return pos;
  }

  /** Model position of a DOM point, or null outside the editor. */
  posAtDom(node: globalThis.Node, offset: number) {
    if (node === this.root) {
      if (offset <= 0) return 0;

      return this.blockStart(Math.min(offset, this.blocks.length));
    }

    let top: globalThis.Node | null = node;

    while (top && top.parentNode !== this.root) top = top.parentNode;

    if (!top) return null;
    const index = this.blocks.findIndex((b) => b.el === top);

    if (index === -1) return null;
    const rel = posFromDom(node, offset);

    return rel === null ? null : this.blockStart(index) + rel;
  }

  private domAtPos(pos: number) {
    let start = 0;

    for (const { node, el } of this.blocks) {
      const end = start + node.nodeSize;

      if (pos >= start && pos <= end) {
        const found = domFromPos(el, pos - start);

        if (found) return found;
      }

      start = end;
    }

    return { node: this.root, offset: 0 };
  }

  private readDomSelection() {
    const selection = this.doc.getSelection();

    if (
      !selection ||
      !selection.anchorNode ||
      !this.root.contains(selection.anchorNode)
    ) {
      return null;
    }

    const { state } = this.engine;

    // A whole-root selection (Edit → Select All) is AllSelection.
    if (selection.rangeCount && this.coversRoot(selection.getRangeAt(0))) {
      return new AllSelection(state.doc.content.size);
    }

    const anchor = this.posAtDom(selection.anchorNode, selection.anchorOffset);
    const { focusNode } = selection;

    if (!focusNode) return null;
    const head = this.posAtDom(focusNode, selection.focusOffset);

    if (anchor === null || head === null) return null;

    // An atom selected as a node.
    if (Math.abs(head - anchor) === 1) {
      const from = Math.min(anchor, head);
      const node = state.doc.nodeAt(from);

      if (
        node?.isAtom &&
        node.isInline &&
        state.selection.kind === "node" &&
        state.selection.from === from
      ) {
        return state.selection;
      }
    }

    let h = nearestTextPos(state.doc, head, head >= anchor ? -1 : 1);
    let a = nearestTextPos(state.doc, anchor, head >= anchor ? 1 : -1);

    // Triple-click in Chrome ends at the start of the next block: clamp to the clicked one.
    if (
      h > a &&
      state.doc.resolve(h).parentOffset === 0 &&
      !state.doc.resolve(a).sameParent(state.doc.resolve(h))
    ) {
      const prev = nearestTextPos(state.doc, h - 1, -1);

      if (prev >= a) h = prev;
    }

    if (
      a > h &&
      state.doc.resolve(a).parentOffset === 0 &&
      !state.doc.resolve(a).sameParent(state.doc.resolve(h))
    ) {
      const prev = nearestTextPos(state.doc, a - 1, -1);

      if (prev >= h) a = prev;
    }

    return new TextSelection(a, h);
  }

  private coversRoot(range: Range) {
    if (this.blocks.length === 0) return false;

    const startsAtRoot =
      range.startContainer === this.root && range.startOffset === 0;

    const endsAtRoot =
      range.endContainer === this.root &&
      range.endOffset === this.root.childNodes.length;

    return startsAtRoot && endsAtRoot;
  }

  private writeSelection(force: boolean) {
    if (this.composing) return;
    const { state } = this.engine;
    const selection = this.doc.getSelection();

    if (!selection) return;
    const current = this.readDomSelection();

    if (!force && current && current.eq(state.selection)) return;

    if (force && current && current.eq(state.selection)) return;
    const range = this.doc.createRange();

    if (state.selection.kind === "all") {
      range.selectNodeContents(this.root);
      this.setDomSelection(selection, range);

      return;
    }

    if (state.selection.kind === "node") {
      const { node, offset } = this.domAtPos(state.selection.from);
      const atom = node.childNodes[offset];

      if (atom) {
        range.selectNode(atom);
        this.setDomSelection(selection, range);

        return;
      }
    }

    const anchor = this.domAtPos(state.selection.anchor);
    const head = this.domAtPos(state.selection.head);
    this.writingSelection = true;

    try {
      selection.setBaseAndExtent(
        anchor.node,
        anchor.offset,
        head.node,
        head.offset
      );
    } catch {
      // A point the browser refuses: leave the DOM selection as is.
    }

    this.remember(selection);
    queueMicrotask(() => {
      this.writingSelection = false;
    });
  }

  private remember(selection: globalThis.Selection) {
    this.written = {
      an: selection.anchorNode,
      ao: selection.anchorOffset,
      fn: selection.focusNode,
      fo: selection.focusOffset,
      selection: this.engine.state.selection,
    };
  }

  /** The DOM selection is still the one we wrote for the model's selection. */
  private unchangedSinceWrite() {
    const s = this.doc.getSelection();
    const w = this.written;

    return Boolean(
      s &&
      w &&
      w.selection === this.engine.state.selection &&
      s.anchorNode === w.an &&
      s.anchorOffset === w.ao &&
      s.focusNode === w.fn &&
      s.focusOffset === w.fo
    );
  }

  private setDomSelection(selection: globalThis.Selection, range: Range) {
    this.writingSelection = true;
    selection.removeAllRanges();
    selection.addRange(range);
    this.remember(selection);
    queueMicrotask(() => {
      this.writingSelection = false;
    });
  }

  private onSelectionChange() {
    if (
      this.composing ||
      this.writingSelection ||
      this.doc.activeElement !== this.root ||
      this.unchangedSinceWrite()
    ) {
      return;
    }

    this.flush();
    const selection = this.readDomSelection();

    if (!selection || selection.eq(this.engine.state.selection)) return;
    this.engine.dispatch(this.engine.state.tr.setSelection(selection));
  }

  /** Syncs the model selection with the DOM's (before handling a key or command). */
  private syncSelection() {
    if (this.writingSelection || this.unchangedSinceWrite()) return;
    const selection = this.readDomSelection();

    if (
      selection &&
      !selection.eq(this.engine.state.selection) &&
      this.engine.state.selection.kind !== "node"
    ) {
      this.engine.dispatch(this.engine.state.tr.setSelection(selection));
    }
  }

  focus() {
    if (this.options.readonly) return;
    this.root.focus({ preventScroll: true });
    this.writeSelection(true);
    this.scrollIntoView();
  }

  /** Where the selection is drawn; an empty line has only its element's box. */
  private caretRect() {
    const selection = this.doc.getSelection();

    if (!selection || !selection.rangeCount) return null;
    const rect = selection.getRangeAt(0).getBoundingClientRect();

    if (rect.top !== 0 || rect.bottom !== 0) return rect;
    const node = selection.focusNode;

    // SAFETY: nodeType 1 is an Element.
    const el =
      node && (node.nodeType === 1 ? (node as Element) : node.parentElement);

    return el?.getBoundingClientRect() ?? null;
  }

  /** Scrolls the nearest scrolling ancestor so the caret is visible (not the page). */
  scrollIntoView() {
    if (!this.root.isConnected || this.doc.activeElement !== this.root) return;
    const rect = this.caretRect();

    if (!rect) return;

    const surface =
      this.root.closest<HTMLElement>("[data-composer-editor-surface]") ??
      scrollParent(this.root);

    if (!surface) return;
    const box = surface.getBoundingClientRect();
    const viewport = this.doc.defaultView?.visualViewport;

    const bottom = Math.min(
      box.bottom,
      viewport ? viewport.offsetTop + viewport.height : box.bottom
    );

    const margin = 12;

    if (rect.bottom > bottom - margin) {
      surface.scrollTop += rect.bottom - bottom + margin;
    } else if (rect.top < box.top + margin) {
      surface.scrollTop -= box.top + margin - rect.top;
    }
  }

  /**
   * An edit brings the text back into sight in what it scrolls in (the
   * reader, a compose window too short for all of it).
   */
  private scrollPaneToText() {
    const surface = this.root.closest<HTMLElement>(
      "[data-composer-editor-surface]"
    );

    const pane = surface && scrollParent(surface);

    if (!pane || this.doc.activeElement !== this.root) return;
    const rect = this.caretRect();

    if (!rect) return;
    const shown = pane.getBoundingClientRect();
    // What stays over its edges (the reader's bar, Send) is its scroll padding.
    const style = getComputedStyle(pane);
    // "auto" is none.
    const pixels = (value: string) => Number(value.replace("px", "")) || 0;

    if (
      rect.top < shown.top + pixels(style.scrollPaddingTop) ||
      rect.bottom > shown.bottom - pixels(style.scrollPaddingBottom)
    ) {
      surface.scrollIntoView({ block: "nearest" });
    }
  }

  // -------------------------------------------------------------------------
  // Keys

  private onKeyDown(event: KeyboardEvent) {
    if (event.key === "Shift") this.shiftHeld = true;

    if (event.isComposing || event.keyCode === 229 || this.composing) return;

    // Enter right after a composition commit (Safari) only confirms the IME.
    if (event.key === "Enter" && Date.now() - this.compositionEndedAt < 100) {
      event.preventDefault();

      return;
    }

    if (isInsideControl(event.target)) return;
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

    const run = (f: () => void) => {
      event.preventDefault();

      if (this.options.readonly) return;
      this.flush();
      this.syncSelection();
      f();
    };

    if (mod && key === "Enter") {
      event.preventDefault();

      if (!this.options.readonly) {
        this.flush();
        this.options.onSubmit?.();
      }

      return;
    }

    if (this.options.readonly) {
      if (mod && ["b", "i", "u", "z", "y"].includes(key)) {
        event.preventDefault();
      }

      return;
    }

    if (mod && !event.altKey) {
      if (key === "b" && event.shiftKey) {
        return run(() => this.engine.exec(toggleBlockquote));
      }

      if (key === "b") return run(() => this.engine.exec(toggleMark("bold")));

      if (key === "i") return run(() => this.engine.exec(toggleMark("italic")));

      if (key === "u") {
        return run(() => this.engine.exec(toggleMark("underline")));
      }

      if (key === "z" && event.shiftKey) return run(() => this.engine.redo());

      if (key === "z") return run(() => this.engine.undo());

      if (key === "y" && !isMac) return run(() => this.engine.redo());

      if (key === "a") return run(() => this.engine.exec(selectAll));

      if (
        event.shiftKey &&
        (event.code === "Digit7" || key === "7" || key === "&")
      ) {
        return run(() => this.engine.exec(toggleList("orderedList")));
      }

      if (
        event.shiftKey &&
        (event.code === "Digit8" || key === "8" || key === "*")
      ) {
        return run(() => this.engine.exec(toggleList("bulletList")));
      }

      if (key === "v" && event.shiftKey) this.shiftHeld = true;

      return;
    }

    if (key === "Tab" && !mod && !event.altKey) {
      this.flush();
      this.syncSelection();
      const { state } = this.engine;

      const handled = event.shiftKey
        ? liftListItem(state) || goToCell(-1)(state)
        : sinkListItem(state) || goToCell(1)(state);

      // Outside lists and tables Tab moves focus, as for any field.
      if (!handled) return;
      event.preventDefault();

      if (event.shiftKey) {
        const lifted = this.engine.exec(liftListItem);

        if (!lifted) this.engine.exec(goToCell(-1));
      } else {
        const sunk = this.engine.exec(sinkListItem);

        if (!sunk) this.engine.exec(goToCell(1));
      }

      return;
    }

    if (isAndroid) return; // Android keys come as beforeinput.

    if (key === "Enter" && !event.altKey && !mod) {
      return run(() =>
        this.engine.exec(event.shiftKey ? insertHardBreak : enter)
      );
    }

    if (key === "Backspace" && !event.altKey && !mod && !event.ctrlKey) {
      return run(() => this.engine.backspace());
    }

    if (key === "Delete" && !event.altKey && !mod && !event.ctrlKey) {
      return run(() => this.engine.exec(deleteForward));
    }
  }

  // -------------------------------------------------------------------------
  // beforeinput

  private targetRange(event: InputEvent) {
    const ranges = event.getTargetRanges ? event.getTargetRanges() : [];

    const range = ranges[0];

    if (!range) return null;
    const a = this.posAtDom(range.startContainer, range.startOffset);
    const b = this.posAtDom(range.endContainer, range.endOffset);

    if (a === null || b === null) return null;

    return { from: Math.min(a, b), to: Math.max(a, b) };
  }

  private onBeforeInput(event: InputEvent) {
    const type = event.inputType;

    if (this.options.readonly) {
      if (event.cancelable) event.preventDefault();

      return;
    }

    if (
      type === "insertCompositionText" ||
      type === "deleteCompositionText" ||
      (this.composing && type !== "historyUndo" && type !== "historyRedo")
    ) {
      return;
    }

    // Android: a deletion inside one text node is left to the IME, then read back.
    if (isAndroid && type === "deleteContentBackward") {
      const range = this.targetRange(event);
      const { state } = this.engine;

      if (
        range &&
        range.to > range.from &&
        state.doc.resolve(range.from).sameParent(state.doc.resolve(range.to))
      ) {
        const between = state.doc.slice(range.from, range.to).content;
        let textOnly = true;
        between.forEach((n) => {
          if (!n.isText) textOnly = false;
        });

        if (textOnly) return this.scheduleReadback();
      }
    }

    if (
      type === "insertFromPaste" ||
      type === "insertFromPasteAsQuotation" ||
      type === "insertFromDrop" ||
      type === "deleteByCut" ||
      type === "deleteByDrag"
    ) {
      // Handled by the paste, cut and drop listeners.
      if (event.cancelable) event.preventDefault();

      return;
    }

    if (event.cancelable) event.preventDefault();
    this.flush();
    this.syncSelection();
    const { engine } = this;
    const range = this.targetRange(event);

    const select = (r: { from: number; to: number } | null) => {
      if (
        r &&
        (r.from !== engine.state.selection.from ||
          r.to !== engine.state.selection.to)
      ) {
        engine.dispatch(
          engine.state.tr.setSelection(new TextSelection(r.from, r.to))
        );
      }
    };

    switch (type) {
      case "insertText":
      case "insertReplacementText":
      case "insertFromYank":
      case "insertFromComposition": {
        const text = (
          event.dataTransfer?.getData("text/plain") ||
          event.data ||
          ""
        ).replaceAll("￼", "");

        // A replacement (spellcheck, autocorrect) names its range; plain typing
        // replaces the model selection, which already has the triple-click clamp.
        if (engine.state.selection.empty && range && range.to > range.from) {
          select(range);
        }

        if (engine.state.selection.kind === "all") engine.replaceAll(text);
        else engine.typeText(text);

        return;
      }

      case "insertParagraph": {
        engine.exec(enter);

        return;
      }

      case "insertLineBreak": {
        engine.exec(insertHardBreak);

        return;
      }

      case "deleteContentBackward": {
        if (
          range &&
          range.to - range.from > 1 &&
          engine.state.selection.empty
        ) {
          select(range);
          engine.exec((s, d) => {
            d?.(s.tr.deleteSelection().setMeta("uiEvent", "delete"));

            return true;
          });
        } else {
          engine.backspace();
        }

        return;
      }

      case "deleteContentForward": {
        engine.exec(deleteForward);

        return;
      }

      case "deleteWordBackward":
      case "deleteWordForward":
      case "deleteSoftLineBackward":
      case "deleteSoftLineForward":
      case "deleteHardLineBackward":
      case "deleteHardLineForward":
      case "deleteEntireSoftLine":
      case "deleteContent":
      case "deleteByComposition": {
        if (!engine.state.selection.empty) {
          engine.exec((s, d) => {
            d?.(s.tr.setMeta("uiEvent", "delete"));

            return false;
          });
          engine.backspace();

          return;
        }

        if (!range || range.from === range.to) {
          if (type.endsWith("Forward")) engine.exec(deleteForward);
          else engine.backspace();

          return;
        }

        // Keep word and line deletions inside the textblock.
        const $from = engine.state.doc.resolve(range.from);
        const from = Math.max(range.from, $from.start());
        const to = Math.min(range.to, $from.end());
        engine.dispatch(
          engine.state.tr
            .delete(from, to)
            .setSelection(caret(from))
            .setMeta("uiEvent", "delete")
        );

        return;
      }

      case "historyUndo": {
        engine.undo();

        return;
      }

      case "historyRedo": {
        engine.redo();

        return;
      }

      case "formatBold": {
        engine.exec(toggleMark("bold"));

        return;
      }

      case "formatItalic": {
        engine.exec(toggleMark("italic"));

        return;
      }

      case "formatUnderline": {
        engine.exec(toggleMark("underline"));

        return;
      }

      case "formatRemove": {
        engine.exec(clearFormatting);

        return;
      }

      case "insertOrderedList": {
        engine.exec(toggleList("orderedList"));

        return;
      }

      case "insertUnorderedList": {
        engine.exec(toggleList("bulletList"));

        return;
      }

      case "formatIndent": {
        engine.exec(sinkListItem);

        return;
      }

      case "formatOutdent": {
        engine.exec(liftListItem);

        return;
      }

      default: {
        // Anything else (insertLink, formatFontName, …): ignored. A
        // non-cancelable change is read back.
        if (!event.cancelable) this.scheduleReadback();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Composition and read-back

  private onCompositionStart() {
    this.flush();
    this.syncSelection();
    const { state } = this.engine;

    // A composition over a selection across blocks (or of everything, or of
    // an atom): delete it through the model first. Within one textblock the
    // browser replaces it and the read-back picks that up.
    const within =
      state.selection.kind === "text" &&
      state.doc
        .resolve(state.selection.from)
        .sameParent(state.doc.resolve(state.selection.to));

    if (!state.selection.empty && !within) {
      if (state.selection.kind === "all") this.engine.replaceAll("");
      else {
        this.engine.exec((s, d) => {
          d?.(s.tr.deleteSelection().setMeta("uiEvent", "composition"));

          return true;
        });
      }
    }

    this.compositionMarks = this.engine.state.storedMarks;
    this.composing = true;
  }

  private onCompositionEnd() {
    this.composing = false;
    this.compositionEndedAt = Date.now();
    this.readBack(true);
    this.compositionMarks = null;

    if (this.renderPending) {
      this.renderPending = false;
      this.render(this.engine.state, false);
    }

    this.engine.compositionEnded();
  }

  private onMutations(records: MutationRecord[]) {
    for (const record of records) {
      let top: globalThis.Node | null = record.target;

      while (top && top.parentNode !== this.root) top = top.parentNode;

      if (top && top.nodeType === 1) {
        // SAFETY: an element child of the editable root is an HTML element.
        this.dirtyBlocks.add(top as HTMLElement);
      } else if (record.target === this.root) {
        for (const added of Array.from(record.addedNodes)) {
          if (added.nodeType === 1) {
            // SAFETY: as above, an element added to the root.
            this.dirtyBlocks.add(added as HTMLElement);
          }
        }

        this.dirtyBlocks.add(this.root);
      }
    }

    if (!this.composing) this.scheduleReadback();
  }

  private scheduleReadback() {
    if (this.readbackQueued) return;
    this.readbackQueued = true;
    queueMicrotask(() => {
      this.readbackQueued = false;

      if (!this.composing) this.readBack(false);
    });
  }

  /** Reads pending DOM changes into the model now. */
  flush() {
    if (this.composing) return;

    for (const record of this.observer.takeRecords()) {
      this.onMutations([record]);
    }

    if (this.dirtyBlocks.size) this.readBack(false);
  }

  /**
   * Reads the changed top-level blocks back from the DOM into one
   * transaction, then re-renders them from the model (dropping foreign
   * wrappers like `<font>`).
   */
  private readBack(composition: boolean) {
    for (const record of this.observer.takeRecords()) {
      this.onMutations([record]);
    }

    if (!this.dirtyBlocks.size) return;
    const dirty = this.dirtyBlocks;
    this.dirtyBlocks = new Set();
    const { state } = this.engine;
    const domSelection = this.doc.getSelection();
    // Read the selection while the DOM still has the user's caret.
    const elements = Array.from(this.root.childNodes);

    const rootDirty =
      dirty.has(this.root) ||
      elements.some(
        (el) => el.nodeType !== 1 || !this.blocks.some((b) => b.el === el)
      );

    const known = new Map<globalThis.Node, number>(
      this.blocks.map((b, i) => [b.el, i])
    );

    let firstIndex: number;
    let lastIndex: number;
    let parseEls: globalThis.Node[];

    if (rootDirty) {
      // Structure changed at the top: read everything back.
      firstIndex = 0;
      lastIndex = this.blocks.length - 1;
      parseEls = elements;
    } else {
      const indexes = Array.from(dirty)
        .map((el) => known.get(el))
        .filter((i): i is number => i !== undefined);

      if (!indexes.length) return;
      firstIndex = Math.min(...indexes);
      lastIndex = Math.max(...indexes);
      parseEls = this.blocks.slice(firstIndex, lastIndex + 1).map((b) => b.el);
    }

    const focus =
      domSelection?.focusNode && this.root.contains(domSelection.focusNode)
        ? { node: domSelection.focusNode, offset: domSelection.focusOffset }
        : null;

    const parsed = this.parseElements(parseEls).content;
    const caretAt = focus ? this.parseElements(parseEls, focus).marker : null;
    const from = this.blockStart(firstIndex);
    const to = lastIndex >= 0 ? this.blockStart(lastIndex + 1) : from;
    const old = state.doc.slice(from, to).content;

    if (old.eq(parsed)) {
      this.render(state, false);

      return;
    }

    const { tr } = state;
    replaceMinimal(tr, from, to, old, parsed);

    if (caretAt !== null) {
      tr.setSelection(
        caret(
          nearestTextPos(tr.doc, Math.min(from + caretAt, tr.doc.content.size))
        )
      );
    }

    // Text composed under a stored mark takes it.
    if (composition && this.compositionMarks?.length) {
      const inserted = changedSpan(old, parsed);

      if (inserted) {
        for (const mark of this.compositionMarks) {
          tr.addMark(from + inserted.from, from + inserted.to, mark);
        }
      }
    }

    tr.setMeta("uiEvent", composition ? "composition" : "readback");

    // Force the re-render of these blocks: the DOM may hold foreign markup.
    for (let i = firstIndex; i <= lastIndex && i < this.blocks.length; i++) {
      const block = this.blocks[i];

      if (block) this.blocks[i] = { ...block, node: createNode("doc") };
    }

    if (rootDirty) {
      for (const el of elements) {
        if (!this.blocks.some((b) => b.el === el)) {
          el.remove();
        }
      }
    }

    this.engine.dispatch(tr);
  }

  /**
   * Parses rendered (or browser-edited) block elements back into blocks.
   * With `point`, a marker character goes in at that DOM point and its
   * model position is returned (where the caret is after read-back).
   */
  private parseElements(
    elements: readonly globalThis.Node[],
    point?: { node: globalThis.Node; offset: number }
  ) {
    const holder = this.doc.createElement("div");

    for (const el of elements) {
      const clone = el.cloneNode(true);
      holder.append(clone);

      if (point && (el === point.node || el.contains(point.node))) {
        insertMarker(el, clone, point);
      }
    }

    for (const el of Array.from(
      holder.querySelectorAll("[data-ow-placeholder]")
    )) {
      el.remove();
    }

    // Firefox and others add a lone <br> to emptied lines.
    for (const br of Array.from(holder.querySelectorAll("br"))) {
      const parent = br.parentElement;

      if (
        parent &&
        /^(P|LI|TD|TH|DIV)$/u.test(parent.nodeName) &&
        parent.childNodes.length === 1
      ) {
        br.remove();
      }
    }

    // Atom contents are their own (cards, images): only the wrapper counts.
    for (const atom of Array.from(
      holder.querySelectorAll("[data-composer-asset]")
    )) {
      atom.replaceChildren();
    }

    const { content } = parseDom(holder, {
      preserveWhitespace: true,
      storedImageSrc: () => true,
    });

    if (!point) return { content, marker: null };
    const index = flatten(content).indexOf(MARKER);

    return { content, marker: index === -1 ? null : index };
  }

  // -------------------------------------------------------------------------
  // Mouse, clipboard, drag and drop

  /** The image or card an event is on, if any. */
  private atomAt(event: MouseEvent) {
    if (isInsideControl(event.target)) return null;
    // SAFETY: a mouse event in the editor targets a node in it.
    let target = event.target as globalThis.Node | null;

    while (target && target !== this.root) {
      if (descs.get(target)?.kind === "atom") return target;
      target = target.parentNode;
    }

    return null;
  }

  private focusRoot() {
    if (this.doc.activeElement !== this.root) {
      this.root.focus({ preventScroll: true });
    }
  }

  private onMouseDown(event: MouseEvent) {
    const atom = this.atomAt(event);
    const pos = atom && this.posAtDom(atom, 0);
    this.pressedAtom = pos !== null && !this.options.readonly;

    if (pos !== null && !this.options.readonly) {
      // A click on an image or card selects it (dragging still works).
      this.engine.selectNode(pos);
      this.focusRoot();
    }
  }

  private onPaste(event: ClipboardEvent) {
    event.preventDefault();

    if (this.options.readonly || !event.clipboardData) return;
    this.flush();
    this.syncSelection();
    const data = event.clipboardData;
    const html = data.getData("text/html");
    const text = data.getData("text/plain");
    const plain = this.shiftHeld;
    this.shiftHeld = false;
    const { engine } = this;
    let files = Array.from(data.files ?? []);

    // A spreadsheet's picture of the pasted range is left out (§5.2).
    if (html && isSpreadsheetHtml(html)) {
      files = files.filter((file) => !file.type.startsWith("image/"));
    }

    const { state } = engine;

    const filter = {
      availableAssets: engine.availablePastedAssets,
      storedImageOwners: engine.openedStoredImageOwners,
    };

    const url =
      !state.selection.empty && state.selection.kind === "text"
        ? pastedUrl(text)
        : null;

    if (url && (!html || plain || stripTags(html).trim() === text.trim())) {
      engine.dispatch(linkSelectionTransaction(state, url));
    } else if (html && !plain) {
      const blocks = blocksFromHtml(html, filter);

      if (blocks.size) engine.dispatch(pasteTransaction(state, blocks));
    } else if (text) {
      const marks = Mark.removeType(state.activeMarks, "link");
      engine.dispatch(pasteTransaction(state, blocksFromText(text, marks)));
    }

    if (files.length) engine.files(files, null);
  }

  private onCopy(event: ClipboardEvent, cut: boolean) {
    this.flush();
    this.syncSelection();
    const content = copySelection(this.engine.state, this.engine.sentAssets());

    if (!content || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData("text/html", content.html);
    event.clipboardData.setData("text/plain", content.text);

    if (cut && !this.options.readonly) {
      this.engine.exec((state, dispatch) => {
        const { tr } = state;
        tr.deleteSelection();

        if (state.selection.kind === "all") {
          tr.replaceWith(
            0,
            tr.doc.content.size,
            createNode("paragraph")
          ).setSelection(caret(1));
        }

        dispatch?.(tr.setMeta("uiEvent", "cut"));

        return true;
      });
    }
  }

  private onDragStart(event: DragEvent) {
    if (!event.dataTransfer) return;
    this.flush();
    const { state } = this.engine;
    let { from } = state.selection;
    let { to } = state.selection;

    // SAFETY: a drag in the editor starts at a node in it.
    const desc = event.target
      ? descs.get(event.target as globalThis.Node)
      : undefined;

    if (desc?.kind === "atom") {
      // SAFETY: as above, the drag's target is a node.
      const pos = this.posAtDom(event.target as globalThis.Node, 0);

      if (pos === null) return;
      from = pos;
      to = pos + 1;
      this.engine.selectNode(pos);
    }

    if (from === to) return;
    const content = copySelection(this.engine.state, this.engine.sentAssets());
    event.dataTransfer.setData(OWN_MIME, `${from} ${to}`);

    if (content) {
      event.dataTransfer.setData("text/html", content.html);
      event.dataTransfer.setData("text/plain", content.text);
    }

    event.dataTransfer.effectAllowed = "copyMove";
  }

  private onDrop(event: DragEvent) {
    event.preventDefault();

    if (this.options.readonly || !event.dataTransfer) return;
    this.flush();
    const { engine } = this;
    const { state } = engine;

    const at =
      this.posAtPoint(event.clientX, event.clientY) ?? state.selection.from;

    const files = Array.from(event.dataTransfer.files ?? []);

    if (files.length) {
      engine.files(files, nearestTextPos(state.doc, at));

      return;
    }

    const own = event.dataTransfer.getData(OWN_MIME);
    const copy = isMac ? event.altKey : event.ctrlKey;

    if (own) {
      // SAFETY: onDragStart writes OWN_MIME as "<from> <to>".
      const [from, to] = own.split(" ").map(Number) as [number, number];

      if (at >= from && at <= to) return;
      const slice = state.doc.slice(from, to);
      const { tr } = state;

      if (!copy) tr.delete(from, to);
      const target = nearestTextPos(tr.doc, tr.mapping.map(at));

      const blocks =
        slice.openStart === 0 && slice.content.firstChild?.isInline
          ? Fragment.from(createNode("paragraph", null, slice.content))
          : new Slice(slice.content, 0, 0).content;

      tr.setSelection(caret(target));
      engine.dispatch(tr.setMeta("uiEvent", "drop"));
      engine.dispatch(
        pasteTransaction(engine.state, blocks).setMeta("uiEvent", "drop")
      );

      return;
    }

    const html = event.dataTransfer.getData("text/html");
    const text = event.dataTransfer.getData("text/plain");

    const filter = {
      availableAssets: engine.availablePastedAssets,
      storedImageOwners: engine.openedStoredImageOwners,
    };

    const blocks = html
      ? blocksFromHtml(html, filter)
      : text
        ? blocksFromText(text, Mark.none)
        : null;

    if (!blocks || !blocks.size) return;
    engine.dispatch(
      state.tr.setSelection(caret(nearestTextPos(state.doc, at)))
    );
    engine.dispatch(
      pasteTransaction(engine.state, blocks).setMeta("uiEvent", "drop")
    );
  }

  /** The model position under a point (drops), via caretPositionFromPoint / caretRangeFromPoint. */
  posAtPoint(x: number, y: number) {
    // SAFETY: both methods are optional: browsers have one or the other.
    const doc = this.doc as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number
      ) => { offsetNode: globalThis.Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };

    let node: globalThis.Node | null = null;
    let offset = 0;

    if (doc.caretPositionFromPoint) {
      const p = doc.caretPositionFromPoint(x, y);

      if (p) ({ offsetNode: node, offset } = p);
    } else if (doc.caretRangeFromPoint) {
      const r = doc.caretRangeFromPoint(x, y);

      if (r) ({ startContainer: node, startOffset: offset } = r);
    }

    if (!node || !this.root.contains(node)) return null;

    return this.posAtDom(node, offset);
  }
}

function hasAtomAt(state: EditorState | null, pos: number, node: Node) {
  if (!state || state.selection.kind !== "node") return false;

  return (
    state.selection.from >= pos && state.selection.from < pos + node.nodeSize
  );
}

function containsAtom(node: Node) {
  let found = false;
  node.descendants((child) => {
    if (child.type === "composerAsset") found = true;

    return !found;
  });

  return found;
}

function isInsideControl(target: EventTarget | null) {
  return (
    target instanceof Element && target.closest("[data-ow-control]") !== null
  );
}

function scrollParent(el: HTMLElement) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const style = getComputedStyle(p);

    if (
      /(auto|scroll)/u.test(style.overflowY) &&
      p.scrollHeight > p.clientHeight
    ) {
      return p;
    }
  }

  return null;
}

function stripTags(html: string) {
  return html
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&");
}

const MARKER = "\uE0FF";

/** Puts the marker into `clone` where `point` is in `original` (same shape). */
function insertMarker(
  original: globalThis.Node,
  clone: globalThis.Node,
  point: { node: globalThis.Node; offset: number }
) {
  const path: number[] = [];

  for (let n = point.node; n !== original;) {
    const parent = n.parentNode;

    if (!parent) throw new Error("The point isn't inside the original");
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, n));
    n = parent;
  }

  let target = clone;

  for (const i of path) {
    const child = target.childNodes[i];

    if (!child) throw new Error("The clone doesn't have the original's shape");
    target = child;
  }

  if (target.nodeType === 3) {
    // SAFETY: nodeType 3 is a Text node.
    const text = target as Text;
    text.data =
      text.data.slice(0, point.offset) + MARKER + text.data.slice(point.offset);
  } else if (descs.get(point.node)?.kind !== "atom") {
    const doc = target.ownerDocument;

    if (!doc) throw new Error("The clone isn't in a document");
    const marker = doc.createTextNode(MARKER);
    const before = target.childNodes[point.offset];

    if (before) before.before(marker);
    else target.appendChild(marker);
  }
}

/** Replaces `from..to` (holding `old`) with `next`, touching only what differs. */
function replaceMinimal(
  tr: Transaction,
  from: number,
  to: number,
  old: Fragment,
  next: Fragment
) {
  const span = changedSpan(old, next);

  if (span) {
    try {
      const oldEnd = old.size - (next.size - span.to);
      const doc = createNode("doc", null, next);
      const slice = doc.slice(span.from, span.to);
      const trial = tr.doc.replace(from + span.from, from + oldEnd, slice);

      if (trial.slice(from, from + next.size).content.eq(next)) {
        tr.replace(from + span.from, from + oldEnd, slice);

        return;
      }
    } catch {
      // Fall through to replacing the whole range.
    }
  }

  tr.replaceWith(from, to, next);
}

/** Flattens content to one character per position, so prefix/suffix diffs give model ranges. */
function flatten(fragment: Fragment) {
  let out = "";

  const walk = (f: Fragment) =>
    f.forEach((node) => {
      if (node instanceof TextNode) out += node.text;
      else if (node.isLeaf) {
        out += String.fromCharCode(0xe3_00 + node.type.length);
      } else {
        out += String.fromCharCode(0xe1_00 + node.type.length);
        walk(node.content);
        out += String.fromCharCode(0xe2_00 + node.type.length);
      }
    });

  walk(fragment);

  return out;
}

/** The changed span in `next` (positions within it) compared with `old`. */
function changedSpan(old: Fragment, next: Fragment) {
  const a = flatten(old);
  const b = flatten(next);

  if (a.length !== old.size || b.length !== next.size) return null;
  let start = 0;

  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;

  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  return { from: start, to: endB };
}

export { NodeSelection };
