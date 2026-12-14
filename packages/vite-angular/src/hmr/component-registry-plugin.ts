import type { Plugin } from 'vite';

// Keep in step with `runtime/component-registry.ts`.
const REGISTRY_SYMBOL = '@nativescript/vite-angular:components';
const KEYS_SYMBOL = '@nativescript/vite-angular:component-keys';
const DEFINE_COMPONENT_RE = /ɵɵdefineComponent\(\s*\{\s*type:\s*([A-Za-z_$][\w$]*)/g;

/** Component classes an Angular-compiled module defines, in order of appearance. */
export function definedComponentClasses(code: string): string[] {
  return [...new Set(Array.from(code.matchAll(DEFINE_COMPONENT_RE), (match) => match[1]))];
}

/** Code that registers each class under `<module id>#<class name>` when the module evaluates under HMR. */
export function componentRegistrationCode(moduleId: string, classNames: readonly string[]): string {
  if (!classNames.length) {
    return '';
  }
  const entries = classNames
    .map((name) => {
      const key = JSON.stringify(`${moduleId}#${name}`);
      return `if (typeof ${name} !== 'undefined') { __nsComponents.set(${key}, ${name}); __nsComponentKeys.set(${name}, ${key}); }`;
    })
    .join(' ');
  return (
    `\nif (import.meta.hot) { const __nsComponents = (globalThis[Symbol.for(${JSON.stringify(REGISTRY_SYMBOL)})] ??= new Map()); ` +
    `const __nsComponentKeys = (globalThis[Symbol.for(${JSON.stringify(KEYS_SYMBOL)})] ??= new WeakMap()); ${entries} }\n`
  );
}

/**
 * Dev server, HMR only: lets the device runtime find the class a re-evaluated module
 * defines for a component it held before the edit (a dialog reopened after a reboot).
 */
export function angularComponentRegistryPlugin(): Plugin {
  return {
    name: 'ns-angular-component-registry',
    apply: 'serve',
    enforce: 'post',
    transform(code, id) {
      const file = id.split('?', 1)[0];
      if (!file.endsWith('.ts') || file.endsWith('.d.ts') || file.includes('/node_modules/')) {
        return null;
      }
      const registration = componentRegistrationCode(file, definedComponentClasses(code));
      return registration ? { code: code + registration, map: null } : null;
    },
  };
}
