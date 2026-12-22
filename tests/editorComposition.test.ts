import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { preserveCompositionRow } from "../apps/web/src/jance/viewers/editorComposition.ts";

// WebKit can replace a keyed row with a bare <br> between beforeinput and
// input. Pierre's WeakMap needs the original node, not a lookalike.
function fixture(t: TestContext) {
  const host = new EventTarget();
  const next = {};
  let caret: unknown[] | undefined;
  const column = {
    isConnected:true, matches:() => true, firstChild:null as object | null,
    ownerDocument:{ getSelection:() => ({ collapse:(...args: unknown[]) => { caret = args; } }) },
  };
  class Row {
    parentElement = column;
    parentNode: object | null = column;
    previousSibling = null;
    nextSibling = next;
    child: unknown = "zhong";
    closest() { return this; }
    replaceChildren(child: object) { this.child = child; }
  }
  class Break {
    parentNode = column;
    nextSibling = next;
    replaceWith(node: Row) { column.firstChild = node; node.parentNode = column; }
  }
  for (const [key, value] of Object.entries({ Element:Row, HTMLBRElement:Break })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable:true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key));
  }
  const row = new Row();
  column.firstChild = row;
  const br = new Break();
  const dispose = preserveCompositionRow(host as HTMLElement);
  const before = (inputType = "deleteCompositionText") => host.dispatchEvent(Object.assign(new Event("beforeinput"), {
    inputType, getTargetRanges:() => [{ startContainer:{ parentElement:row } }],
  }));
  const replace = () => { row.parentNode = null; column.firstChild = br; };
  return { before, replace, dispose, row, column, br, caret:() => caret, fire:(name: string) => host.dispatchEvent(new Event(name)) };
}

test("IME commit or cancellation restores the exact keyed row before reconciliation", t => {
  for (const event of ["input", "compositionend"]) {
    const f = fixture(t);
    f.before();
    f.replace();
    f.fire(event);
    assert.equal(f.column.firstChild, f.row);
    assert.equal(f.row.child, f.br);
    assert.deepEqual(f.caret(), [f.row, 0]);
    f.dispose();
  }
});

test("normal input, surviving rows, changed neighbors and unmounted editors are untouched", t => {
  for (const scenario of ["ordinary", "surviving", "changed", "unmounted"]) {
    const f = fixture(t);
    f.before(scenario === "ordinary" ? "insertText" : "deleteCompositionText");
    if (scenario !== "surviving") f.replace();
    if (scenario === "changed") f.br.nextSibling = {};
    if (scenario === "unmounted") f.dispose();
    f.fire("input");
    f.fire("compositionend");
    assert.equal(f.caret(), undefined, scenario);
    assert.equal(f.row.child, "zhong");
    f.dispose();
  }
});
