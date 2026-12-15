import { defineConfig } from 'vite';
// The workspace build of @nativescript/vite-angular (`nx build vite-angular`, run before the demo's targets).
import { angularConfig } from '../../dist/packages/vite-angular/index.js';

export default defineConfig(({ mode }) => angularConfig({ mode }));
