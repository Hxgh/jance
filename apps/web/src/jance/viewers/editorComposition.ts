// WKWebView deletes the marked text before committing (or cancelling) an IME
// candidate. On an empty line it can replace Pierre's entire keyed row with
// a bare <br>. Restore that exact node before Pierre handles compositionend.
export function preserveCompositionRow(host: HTMLElement) {
  let restore: (() => void) | undefined;
  function beforeInput(event: InputEvent) {
    restore = undefined;
    if (event.inputType !== "deleteCompositionText") return;
    const start = event.getTargetRanges()[0]?.startContainer;
    const line = (start instanceof Element ? start : start?.parentElement)?.closest("[data-line]");
    const column = line?.parentElement;
    if (!line || !column?.matches('[data-content][contenteditable="true"]')) return;
    const previous = line.previousSibling;
    const next = line.nextSibling;
    restore = () => {
      if (line.parentNode || !column.isConnected) return;
      const br = previous ? previous.nextSibling : column.firstChild;
      if (!(br instanceof HTMLBRElement) || br.parentNode !== column || br.nextSibling !== next) return;
      br.replaceWith(line);
      line.replaceChildren(br);
      column.ownerDocument.getSelection()?.collapse(line, 0);
    };
  }
  function repair() {
    const callback = restore;
    restore = undefined;
    callback?.();
  }
  host.addEventListener("beforeinput", beforeInput, true);
  host.addEventListener("input", repair, true);
  host.addEventListener("compositionend", repair, true);
  return () => {
    restore = undefined;
    host.removeEventListener("beforeinput", beforeInput, true);
    host.removeEventListener("input", repair, true);
    host.removeEventListener("compositionend", repair, true);
  };
}
