import { InjectionToken } from '@angular/core';
import { IDevice, Page, View } from '@nativescript/core';

export const APP_ROOT_VIEW = new InjectionToken<View>('NativeScriptAppRootView');
export const NATIVESCRIPT_ROOT_MODULE_ID = new InjectionToken<string | number>('NativeScriptRootModuleId');

export const START_PATH = new InjectionToken<Promise<string> | string>('NativeScriptStartPath');
export const ENABLE_REUSABE_VIEWS = new InjectionToken<boolean>('NativeScriptEnableReusableViews', {
  providedIn: 'root',
  factory: () => false,
});
export const WRAP_CD_IN_TRANSACTION = new InjectionToken<boolean>('NativeScriptWrapChangeDetectionInTransaction', {
  providedIn: 'root',
  factory: () => false,
});
/**
 * Base URL that Angular's external runtime styles (relative `.css` URLs, emitted by
 * dev servers for component style HMR) are resolved against — the role
 * `document.baseURI` plays on the web. Defaults to the origin this package was
 * served from when that is an http(s) dev server; `null` otherwise.
 */
export const NATIVESCRIPT_STYLE_BASE_URL = new InjectionToken<string | null>('NativeScriptStyleBaseUrl', {
  providedIn: 'root',
  factory: () => {
    // Literal `import.meta.hot` condition: webpack folds it to `if (false) {}` and drops the
    // body, so its build-time `file://` value of `import.meta.url` never lands in a bundle.
    if ((import.meta as ImportMeta & { hot?: unknown }).hot) {
      try {
        // Not `new URL(x, import.meta.url)`: webpack turns that form into an asset import.
        const moduleUrl = new URL(import.meta.url);
        return moduleUrl.protocol === 'http:' || moduleUrl.protocol === 'https:' ? moduleUrl.origin : null;
      } catch {
        // Not a URL, so no origin to resolve against.
      }
    }
    return null;
  },
});

/**
 * Carries state across a dev-server HMR reboot of the app: `save()` runs in the
 * old app before it is destroyed, `restore()` in the new app once it has
 * rendered its initial navigation (or is stable, without a router). Requests
 * may still be in flight. A snapshot is restored only into a participant with
 * the same `key` and `version`. A participant that cannot restore its state may
 * call `requestNativeScriptAppRestart`.
 */
export interface NativeScriptHmrParticipant {
  key: string;
  version?: number;
  save(): unknown;
  restore(state: unknown): void | Promise<void>;
}

/**
 * Multi-provider of {@link NativeScriptHmrParticipant}s, read from the app's root injector.
 */
export const NATIVESCRIPT_HMR_PARTICIPANTS = new InjectionToken<NativeScriptHmrParticipant[]>(
  'NativeScriptHmrParticipants',
);

export type PageFactory = (options: PageFactoryOptions) => Page;
export interface PageFactoryOptions {
  isBootstrap?: boolean;
  isLivesync?: boolean;
  isModal?: boolean;
  isNavigation?: boolean;
  componentType?: any;
}

export const DISABLE_ROOT_VIEW_HANDLING = new InjectionToken<boolean>('NativeScriptDisableRootViewHandling');
export const DEVICE = new InjectionToken<IDevice>('NativeScriptDevice');
export const PAGE_FACTORY = new InjectionToken<PageFactory>('NativeScriptPageFactory');
export const defaultPageFactory: PageFactory = function (_opts: PageFactoryOptions) {
  return new Page();
};

export const PREVENT_CHANGE_EVENTS_DURING_CD = new InjectionToken<boolean>('NativeScriptPreventChangeEventsDuringCd');
export const PREVENT_SPECIFIC_EVENTS_DURING_CD = new InjectionToken<string[]>(
  'NativeScriptPreventSpecificEventsDuringCd',
);
