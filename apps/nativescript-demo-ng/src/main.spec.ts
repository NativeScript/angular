import './polyfills';
import '@nativescript/zone-js/dist/pre-zone-polyfills';

// Zone JS is required by default for Angular itself
import 'zone.js';

// Add NativeScript specific Zone JS patches
import '@nativescript/zone-js';
import 'zone.js/testing';
import { TestBed } from '@angular/core/testing';
import { platformBrowserDynamicTesting } from '@angular/platform-browser-dynamic/testing';
import { NativeScriptTestingModule } from '@nativescript/angular/testing';
import { Frame } from '@nativescript/core';

TestBed.initTestEnvironment(NativeScriptTestingModule, platformBrowserDynamicTesting(), {
  teardown: { destroyAfterEach: true },
});

// karma and its NativeScript launcher both tell the runner to start when the device registers, and the
// runner navigates to a new test page each time. Specs that start before that second page replaces the
// first one lose their views from the window mid-test.
beforeAll(async () => {
  const frame = Frame.topmost() as unknown as { _executingContext?: unknown; _navigationQueue?: unknown[] };
  while (frame._executingContext || frame._navigationQueue?.length) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
});
