# NativeScript Router — scenarios

The situations the router has to get right, written as setups and expected outcomes so that each can become a test. They exist to keep the stack and "which stack is active" model honest: a model that only handles one frame with a modal on top passes the first three and fails the rest.

Vocabulary (design §3): a **stack** is one linear history in one frame. A stack is either **embedded** in a page of another stack (a tab, a nested frame) or the root of a **layer** (the window's content, a modal, an overlay opened through a root layout). Layers have an order; the **active stack** is where a back that names no stack goes.

Status key: **J** covered by a Jest spec with fake outlets · **D** covered by a device spec · **–** not covered yet.

## Rules the scenarios encode

1. **Layers are ordered, not nested.** A layer can be removed from anywhere in the order, and layers can be reordered.
2. **Navigating a stack never changes the order of layers or which tab is selected.** Only presenting, dismissing, reordering and selecting do.
3. **The active stack is found by position, not by recency:** take the top layer, then follow the selected embedded stack of each stack's _top_ entry until there is none.
4. **An embedded stack hosted by an entry that is covered is not reachable by the user** until that entry is on top again; its selection is remembered. It can still be **navigated by code**: the router state changes immediately and the native change is applied, without animation, when the stack is next on screen.
5. **Closing anything discards its stacks and nothing else.**
6. **Native is the source of truth.** Whatever the native side did (one back, five at once, a dismissal, a page removed by other code), the router follows: entries, components and the stacks hosted by removed pages are dropped to match. The router never waits for, or argues with, something native has already done.

## A. One stack

| #   | Scenario                                                                                        | Expected                                                                                                                                                           | Status |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| A1  | Push A, B; router back                                                                          | Entries `[A]`; A is the same component; nothing ran for A                                                                                                          | J D    |
| A2  | Push A, B; native back                                                                          | Same as A1, applied synchronously                                                                                                                                  | J D    |
| A3  | Push A, B, then B is asked to leave with an async `canDeactivate` that refuses                  | Router back stays on B; native back cannot wait, pops and warns                                                                                                    | J      |
| A4  | Slow navigation to C pending on B; user goes back natively                                      | The pending navigation is aborted; entries `[A]`                                                                                                                   | J      |
| A5  | Back committed and queued behind an animating push; user swipes back first                      | Exactly one page is removed                                                                                                                                        | J      |
| A6  | `clearHistory`, `replaceUrl`, `skipLocationChange`                                              | Reset, replace, transient entry dropped by the next push                                                                                                           | J D    |
| A7  | Navigation that stays on the page (plain `<router-outlet>` inside it), then back                | A step is added and undone without touching the frame; native back removes the page with its steps                                                                 | J      |
| A8  | Five pages deep; native goes back three at once (`frame.goBack(entry)`, long-press back on iOS) | Entries are exactly the two that remain; the three removed components are destroyed; the router's URL and state are the new top's; a pending navigation is aborted | D      |

## B. Modals

| #   | Scenario                                                                                        | Expected                                                                                                              | Status |
| --- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------ |
| B1  | Modal with its own stack over the root; navigate two pages inside; back; close                  | The modal's stack has its own router; root entries and URL never change; closing destroys the modal's stack and pages | J D    |
| B2  | Modal open; navigate the **root** stack programmatically                                        | Root gains an entry; the modal stays the active stack; the modal's entries are untouched                              | J D    |
| B3  | Modal A over root, modal B over A; a back that names no stack                                   | Goes to B                                                                                                             | J      |
| B4  | Modals A and B open; **A is closed first** (possible on Android, and with root-layout overlays) | A's stack is destroyed; B stays active and intact; closing B then makes the root active                               | J      |
| B5  | The same route set shown in two modals at once                                                  | Two independent stacks with the same name; navigating one does not affect the other                                   | J      |
| B6  | Modal opened while the root stack has a navigation pending                                      | The pending navigation completes on the root; the modal is unaffected                                                 | –      |
| B7  | Modal dismissed natively (swipe down on iOS)                                                    | Treated like a close: stack destroyed, no guards asked after the fact, a warning if it had `canDeactivate`            | –      |

## C. Tabs and other embedded stacks

| #   | Scenario                                                                                                                                                                                        | Expected                                                                                                                                                                                                                                                     | Status |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| C1  | Root page hosts three embedded stacks; tab 2 is selected                                                                                                                                        | Active stack is tab 2's                                                                                                                                                                                                                                      | J      |
| C2  | Tab 2 selected; navigate **tab 1** programmatically                                                                                                                                             | Tab 1 gains an entry; tab 2 stays selected and active                                                                                                                                                                                                        | J      |
| C3  | Tab 2 selected, modal on top; a tab is selected programmatically                                                                                                                                | The selection changes underneath; the modal stays active; closing the modal makes the newly selected tab active                                                                                                                                              | J      |
| C4  | Back at the root of an embedded stack                                                                                                                                                           | Bubbles to the hosting stack (design §7.5)                                                                                                                                                                                                                   | J      |
| C5  | The root stack pushes a page over the page that hosts the tabs                                                                                                                                  | The tab stacks are not reachable; the root stack is active; going back restores the tabs with the same selection and histories                                                                                                                               | J      |
| C6  | Tabs inside a modal                                                                                                                                                                             | Same as C1–C3, one layer up                                                                                                                                                                                                                                  | –      |
| C7  | Deep page with a nested frame inside a tab (three levels)                                                                                                                                       | Active stack is the innermost; back unwinds innermost first                                                                                                                                                                                                  | J      |
| C8  | From a tab page, the root pushes page X over the tabs. X does "accept and go to user": it navigates the **tab's** stack to the user page while the tabs are covered, then goes back on the root | The tab's stack commits at once (URL and entries) although it is not on screen. When the root pops, the tab already shows the user page: no forward animation is seen. Doing it in the other order (back first, then navigate) also works and shows the push | J D    |
| C9  | Native goes back several pages at once, and one of the removed pages hosts embedded stacks                                                                                                      | Those stacks are destroyed with the page: routers, histories and components                                                                                                                                                                                  | J D    |

## D. Overlays that reorder (root layout) and windows

| #   | Scenario                                                           | Expected                                                                                            | Status |
| --- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------ |
| D1  | Two overlays with stacks, X opened before Y; X is brought to front | Active stack becomes X's; neither stack's history changes                                           | J      |
| D2  | X in front; navigate Y programmatically                            | Y gains an entry; X stays in front and active                                                       | J      |
| D3  | Overlay removed from the middle of the order                       | Its stack is destroyed; order of the others is kept                                                 | J      |
| D4  | Two windows, each with its own root stack                          | Each window has its own layers and its own active stack; focusing a window does not alter the other | –      |

## E. Routes and URLs

| #   | Scenario                                                                     | Expected                                                                                             | Status              |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------- |
| E1  | Named stack whose routes come from `provideRouteSet`                         | Stack recognizes them as primary routes                                                              | J D                 |
| E2  | Named stack whose routes are root routes declared with `outlet: name`        | Same; **no empty outlet and no extra frame is created** for component-less routes with children      | J (resolution only) |
| E3  | Legacy config with named child outlets under a page route (`/home/(feed:x)`) | To be decided: migrate to child stacks with their own routes, or have the parent forward (design §5) | –                   |
| E4  | Guard redirects; guard navigates itself; first entry rejected                | Redirect followed; self-navigation wins; error reported for a stack that cannot be empty             | J                   |
