import { ɵpublishNonCoreGlobalUtil as publishNonCoreGlobalUtil } from '@angular/core';
import { View, ViewBase } from '@nativescript/core';
import { NgView } from './views';
import { getRootViews } from './window';

/** A node of the tree Angular DevTools reads through `ng.getComponentForest()`. */
export interface ComponentForestNode {
  children: ComponentForestNode[];
  component: { instance: object; name: string; isElement: false } | null;
  directives: { instance: object; name: string }[];
  tagName: string;
  nativeElement: View;
  controlFlowBlock: null;
  static: false;
}

interface NgDebugApi {
  getComponent(view: View): object | null;
  getDirectives(view: View): object[];
  getOwningComponent(view: View): object | null;
  getHostElement(component: object): unknown;
  getDirectiveMetadata?(instance: object): { name?: string } | null;
}

/**
 * The Angular components and directives on screen, as a tree per window root view and per open
 * modal. Views no component or directive sits on are left out, their children moved up.
 */
export function getComponentForest(): ComponentForestNode[] {
  const ng = (globalThis as { ng?: Partial<NgDebugApi> }).ng;
  if (!ng?.getComponent || !ng.getDirectives || !ng.getOwningComponent || !ng.getHostElement) {
    return [];
  }
  const forest: ComponentForestNode[] = [];
  const visited = new Set<View>();
  withDomGlobals(() => {
    for (const root of getRootViews()) {
      forest.push(...collectRoot(ng as NgDebugApi, root, visited));
    }
  });
  return forest;
}

/** @internal */
export function publishComponentForest() {
  // Typed to the router's utils only; Angular DevTools looks this one up by name.
  (publishNonCoreGlobalUtil as (name: string, fn: unknown) => void)('getComponentForest', getComponentForest);
}

// A root view is often a component's first native view, as with the application root or a legacy
// modal, so the hosts of the components it belongs to sit outside the view tree.
function collectRoot(ng: NgDebugApi, root: View, visited: Set<View>): ComponentForestNode[] {
  let nodes: ComponentForestNode[] = [];
  collect(ng, root, nodes, visited);
  let host: unknown = root;
  for (let owner = ng.getOwningComponent(root); owner; owner = ng.getOwningComponent(host as View)) {
    host = ng.getHostElement(owner);
    if (!(host instanceof View) || visited.has(host)) {
      break;
    }
    visited.add(host);
    nodes = [{ ...describe(ng, host, owner), children: nodes }];
  }
  return nodes;
}

function collect(ng: NgDebugApi, view: View, siblings: ComponentForestNode[], visited: Set<View>) {
  if (visited.has(view)) {
    return;
  }
  visited.add(view);
  const component = ng.getComponent(view);
  const node = component || ng.getDirectives(view).length ? describe(ng, view, component) : null;
  if (node) {
    siblings.push(node);
  }
  const target = node ? node.children : siblings;
  view.eachChildView((child) => {
    collect(ng, child, target, visited);
    return true;
  });
}

function describe(ng: NgDebugApi, view: View, component: object | null): ComponentForestNode {
  return {
    children: [],
    component: component
      ? {
          instance: component,
          name: ng.getDirectiveMetadata?.(component)?.name ?? component.constructor.name,
          isElement: false,
        }
      : null,
    directives: ng.getDirectives(view).map((instance) => ({ instance, name: instance.constructor.name })),
    tagName: (view as NgView).nodeName ?? view.typeName,
    nativeElement: view,
    controlFlowBlock: null,
    static: false,
  };
}

function instanceOf(type: unknown, value: unknown) {
  return typeof type === 'function' && value instanceof type;
}

// In dev mode `ng.getComponent` asserts `node instanceof Node` and `ng.getDirectives` tests
// `node instanceof Text`. Neither is a DOM global NativeScript views can satisfy.
function withDomGlobals(fn: () => void) {
  const g = globalThis as Record<string, unknown>;
  const saved = (['Node', 'Text'] as const).map((name) => [name, Object.getOwnPropertyDescriptor(g, name)] as const);
  const node = g.Node;
  const text = g.Text;
  g.Node = {
    [Symbol.hasInstance]: (value: unknown) => value instanceof ViewBase || instanceOf(node, value),
  };
  g.Text = { [Symbol.hasInstance]: (value: unknown) => instanceOf(text, value) };
  try {
    fn();
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) {
        Object.defineProperty(g, name, descriptor);
      } else {
        delete g[name];
      }
    }
  }
}
