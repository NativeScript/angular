import { addTaggedAdditionalCSS, removeTaggedAdditionalCSS } from '@nativescript/core';
import { NativeScriptDebug } from './trace';
import { restyleRootViews } from './window';

/** Resolves to the CSS text of an external runtime stylesheet URL. */
export type ExternalStyleLoader = (url: string) => Promise<string>;

/** The external stylesheets of one component, applied under their own CSS tag. */
export interface ExternalStyleSheets {
  readonly urls: readonly string[];
  readonly tag: string | number;
  readonly transform: (css: string) => string;
  generation: number;
  removed: boolean;
}

let loader: ExternalStyleLoader | null = null;
const live = new Set<ExternalStyleSheets>();
let warnedNoLoader = false;

export function setExternalStyleLoader(value: ExternalStyleLoader | null): void {
  loader = value;
}

/**
 * Applies a component's external runtime styles (`RendererType2.getExternalStyles`) under
 * `tag`. Dev servers emit these instead of inline styles so they can update them; there is
 * no `<link>` on NativeScript, so they are loaded through the integration's loader.
 */
export function addExternalStyles(
  urls: Iterable<string> | null | undefined,
  tag: string | number,
  transform: (css: string) => string,
): ExternalStyleSheets | null {
  const list = Array.from(urls ?? []);
  if (!list.length) {
    return null;
  }
  const sheets: ExternalStyleSheets = { urls: list, tag, transform, generation: 0, removed: false };
  live.add(sheets);
  load(sheets);
  return sheets;
}

export function removeExternalStyles(sheets: ExternalStyleSheets | null | undefined): void {
  if (!sheets || sheets.removed) {
    return;
  }
  sheets.removed = true;
  live.delete(sheets);
  removeTaggedAdditionalCSS(sheets.tag);
}

/** Loads again every live stylesheet set with a URL that `matches` accepts; all of them when omitted. */
export function reloadExternalStyles(matches?: (url: string) => boolean): void {
  live.forEach((sheets) => {
    if (!matches || sheets.urls.some(matches)) {
      load(sheets);
    }
  });
}

function load(sheets: ExternalStyleSheets): void {
  if (!loader) {
    if (!warnedNoLoader) {
      warnedNoLoader = true;
      console.warn(
        `[@nativescript/angular] Components declare external runtime styles (${sheets.urls[0]}), but no loader is set, so those styles are not applied. The dev server integration sets one with nsng.setExternalStyleLoader().`,
      );
    }
    return;
  }
  const current = loader;
  // A reload that finishes after a newer one started must not overwrite its result.
  const generation = ++sheets.generation;
  Promise.all(sheets.urls.map((url) => current(url)))
    .then((css) => {
      if (sheets.removed || sheets.generation !== generation) {
        return;
      }
      removeTaggedAdditionalCSS(sheets.tag);
      css.forEach((text) => addTaggedAdditionalCSS(sheets.transform(text), sheets.tag));
      restyleRootViews();
    })
    .catch((err) =>
      NativeScriptDebug.rendererError(`Failed to load external styles ${sheets.urls.join(', ')}: ${err}`),
    );
}
