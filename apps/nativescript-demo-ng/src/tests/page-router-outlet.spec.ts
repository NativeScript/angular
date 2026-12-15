import { Component, NO_ERRORS_SCHEMA, ɵgetComponentDef, ɵɵreplaceMetadata } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { PageRouterOutlet, provideNativeScriptRouter } from '@nativescript/angular';
import { Frame, getViewById, Label, View } from '@nativescript/core';

import { waitUntil } from './test-utils.spec';

@Component({
  template: `<Label id="outlet-home" text="home"></Label>`,
  schemas: [NO_ERRORS_SCHEMA],
})
class OutletHomeComponent {}

@Component({
  template: `<GridLayout><page-router-outlet></page-router-outlet></GridLayout>`,
  imports: [PageRouterOutlet],
  schemas: [NO_ERRORS_SCHEMA],
})
class OutletHostComponent {}

function findFrame(view: View): Frame | undefined {
  let found: Frame | undefined;
  view.eachChildView((child) => {
    found = child instanceof Frame ? child : findFrame(child);
    return !found;
  });
  return found;
}

function shownLabel(frame: Frame | undefined): Label | undefined {
  return frame?.currentPage ? (getViewById(frame.currentPage, 'outlet-home') as Label) : undefined;
}

describe('page-router-outlet', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [OutletHostComponent],
      providers: [provideNativeScriptRouter([{ path: '', component: OutletHomeComponent }])],
    }).compileComponents(),
  );

  it('shows its route again when the component hosting it is recreated in place', async () => {
    const fixture = TestBed.createComponent(OutletHostComponent);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/');
    const frame = findFrame(fixture.nativeElement);
    await waitUntil(() => !!shownLabel(frame));
    const label = shownLabel(frame);

    // What Angular's HMR does on an in-place template edit.
    const def = ɵgetComponentDef(OutletHostComponent);
    ɵɵreplaceMetadata(
      OutletHostComponent,
      (target) => {
        (target as unknown as { ɵcmp: unknown }).ɵcmp = { ...def, tView: null };
      },
      [],
      [],
    );
    fixture.detectChanges();

    const recreated = findFrame(fixture.nativeElement);
    expect(recreated).not.toBe(frame);
    await waitUntil(() => !!shownLabel(recreated));
    expect(shownLabel(recreated)).not.toBe(label);
  });
});
