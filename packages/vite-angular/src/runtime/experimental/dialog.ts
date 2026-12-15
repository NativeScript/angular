import { type Type, ɵgetComponentDef as getComponentDef } from '@angular/core';
import type { View } from '@nativescript/core';
import { NativeDialog, type NativeDialogConfig } from '@nativescript/angular';
import { hmrLog, hmrWarn } from '../log.js';
import type { HmrRebootHook } from '../reboot.js';
import { MODULE_URL_ENDPOINT } from './module-url.js';

export interface PreservedDialog {
  component: Type<unknown>;
  /** Where `component` is declared, from its debug info: how its edited class is found after the reboot. */
  source: { filePath: string; className: string } | undefined;
  config: NativeDialogConfig;
}

const ROOT_VIEW_WAIT_MS = 1000;

// Module state, per window: kept until a rebooted app reopens the dialogs, so failed reboots keep them.
const pending = new Map<string, PreservedDialog[]>();

/** Reopens the component dialogs each window of a rebooted app had open, with their edited classes. */
export const dialogRestoration: HmrRebootHook = {
  name: 'dialog restoration',
  capture: ({ key, injector }) => void captureDialogs(key, injector.get(NativeDialog, null)),
  restore: ({ key, injector, rootView }) => restoreDialogs(key, () => injector.get(NativeDialog), rootView),
};

/** Saves the component dialogs open in the window's app, to reopen them after the reboot. */
export function captureDialogs(key: string, dialog: Pick<NativeDialog, 'openDialogs'> | null): PreservedDialog[] {
  const dialogs: PreservedDialog[] = [];
  for (const ref of dialog?.openDialogs ?? []) {
    const component = (ref.componentInstance as object | null | undefined)?.constructor as Type<unknown> | undefined;
    // Template dialogs have no component instance to reopen.
    if (!component || component === Object) {
      continue;
    }
    // Absent before @nativescript/angular 22.2, which the peer range still admits.
    const config = ref.config as NativeDialogConfig | undefined;
    if (!config) {
      hmrWarn(`Cannot reopen dialog ${component.name}: update @nativescript/angular to 22.2 or later.`);
      continue;
    }
    dialogs.push({ component, source: sourceOf(component), config });
  }
  // A reboot before the last one reopened its dialogs keeps them.
  if (dialogs.length || !pending.has(key)) {
    pending.set(key, dialogs);
  }
  return pending.get(key) ?? [];
}

/** Reopens the window's saved dialogs once its root view loaded. */
export async function restoreDialogs(
  key: string,
  dialog: () => Pick<NativeDialog, 'open'>,
  rootView: () => View | null | undefined,
  load: ModuleLoader = loadServedModule,
): Promise<void> {
  const dialogs = pending.get(key);
  pending.delete(key);
  if (!dialogs?.length) {
    return;
  }
  const classes = await Promise.all(dialogs.map((preserved) => latestClass(preserved, load)));
  if (!(await whenLoaded(rootView))) {
    hmrWarn('Could not reopen the dialogs: the root view never loaded.');
    return;
  }
  dialogs.forEach(({ component, config }, i) => {
    try {
      // The original view container and injector were destroyed with the previous app.
      dialog().open(classes[i], {
        ...config,
        viewContainerRef: undefined,
        injector: undefined,
        renderIn: 'root',
        nativeOptions: { ...config.nativeOptions, animated: false },
      });
      hmrLog(`reopened dialog ${component.name}`);
    } catch (error) {
      hmrWarn(`Could not reopen dialog ${component.name}.`, error);
    }
  });
}

function sourceOf(component: Type<unknown>): PreservedDialog['source'] {
  const info = getComponentDef(component)?.debugInfo;
  return info?.filePath ? { filePath: info.filePath, className: info.className } : undefined;
}

/** Imports a source file's module as the app imports it now. */
export type ModuleLoader = (filePath: string) => Promise<Record<string, unknown>>;

/**
 * Imports the module under the URL the dev server serves it under now, which is the URL the
 * rebooted app imports it with, so both share one instance.
 */
export const loadServedModule: ModuleLoader = async (filePath) =>
  import(/* @vite-ignore */ await servedModuleUrl(filePath));

export async function servedModuleUrl(filePath: string): Promise<string> {
  const lookup = new URL(`${MODULE_URL_ENDPOINT}?file=${encodeURIComponent(filePath)}`, import.meta.url).href;
  const response = await fetch(lookup);
  if (!response.ok) {
    throw new Error(`${lookup} answered ${response.status}`);
  }
  const { url } = (await response.json()) as { url: string };
  return new URL(url, import.meta.url).href;
}

/** The class a dialog's component has after the reboot, or the one it was opened with, which predates an edit of its module. */
async function latestClass({ component, source }: PreservedDialog, load: ModuleLoader): Promise<Type<unknown>> {
  if (!source) {
    hmrWarn(`Reopening dialog ${component.name} with its class from before the reboot: it has no debug info.`);
    return component;
  }
  try {
    const latest = (await load(source.filePath))[source.className];
    if (typeof latest !== 'function') {
      throw new Error(`${source.filePath} does not export ${source.className}`);
    }
    return latest as Type<unknown>;
  } catch (error) {
    hmrWarn(`Reopening dialog ${component.name} with its class from before the reboot.`, error);
    return component;
  }
}

function whenLoaded(rootView: () => View | null | undefined): Promise<boolean> {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (rootView()?.isLoaded) {
        // Let the new root finish attaching before presenting on top of it.
        setTimeout(() => resolve(true));
      } else if (Date.now() - started < ROOT_VIEW_WAIT_MS) {
        setTimeout(check, 16);
      } else {
        resolve(false);
      }
    };
    check();
  });
}
