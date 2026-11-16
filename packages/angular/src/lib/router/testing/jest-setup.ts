// Angular packages ship partially compiled (ɵɵngDeclare*); the JIT compiler must be
// registered before any of them is evaluated, so this runs via `setupFiles`.
import '@angular/compiler';
