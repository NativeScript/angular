# NativeScript Router — design sketch

Status: **design, partly implemented.** The core, the experimental provider and the `page-router-outlet` on a `Frame` exist and are tested headlessly with Vitest, on an iOS 26 simulator and on an Android 15 emulator; §13 says what is built and what is not. Written against `@angular/router` 22.0.8 and `@nativescript/core` 9.

Provenance: the original design discussion (2026-08-17) is lost; only the prompts survived. Items marked **[decided]** come from those prompts or from the follow-up review of this document (2026-11-14). Everything else is a proposal and is open to change. API names are illustrative throughout. [§12](#12-decisions-and-open-points) lists the decisions taken and what is still open. Choices made during implementation that were not yours are logged separately in `docs/router-decisions.md`.

---

## 1. Goal

A first-class router for NativeScript that:

- exposes the **upstream Angular Router API** (`Router`, `ActivatedRoute`, `Routes`, guards, resolvers, `routerLink`, events), so application code and third-party libraries written against `@angular/router` keep working; **[decided]**
- models navigation the way native does it: **many independent stacks** (per window, per tab, per modal, per floating panel) instead of one linear browser history; **[decided]**
- treats **named outlets as route-set definitions, not single instances** — a name selects which routes an outlet can render, and any number of live outlets may carry the same name; **[decided]**
- is a **new router with its own manager**, built by re-providing the stock Angular router once per stack, so that no upstream code is copied and no Angular version has to be pinned. **[decided 2026-11-16, replacing the earlier plan to vendor upstream's pipeline]**

Non-goals: browser/SSR support, sharing a history model with the web, keeping `NSLocationStrategy` internals alive.

## 2. Why the current router cannot get there

The legacy router (`packages/angular/src/lib/legacy/router`) runs the stock upstream `Router` and fakes a browser underneath it:

| Mechanism today                                                           | Where                                                                                          | Why it hurts                                                                                                                                                                |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One URL tree, rebuilt on every `path()` call from per-outlet state stacks | `NSLocationStrategy.path()`, `Outlet.states`                                                   | Every stack must be expressible as one URL at all times; mutates upstream `UrlSegmentGroup` internals.                                                                      |
| Modals tracked by a global counter                                        | `_modalNavigationDepth`, `Outlet.showingModal`, `upsertModalOutlet`                            | Only one "current" modal level is navigable. While a modal is open the stacks beneath it cannot be navigated. Same-route modals and reordered modals are not representable. |
| Native back reported after the fact as a synthetic `popstate`             | `PageRouterOutlet` `navigatedFrom` → `_beginBackPageNavigation` → `callPopState`               | The page is already gone when guards run. A rejecting `canDeactivate` leaves the native stack and router state diverged; nothing resyncs them.                              |
| A shared mutable "going back" flag read by three classes                  | `Outlet.isPageNavigationBack` in outlet, location strategy, reuse strategy                     | Ordering-dependent; flags can stick if a navigation is cancelled.                                                                                                           |
| Page retention bolted on through `RouteReuseStrategy`                     | `NSRouteReuseStrategy`, `DetachedStateCache`, `markCacheForClear`/`markCacheForPop`            | Retention is intrinsic to a native stack, but is expressed as detach/store/retrieve, with cache wipes racing `navigatedTo` against Angular's commit.                        |
| Timing workarounds                                                        | `setTimeout(0)` in `_closeModalNavigation`, `setTimeout(10)` in `ModalDialogService.showModal` | Compensating for upstream's `setTimeout` around popstate.                                                                                                                   |

The root cause is upstream's shape, not our glue. In 22.0.8:

- `Router` keeps **one** `routerState`/`currentUrlTree`, owned by `StateManager`, and runs **one** `NavigationTransitions` pipeline (a `switchMap`, so a new navigation cancels the one in flight — app-wide).
- `ChildrenOutletContexts` is a `Map<outletName, OutletContext>`: **exactly one outlet per name per parent**. The recognizer rejects duplicate outlet names (error 4006).
- History is linear by construction: `ɵrouterPageId`, `location.historyGo(delta)`, `navigationId` persisted into history state.
- The parts we would need to swap (`StateManager`, `NavigationTransitions`, `ActivateRoutes`) and the parts we would want to reuse (`recognize`, `checkGuards`, `resolveData`, `createRouterState`, `RouterConfigLoader`) are **not exported**, publicly or as `ɵ`.

So a location-strategy-level integration can never model more than one stack honestly, and a single state-manager-level integration still leaves one pipeline and one outlet tree. The way out (§9) is to stop sharing: one stock router per stack, each with its own pipeline, state and outlet tree, with the unexported classes recovered at runtime.

### Constraints native imposes **[decided]**

1. **Forward is a request; backward is often a fact.** Rejecting a forward navigation is free: nothing native has happened yet and there is no forward stack to unwind. A backward navigation may be carried out by the platform without giving us any chance to cancel; at best we can refuse it at the moment the gesture starts. Asking for permission after the page is gone is the main reason the legacy router drifts away from the native stack.
2. **A rejection with nowhere to go is a bug in the guard.** A guard that returns a bare `false` with no redirect produces a blank page on the web. The router does not paper over that; it expects a rejection to come with a destination.
3. **Asynchronous work around a navigation creates races.** Resolvers delay the forward navigation and, on the web, the backward one as well. With quick forward/back sequences the delayed navigations interleave with native ones and the two sides disagree.

What follows from them, and what §6 and §7 are built on:

- The router **always follows native**. When native has moved, router state is updated unconditionally; there is no code path in which the two can disagree and stay that way.
- Everything asynchronous happens **before commit**. Before commit nothing native has happened, so cancelling is always safe.
- **Going back is synchronous**: no guards on the destination, no resolvers, no waiting.
- A guard that cannot be honoured is **skipped with a warning**, never allowed to desynchronise the router.

## 3. Core model

Four concepts replace "location + history".

```
NavigationManager                          one per application
├─ Window #1 ─ Stack (root)                [ /login ] [ /home ]
│                                                        └─ entry "/home" hosts:
│                                                           ├─ Stack "feed"    [ feed ] [ post/3 ]
│                                                           ├─ Stack "search"  [ search ]
│                                                           └─ Stack "profile" [ profile ]
├─ Modal ─ Stack "picker"                  [ picker ] [ picker/detail ]     presented from feed/post/3
├─ Modal ─ Stack "picker"                  [ picker ]                       same route set, second instance
└─ Window #2 ─ Stack (root)                [ /document/42 ]
```

**Stack** — one linear history, backed by one native `Frame`. Has a stable id, an optional _name_ (which route set it renders, see §5), a parent (the entry or presentation that hosts it), and an ordered list of entries. A stack is the only place where "back" has a meaning.

**Entry** — one page in a stack. Owns:

- its URL (relative to its stack) and its own `RouterState` subtree, i.e. its own `ActivatedRoute` instances;
- the live page and component, kept alive for as long as the entry is in the stack;
- its injector (destroyed when the entry leaves the stack);
- any child stacks hosted inside that page (tabs, split panes, nested frames);
- navigation `state`/`info` and native options (transition, etc.).

Retention is a property of the model: pushing never destroys the entry underneath, popping always destroys what was popped. Mechanically it still goes through the outlet and a `RouteReuseStrategy`, because activation is upstream's own code — but the strategy is the stack's, one per stack, and each entry owns what was detached from it. Applications no longer provide or configure it.

**Presentation** — how a stack is attached to the world. Pluggable:

| Presentation | Hosted by                                                                                        | Lifetime                 |
| ------------ | ------------------------------------------------------------------------------------------------ | ------------------------ |
| `window`     | an OS window/scene                                                                               | the window               |
| `embedded`   | a stack outlet inside a page (tab content, split pane, nested frame)                             | the hosting entry        |
| `modal`      | presented over another stack                                                                     | until dismissed          |
| custom       | anything implementing the presenter contract: floating panels, bottom sheets, picture-in-picture | defined by the presenter |

Presented stacks under a window form an **ordered list, not a strict LIFO**. Nothing in the router assumes "the top modal is the only navigable thing"; a presenter may reorder (`bringToFront`) or show several at once. This is what makes "two floating windows" and "fake modals that move up and down the stack" a presenter concern instead of a router rewrite. **[decided as a requirement]**

**NavigationManager** — the one application-wide object. Owns the tree above, routes requests to stacks, coordinates navigations that span stacks, tracks the _active tree_ (§8), and is the single place native events are reconciled.

### Layers and the active stack **[decided 2026-11-16]**

A stack is either **embedded** in a page of another stack (a tab, a nested frame) or the root of a **layer**: the window's content, a modal, an overlay opened through a root layout.

- **Layers are an ordered list, not a nest.** Overlays opened through a root layout can be moved up and down, like windows, and modals are not guaranteed to close top first (Android). A layer can be removed from anywhere in the order and the order can change.
- **Navigating never changes the order.** Switching a tab programmatically, or navigating any stack, while a modal is on top leaves the modal on top. Only presenting, dismissing, reordering and selecting change what is active.
- **The active stack is found by position, not by recency:** the top layer, then the selected embedded stack of each stack's top entry, down to the innermost. It is the target of system back and of a `back()` that names no stack.
- An embedded stack hosted by an entry that is covered is unreachable until that entry is on top again; its selection and history are kept.
- **A stack that is not on screen can still be navigated by code** (implemented; proven on iOS and Android). The navigation is an ordinary one for that stack: guards and resolvers run and its router state commits immediately. The native change waits until the stack's frame is on screen again and is then applied without animation, since the user never saw the state before it. So "accept and go to user" from a page pushed over the tabs navigates the tab first and then goes back, and the tab is already on the user page when it is revealed. Going back first and navigating afterwards remains possible when the push should be seen.

`docs/router-scenarios.md` lists the situations this has to get right; they are the acceptance tests for the model.

### What disappears

`navigationDepth`, `showingModal`, `isPageNavigationBack`, the synthetic `popstate`, URL-tree surgery, the reuse-strategy cache and its mark-for-clear logic. Closing a modal discards its stack; nothing else changes. Navigating a stack that is currently covered by a modal is an ordinary navigation on that stack.

## 4. `Router`: the upstream shim

**[decided]** To application code `Router` is one thing: a shim with the upstream `Router` surface that stands for the whole application, the way the single legacy router does today with tab and modal routes flowing through it.

- **Where a navigation lands** is decided as it is today: by `relativeTo: activatedRoute`. An `ActivatedRoute` belongs to exactly one entry of exactly one stack, so it identifies the stack. Without `relativeTo`, commands are absolute, as upstream.
- **Hierarchy is an implementation detail.** A stack can have its own `Router` instance — a presented modal is a new router — which registers with the root when its stack is created and unregisters when it is destroyed. A child router forwards to its parent or to the root and, at most, supplies a default for where a navigation lands. Whether `inject(Router)` inside a page yields such a child or the single root does not change the semantics, so that choice can be made on implementation grounds.
- **Routes.** The router knows every route: the root config plus every separately provided route set (§5).
- **URL and state.** `url` and `routerState` are the composite of the active state of every stack. History depth is not part of the URL: it names what is on top of each stack.
- **Composite URL syntax.** **[decided]** Stacks are serialized the way named outlets already are, with the outlet key being the stack's **name (when it has one) plus a unique id**:

  ```
  /home/(feed~t1:post/3//search~t2:results)(picker~m1:picker/detail//picker~m2:picker//~w2:document/42)
  ```

  Two instances of one route set are therefore two distinct outlets in the URL, and an unnamed stack is just its id. The id should be stable: fixed for the life of the stack and, ideally, derived from something reproducible (where the stack sits, what declared it) and not from a counter, so the same UI produces the same URL across runs. A key with no id, as existing code writes it (`feed:post/3`), keeps working and resolves by name (§5). The separator and the id scheme are still to be chosen (§12).

- **Navigation.** A URL is parsed as a composite, compared with the current one, and each part that changed is dispatched to the stack that owns it, as one grouped navigation (§6).
- **Events.** Every event of every stack is emitted, as it happens. Navigations on different stacks can overlap, so the events of two navigations may interleave; navigation ids are unique and increasing within one stack only, because each stack's router counts its own; pairing a `NavigationStart` with its terminal event across stacks needs the stack as well as the id. Delivering one navigation at a time was considered and deferred (§12).

NativeScript additions (through a `NativeScriptRouter` type, absent from the upstream type), most of them carried over from `RouterExtensions`; like `navigate`, they pick their stack through `relativeTo`:

| Member                                                               | Purpose                                                                                                                                                                     |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `back(options?)` / `canGoBack(options?)`                             | undo one step of a stack, whether an in-place step or a page (§5); bubbling policy in §7.5                                                                                  |
| `backToPreviousPage(options?)` / `canGoBackToPreviousPage(options?)` | pop the page, together with its in-place steps                                                                                                                              |
| `present(commands, options)`                                         | create a new stack, and its router, with a presentation (modal, window, custom); returns a handle with the `stack`, its root `ActivatedRoute`, `close(result)` and `closed` |
| `close(options?)`                                                    | close a stack                                                                                                                                                               |
| `stackFor(route)`                                                    | the `Stack` handle for a route: id, name, entries                                                                                                                           |

The upstream methods keep their signatures. NativeScript options (`clearHistory`, `transition`, `animated`) stay on the extras object as today.

## 5. Named outlets are route sets

**[decided]** `Route.outlet` keeps its upstream meaning in the config and loses its "single instance" meaning at runtime.

```ts
const routes: Routes = [
  {
    path: 'home',
    component: HomeComponent, // hosts three stack outlets
    children: [
      { path: 'feed', outlet: 'feed', loadChildren: () => import('./feed.routes') },
      { path: 'search', outlet: 'search', component: SearchComponent },
      { path: 'profile', outlet: 'profile', component: ProfileComponent },
    ],
  },
];
```

- An outlet's _name_ answers "which routes may render here". A stack named `feed` recognizes URLs against the routes declared with `outlet: 'feed'`.
- Any number of live stacks may share a name: the same picker presented twice, the same route set shown in two windows, two split panes over the same routes. Identity is the stack id, never the name.
- Existing apps keep working: `<page-router-outlet name="feed">`, `outlet: 'feed'` routes, `navigate([{ outlets: { feed: ['post', 3] } }])` and `/home/(feed:post/3//search:results)` URLs all still mean what they meant.

### Where route sets come from **[decided: both]**

- **Inside the routes config**, as above, including a routes syntax of our own where upstream's is not enough to say "these routes are loaded for stacks named X".
- **Provided separately from the root `routes`**: a route set registered under a name next to the router providers, or handed over directly when a stack is created.

```ts
// illustrative
provideExperimentalNativeScriptRouter(
  routes,
  withRouteSet('picker', () => import('./picker.routes')),
);
router.present(['detail', id], { presentation: 'modal', outlet: 'picker' });
router.present(['detail', id], { presentation: 'modal', routes: PICKER_ROUTES });
```

Modal and window stacks are the main users of the second form: their routes do not belong under any particular page.

### Addressing a stack

1. **`relativeTo`** — `navigate(['../x'], { relativeTo: route })`. The route identifies the entry and therefore the stack. This is how it works today and it stays the primary mechanism. **[decided]**
2. **Outlet syntax** — `router.navigate([{ outlets: { feed: ['post', 3] } }], { relativeTo: route })` targets the stack named `feed` hosted by the addressed entry; with no `relativeTo` it is resolved from the root. This is the idiom for driving a tab, or a stack sitting in the background, from the root. When several live instances share the name, it means **the most recently active one**. **[decided]**
3. **Explicit handle** — the object returned by `present()` carries its stack and that stack's root `ActivatedRoute` to use as `relativeTo`. The way to reach a specific instance when names are shared.

If routers end up hierarchical (§4), an injected child router adds a fourth, implicit form: its own stack is the default when nothing else is given.

### Stack boundaries are discovered **[decided]**

A route becomes a page of a stack because a stack outlet renders it; the route config does not have to say so. Today the boundary is inferred from the route tree, not yet reported by the outlet: the page is the first route with a component along the primary chain; a navigation whose page route (and the component-less routes above it) keeps the same config and parameters stays on the page, anything else is a new page. A navigation request is _(target stack, URL tree relative to that stack)_. Recognition is the stack's stock router working against the stack's route set. For child stacks (not built yet), the recognized tree has to be **partitioned at stack-outlet boundaries**: the part down to the first stack outlet becomes the entry on the target stack; each subtree under a child stack outlet becomes a request for that child stack (applied immediately if the child exists, held as its initial URL if its outlet has not rendered yet). An optional declaration in the config may be added later, for restoring state without rendering.

### Frames inside pages **[decided 2026-12-09]**

An unnamed `page-router-outlet` in a page's template is a frame of the page's stack, not a stack of its own: one router navigates every frame of a stack. Each entry can hold the pages of the frame inside its page (`entry.children`), and a navigation changes the page of the shallowest frame whose page differs, with a native operation for that frame only. Pages are found frame by frame along the primary chain (`pagePaths`): the first route rendering a component is the page of the stack's own frame, the next one below it is the page of the frame inside that page, and so on, as deep as frames exist. Going back, by the router or natively, works per frame, innermost first, and a page that leaves its frame takes the frames inside it with it. Named outlets stay separate stacks (D42–D45, D55); unnamed nested outlets with `[routes]` or `provideStackRoutes` still show a stack of their own. Decisions D56–D59.

### Plain `<router-outlet>` inside a page **[decided]**

A plain outlet is not a boundary: its routes are part of the hosting entry and change in place. They are still routes, so an in-place navigation **adds a back step** to the stack's history. That step has no native page behind it, which gives two kinds of "back", as legacy already has:

- `back()` undoes one step, in-place or page;
- `backToPreviousPage()`, and any native gesture or button that pops the page, removes the page together with all of its in-place steps.

Because the expectations differ from a page, using `<router-outlet>` where a stack outlet was probably meant produces a development-mode warning.

### No empty outlets **[decided 2026-11-16]**

Legacy needs `ns-empty-outlet`, a component that wraps an extra `page-router-outlet` (an extra `Frame`), because Angular gives a component-less named-outlet route with children a stand-in component that renders a `<router-outlet>`. The new router has no such thing and creates no frame for it: a named stack's routes are primary routes of that stack's own router, so Angular's stand-in never comes into play, and a component-less route with children is just a path prefix.

## 6. Navigation pipeline

Per stack, with upstream's phases and upstream's events:

```
request → recognize → guards → resolve → COMMIT → activation → native operation → settled
          └──────────── the stack's stock Router ─────────────┘
```

- **One queue per stack.** Navigations on different stacks never cancel each other. Within a stack, a new request supersedes one that has not committed (upstream semantics).
- **Everything asynchronous is before commit.** Recognition, lazy loading, guards and resolvers all run while the native stack is untouched, so a pending navigation can be cancelled at any moment at no cost.
- **A pending navigation is bound to the entry it started from.** If that stack's top entry changes before commit — the user went back, a newer navigation committed, the stack was closed — the pending navigation is cancelled instead of landing on a stack it was not meant for.
- **Commit is the point of no return, and it is synchronous.** From the moment the router takes on the new state to `NavigationEnd` nothing asynchronous happens. If activation succeeds the stack's history changes and exactly one native operation is enqueued: `push`, `pop(n)`, `replace`, or `reset` (`clearHistory`). If it throws, the previous state and the previous page are put back. Native operations for a stack run strictly in order, which removes the "quick navigation" races the legacy cache wipes exist for.
- `NavigationEnd` fires at commit, as upstream. A NativeScript-only _settled_ signal resolves when the native transition has finished.
- **Cross-stack requests are grouped**: recognize and run guards for every affected stack first, then commit all or none.

### Native-first events

Some changes start in native: an interactive back gesture, the system back button, a sheet dragged down, a tab tapped, a window closed by the OS. These reach the manager as **facts**, not requests. The manager reconciles: it reads what the native stack now contains, drops the entries that are gone, destroys them, and emits `NavigationStart`/`NavigationEnd` with `navigationTrigger: 'popstate'` so listeners written for the web still see a back navigation. A fact cannot be cancelled and is applied synchronously: no guard, resolver or other asynchronous step sits between native moving and the router catching up.

**Invariant [decided]:** the router is never out of sync with native navigation. After any native event has been processed, the stack's entries are exactly the pages the frame holds, in order; anything else (components, router state, stacks embedded in removed pages) has been dropped to match. This holds however far native went: one page back, several at once, a history cleared by other code. An entry owns the stacks embedded in its page, so removing the entry by any path removes them.

## 7. Guards, resolvers and back

Upstream runs the same pipeline for every navigation, in either direction. Here the pipeline depends on what happens to an entry.

### 7.1 What runs when

|                                                             | Entry being **created** (push, replace, reset, a stack's first entry) | Entry being **left by a forward navigation**                             | Entry being **removed**         |
| ----------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------- |
| `canMatch`, `canActivate`, `canActivateChild`, lazy loading | run; may be async                                                     | —                                                                        | —                               |
| `resolve`                                                   | run; blocks the commit                                                | —                                                                        | —                               |
| `canDeactivate`                                             | —                                                                     | run; may be async; `false` prevents the forward navigation **[decided]** | depends on who removes it, §7.4 |

- A forward navigation asks the `canDeactivate` guards of the entry it leaves, as on the web, even though that entry stays alive underneath. A dirty form can therefore still stop the user from navigating onwards.
- Which guards and resolvers run on a forward navigation is decided by **upstream's own comparison** of the current and the target state, exactly as on the web: a route both share, with unchanged parameters, is neither asked nor resolved again, even though the new page gets route instances of its own.
- **Presenting is not a navigation of the presenter.** **[decided]** A presented modal is a new router with its own stack. The entry it is presented from is not being left: its `canDeactivate` is not asked and the presenting stack emits no navigation events. The new stack's first entry goes through the pipeline as that stack's own navigation.
- **Returning to a page runs nothing.** The entry is already activated and alive; there is nothing to match, check or resolve. (Undoing a step that stayed on the page is different: it is an ordinary navigation, as on the web, so its guards and resolvers run and it can be refused.) If the world changed while it was covered (the user signed out), the application reacts when that happens, by resetting the affected stacks, not when the user later goes back.

### 7.2 Rejections **[decided]**

| Rejected navigation                                                                                      | Outcome                                                                 |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| forward, on a stack that already shows something                                                         | stay where we are; `NavigationCancel`; nothing native happens           |
| first entry of a stack being presented (`present()` for a modal, window or custom presentation)          | the stack is never presented; the returned handle reports the rejection |
| first entry of a stack that has to exist (primary window root, embedded stack whose outlet is on screen) | the guard must supply a destination — see below                         |

A guard that says no is expected to say where to go instead: return a `UrlTree` or `RedirectCommand`, or call `navigate` itself before returning `false` (that navigation supersedes the rejected one and becomes the first entry). `canMatch` falling through to the next route works as upstream. If a first entry is rejected and nothing takes its place, the router does not invent a fallback: it raises a navigation error and the stack stays empty.

### 7.3 Resolvers **[decided]**

- Blocking, before commit, cancellable — and only when an entry is created. The forward delay is inherent to resolvers and stays; routes that want none load their data in the component (resources).
- Never on the way back: the entry still holds its data.
- The rules in §6 (bound to the origin entry, cancelled if the stack moves) are what keep quick forward/back sequences from interleaving.
- The pending navigation is observable (`router.currentNavigation`), so a page can show progress while a resolver runs.

### 7.4 Removing an entry: when `canDeactivate` can be honoured **[decided]**

| Who removes the entry                                                            | `canDeactivate`                                                                                                                 |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| the router: `back()`, `close()`, replace, `clearHistory`                         | run before commit; may be async; fully honoured                                                                                 |
| native, and the platform lets us refuse at the start (gesture begin, back press) | run **synchronously at that moment**: a synchronous `false` refuses the native navigation; a synchronous `true` lets it proceed |
| native, answer is not synchronous                                                | cannot be honoured: development-mode warning, guard ignored, navigation proceeds                                                |
| native, no chance to refuse at all (platform limitation, OS closing a window)    | cannot be honoured: development-mode warning, guard ignored                                                                     |

In every row the router ends up agreeing with native. A guard is either honoured or skipped; it never leaves the two sides apart.

**Context for guards.** While guards run, the router provides an injectable describing the navigation — which stack, what triggered it (router call, gesture, system back, dismissal), whether it can still be refused, and whether the answer has to be synchronous. Guards written for the web ignore it and keep working; a native-aware guard can use it to answer synchronously when that is the only answer that counts.

"Removing an entry" covers everything inside it: popping a page that hosts tabs, dismissing a modal or closing a window removes every entry within, so their guards are asked too.

### 7.5 Bubbling

For `back()` and system back, starting at the active stack: undo the last step if the stack has more than one; otherwise hand over to the presentation — a modal's root asks to close the modal, an embedded stack's root passes the request to its parent stack, a window's root follows platform default (leave the app on Android). Each step is overridable per stack.

## 8. Modals, tabs, windows

**Modals.** A modal with navigation is a stack with `modal` presentation and a router of its own. Two entry points, same result:

- _route-first_: `router.present(['picker'], { presentation: 'modal', outlet: 'picker' })`;
- _component-first_: open a dialog (`NativeDialog` / `ModalDialogService`) whose component contains a stack outlet; the outlet creates the stack when it initialises.

The dialog services stop calling `_beginModalNavigation`/`_closeModalNavigation`; they only present and dismiss. Dismissal, whoever starts it, discards the stack.

**Tabs and the active tree.** **[decided]** Each tab's content is an `embedded` stack hosted by the page that owns the tab bar. Which stacks are _active_ — the path from a window's root down to the stack the user is looking at, the target of system back — is not decided by the router. The manager exposes an API to set the active tree, and the application or the plugin that owns the container (tab view, split view, custom presenter) calls it and defines what that means for its UI. Changing the active tree is not a navigation on any stack; the manager reports it as its own notification. A plugin is equally free to react to navigations, for example selecting a tab when its stack is navigated from outside.

**Windows.** Each window/scene has a root stack and its own tree beneath it. `present(..., { presentation: 'window' })` opens one. Requires verifying what `@nativescript/core` exposes for scenes today (§11).

## 9. Reusing upstream

Decision: **re-provide, don't copy.** **[decided 2026-11-16]** Each stack runs a stock `Router` in a child environment injector of its own. Nothing from `@angular/router` is vendored, so there is nothing to keep in sync and no Angular version to pin.

### How it works (implemented in `router/core`)

- **One injector per stack**, providing its own `Router`, `NavigationTransitions`, state manager, `RouterConfigLoader`, `ChildrenOutletContexts`, `Location`/`LocationStrategy`, `RouteReuseStrategy` and `ROUTES`. Stacks therefore navigate independently and each has its own route set and its own outlet tree.
- **Forward navigations are stock.** Recognition, redirects, lazy loading, guards, resolvers, titles, events, cancellation and activation are all upstream's pipeline, unmodified. New upstream features arrive without work on our side.
- **The stack hooks the commit.** A subclass of the stock state manager tells the stack when the router has taken on a navigation's state; the stack turns it into a new entry, a replaced entry, a reset, or a step on the current page, and finishes it at `NavigationEnd`.
- **Returning to an entry never uses the pipeline** (it would re-run the entry's guards and resolvers, asynchronously). The stack destroys what the removed entry showed, re-attaches what was detached from the entry underneath, points the router's state back at it and emits `NavigationStart`/`NavigationEnd` itself. `canDeactivate` for this path is a small runner of our own, written against public API.
- **A page navigation builds a tree that shares nothing with the current one**; a navigation that stays on the page reuses routes as on the web. This is what lets an entry be restored by simply pointing at its saved state.
- **A stack's `Router` is a real `Router`**: a subclass of upstream's, so API conformance is not something to check. What applications inject at the root (the aggregate of §4) and the provider that wires it are not written yet.

### What we take from upstream that it does not export

All of it lives in `router/core/internals.ts`, is read at runtime from the router the application's root injector resolves, and is verified by shape with an error that names the Angular version. A router is never constructed just to be inspected: doing so re-binds the navigation services of a router already in use at that level.

| Internal                                                                                                     | Used for                                                               |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `router.navigationTransitions`, `router.stateManager` and their classes; the config loader class             | re-providing them per stack                                            |
| state manager: `commitTransition`, `handleRouterEvent`; fields `routerState`, `currentUrlTree`, `rawUrlTree` | hooking the commit; restoring an entry's state                         |
| `navigationTransitions.navigationId`                                                                         | ids for the navigations the stack performs itself                      |
| the object handed to `RouteReuseStrategy.store` (`componentRef`, `route`, `contexts`)                        | re-attaching a detached page                                           |
| `ActivatedRouteSnapshot._environmentInjector`                                                                | the injector `canDeactivate` guards run in (falls back to the stack's) |

This is the trade for not vendoring: the coupling is to upstream's _behaviour_ (these members and the order the pipeline calls them in), it is small, and it fails loudly and early instead of at sync time.

### What this costs compared with owning the pipeline

- Keeping a covered page alive goes through the outlet's `detach`/`attach`, as in legacy, though each entry owns what was detached from it and nothing is keyed by URL.
- The root `ActivatedRoute` is a different object for every page. Code that injected `ActivatedRoute` at the root and expects it to follow navigations needs a stable stand-in (open, §12).
- Guard and resolver selection on forward navigations is upstream's, not the "everything runs for a new entry" rule first sketched in §7.1.

### Packaging **[decided]**

The new router takes over `packages/angular/src/lib/router`; the dead experiment there is deleted. It ships behind an **experimental provider** next to the existing `provideNativeScriptRouter()`, which keeps using the legacy router until the new one is ready to take the name. `RouterExtensions`, `page-router-outlet` and `nsRouterLink` are kept as thin wrappers over the new router; `NSLocationStrategy` and `NSRouteReuseStrategy` are not carried over.

### Compatibility of upstream API

| Upstream                                                                                                 | On NativeScript                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `navigate`, `navigateByUrl`, `createUrlTree`, `parseUrl`, `serializeUrl`, `isActive`                     | stock; the stack is picked through `relativeTo`, URLs are composite                                                                                                                                                                                                           |
| guards, resolvers, `RedirectCommand`, lazy loading, titles                                               | stock on forward navigations; §7 for going back                                                                                                                                                                                                                               |
| `withComponentInputBinding`, `withRouterConfig`, `withNavigationErrorHandler`, `withPreloading`          | stock; to be verified per stack when the providers are written                                                                                                                                                                                                                |
| `routerLink`, `routerLinkActive`                                                                         | supported directly; `nsRouterLink` kept as an alias carrying the native options                                                                                                                                                                                               |
| `<router-outlet>`                                                                                        | supported as an in-place outlet inside a page, with a development-mode warning (§5)                                                                                                                                                                                           |
| `extras.replaceUrl`                                                                                      | replace the top entry, or the current step when the navigation stays on the page                                                                                                                                                                                              |
| `extras.skipLocationChange`                                                                              | the destination is shown but **not kept in history** **[decided]**: it is marked transient, and the next forward navigation from it drops it from the stack, so going back from there lands on the step before it. Going back from the transient step itself behaves normally |
| `extras.state`, `extras.info`                                                                            | stored on the entry                                                                                                                                                                                                                                                           |
| `extras.browserUrl`                                                                                      | accepted, ignored                                                                                                                                                                                                                                                             |
| `Location`                                                                                               | per stack: `path()` is the stack's URL, nothing is written; no `popstate`                                                                                                                                                                                                     |
| `RouteReuseStrategy`                                                                                     | owned by the stack; an application-provided strategy is not consulted                                                                                                                                                                                                         |
| `TitleStrategy`                                                                                          | stock; a NativeScript default may set the page's action bar title                                                                                                                                                                                                             |
| `onSameUrlNavigation: 'reload'`                                                                          | runs the navigation again on the page that is shown; it does not push a page or add a back step                                                                                                                                                                               |
| `canceledNavigationResolution`, `urlUpdateStrategy`                                                      | accepted, without effect                                                                                                                                                                                                                                                      |
| `withViewTransitions`, `withInMemoryScrolling`, `withHashLocation`, `withExperimentalPlatformNavigation` | rejected with a development-mode error                                                                                                                                                                                                                                        |

### Abandoned: vendoring upstream's pipeline

The first implementation (commit `e9769b4`) copied the unexported recognizer, guard and resolver code with a sync script and ran its own pipeline. It worked, but the copied code reads and writes internal members that the published typings strip (66 type errors without `@ts-nocheck`), which tied it to the exact Angular version it was copied from, and an unexported `Symbol` (`RouteTitleKey`) made resolved titles invisible to the package's own classes. Dropped in favour of the above.

## 10. Asks for upstream Angular

None of these block the design; each one removes a runtime recovery from `internals.ts`.

1. `ɵ`-export `StateManager`, `HistoryStateManager`, `NavigationTransitions` and `RouterConfigLoader`, or a `ɵ` provider list that creates a self-contained router in a child injector (today's `ɵROUTER_PROVIDERS` leaves the first three in root).
2. A supported way to restore a router to a previously committed state without running a navigation.
3. Type and export the shape passed to `RouteReuseStrategy.store`.
4. Decouple `RouterLink` from `LocationStrategy.prepareExternalUrl` for non-anchor hosts.

## 11. Needs from `@nativescript/core` (to verify)

- A hook at the **start** of a native back — interactive gesture begin, navigation bar back button, hardware back, swipe-to-dismiss on a modal sheet — that lets us answer synchronously whether it may proceed (§7.4). Where a platform must know in advance (Android predictive back), find out what the closest equivalent is.
- Frame operations as awaitable primitives: push, pop to a specific entry, replace top, reset stack; plus a reliable way to read the current native back stack for reconciliation.
- Scene/window lifecycle events and an API to open a window with a given root.
- Selection events from tab containers, for plugins to drive the active tree (§8).

## 12. Decisions and open points

### Decided on review (2026-11-14)

| #   | Topic                                    | Decision                                                                                                                                                                                                                                                                           |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `Router`                                 | The upstream shim for the whole application: all routes, composite URL via a custom tree/serializer, landing stack picked by `relativeTo`, all events emitted as they happen. Child routers register themselves; whether routers are hierarchical is an implementation detail (§4) |
| 2   | Several stacks with one name             | Outlet syntax targets the most recently active instance (§5)                                                                                                                                                                                                                       |
| 3   | Stack boundaries                         | Discovered at runtime; optional declaration later (§5)                                                                                                                                                                                                                             |
| 4   | In-place navigations                     | Add a back step; `back()` undoes one step, `backToPreviousPage()` and native back pop the page with its steps; warn when `<router-outlet>` is used in place of a stack outlet (§5)                                                                                                 |
| 5   | Resolver delay                           | Kept; no non-blocking mode (§7.3)                                                                                                                                                                                                                                                  |
| 6   | `canDeactivate` on native back           | Checked synchronously at the start where the platform allows; otherwise warn and ignore; router-provided context injectable for guards (§7.4)                                                                                                                                      |
| 7   | Modal/window route sets                  | Both: inside the routes config and provided separately (§5)                                                                                                                                                                                                                        |
| 8   | `skipLocationChange`                     | Destination is transient: dropped from the stack by the next forward navigation (§9)                                                                                                                                                                                               |
| 9   | Tab selection                            | Not the router's call: an API to set the active tree, driven by the app or plugins (§8)                                                                                                                                                                                            |
| 10  | Packaging                                | New router takes over `router/`, exposed through an experimental provider (§9)                                                                                                                                                                                                     |
| 11  | `canDeactivate` on forward               | Runs and can prevent the forward navigation. Presenting a modal is a new router, not a navigation of the presenter: no `canDeactivate`, no events there (§7.1)                                                                                                                     |
| 12  | Rejected first entry with no destination | Navigation error, stack left empty; guards are expected to redirect or navigate (§7.2)                                                                                                                                                                                             |
| 13  | Composite URL syntax                     | Serialized like named outlets; outlet key is the stack's name (if any) plus a unique, stable id (§4)                                                                                                                                                                               |
| 14  | Reusing upstream (2026-11-16)            | Re-provide a stock router per stack; recover the unexported classes at runtime, with a note; no vendored code and no pinned Angular version (§9)                                                                                                                                   |
| 15  | Layers (2026-11-16)                      | Ordered and reorderable, closable in any order; navigating or selecting a tab never raises a layer; the active stack is found by position (§3)                                                                                                                                     |
| 16  | Empty outlets (2026-11-16)               | Gone: no stand-in component and no extra frame for component-less named routes (§5)                                                                                                                                                                                                |
| 17  | Scenarios (2026-11-16)                   | A catalog of varied cases the model is tested against (`docs/router-scenarios.md`)                                                                                                                                                                                                 |

### Still open

- **Stack ids in the URL.** The separator between name and id, and what the id is derived from so that it is stable. Also where presented stacks and additional windows hang in the tree: as root-level outlets (as in the §4 example) or under the entry that presented them.
- **Event sequencing (deferred).** Events are emitted as they happen, so two overlapping navigations interleave. If listeners that assume a single navigation in flight turn out to break, the fallback is to deliver one navigation at a time, ordered by navigation start, at the cost of holding fast navigations back behind slow ones.
- **Root `ActivatedRoute`.** Every page has its own root route, so an `ActivatedRoute` injected at the application root does not follow navigations. Needs a stable stand-in, or a documented alternative.
- **Navigation ids across stacks.** Unique per stack only; decide whether events should carry their stack.
- **Route-set syntax.** The provider feature, the `present()` option and any custom routes syntax in §5 are placeholders.
- **Experimental provider.** Its name, and the criteria for taking over `provideNativeScriptRouter`.

## 13. Status and what is next

Implemented and committed on `feat/native-router` (see `docs/router-decisions.md` for the choices made on the way and `docs/router-scenarios.md` for what is tested):

- **Core** (`router/core`, Vitest, no device): a stock router per stack; entries and steps; back and native removals outside the pipeline; the §7 guard rules; layers, the positional active stack and selection; entries owning embedded stacks; named route sets; a headless provider.
- **Frames inside pages** (D56): in the core and in `PageStackOutlet`, with Vitest specs and device specs on iOS and Android.
- **NativeScript layer, proven on an iOS 26 simulator and an Android 15 emulator:** `provideExperimentalNativeScriptRouter`; `PageStackOutlet` (same `page-router-outlet` selector) for the root stack, for stacks embedded in a page and for stacks in a dialog; `RouterExtensions` on stacks under its legacy token; legacy `nsRouterLink`/`nsRouterLinkActive` unchanged; component input binding; navigating a stack that is not on screen; native back over one or several pages.

Not built yet, roughly in the order they matter:

2. **Root-layout overlays calling `bringToFront`/`sendToBack`.** Tab views already select their stacks (D50).
3. **Leaving the app from the window's root on a back that names no stack** (§7.5); closing a modal at its root is done (D51).
4. **The aggregate root `Router` of §4** across layers that are not named (modals); routing child stacks through named outlets and the composite URL exist (D42–D45).
5. **A back-gesture hook on iOS** (§11), so `canDeactivate` can refuse a swipe; the guard context injectable exists (D52).
6. **Windows** and state restoration.

### Trying it

```ts
// main.ts
bootstrapApplication(AppComponent, {
  providers: [
    provideExperimentalNativeScriptRouter(routes), // instead of provideNativeScriptRouter
    provideRouteSet('picker', pickerRoutes), // routes for stacks named "picker"
  ],
});

// app.component.ts — the root stack
@Component({ imports: [PageStackOutlet], template: `<page-router-outlet></page-router-outlet>` })
export class AppComponent {}

// a dialog or a page with a stack of its own, routes registered by name
@Component({
  imports: [PageStackOutlet],
  template: `<page-router-outlet name="picker" initialUrl="/choose"></page-router-outlet>`,
})
export class PickerHost {}

// a modal that carries its own routes
@Component({
  imports: [PageStackOutlet],
  providers: [provideStackRoutes(checkoutRoutes)],
  template: `<page-router-outlet initialUrl="cart"></page-router-outlet>`,
})
export class CheckoutModal {}

// or any outlet-only host, opened with the routes in its injector
dialog.open(OutletHost, {
  viewContainerRef,
  injector: Injector.create({ providers: provideStackRoutes(checkoutRoutes), parent: viewContainerRef.injector }),
});

// inside any page
const router = inject(Router); // the router of the stack this page is in
const extensions = inject(RouterExtensions); // same API as before, bound to that stack
const manager = inject(NavigationManager); // every stack: manager.active, manager.find('picker'), manager.back()
```
