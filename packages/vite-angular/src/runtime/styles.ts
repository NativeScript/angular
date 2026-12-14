import type { NativeScriptAngularDevApi } from '@nativescript/angular';
import { Http } from '@nativescript/core';
import { hmrWarn } from './log.js';

interface CssUpdate {
  type: string;
  path: string;
  timestamp?: number;
}

interface HotContext {
  on(event: 'vite:beforeUpdate', cb: (payload: { updates?: CssUpdate[] }) => void): void;
}

// A variable, so neither the dependency optimizer nor Vite's import analysis resolves it at build time.
const VITE_CLIENT = '/@vite/client';
const HOT_OWNER = '/@id/@nativescript/vite-angular/runtime';

/** Origin of the dev server this module was served from, or null outside one. */
export function devServerOrigin(moduleUrl: string): string | null {
  try {
    const url = new URL(moduleUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Loads Angular's external runtime stylesheets from the dev server. Analog serves them for
 * in-place component HMR; on the web each becomes a `<link>`, which NativeScript has none of.
 */
export class ExternalStylesheets {
  /** Timestamp of the last `css-update` per path, so a reload bypasses every cache, as Vite's client does. */
  private readonly stamps = new Map<string, number>();

  constructor(
    private readonly origin: string,
    private readonly request: (url: string) => Promise<string> = requestCss,
  ) {}

  load = (url: string): Promise<string> => {
    const target = new URL(url, this.origin);
    const stamp = this.stamps.get(target.pathname);
    if (stamp !== undefined) {
      target.searchParams.set('t', String(stamp));
    }
    return this.request(target.href);
  };

  /** Reloads the stylesheets a Vite update changed. */
  applyUpdates(api: NativeScriptAngularDevApi, updates: readonly CssUpdate[] | undefined): void {
    const changed = new Set<string>();
    for (const update of updates ?? []) {
      if (update.type !== 'css-update') {
        continue;
      }
      const path = new URL(update.path, this.origin).pathname;
      this.stamps.set(path, update.timestamp ?? Date.now());
      changed.add(path);
    }
    if (changed.size) {
      api.reloadExternalStyles((url) => changed.has(new URL(url, this.origin).pathname));
    }
  }
}

/** `Accept: text/css` is what a `<link>` sends; Vite otherwise answers a `.css` URL with a JS module. */
function requestCss(url: string): Promise<string> {
  return Http.request({ url, method: 'GET', headers: { Accept: 'text/css' } }).then((response) => {
    if (response.statusCode >= 400) {
      throw new Error(`HTTP ${response.statusCode} for ${url}`);
    }
    return response.content?.toString() ?? '';
  });
}

/** Sets the external style loader on `nsng` and reloads stylesheets on Vite's `css-update`. */
export function installExternalStyles(
  api: NativeScriptAngularDevApi,
  moduleUrl: string,
  loadClient: () => Promise<{ createHotContext(owner: string): HotContext }> = () =>
    import(/* @vite-ignore */ VITE_CLIENT),
): void {
  const origin = devServerOrigin(moduleUrl);
  if (!origin) {
    hmrWarn(`Not served from a dev server (${moduleUrl}); component styles that Analog externalizes will not load.`);
    return;
  }
  if (typeof api.setExternalStyleLoader !== 'function') {
    hmrWarn(
      'This @nativescript/angular cannot load external component styles; update it to match @nativescript/vite-angular.',
    );
    return;
  }
  const sheets = new ExternalStylesheets(origin);
  api.setExternalStyleLoader(sheets.load);
  loadClient()
    .then((client) =>
      client
        .createHotContext(HOT_OWNER)
        .on('vite:beforeUpdate', (payload) => sheets.applyUpdates(api, payload?.updates)),
    )
    .catch((error) => hmrWarn('Could not listen for stylesheet updates; style edits need an app restart.', error));
}
