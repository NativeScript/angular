/**
 * Templates compiled with `enableTemplateSourceLocations` call `hasAttribute` on every element.
 * The boot module gives `ViewBase` one, but `registerElement` accepts any class, so each element
 * `@nativescript/angular`'s `ViewUtil.createView` returns gets one when it has none.
 */
const PATCHED = Symbol.for('@nativescript/vite-angular:createView.hasAttribute');

type CreateView = ((this: unknown, ...args: unknown[]) => unknown) & { [PATCHED]?: true };

function hasAttribute(this: Record<string, unknown>, name: string): boolean {
  return this[name] != null;
}

/** `viewUtilModule` is `@nativescript/angular`'s `ɵViewUtil`; anything without `ViewUtil.prototype.createView` is left alone. */
export function giveCreatedElementsHasAttribute(viewUtilModule: unknown): void {
  const proto = (viewUtilModule as { ViewUtil?: { prototype?: { createView?: CreateView } } } | undefined)?.ViewUtil
    ?.prototype;
  const createView = proto?.createView;
  if (!proto || typeof createView !== 'function' || createView[PATCHED]) {
    return;
  }
  const patched: CreateView = function (this: unknown, ...args: unknown[]) {
    const node = createView.apply(this, args) as { hasAttribute?: unknown } | null | undefined;
    if (node != null && typeof node.hasAttribute !== 'function') {
      Object.defineProperty(node, 'hasAttribute', { configurable: true, writable: true, value: hasAttribute });
    }
    return node;
  };
  patched[PATCHED] = true;
  proto.createView = patched;
}
