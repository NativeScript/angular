import {
  Component,
  NO_ERRORS_SCHEMA,
  Type,
  ViewEncapsulation,
  ɵgetComponentDef,
  ɵɵreplaceMetadata,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Color, getViewById, Label, View } from '@nativescript/core';

const RED = new Color('#ff0000').hex;
const GREEN = new Color('#00ff00').hex;

// What Angular's HMR does on an in-place edit: swap the definition's styles and recreate the views.
function replaceStyles(type: Type<unknown>, styles: string[]) {
  const def = ɵgetComponentDef(type);
  ɵɵreplaceMetadata(
    type,
    (target) => {
      (target as unknown as { ɵcmp: unknown }).ɵcmp = { ...def, styles, tView: null };
    },
    [],
    [],
  );
}

function probe(host: View, id: string) {
  return getViewById(host, id) as Label;
}

@Component({
  template: `<Label id="emulated-probe" class="emulated-probe"></Label>`,
  styles: ['.emulated-probe { color: #ff0000; }'],
  schemas: [NO_ERRORS_SCHEMA],
})
class EmulatedStylesComponent {}

@Component({
  template: `<Label id="none-probe" class="none-probe"></Label>`,
  styles: ['.none-probe { color: #ff0000; }'],
  encapsulation: ViewEncapsulation.None,
  schemas: [NO_ERRORS_SCHEMA],
})
class NoneStylesComponent {}

@Component({
  template: `<Label id="leak-probe" class="leak-probe"></Label>`,
  styles: ['.leak-probe { color: #ff0000; }'],
  encapsulation: ViewEncapsulation.None,
  schemas: [NO_ERRORS_SCHEMA],
})
class LeakingStylesComponent {}

@Component({
  template: `<Label id="leak-probe" class="leak-probe"></Label>`,
  schemas: [NO_ERRORS_SCHEMA],
})
class UnstyledComponent {}

describe('Component styles', () => {
  it('replaces the styles of a component edited in place', () => {
    const fixture = TestBed.createComponent(EmulatedStylesComponent);
    fixture.detectChanges();
    expect(probe(fixture.nativeElement, 'emulated-probe').style.color?.hex).toBe(RED);

    replaceStyles(EmulatedStylesComponent, ['.emulated-probe[_ngcontent-%COMP%] { background-color: #00ff00; }']);
    fixture.detectChanges();

    const label = probe(fixture.nativeElement, 'emulated-probe');
    expect(label.style.color).toBeUndefined();
    expect(label.style.backgroundColor?.hex).toBe(GREEN);
  });

  it('removes the global styles of a component edited in place', () => {
    const fixture = TestBed.createComponent(NoneStylesComponent);
    fixture.detectChanges();
    expect(probe(fixture.nativeElement, 'none-probe').style.color?.hex).toBe(RED);

    replaceStyles(NoneStylesComponent, []);
    fixture.detectChanges();

    expect(probe(fixture.nativeElement, 'none-probe').style.color).toBeUndefined();
  });

  it('removes component styles with the application', () => {
    TestBed.createComponent(LeakingStylesComponent).detectChanges();
    TestBed.resetTestingModule();

    const fixture = TestBed.createComponent(UnstyledComponent);
    fixture.detectChanges();

    expect(probe(fixture.nativeElement, 'leak-probe').style.color).toBeUndefined();
  });
});
