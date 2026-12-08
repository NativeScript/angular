import { ApplicationRef, NgModuleRef, PlatformRef } from '@angular/core';
import { Subject } from 'rxjs';
import type { NgModuleReason } from './dev-api';

export type NgModuleEvent =
  | {
      /** `main` and `loading` for `appModuleBootstrap` runs, `shared` and `window` for the `window` option. */
      moduleType: 'main' | 'loading' | 'shared' | 'window' | string;
      reference: NgModuleRef<unknown> | ApplicationRef;
      reason: NgModuleReason | string;
    }
  | {
      moduleType: 'platform';
      reference: PlatformRef;
      reason: NgModuleReason | string;
    };

export const preAngularDisposal$ = new Subject<NgModuleEvent>();
export const postAngularBootstrap$ = new Subject<NgModuleEvent>();
