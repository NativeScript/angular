import { PRIMARY_OUTLET, Route, Routes, UrlSegmentGroup, UrlTree, ɵEmptyOutletComponent } from '@angular/router';
import type { StackNavigationExtras } from './model';

/**
 * Named outlets in a URL address other stacks: a stack only ever handles the primary outlets of a
 * URL itself, and hands each named outlet to the stack of that name. In a URL a stack is written as
 * its name, optionally followed by {@link STACK_ID_SEPARATOR} and its id, which picks one instance
 * when several stacks share the name.
 */
export const STACK_ID_SEPARATOR = '~';

/** A part of a URL addressed to another stack. */
export interface OutletPart {
  /** The outlet as written in the URL. */
  readonly key: string;
  readonly name: string | null;
  readonly id: string | null;
  /** Written at the root of the URL, rather than below one of its segments. */
  readonly atRoot: boolean;
  /** The URL the addressed stack navigates to. */
  readonly url: UrlTree;
  /** Options for that navigation. */
  readonly extras?: StackNavigationExtras;
}

/** Gives each part the options `extras.outletExtras` has for it, by outlet key first, then by name. */
export function withOutletExtras(parts: OutletPart[], extras: StackNavigationExtras | undefined): OutletPart[] {
  const byOutlet = extras?.outletExtras;
  if (!byOutlet) {
    return parts;
  }
  return parts.map((part) => {
    const own = byOutlet[part.key] ?? (part.name !== null ? byOutlet[part.name] : undefined);
    return own ? { ...part, extras: own } : part;
  });
}

export function parseOutletKey(key: string): { name: string | null; id: string | null } {
  const separator = key.lastIndexOf(STACK_ID_SEPARATOR);
  if (separator < 0) {
    return { name: key, id: null };
  }
  return { name: separator > 0 ? key.slice(0, separator) : null, id: key.slice(separator + 1) || null };
}

export function outletKey(stack: { readonly name: string | null; readonly id: string }): string {
  return `${stack.name ?? ''}${STACK_ID_SEPARATOR}${stack.id}`;
}

function copy(group: UrlSegmentGroup): UrlSegmentGroup {
  const children: Record<string, UrlSegmentGroup> = {};
  for (const [outlet, child] of Object.entries(group.children)) {
    children[outlet] = copy(child);
  }
  return new UrlSegmentGroup([...group.segments], children);
}

function primaryOnly(group: UrlSegmentGroup, atRoot: boolean, parts: OutletPart[]): UrlSegmentGroup {
  const children: Record<string, UrlSegmentGroup> = {};
  for (const [outlet, child] of Object.entries(group.children)) {
    if (outlet === PRIMARY_OUTLET) {
      children[outlet] = primaryOnly(child, false, parts);
    } else {
      const { name, id } = parseOutletKey(outlet);
      const url = new UrlTree(new UrlSegmentGroup([], { [PRIMARY_OUTLET]: copy(child) }));
      parts.push({ key: outlet, name, id, atRoot, url });
    }
  }
  return new UrlSegmentGroup([...group.segments], children);
}

/** Splits `tree` into the URL its own stack handles and the parts addressed to other stacks. */
export function splitOutlets(tree: UrlTree): { own: UrlTree; parts: OutletPart[] } {
  const parts: OutletPart[] = [];
  const root = primaryOnly(tree.root, true, parts);
  return { own: new UrlTree(root, tree.queryParams, tree.fragment), parts };
}

/**
 * Adds the URLs of other stacks to `own` as named outlets: `below` under the URL's first segment
 * group, `atRoot` at its root. A stack with an empty URL is left out.
 */
export function composeOutlets(
  own: UrlTree,
  below: ReadonlyArray<{ key: string; url: UrlTree }>,
  atRoot: ReadonlyArray<{ key: string; url: UrlTree }> = [],
): UrlTree {
  if (below.length === 0 && atRoot.length === 0) {
    return own;
  }
  const rootChildren: Record<string, UrlSegmentGroup> = {};
  for (const [outlet, child] of Object.entries(own.root.children)) {
    rootChildren[outlet] = copy(child);
  }
  const attach = (target: Record<string, UrlSegmentGroup>, parts: ReadonlyArray<{ key: string; url: UrlTree }>) => {
    for (const { key, url } of parts) {
      const group = url.root.children[PRIMARY_OUTLET];
      if (group) {
        target[key] = copy(group);
      }
    }
  };
  const page = rootChildren[PRIMARY_OUTLET];
  if (page) {
    const children: Record<string, UrlSegmentGroup> = {};
    for (const [outlet, child] of Object.entries(page.children)) {
      children[outlet] = child;
    }
    attach(children, below);
    rootChildren[PRIMARY_OUTLET] = new UrlSegmentGroup(page.segments, children);
  } else {
    attach(rootChildren, below);
  }
  attach(rootChildren, atRoot);
  return new UrlTree(new UrlSegmentGroup([], rootChildren), own.queryParams, own.fragment);
}

/**
 * The routes of `config` declared for the outlet `name`, as the primary routes of a stack of that
 * name. Angular's stand-in component for component-less named routes is dropped: inside the stack
 * the route is primary, and a stand-in would only add a page that shows nothing of its own.
 */
export function outletRoutes(config: Routes | undefined, name: string): Routes | undefined {
  const declared = (config ?? []).filter((route) => route.outlet === name).map(asPrimary);
  return declared.length > 0 ? declared : undefined;
}

function asPrimary(route: Route): Route {
  const { outlet: _outlet, ...primary } = route;
  if (primary.component === ɵEmptyOutletComponent) {
    delete primary.component;
  }
  return primary;
}
