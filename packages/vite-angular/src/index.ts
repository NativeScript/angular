/**
 * `@nativescript/vite-angular` — the Angular flavor for `@nativescript/vite` (Node, Vite config side).
 * Importing it registers the flavor; `angularConfig` builds the app's Vite config.
 */
import './flavor.js';

export { angularConfig, type AngularFileReplacement, type HmrTypeCheck } from './config/angular-config.js';
export type { TemplateSourceLocationsApi } from './hmr/template-source-locations-plugin.js';
