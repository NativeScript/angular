/**
 * The latest class of each app component, keyed `<module id>#<class name>`. Under HMR
 * the dev server appends a registration to every module that defines a component
 * (`hmr/component-registry-plugin.ts`), so a re-evaluated module replaces its entries.
 * Lives on a global symbol: the registering modules don't import this runtime.
 */
export const COMPONENT_REGISTRY_SYMBOL = Symbol.for('@nativescript/vite-angular:components');

type Registry = Map<string, unknown>;

function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (g[COMPONENT_REGISTRY_SYMBOL] ??= new Map());
}

/** The registry key of a component class, if its module registered it. */
export function componentKey(component: unknown): string | undefined {
  for (const [key, value] of registry()) {
    if (value === component) {
      return key;
    }
  }
  return undefined;
}

/** The latest class registered under `key`. */
export function latestComponent<T>(key: string | undefined): T | undefined {
  return key === undefined ? undefined : (registry().get(key) as T | undefined);
}
