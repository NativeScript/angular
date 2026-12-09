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

// The test runner's own frame is still navigating to its page when the first specs start, and the
// testing root view is looked up through that frame's current page: a spec that renders before the
// navigation finishes renders into the page that is leaving.
beforeAll(async () => {
  const deadline = Date.now() + 20000;
  const settled = () => {
    const frame = Frame.topmost();
    return !!frame && frame.navigationQueueIsEmpty() && !!frame.currentPage?.isLoaded;
  };
  while (!settled() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}, 25000);
