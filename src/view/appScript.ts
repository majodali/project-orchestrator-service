/**
 * The view's one first-party script (node P2-N037, extended by
 * P5-N002; the specification of P2-N028, section 3, "The view updates
 * itself"). Served at `VIEW_APP_SCRIPT_PATH` by its own route, loaded
 * with `defer` from `<head>` (src/view/html.ts, `pageShell`), so this
 * module keeps running across a body replacement.
 *
 * What it does, on a page whose header carries `data-live="true"`:
 *
 * - Polls every `POLL_MS` while the tab is visible, and once more
 *   when the tab becomes visible again (node P2-N025, C3): the
 *   version marker's presigned URL (`data-marker-url`), fetched
 *   directly with no Lambda call and no GitHub read, when the page
 *   carries one; otherwise (or once that URL answers 403, expired —
 *   there is no second mechanism to mint it a fresh one without a
 *   reload) `GET /view/<owner>/<repo>/version`, as every page polled
 *   before this node (criteria 6, 7). A commit made on GitHub by hand
 *   reaches an open page through the same poll, not a second one: the
 *   webhook route (node P2-N025, C5, src/webhook/route.ts) moves the
 *   marker's own `sha` for a push that touches an owned path, so there
 *   is no longer a "safety poll" of `versionPath()` on its own slower
 *   interval — C5 removed it, the one GitHub read an open page used to
 *   cause on its own (criterion 6's "zero" target, now exact).
 * - When the marker names an unexpected commit (`unexpected`, C5) not
 *   yet shown, a banner names its SHA and the owned paths it touched;
 *   when it instead names a divergence the mirror found (`unexpected`
 *   with a `kind`, node P2-N192) — a branch head the service did not
 *   write, or a version it could not mirror after its stated retries —
 *   the banner names the commit and paths, or the version and the
 *   error, the same way. Left until a later poll answers a different
 *   one or none.
 * - When the answered SHA differs from the page's own `data-sha`, it
 *   fetches the skeleton (`data-tree-base`, node P5-N020, X3) rather
 *   than the whole page and patches each existing row's gutter mark
 *   (node P5-N064, C2), title, attention mark, decision count, and
 *   D222's own quasi-status (now a visual edge, not a flag, node
 *   P5-N063, C1), from it in place (node P5-N037). When a node was
 *   added or removed since the rows
 *   were rendered — the one case a patch cannot do —
 *   it falls back to re-fetching the current page (same path and
 *   query) and replacing `<body>`'s content with the fetched page's,
 *   keeping the scroll position and which `<details>` the owner had
 *   open or closed.
 * - Unless a text field on the page holds text the owner typed and
 *   has not sent: then it shows "The plan changed" with an "Update"
 *   button instead, and the owner's typed text is kept until they
 *   click it; "Update" always re-fetches the whole page.
 *
 * A page read at a named ref (`data-live="false"`) never polls: it
 * shows that commit (section 3, "A page read at a named ref does not
 * update").
 *
 * On every page, live or not (P5-N002, "The owner's actions"): a
 * submit of one of the view's own forms (`form.decide`, `form.act`)
 * is taken over, posted by `fetch` instead of a real navigation, so
 * the page can show at once that the click was taken and is waiting,
 * refuse a second click or submit while the first is still in
 * flight, and, on a refusal, an error or no answer within
 * `ACTION_TIMEOUT_MS`, say so in words and let the owner try again
 * without losing what they typed. On success (node P5-N021, X4 of the
 * specification of P5-N003) the answer is JSON, not a page: the
 * changed node's panel (`[data-node-panel]`, when it is open on that
 * node) and its own page (`main[data-node-main]`, when this is it)
 * are replaced in place, the tree's rows and counts are patched from
 * the carried skeleton the same way a poll does, and a closed
 * decision's own line is removed wherever `[data-open-decision]`
 * names it. No whole page is fetched for a write that succeeds, and
 * the address bar does not change.
 *
 * On a page that carries the node panel's container
 * (`[data-node-panel]`, today only `/view`; node P5-N017, X1): a
 * click of a node's title, or of a dependency link inside the panel
 * itself (`[data-select]`), is taken over the same way and fetches
 * that node's panel from `data-panel-base` plus the id, shown beside
 * the tree in place of a navigation to the node page. A modified
 * click (a modifier key, a non-primary button) is left alone, so
 * opening a node in a new tab still works. `[data-panel-close]`
 * restores the panel's own starting content, the owner's queue (node
 * P5-N068, C6), kept from the page's own load and refreshed whenever
 * a poll replaces the whole page with nothing selected. A poll's
 * `replacePage` keeps the open panel across the swap by re-fetching
 * it once the new body is in.
 *
 * The project select at the top of every project-scoped page
 * (`[data-project-select]`, ../html.ts, node P5-N048, criterion 3):
 * changing it submits its own plain `GET` form at once, opening the
 * chosen project's tree with no extra click. Without this script the
 * form still works, by its own "Go" button.
 *
 * `[data-next-attention]` (node P5-N019, X2): a click moves to the
 * next node that needs the owner, in tree order (the server marks
 * each with `data-attention` on its `li[data-node]`, ../treePage.ts;
 * a background patch keeps it current with no reload, node P5-N037).
 * It opens every `<details>` ancestor of that node so its row is
 * visible, scrolls it into view, and selects it the same way a title
 * click does. From the node currently selected it moves to the next
 * one after it in document order, wrapping to the first; with no
 * selection, or none found, it starts from the first. A second click
 * past the last one wraps around, so the control cycles. Its own
 * label and `disabled` state are kept current the same way.
 *
 * Nodes changed since the owner last looked (node P5-N019, X2; the
 * specification's "Nodes worked on unattended, and rework", D224): on
 * load, and again after a poll replaces the page, the script compares
 * the page's own SHA (`data-sha`) against the one it kept in
 * `localStorage` for this deployment. When they differ, it asks
 * `data-changed-since-base` plus the remembered SHA which nodes
 * changed and marks each one's row, then remembers the new SHA.
 * Nothing is marked on a first visit, when nothing is remembered yet,
 * or when `localStorage` is unavailable (private browsing, blocked
 * storage): the comparison is silently skipped, never an error.
 *
 * Selecting a node also highlights its dependencies in the tree
 * (node P5-N023, X6): every `li[data-node]` carries `data-after`, the
 * ids of what it waits for among the shown nodes (treePage.ts). The
 * script reads every row's `data-after` to build the edges, then
 * marks what the selected node requires (`dep-requires`, direct;
 * `dep-requires-indirect`, transitive) and what requires it
 * (`dep-required-by`, direct; `dep-required-by-indirect`,
 * transitive) by the shortest path from it either way. Closing the
 * panel clears the marks.
 *
 * The folds survive a reload (node P5-N020, X3; D224): on load, with
 * no `?open=` of its own, a fold state kept in `localStorage` for this
 * deployment overlays the server's defaults (which `<details>` open),
 * and every toggle of a node's own `<details>` saves the new state.
 * Visiting a link that does carry `?open=` — the shareable link,
 * D224 — instead remembers what that produced as the new preference.
 * Nothing survives where `localStorage` is unavailable (private
 * browsing, blocked storage): the page simply shows the server's
 * defaults every time, never an error. Node P5-N063 (C1) removed the
 * page's visible fold-mode links; what is remembered and restored is
 * each node's own open/closed state, never a named mode.
 *
 * The search box (`[data-search-input]`, node P5-N067, C5, "Search,
 * and reach in two actions"): as the owner types, over each shown
 * row's title, identifier and outcome (the last carried only as
 * `data-outcome`, ../treePage.ts, since the row itself never shows it,
 * node P5-N063, C1, criterion 4) — case-insensitively. A row shows
 * when it matches itself, when an ancestor matches, or when a
 * descendant matches, so a match is always reachable through a
 * visible path and no branch shows whose subtree holds none; a
 * matching row's own title and identifier mark the matched text, and a
 * row shown only for an ancestor's or a descendant's sake is dimmed
 * (`data-search-dim`). Every row left visible has its own `<details>`
 * opened, so the path to a match needs no fold of the owner's own —
 * two actions reach any node the search finds: type the term, click
 * the row (`[data-select]`, below, now also unfolding what it selects
 * so this holds whether or not the search opened it). The fold state
 * the owner had before typing is captured on the first character and
 * restored, including in `localStorage`, when the box is cleared
 * (criterion 3): the forced opens above would otherwise have
 * overwritten it, since `<details>` dispatches `toggle` whether opened
 * by the owner or by this script.
 *
 * "Collapse all" (`[data-collapse-all]`, node P5-N075, D476,
 * criterion 1), beside the search box: a click closes every node's
 * own `<details>` at once, folding every branch to the tree's top
 * level, and the result is remembered the same way a single toggle
 * is (D224) — no separate persistence. The row's own shown-of-total
 * count (`[data-shown-count]`, same node, criterion 2) is kept
 * current by `updateShownCount`, run after every fold change
 * ("Collapse all", a single toggle, a restored fold state) and every
 * search change (typing, clearing): with no search running it is how
 * many rows the fold state currently shows (no ancestor `<details>`
 * closed, `isRowVisible`); while one runs (`searchMatchCount`, set by
 * `applySearch`) it is the matches themselves, not every row a
 * match's own path forces open too, which would overstate what the
 * search found. `../view/treePage.ts` only renders the number the
 * server's own default fold starts from, for a script-less or
 * first-paint page.
 *
 * Band 1's status chips (`[data-chip]`, node P5-N090): a click opens
 * the chip's own `[data-chip-list]`, naming every node it counts; a
 * second click, or a press anywhere outside every open one, closes
 * it. Choosing a node in the list (`[data-chip-select]`, distinct from
 * the tree's own `[data-select]`) closes the list, then does what
 * `[data-next-attention]` does for its own target: unfolds the node's
 * row's ancestors, scrolls it into view and selects it in the panel —
 * never just `selectNode` alone, since the chosen node need not be the
 * one already on screen the way a dependency link's own target
 * usually is.
 *
 * Without this script a node's title is a plain `<a>` and navigates
 * to the node page; the panel itself is never fetched, so it and its
 * dependency links do not appear, `[data-next-attention]` does
 * nothing, and nothing is highlighted (D223: the view requires the
 * script). Every action form is a plain HTML form, posted and
 * followed by the browser itself.
 */

// Chosen together with `routes.ts`'s `VERSION_CACHE_MS` so a commit
// shows within about five seconds of being made (criterion 1): the
// worst case is a poll firing just before a commit lands, so the next
// poll is a full `POLL_MS` away, by which point the version cache may
// still be serving a reading from just before the commit, stale for
// up to one more `VERSION_CACHE_MS`. Exported so a test can check the
// sum against the five-second target without parsing the script.
export const POLL_MS = 3000;
/** How long an action form waits for the service to answer before it
 * gives up and lets the owner try again (criterion 9). */
export const ACTION_TIMEOUT_MS = 15000;

export const VIEW_APP_SCRIPT = `(function () {
  "use strict";

  var POLL_MS = ${POLL_MS};
  var ACTION_TIMEOUT_MS = ${ACTION_TIMEOUT_MS};
  var TEXT_FIELDS = 'input[type="text"], input:not([type]), textarea';
  var ACTION_FORMS = "form.decide, form.act, form.discuss, form.operate";

  function isLive() {
    var header = document.querySelector("header[data-live]");
    return !!header && header.getAttribute("data-live") === "true";
  }

  /** This page's own project base path, \`/view/<owner>/<repo>\`
   * (P2-N057): the tree's own \`data-project-path\`. Every caller of
   * this only runs where \`[data-tree]\` is present, the tree page. */
  function projectPath() {
    var tree = document.querySelector("[data-tree]");
    return tree ? tree.getAttribute("data-project-path") : null;
  }

  /** The project-scoped poll path a live page's header carries
   * (P2-N057), so several projects in one deployment each poll their
   * own commit. */
  function versionPath() {
    var header = document.querySelector("header[data-version-path]");
    return header ? header.getAttribute("data-version-path") : "/view/version";
  }

  /** The version marker's presigned URL (node P2-N025, C3), or null
   * on a page whose deployment has no marker configured
   * (src/marker/default.ts) — every caller below then polls
   * \`versionPath()\` instead, exactly as every page did before this
   * node. */
  function markerUrl() {
    var header = document.querySelector("header[data-marker-url]");
    return header ? header.getAttribute("data-marker-url") : null;
  }

  /** Once the marker URL answers 403 (expired, MARKER_URL_EXPIRES_SECONDS
   * past page load) this page's main poll falls back to
   * \`versionPath()\` for the rest of its life — there is no second
   * mechanism to mint it a fresh one without a reload (ask A7). */
  var markerExpired = false;

  /** The path the live page posts its visible seconds to (P6-N011,
   * "The time the view was in focus"), or null when the header
   * carries none — absent on a page read at a named ref, and on a
   * live one whose project has not turned the focus tier on. */
  function focusPostPath() {
    var header = document.querySelector("header[data-focus-post]");
    return header ? header.getAttribute("data-focus-post") : null;
  }

  /** The bucket, in minutes, the live page posts at (P6-N011), 15
   * when the header carries none or an unusable figure. */
  function focusBucketMinutes() {
    var header = document.querySelector("header[data-focus-bucket-minutes]");
    var value = header
      ? Number(header.getAttribute("data-focus-bucket-minutes"))
      : NaN;
    return isFinite(value) && value > 0 ? value : 15;
  }

  function currentSha() {
    var el = document.querySelector("[data-sha]");
    return el ? el.textContent.trim() : null;
  }

  function hasTypedText() {
    var fields = document.querySelectorAll(TEXT_FIELDS);
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].value.trim() !== "") return true;
    }
    return false;
  }

  /** Every node's own \`<details>\`, open or not, keyed by its \`li\`'s
   * \`data-node\` (the fold state the owner has, not the server's
   * default). */
  function detailsState() {
    var state = {};
    var all = document.querySelectorAll("li[data-node] > details");
    for (var i = 0; i < all.length; i++) {
      var li = all[i].parentElement;
      var id = li && li.getAttribute("data-node");
      if (id) state[id] = all[i].open;
    }
    return state;
  }

  function restoreDetailsState(state) {
    var all = document.querySelectorAll("li[data-node] > details");
    for (var i = 0; i < all.length; i++) {
      var li = all[i].parentElement;
      var id = li && li.getAttribute("data-node");
      if (id && Object.prototype.hasOwnProperty.call(state, id)) {
        all[i].open = state[id];
      }
    }
  }

  /** The folds survive a reload (D224; node P5-N020, X3): one
   * \`localStorage\` key for this deployment, the same pattern as
   * \`LAST_SEEN_SHA_KEY\` below. Which nodes are folded is the per-id
   * state \`detailsState\` already reads. Node P5-N063 (C1) removed
   * the visible fold-mode links (\`[data-open-mode]\`) this used to
   * read an "active mode" from; \`detailsState\`/\`restoreDetailsState\`
   * capture and restore each node's own open/closed state directly,
   * so a shareable \`?open=\` link's effect on the folds still survives
   * a later plain reload with no mode of its own to track. */
  var FOLD_STATE_KEY = "view-fold-state";

  /** \`key\`, scoped to this deployment's several projects (P2-N057):
   * one browser can hold folds and a last-seen SHA for more than one
   * project, so each key carries the project path that set it. */
  function scopedKey(key) {
    var p = projectPath();
    return p ? key + ":" + p : key;
  }

  function loadFoldState() {
    try {
      var raw = window.localStorage.getItem(scopedKey(FOLD_STATE_KEY));
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveFoldState(folds) {
    try {
      window.localStorage.setItem(
        scopedKey(FOLD_STATE_KEY),
        JSON.stringify({ folds: folds }),
      );
    } catch (e) {
      // No storage: folds simply do not survive a reload.
    }
  }

  function rememberFoldState() {
    if (!document.querySelector("[data-tree]")) return;
    saveFoldState(detailsState());
  }

  /** Every node's own \`<details>\` remembers its fold state on toggle
   * (node P5-N020, X3). Re-run after any replacement of the tree's
   * markup, since a fresh \`<details>\` carries no listener of its
   * own. */
  function attachFoldListeners() {
    var all = document.querySelectorAll("li[data-node] > details");
    for (var i = 0; i < all.length; i++) {
      all[i].addEventListener("toggle", function () {
        rememberFoldState();
        updateShownCount();
      });
    }
  }

  /** On load: a \`?open=\` in the URL is the shareable link (D224) and
   * wins outright, remembered as the new preference; otherwise, with
   * nothing of the owner's own typed yet, a remembered fold state
   * overlays the server's defaults so a plain reload keeps what the
   * owner had open. Nothing to restore on a first visit. */
  function restoreFoldState() {
    if (!document.querySelector("[data-tree]")) return;
    var url = new URL(location.href);
    if (url.searchParams.has("open")) {
      rememberFoldState();
      return;
    }
    var stored = loadFoldState();
    if (!stored) return;
    restoreDetailsState(stored.folds || {});
  }

  /** Whether \`li\`'s own row shows with no search running: no ancestor
   * \`<details>\` closed (treePage.ts's nesting: a row sits inside its
   * parent's own \`<details>\`, never its own). What the shown-of-total
   * count (below) answers "what the fold state shows" with. */
  function isRowVisible(li) {
    var p = li.parentElement;
    while (p) {
      if (p.tagName === "DETAILS" && !p.open) return false;
      p = p.parentElement;
    }
    return true;
  }

  /** Set by \`applySearch\` below: the count the row above the tree
   * shows while a search is running is the matches themselves (node
   * P5-N075, criterion 2, "the matches reachable"), not every row a
   * match's own path forces open too, which would overstate what the
   * search actually found. \`null\` once the box is empty, so
   * \`updateShownCount\` falls back to the fold state. */
  var searchMatchCount = null;

  /** Recomputes and shows the row above the tree's shown-of-total
   * count (node P5-N075, criterion 2): the matches themselves while a
   * search is running (\`searchMatchCount\`), otherwise how many rows
   * the fold state currently shows (\`isRowVisible\`). Run after every
   * fold change ("Collapse all", a single toggle, a restored fold
   * state) and after every search change (typing, clearing). */
  function updateShownCount() {
    var el = document.querySelector("[data-shown-count]");
    if (!el) return;
    var total = document.querySelectorAll("li[data-node]").length;
    var shown;
    if (searchMatchCount !== null) {
      shown = searchMatchCount;
    } else {
      var rows = document.querySelectorAll("li[data-node]");
      shown = 0;
      for (var i = 0; i < rows.length; i++) {
        if (isRowVisible(rows[i])) shown++;
      }
    }
    el.setAttribute("data-count-shown", String(shown));
    el.setAttribute("data-count-total", String(total));
    el.textContent = shown + " of " + total + " shown";
  }

  /** "Collapse all" (D476, node P5-N075, criterion 1): closes every
   * node's own \`<details>\` at once — what folds every branch to the
   * tree's top level, since a row's children sit inside that \`<details>\`
   * and nowhere else (treePage.ts's nesting) — and keeps the result the
   * same way a single toggle does (D224): no persistence of its own. */
  function collapseAll() {
    if (!document.querySelector("[data-tree]")) return;
    var all = document.querySelectorAll("li[data-node] > details");
    for (var i = 0; i < all.length; i++) all[i].open = false;
    rememberFoldState();
    updateShownCount();
  }

  /** A node's own title or identifier element, with the term
   * case-insensitively marked (\`<mark>\`) when it occurs, or restored
   * to its plain text otherwise. Wrapping part of the text in
   * \`<mark>\` does not change \`el.textContent\`'s concatenation, so
   * re-reading it here on every keystroke always answers the original
   * text, never an already-marked fragment. */
  function setHighlighted(el, term) {
    var original = el.textContent || "";
    if (!term) {
      el.textContent = original;
      return;
    }
    var idx = original.toLowerCase().indexOf(term);
    if (idx === -1) {
      el.textContent = original;
      return;
    }
    el.textContent = "";
    if (idx > 0) {
      el.appendChild(document.createTextNode(original.slice(0, idx)));
    }
    var mark = document.createElement("mark");
    mark.textContent = original.slice(idx, idx + term.length);
    el.appendChild(mark);
    var rest = original.slice(idx + term.length);
    if (rest) el.appendChild(document.createTextNode(rest));
  }

  /** The search box's own index of what the tree itself never carries
   * (node P5-N088, criteria 1 to 3; node P5-N063, C1, criterion 6,
   * still binding: no decision's question anywhere inside the tree) —
   * a decision's id and text, open or closed, and a check node's id,
   * each resolved to the node whose row should show as a match
   * (../view/treePage.ts's \`searchIndexAttr\` — an attribute, not a
   * \`<script>\`: V11 leaves this page none to spare). Read fresh on
   * every search: cheap, and safe across a page the script replaces
   * wholesale (\`replacePage\`). */
  function searchIndex() {
    var el = document.querySelector("[data-search-index]");
    if (!el) return { decisions: [], checks: [] };
    try {
      var parsed = JSON.parse(el.getAttribute("data-search-index") || "{}");
      return {
        decisions: parsed.decisions || [],
        checks: parsed.checks || [],
      };
    } catch (e) {
      return { decisions: [], checks: [] };
    }
  }

  /** Every node id the search index above resolves \`term\` to: a
   * decision whose id or text (question and summary) carries it, or a
   * check node whose id does (node P5-N088, criteria 1 to 3). */
  function indexMatchedNodes(term) {
    var index = searchIndex();
    var matched = {};
    for (var i = 0; i < index.decisions.length; i++) {
      var d = index.decisions[i];
      var id = (d.id || "").toLowerCase();
      var text = (d.text || "").toLowerCase();
      if (id.indexOf(term) !== -1 || text.indexOf(term) !== -1) {
        matched[d.node] = true;
      }
    }
    for (var j = 0; j < index.checks.length; j++) {
      var c = index.checks[j];
      if ((c.id || "").toLowerCase().indexOf(term) !== -1) {
        matched[c.node] = true;
      }
    }
    return matched;
  }

  /** Whether \`row\` itself matches \`term\`, over its title, identifier
   * and outcome (the search box's own fields, C5.1) — the outcome read
   * from \`data-outcome\` (../treePage.ts), never shown as text. Does
   * not look at \`indexed\` (node P5-N088's decision and check index,
   * \`indexMatchedNodes\`): that is resolved once per search, over
   * every row, by the caller. */
  function rowMatchesSearch(row, term) {
    var title = row.querySelector(".row-title");
    var hay =
      (title ? title.textContent : "") +
      " " +
      (row.getAttribute("data-node") || "") +
      " " +
      (row.getAttribute("data-outcome") || "");
    return hay.toLowerCase().indexOf(term) !== -1;
  }

  /** The fold state the owner had just before the search box's first
   * character, restored when it is cleared again (criterion 3); null
   * while the box is empty. */
  var preSearchFolds = null;

  /** The term the box currently carries, trimmed and lower-cased, or
   * "" while it is empty (node P5-N088): \`selectNode\` reads this to
   * find, inside a freshly loaded panel, the decision or verification
   * that term found, and scroll it into sight. */
  var activeSearchTerm = "";

  /** Reverts every row's hidden, dimmed and marked state to plain
   * (the search box cleared). A plan line's header (P5-N099) carries
   * no title or identifier to unhighlight, only the same hidden flag
   * a row carries. */
  function clearSearchMarks() {
    var rows = document.querySelectorAll("li[data-node]");
    for (var i = 0; i < rows.length; i++) {
      rows[i].removeAttribute("data-search-hidden");
      rows[i].removeAttribute("data-search-dim");
      var title = rows[i].querySelector(".row-title");
      if (title) setHighlighted(title, "");
      var idEl = rows[i].querySelector("[data-node-id]");
      if (idEl) setHighlighted(idEl, "");
    }
    var headers = document.querySelectorAll("li[data-line]");
    for (var h = 0; h < headers.length; h++) {
      headers[h].removeAttribute("data-search-hidden");
    }
  }

  /** Hides a plan line's header (P5-N099) exactly when none of the
   * roots between it and the next header (or the end of the tree) is
   * left visible — the same rule the search applies to a row, so no
   * header stands over a line with no visible root (criterion 3 of
   * the refinements). */
  function applySearchToLineHeaders() {
    var headers = document.querySelectorAll("ul.tree>li[data-line]");
    for (var i = 0; i < headers.length; i++) {
      var header = headers[i];
      var visible = false;
      var sibling = header.nextElementSibling;
      while (sibling && !sibling.hasAttribute("data-line")) {
        if (!sibling.hasAttribute("data-search-hidden")) {
          visible = true;
          break;
        }
        sibling = sibling.nextElementSibling;
      }
      if (visible) header.removeAttribute("data-search-hidden");
      else header.setAttribute("data-search-hidden", "");
    }
  }

  /** Filters the tree over \`term\` (already trimmed and lower-cased),
   * or restores it when \`term\` is empty (node P5-N067, C5). */
  function applySearch(term) {
    if (!document.querySelector("[data-tree]")) return;
    if (!term) {
      activeSearchTerm = "";
      clearSearchMarks();
      if (preSearchFolds) {
        restoreDetailsState(preSearchFolds);
        saveFoldState(preSearchFolds);
      }
      preSearchFolds = null;
      searchMatchCount = null;
      updateShownCount();
      return;
    }
    activeSearchTerm = term;
    if (preSearchFolds === null) preSearchFolds = detailsState();
    var all = Array.prototype.slice.call(
      document.querySelectorAll("li[data-node]"),
    );
    var indexed = indexMatchedNodes(term);
    var selfMatch = {};
    searchMatchCount = 0;
    for (var i = 0; i < all.length; i++) {
      var nodeId = all[i].getAttribute("data-node");
      var matches = rowMatchesSearch(all[i], term) || !!indexed[nodeId];
      selfMatch[nodeId] = matches;
      if (matches) searchMatchCount++;
    }
    for (var j = 0; j < all.length; j++) {
      var row = all[j];
      var isSelf = selfMatch[row.getAttribute("data-node")];
      var hasDescendant = false;
      var inner = row.querySelectorAll("li[data-node]");
      for (var k = 0; k < inner.length; k++) {
        if (selfMatch[inner[k].getAttribute("data-node")]) {
          hasDescendant = true;
          break;
        }
      }
      var hasAncestor = false;
      var p = row.parentElement;
      while (p) {
        if (
          p.tagName === "LI" &&
          p.hasAttribute("data-node") &&
          selfMatch[p.getAttribute("data-node")]
        ) {
          hasAncestor = true;
          break;
        }
        p = p.parentElement;
      }
      var show = isSelf || hasDescendant || hasAncestor;
      if (show) row.removeAttribute("data-search-hidden");
      else row.setAttribute("data-search-hidden", "");
      if (show && !isSelf) row.setAttribute("data-search-dim", "");
      else row.removeAttribute("data-search-dim");
      var title = row.querySelector(".row-title");
      if (title) setHighlighted(title, isSelf ? term : "");
      var idEl = row.querySelector("[data-node-id]");
      if (idEl) setHighlighted(idEl, isSelf ? term : "");
    }
    applySearchToLineHeaders();
    // Every row left visible has its own \`<details>\` opened, so the
    // path to any match needs no fold of the owner's own (criteria 1
    // and 2); a hidden row's fold does not matter, left as it is.
    for (var m = 0; m < all.length; m++) {
      var li = all[m];
      if (li.hasAttribute("data-search-hidden")) continue;
      var first = li.firstElementChild;
      if (first && first.tagName === "DETAILS") first.open = true;
    }
    updateShownCount();
  }

  function showChangedBanner() {
    if (document.querySelector("[data-plan-changed]")) return;
    var main = document.querySelector("main");
    if (!main) return;
    var p = document.createElement("p");
    p.className = "committed";
    p.setAttribute("data-plan-changed", "");
    p.appendChild(document.createTextNode("The plan changed. "));
    var button = document.createElement("button");
    button.type = "button";
    button.textContent = "Update";
    button.addEventListener("click", function () {
      replacePage(true);
    });
    p.appendChild(button);
    main.insertBefore(p, main.firstChild);
  }

  /** The panel's own container, or null on a page that carries none
   * (P5-N017, X1). */
  function panelContainer() {
    return document.querySelector("[data-node-panel]");
  }

  /** The owner's queue (node P5-N068, C6), as the server rendered it
   * with nothing selected: captured once, here, before anything else
   * on the page runs, and refreshed by \`replaceWholePage\` whenever a
   * poll swaps in a fresh one with nothing selected, so
   * \`closePanel\`'s restore stays no staler than the last such swap. */
  var ownerQueueHtml = (function () {
    var panel = panelContainer();
    return panel ? panel.innerHTML : "";
  })();

  function markSelected(id) {
    var rows = document.querySelectorAll("li[data-node].selected");
    for (var i = 0; i < rows.length; i++) rows[i].classList.remove("selected");
    if (!id) return;
    var all = document.querySelectorAll("li[data-node]");
    for (var j = 0; j < all.length; j++) {
      if (all[j].getAttribute("data-node") === id) {
        all[j].classList.add("selected");
        break;
      }
    }
  }

  /** The ids each shown row waits for, among the shown nodes
   * (treePage.ts's \`data-after\`), and the row element for each id. */
  function readRows() {
    var rows = {};
    var after = {};
    var all = document.querySelectorAll("li[data-node]");
    for (var i = 0; i < all.length; i++) {
      var id = all[i].getAttribute("data-node");
      rows[id] = all[i];
      var raw = all[i].getAttribute("data-after") || "";
      after[id] = raw === "" ? [] : raw.split(" ");
    }
    return { rows: rows, after: after };
  }

  /** The ids reachable from \`id\` by following \`edges\` (a map from an
   * id to the ids it points at), one step away or further, by the
   * shortest path. */
  function reachable(edges, id) {
    var direct = {};
    var indirect = {};
    var seen = {};
    seen[id] = true;
    var frontier = edges[id] || [];
    var queue = [];
    for (var i = 0; i < frontier.length; i++) {
      if (seen[frontier[i]]) continue;
      direct[frontier[i]] = true;
      seen[frontier[i]] = true;
      queue.push(frontier[i]);
    }
    while (queue.length > 0) {
      var next = queue.shift();
      var onward = edges[next] || [];
      for (var j = 0; j < onward.length; j++) {
        var target = onward[j];
        if (seen[target]) continue;
        seen[target] = true;
        indirect[target] = true;
        queue.push(target);
      }
    }
    return { direct: direct, indirect: indirect };
  }

  /** \`edges\`, with every arrow reversed. */
  function reversed(edges) {
    var out = {};
    for (var id in edges) {
      if (Object.prototype.hasOwnProperty.call(edges, id)) out[id] = [];
    }
    for (var src in edges) {
      if (!Object.prototype.hasOwnProperty.call(edges, src)) continue;
      var targets = edges[src];
      for (var k = 0; k < targets.length; k++) {
        out[targets[k]].push(src);
      }
    }
    return out;
  }

  var DEP_CLASSES = [
    "dep-requires",
    "dep-requires-indirect",
    "dep-required-by",
    "dep-required-by-indirect",
  ];

  function clearDependencyHighlight() {
    for (var i = 0; i < DEP_CLASSES.length; i++) {
      var marked = document.querySelectorAll("li.".concat(DEP_CLASSES[i]));
      for (var j = 0; j < marked.length; j++) {
        marked[j].classList.remove(DEP_CLASSES[i]);
      }
    }
  }

  function markIds(rows, ids, className) {
    for (var id in ids) {
      if (!Object.prototype.hasOwnProperty.call(ids, id)) continue;
      if (rows[id]) rows[id].classList.add(className);
    }
  }

  /** What \`id\` requires and what requires it, each direct and
   * transitive, highlighted in two colours (P5-N023, X6). */
  function highlightDependencies(id) {
    clearDependencyHighlight();
    var read = readRows();
    var requires = reachable(read.after, id);
    var requiredBy = reachable(reversed(read.after), id);
    markIds(read.rows, requires.direct, "dep-requires");
    markIds(read.rows, requires.indirect, "dep-requires-indirect");
    markIds(read.rows, requiredBy.direct, "dep-required-by");
    markIds(read.rows, requiredBy.indirect, "dep-required-by-indirect");
  }

  /** The second action's own reach, into the panel (node P5-N088,
   * criteria 1 and 3): the active search term's own decision or
   * verification, scrolled into sight. A decision match is any
   * \`[data-decision]\` whose id or whole text (its \`<details>\`'s own
   * "View context", folded, included: \`textContent\` reads it
   * regardless) carries the term; opens the closed-decisions
   * \`<details>\` first when the match sits inside one. A check node's
   * match is \`[data-verify-of]\` carrying its id. Does nothing when
   * no search is running, or the panel carries no match of either
   * kind — a plain title or identifier match needs no reveal beyond
   * the row itself already selected. */
  function revealSearchMatch(panel, term) {
    if (!term) return;
    var decisions = panel.querySelectorAll("[data-decision]");
    for (var i = 0; i < decisions.length; i++) {
      var el = decisions[i];
      var id = (el.getAttribute("data-decision") || "").toLowerCase();
      var text = (el.textContent || "").toLowerCase();
      if (id.indexOf(term) !== -1 || text.indexOf(term) !== -1) {
        var details = el.closest("details");
        if (details) details.open = true;
        el.scrollIntoView({ block: "center" });
        return;
      }
    }
    var checks = panel.querySelectorAll("[data-verify-of]");
    for (var j = 0; j < checks.length; j++) {
      var checkId = (checks[j].getAttribute("data-verify-of") || "").toLowerCase();
      if (checkId.indexOf(term) !== -1) {
        checks[j].scrollIntoView({ block: "center" });
        return;
      }
    }
  }

  function selectNode(id) {
    var panel = panelContainer();
    var base = panel && panel.getAttribute("data-panel-base");
    if (!panel || !base) return;
    panel.setAttribute("data-selected", id);
    markSelected(id);
    highlightDependencies(id);
    fetch(base + encodeURIComponent(id), { credentials: "same-origin" })
      .then(function (res) {
        return res.text();
      })
      .then(function (html) {
        // A later selection may have landed first; show only the
        // panel this fetch was for.
        if (panel.getAttribute("data-selected") === id) {
          panel.innerHTML = html;
          revealSearchMatch(panel, activeSearchTerm);
        }
      })
      .catch(function () {
        if (panel.getAttribute("data-selected") === id) {
          panel.innerHTML =
            '<div class="panel" data-node-panel-content data-node-panel-error><p class="error" data-error>The panel could not be fetched. Try again.</p></div>';
        }
      });
  }

  /** One \`localStorage\` key per project (D224; scoped per-project by
   * P2-N057, several projects now sharing one deployment and one
   * browser). */
  var LAST_SEEN_SHA_KEY = "view-last-seen-sha";

  function lastSeenSha() {
    try {
      return window.localStorage.getItem(scopedKey(LAST_SEEN_SHA_KEY));
    } catch (e) {
      return null;
    }
  }

  function rememberSeenSha(sha) {
    try {
      window.localStorage.setItem(scopedKey(LAST_SEEN_SHA_KEY), sha);
    } catch (e) {
      // No storage: every load looks like the first, which is safe.
    }
  }

  function changedSinceBase() {
    var panel = panelContainer();
    return panel ? panel.getAttribute("data-changed-since-base") : null;
  }

  /** Adds the "changed since you last looked" flag to each named
   * node's row, once. */
  function markChangedSince(ids) {
    var wanted = {};
    for (var i = 0; i < ids.length; i++) wanted[ids[i]] = true;
    var rows = document.querySelectorAll("li[data-node]");
    for (var j = 0; j < rows.length; j++) {
      var row = rows[j];
      if (!wanted[row.getAttribute("data-node")]) continue;
      if (row.querySelector("[data-changed-flag]")) continue;
      var title = row.querySelector(".row-title");
      if (!title) continue;
      var flag = document.createElement("span");
      flag.className = "flag f-changed";
      flag.setAttribute("data-changed-flag", "");
      flag.textContent = "changed since you last looked";
      title.insertAdjacentElement("afterend", flag);
    }
  }

  /** Compares this page's SHA against the one remembered for the last
   * page the owner had open, marks what changed, and remembers this
   * one in its place (node P5-N019, X2). Safe to call on any page: it
   * does nothing without both a SHA and the tree page's
   * \`data-changed-since-base\`. */
  function checkChangedSince() {
    var base = changedSinceBase();
    var sha = currentSha();
    if (!base || !sha) return;
    var last = lastSeenSha();
    if (!last || last === sha) {
      rememberSeenSha(sha);
      return;
    }
    fetch(base + encodeURIComponent(last), { credentials: "same-origin" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data && data.changed) markChangedSince(data.changed);
      })
      .catch(function () {
        // Nothing to compare against: nothing is marked.
      })
      .then(function () {
        rememberSeenSha(sha);
      });
  }

  function closePanel() {
    var panel = panelContainer();
    if (!panel) return;
    panel.removeAttribute("data-selected");
    panel.innerHTML = ownerQueueHtml;
    markSelected(null);
    clearDependencyHighlight();
  }

  /** Every node needing the owner, in tree order (document order, the
   * server renders depth-first). */
  function attentionNodes() {
    return Array.prototype.slice.call(
      document.querySelectorAll("li[data-node][data-attention]"),
    );
  }

  /** Opens every \`<details>\` an element sits inside, so its row shows
   * without the owner folding anything by hand. */
  function unfoldTo(el) {
    var p = el.parentElement;
    while (p) {
      if (p.tagName === "DETAILS") p.open = true;
      p = p.parentElement;
    }
  }

  function goToNextAttention() {
    var nodes = attentionNodes();
    if (nodes.length === 0) return;
    var panel = panelContainer();
    var selected = panel ? panel.getAttribute("data-selected") : null;
    var at = -1;
    if (selected) {
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute("data-node") === selected) {
          at = i;
          break;
        }
      }
    }
    var target = nodes[(at + 1) % nodes.length];
    unfoldTo(target);
    selectNode(target.getAttribute("data-node"));
    target.scrollIntoView({ block: "center" });
  }

  /** Band 1's status chips (node P5-N090): each one's own dropdown,
   * closed by hiding its \`[data-chip-list]\` and clearing its button's
   * \`aria-expanded\` — never by touching CSS, which the page's
   * Content-Security-Policy would block as an inline style. */
  function closeChipList(list) {
    if (!list || list.hasAttribute("hidden")) return;
    list.setAttribute("hidden", "");
    var wrap = list.closest("[data-chip-wrap]");
    var button = wrap ? wrap.querySelector("[data-chip]") : null;
    if (button) button.setAttribute("aria-expanded", "false");
  }

  /** Closes every open chip list except \`keep\` (its own, left alone
   * while it opens or while a choice inside it is being handled) — how
   * a press outside every one of them closes it (criterion 4), and how
   * opening one closes any other already open. */
  function closeOtherChipLists(keep) {
    var lists = document.querySelectorAll("[data-chip-list]");
    for (var i = 0; i < lists.length; i++) {
      if (lists[i] !== keep) closeChipList(lists[i]);
    }
  }

  /** Flips a just-opened list from its default \`left:0\` to anchor on
   * the chip's own right edge instead, when \`left:0\` would run the
   * list past the viewport's right edge — a narrow phone screen, a
   * chip past the middle of band 1 (criterion 4). A class, never a
   * style attribute, which the page's CSP would block. */
  function positionChipList(list) {
    list.classList.remove("chip-list--flip");
    var vw = document.documentElement.clientWidth || window.innerWidth;
    if (list.getBoundingClientRect().right > vw) {
      list.classList.add("chip-list--flip");
    }
  }

  function toggleChipList(button) {
    var wrap = button.closest("[data-chip-wrap]");
    var list = wrap ? wrap.querySelector("[data-chip-list]") : null;
    if (!list) return;
    if (list.hasAttribute("hidden")) {
      closeOtherChipLists(list);
      list.removeAttribute("hidden");
      positionChipList(list);
      button.setAttribute("aria-expanded", "true");
    } else {
      closeChipList(list);
    }
  }

  document.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || typeof target.closest !== "function") return;
    // A press outside every open chip list closes all of them
    // (criterion 4); a press inside one, or on its own chip, leaves
    // that one for the branches below to decide.
    var ownWrap = target.closest("[data-chip-wrap]");
    closeOtherChipLists(
      ownWrap ? ownWrap.querySelector("[data-chip-list]") : null,
    );
    if (target.closest("[data-panel-close]")) {
      ev.preventDefault();
      closePanel();
      return;
    }
    if (target.closest("[data-next-attention]")) {
      ev.preventDefault();
      goToNextAttention();
      return;
    }
    if (target.closest("[data-collapse-all]")) {
      ev.preventDefault();
      collapseAll();
      return;
    }
    var chip = target.closest("[data-chip]");
    if (chip) {
      ev.preventDefault();
      toggleChipList(chip);
      return;
    }
    var chipChoice = target.closest("[data-chip-select]");
    if (chipChoice && panelContainer()) {
      ev.preventDefault();
      closeChipList(chipChoice.closest("[data-chip-list]"));
      var id = chipChoice.getAttribute("data-chip-select");
      var row = document.querySelector('li[data-node="' + id + '"]');
      if (row) {
        unfoldTo(row);
        row.scrollIntoView({ block: "center" });
      }
      selectNode(id);
      return;
    }
    var selector = target.closest("[data-select]");
    if (!selector || !panelContainer()) return;
    if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
      return; // a modified click opens the full page instead
    }
    ev.preventDefault();
    // Unfolds the clicked row's own path too (node P5-N067, C5,
    // criterion 2): already open on most clicks, since a hidden row
    // cannot be clicked, but the search's own forced opens are undone
    // by a later clear, so this keeps the click's own two actions
    // sound regardless of what the search box did first.
    unfoldTo(selector);
    selectNode(selector.getAttribute("data-select"));
  });

  // The search box (node P5-N067, C5): filters as the owner types,
  // restores as it is cleared.
  document.addEventListener("input", function (ev) {
    var target = ev.target;
    if (!target || typeof target.matches !== "function") return;
    if (!target.matches("[data-search-input]")) return;
    applySearch(target.value.trim().toLowerCase());
  });

/** The tree's own \`[data-tree-base]\` (node P5-N020, X3): the
   * skeleton's full path, with no id to append, unlike the node
   * panel and changed-since bases. Null on a page carrying no tree. */
  function treeBase() {
    var el = document.querySelector("[data-tree]");
    return el ? el.getAttribute("data-tree-base") : null;
  }

  // The page's one status vocabulary (node P5-N064, C2; the
  // specification's "Nine classes, six marks", D438), mirroring
  // ./parts.ts's \`markForClass\` and \`GUTTER_MARK_GLYPH\`: \`in-progress\`
  // and \`parked\` carry no mark, read instead from the absence of a
  // key here.
  var MARK_FOR_CLASS = {
    gated: "needs you",
    blocked: "blocked",
    "in-flight": "running",
    actionable: "ready",
    waiting: "waiting",
    paused: "waiting",
    done: "done",
  };
  var MARK_GLYPH = {
    "needs you": "■",
    blocked: "✕",
    running: "●",
    ready: "○",
    waiting: "–",
    done: "✓",
  };

  /** The element the "needs the owner" highlight is painted on: the
   * leaf's own \`div\`, or the row's own \`<summary>\` — always the
   * \`<li>\`'s first element, before any nested row (treePage.ts,
   * \`visit\`). Every other patch below scopes its lookups to this
   * element too, not the \`<li>\` itself: a row with children nests its
   * own content and its descendants' rows as siblings inside the same
   * \`<details>\`, so \`row.querySelector\` would reach past this row's
   * own (possibly absent) flag into a descendant's already-rendered
   * one. */
  function ownRowBody(row) {
    var first = row.firstElementChild;
    if (!first) return null;
    return first.tagName === "DETAILS" ? first.firstElementChild : first;
  }

  /** Creates, updates or removes this row's own decision-count badge
   * (treePage.ts, \`decisionCountBadge\`): the one piece of the tree's
   * prose this child (P5-N063, C1) turned into a plain count, so a
   * background patch can keep it current with no reload. */
  function patchDecisionCount(row, n) {
    var body = ownRowBody(row);
    if (!body) return;
    var existing = body.querySelector("[data-decisions-of]");
    if (n.own.decisions > 0) {
      if (!existing) {
        existing = document.createElement("span");
        existing.className = "dcount";
        body.appendChild(existing);
      }
      existing.setAttribute("data-decisions-of", row.getAttribute("data-node"));
      existing.textContent = String(n.own.decisions);
    } else if (existing) {
      existing.parentNode.removeChild(existing);
    }
  }

  /** Sets or clears this row's own D222 quasi-status, kept as a
   * visual edge on the \`<li>\` itself, never a text flag (D438's "Nine
   * classes six marks"; treePage.ts, \`visit\`). */
  function patchOwnQuasi(row, n) {
    if (n.own.quasi > 0) {
      row.setAttribute("data-quasi", "");
      if (n.quasiKind === "questioned") row.setAttribute("data-quasi-strong", "");
      else row.removeAttribute("data-quasi-strong");
    } else {
      row.removeAttribute("data-quasi");
      row.removeAttribute("data-quasi-strong");
    }
  }

  /** Marks or clears \`data-attention\` and its highlight (treePage.ts,
   * \`needsAttention\`): the one thing \`attentionNodes\` reads to find
   * the next node that needs the owner. */
  function patchAttention(row, n) {
    var needs = n.own.owner > 0 || n.own.decisions > 0;
    if (needs) row.setAttribute("data-attention", "");
    else row.removeAttribute("data-attention");
    var body = ownRowBody(row);
    if (body) body.classList.toggle("attention", needs);
  }

  /** Updates "Next node that needs you (N)" to the skeleton's own
   * total (treePage.ts, \`nextAttentionControl\`): the button's label
   * and \`disabled\` state. \`goToNextAttention\` itself reads
   * \`data-attention\` on each row, patched by \`patchAttention\` above,
   * so it finds a newly-attention node with no reload either way. */
  function patchAttentionControl(nodes) {
    var button = document.querySelector("[data-next-attention]");
    if (!button) return;
    var total = 0;
    for (var i = 0; i < nodes.length; i++) {
      var own = nodes[i].own;
      if (own.owner > 0 || own.decisions > 0) total++;
    }
    button.textContent =
      total > 0
        ? "Next node that needs you (" + total + ")"
        : "Nothing needs you";
    button.disabled = total === 0;
  }

  /** Creates, updates or removes this row's own gutter mark
   * (./parts.ts's \`gutterMark\`, node P5-N064, C2): a glyph only, its
   * accessible name the mark's own word, first among the row's own
   * elements, as a fresh render places it. */
  function patchMark(row, n) {
    var body = ownRowBody(row);
    if (!body) return;
    var mark = MARK_FOR_CLASS[n.status] || null;
    var existing = body.querySelector("[data-mark]");
    if (mark) {
      if (!existing) {
        existing = document.createElement("span");
        body.insertBefore(existing, body.firstChild);
      }
      existing.setAttribute("data-mark", mark);
      existing.setAttribute("class", "mark m-" + mark.replace(" ", "-"));
      existing.setAttribute("role", "img");
      existing.setAttribute("aria-label", mark);
      existing.setAttribute("title", mark);
      existing.textContent = MARK_GLYPH[mark];
    } else if (existing) {
      existing.parentNode.removeChild(existing);
    }
  }

  // Node P5-N100, criterion 1: the plain word a fresh render would
  // carry in the row's own title attribute, mirroring
  // ../model/check.js's VERIFICATION_STATUS_LABEL.
  var VERIFY_STATUS_LABEL = {
    waiting: "waiting for a reviewer",
    reviewing: "being reviewed",
    failed: "failed",
    passed: "passed",
  };

  /** This row's own "data-verify-status" and its plain-word title
   * (node P5-N100, criterion 1), kept in step with a fresh render's
   * own attribute; removed once the skeleton answers none. */
  function patchVerifyStatus(row, n) {
    if (n.verifyStatus) {
      row.setAttribute("data-verify-status", n.verifyStatus);
      row.setAttribute(
        "title",
        VERIFY_STATUS_LABEL[n.verifyStatus] || n.verifyStatus,
      );
    } else {
      row.removeAttribute("data-verify-status");
      row.removeAttribute("title");
    }
  }

  /** Patches one row's always-present fields (mark, title) from its
   * skeleton entry, together with the marks the owner's attention and
   * D222's quasi-status depend on, and its own decision count
   * (node P5-N037; node P5-N063, C1, which turned the row's open
   * decisions into a plain count). What is left — the hold's reason,
   * the decisions' own text — is "the tree without its prose" (the
   * specification's "Terms introduced") and stays as it was until a
   * real reload: the node panel already carries both. */
  function patchRow(row, n) {
    var title = row.querySelector(".row-title");
    if (title) title.textContent = n.title;
    patchMark(row, n);
    patchOwnQuasi(row, n);
    patchDecisionCount(row, n);
    patchAttention(row, n);
    patchVerifyStatus(row, n);
  }

  /** Fetches the skeleton and patches the rendered rows against it in
   * place, in lieu of fetching the whole page (node P5-N020, X3).
   * Answers whether it could: false when there is no tree base, the
   * fetch failed, or a node was added or removed since the rows were
   * rendered — the one case this patch does not attempt, left to the
   * whole-page fetch it falls back to. */
  /** Patches the rendered rows against an already-fetched skeleton
   * (node P5-N020, X3; also used in place by a write's own answer,
   * node P5-N021, X4). False without patching anything: there is no
   * tree on this page, the skeleton carries no \`nodes\`, or a node was
   * added or removed since the rows were rendered — the one case this
   * does not attempt. */
  function patchRowsFrom(data) {
    if (!data || !data.nodes) return false;
    if (!document.querySelector("[data-tree]")) return false;
    var rows = {};
    var existing = document.querySelectorAll("li[data-node]");
    for (var i = 0; i < existing.length; i++) {
      rows[existing[i].getAttribute("data-node")] = existing[i];
    }
    var seen = {};
    for (var j = 0; j < data.nodes.length; j++) {
      var id = data.nodes[j].id;
      seen[id] = true;
      if (!rows[id]) return false; // a node added: fall back
    }
    for (var rowId in rows) {
      if (Object.prototype.hasOwnProperty.call(rows, rowId) && !seen[rowId]) {
        return false; // a node removed: fall back
      }
    }
    for (var k = 0; k < data.nodes.length; k++) {
      patchRow(rows[data.nodes[k].id], data.nodes[k]);
    }
    patchAttentionControl(data.nodes);
    var shaEl = document.querySelector("[data-sha]");
    if (shaEl && data.sha) shaEl.textContent = data.sha;
    var fetchedEl = document.querySelector("[data-fetched]");
    if (fetchedEl && data.fetchedAt) fetchedEl.textContent = data.fetchedAt;
    rememberFoldState();
    return true;
  }

  /** Fetches the skeleton and patches the rendered rows against it in
   * place, in lieu of fetching the whole page (node P5-N020, X3). */
  function patchFromSkeleton() {
    var base = treeBase();
    if (!base) return Promise.resolve(false);
    return fetch(base, { credentials: "same-origin" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        return patchRowsFrom(data);
      })
      .catch(function () {
        return false;
      });
  }

  /** The whole-page fetch (section 3's original behaviour): every
   * poll-triggered "Update" click (\`force\`), and the fallback from
   * \`patchFromSkeleton\` when the node set itself changed. */
  function replaceWholePage() {
    var scrollX = window.scrollX;
    var scrollY = window.scrollY;
    // The landing page's own tree pane scrolls on its own, not the
    // window (node P5-N063, C1): its scroll position is lost when
    // \`innerHTML\` below replaces it with a fresh element, unless kept
    // and restored here too.
    var treePane = document.querySelector(".split>section");
    var treeScrollTop = treePane ? treePane.scrollTop : null;
    var folds = detailsState();
    var panel = panelContainer();
    var selected = panel ? panel.getAttribute("data-selected") : null;
    fetch(location.pathname + location.search, {
      credentials: "same-origin",
    })
      .then(function (res) {
        if (!res.ok) throw new Error("fetch failed");
        return res.text();
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        document.title = doc.title;
        document.body.innerHTML = doc.body.innerHTML;
        restoreDetailsState(folds);
        attachFoldListeners();
        updateShownCount();
        window.scrollTo(scrollX, scrollY);
        if (treeScrollTop !== null) {
          var newTreePane = document.querySelector(".split>section");
          if (newTreePane) newTreePane.scrollTop = treeScrollTop;
        }
        if (selected) {
          selectNode(selected);
        } else {
          // Nothing was selected: the fresh body's own panel already
          // holds a current owner's queue, kept here for the next
          // close (criterion 16's outcome stays true after a swap,
          // not only at first load).
          var freshPanel = panelContainer();
          if (freshPanel) ownerQueueHtml = freshPanel.innerHTML;
        }
        checkChangedSince();
      })
      .catch(function () {
        // Left as it was; the next poll tries again.
      });
  }

  function replacePage(force) {
    if (!force && hasTypedText()) {
      showChangedBanner();
      return;
    }
    if (force) {
      replaceWholePage();
      return;
    }
    patchFromSkeleton().then(function (applied) {
      if (!applied) replaceWholePage();
    });
  }

  /** Compares an answered SHA against the page's own and reloads if
   * they differ (node P2-N025, C3; shared by the marker poll and the
   * Lambda-backed one it falls back to). */
  function applySha(sha) {
    var current = currentSha();
    if (sha && current && sha !== current) {
      replacePage(false);
    }
  }

  /** The marker's \`unexpected\` field is told apart by \`kind\`
   * (src/marker/s3Marker.ts): absent, it is C5's own \`UnexpectedCommit\`
   * (\`{sha, at, paths}\`); with \`kind: "unmirrored-head"\` or
   * \`"mirror-failed"\`, it is the mirror's \`MirrorDivergence\`
   * (node P2-N192), which names a \`commit\` (not a \`sha\`), or, on a
   * mirror failure, no commit or paths at all. One key per shape, so
   * the banner reads correctly whichever one a poll answers. */
  function unexpectedKey(info) {
    if (info.kind === "mirror-failed") return "mirror-failed:" + info.version;
    if (info.kind === "unmirrored-head") return "unmirrored-head:" + info.commit;
    return "push:" + info.sha;
  }

  function unexpectedText(info) {
    if (info.kind === "mirror-failed") {
      return (
        "Version " +
        info.version +
        " could not be mirrored: " +
        info.error
      );
    }
    var sha = info.kind === "unmirrored-head" ? info.commit : info.sha;
    return (
      "An unexpected commit, " +
      sha.slice(0, 7) +
      ", changed " +
      info.paths.join(", ") +
      " directly on GitHub, not through this service."
    );
  }

  /** An unexpected commit or divergence the marker names (node
   * P2-N025, C5; node P2-N192), or falsy to clear a banner a previous
   * poll showed (the service's own next write clears the marker's own
   * field the same way, src/marker/s3Marker.ts). One banner, kept or
   * removed by \`data-unexpected-key\` so a repeated poll answering the
   * same one does not duplicate it. */
  function applyUnexpected(info) {
    var shown = document.querySelector("[data-unexpected-alert]");
    if (!info) {
      if (shown && shown.parentNode) shown.parentNode.removeChild(shown);
      return;
    }
    var key = unexpectedKey(info);
    if (shown && shown.getAttribute("data-unexpected-key") === key) return;
    if (!shown) {
      var main = document.querySelector("main");
      if (!main) return;
      shown = document.createElement("p");
      shown.className = "error";
      shown.setAttribute("data-unexpected-alert", "");
      main.insertBefore(shown, main.firstChild);
    }
    shown.setAttribute("data-unexpected-key", key);
    shown.textContent = unexpectedText(info);
  }

  /** The main poll via \`versionPath()\` (the Lambda route, same as
   * every page before this node): the fallback once the marker URL
   * has expired, and the whole mechanism on a page with no marker
   * configured. */
  function pollVersionPath() {
    fetch(versionPath(), { credentials: "same-origin" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!data) return;
        if (data.sha) applySha(data.sha);
        applyUnexpected(data.unexpected);
      })
      .catch(function () {
        // Network error: the next tick tries again.
      });
  }

  /** The main poll via the marker's own presigned URL (node P2-N025,
   * C3): no Lambda call and no GitHub read while the plan does not
   * change (criteria 6, 7). A 403 means the URL has expired (ask A7:
   * there is no second mechanism to mint a fresh one without a
   * reload), so this falls back to \`pollVersionPath\` for the rest of
   * the page's life, starting with this tick. */
  function pollMarker(url) {
    fetch(url, { credentials: "omit" })
      .then(function (res) {
        if (res.status === 403) {
          markerExpired = true;
          pollVersionPath();
          return null;
        }
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!data) return;
        if (data.sha) applySha(data.sha);
        applyUnexpected(data.unexpected);
      })
      .catch(function () {
        // Network error, not necessarily expiry: keep trying the
        // marker URL on the next tick rather than falling back.
      });
  }

  function poll() {
    if (!isLive()) return;
    var url = markerUrl();
    if (url && !markerExpired) {
      pollMarker(url);
    } else {
      pollVersionPath();
    }
  }

  if (isLive()) {
    window.setInterval(function () {
      if (document.visibilityState === "visible") poll();
    }, POLL_MS);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") poll();
    });
  }

  // The time the view was in focus (P6-N011): accumulates the seconds
  // \`document.visibilityState\` holds "visible" and posts them at the
  // settings' bucket and again on hide, by \`navigator.sendBeacon\` —
  // a \`fetch\` begun in a hidden page's handler is routinely
  // cancelled (F3). Absent \`focusPostPath()\`, nothing here runs: a
  // page read at a named ref, or whose project has the tier off,
  // posts nothing.
  if (isLive() && focusPostPath()) {
    var focusVisibleSince =
      document.visibilityState === "visible" ? Date.now() : null;
    var focusAccumulatedSeconds = 0;
    var focusBucketSeconds = focusBucketMinutes() * 60;

    var focusTick = function () {
      if (focusVisibleSince === null) return;
      var now = Date.now();
      focusAccumulatedSeconds += (now - focusVisibleSince) / 1000;
      focusVisibleSince = now;
    };

    var postFocus = function () {
      focusTick();
      var path = focusPostPath();
      if (!path || focusAccumulatedSeconds <= 0) return;
      var seconds = Math.round(focusAccumulatedSeconds);
      var body = "seconds=" + encodeURIComponent(String(seconds));
      try {
        navigator.sendBeacon(
          path,
          new Blob([body], { type: "application/x-www-form-urlencoded" }),
        );
      } catch (err) {
        // A dropped beacon is a lost post either way (F3); nothing
        // here can retry it without a page to run on.
      }
      focusAccumulatedSeconds = 0;
    };

    window.setInterval(function () {
      focusTick();
      if (focusAccumulatedSeconds >= focusBucketSeconds) postFocus();
    }, POLL_MS);

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") {
        focusVisibleSince = Date.now();
      } else {
        postFocus();
        focusVisibleSince = null;
      }
    });

    window.addEventListener("pagehide", postFocus);
  }

  checkChangedSince();
  restoreFoldState();
  attachFoldListeners();
  updateShownCount();

  // The owner's actions (criteria 7-10): one click of a decision's or
  // a node's action form takes over the submit, shows at once that it
  // was taken and the page is waiting, and refuses a second one while
  // the first is in flight. Delegated on \`document\` so it keeps
  // working after \`replacePage\` swaps the body in.

  var pending = false;

  function actionForms() {
    return document.querySelectorAll(ACTION_FORMS);
  }

  function setFormsDisabled(disabled) {
    var forms = actionForms();
    for (var i = 0; i < forms.length; i++) {
      var buttons = forms[i].querySelectorAll("button");
      for (var j = 0; j < buttons.length; j++) {
        buttons[j].disabled = disabled;
      }
    }
  }

  function clearActionStatus(form) {
    var existing = form.querySelector("[data-action-status]");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  function showActionStatus(form, text, isError) {
    clearActionStatus(form);
    var p = document.createElement("p");
    p.className = isError ? "error" : "note";
    p.setAttribute("data-action-status", isError ? "error" : "pending");
    p.appendChild(document.createTextNode(text));
    form.appendChild(p);
  }

  /** The words for a failed or timed-out action (criterion 9): the
   * server's own error page names the problem in \`[data-error]\`; a
   * timeout or a network failure has no such page. */
  function describeFailure(err, html) {
    if (err && err.name === "AbortError") {
      return (
        "No answer from the service within " +
        Math.round(ACTION_TIMEOUT_MS / 1000) +
        " seconds. Nothing is known to have changed. Try again."
      );
    }
    if (typeof html === "string") {
      var doc = new DOMParser().parseFromString(html, "text/html");
      var el = doc.querySelector("[data-error]");
      if (el && el.textContent.trim() !== "") return el.textContent.trim();
    }
    return "The request failed. Nothing is known to have changed. Try again.";
  }

  function formValues(form) {
    var data = new URLSearchParams();
    var fields = form.querySelectorAll("input, textarea, select");
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i];
      if (!field.name) continue;
      if (
        (field.type === "radio" || field.type === "checkbox") &&
        !field.checked
      ) {
        continue;
      }
      data.append(field.name, field.value);
    }
    return data;
  }

  /** The \`main\` carrying one node's own page, tagged with its id
   * (../view/nodePage.ts, \`renderNodePage\`), or null off that page. */
  function nodeMainFor(id) {
    var all = document.querySelectorAll("main[data-node-main]");
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute("data-node-main") === id) return all[i];
    }
    return null;
  }

  /** Every element naming \`id\` as an open decision, removed: the
   * tree's own per-node and project-decision lists are the one place
   * closing a decision does not already refresh by replacing a panel
   * or a node page whole (below). */
  function removeOpenDecision(id) {
    var all = document.querySelectorAll("[data-open-decision]");
    for (var i = 0; i < all.length; i++) {
      if (
        all[i].getAttribute("data-open-decision") === id &&
        all[i].parentNode
      ) {
        all[i].parentNode.removeChild(all[i]);
      }
    }
  }

  /** A write's own answer (node P5-N021, X4 of the specification of
   * P5-N003): the changed node's panel and page, and the tree's
   * counts, patched in place wherever this page carries them. No
   * whole page is fetched for a write that succeeds. */
  function applyWriteAnswer(data, form, label) {
    patchRowsFrom(data.tree);
    if (data.decisionClosed) removeOpenDecision(data.decisionClosed);
    var panel = panelContainer();
    if (
      data.node &&
      data.panel &&
      panel &&
      panel.getAttribute("data-selected") === data.node
    ) {
      panel.innerHTML = data.panel;
    }
    if (data.node && data.main) {
      var main = nodeMainFor(data.node);
      if (main) main.innerHTML = data.main;
    }
    // "Discuss with the assistant" (P5-N051): never a page or a panel
    // to replace, so the message is shown beside the form itself, and
    // the button's own label is restored either way.
    if (data.discuss && form) {
      var button = form.querySelector('button[type="submit"]');
      if (button && label) button.textContent = label;
      showActionStatus(form, data.discuss.message, !data.discuss.posted);
    }
    // An operation (node P2-N234): the same shape as "Discuss with the
    // assistant" above — never a page or a panel to replace, since the
    // call writes no state, only the journal.
    if (data.operation && form) {
      var opButton = form.querySelector('button[type="submit"]');
      if (opButton && label) opButton.textContent = label;
      showActionStatus(form, data.operation.message, !data.operation.started);
    }
  }

  document.addEventListener("submit", function (ev) {
    var form = ev.target;
    if (!form || typeof form.matches !== "function") return;
    if (!form.matches(ACTION_FORMS)) return;
    ev.preventDefault();
    if (pending) return; // a second click or submit sends nothing (criterion 8)
    pending = true;

    var button = form.querySelector('button[type="submit"]');
    var label = button ? button.textContent : "Sending";
    if (button) button.textContent = "Sending…";
    setFormsDisabled(true);
    showActionStatus(form, label + ". The page is waiting.", false);

    var controller = new AbortController();
    var timer = window.setTimeout(function () {
      controller.abort();
    }, ACTION_TIMEOUT_MS);

    fetch(form.getAttribute("action"), {
      method: "POST",
      credentials: "same-origin",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        // Tells an operation's own route apart from a plain form
        // submission (node P5-N087): the one thing standing between a
        // bare JSON document and this script's own takeover, once the
        // takeover itself did not happen in time.
        Accept: "application/json",
      },
      body: formValues(form).toString(),
    })
      .then(function (res) {
        window.clearTimeout(timer);
        if (!res.ok) {
          return res.text().then(function (html) {
            return Promise.reject({ html: html });
          });
        }
        return res.json();
      })
      .then(function (data) {
        pending = false;
        setFormsDisabled(false);
        applyWriteAnswer(data, form, label);
      })
      .catch(function (err) {
        window.clearTimeout(timer);
        pending = false;
        setFormsDisabled(false);
        if (button) button.textContent = label;
        showActionStatus(form, describeFailure(err, err && err.html), true);
      });
  });

  // The project select (node P5-N048, criterion 3): where this script
  // runs, choosing another project submits the form at once; the
  // button beside it is the only way without the script, and still
  // works with it.
  document.addEventListener("change", function (ev) {
    var select = ev.target;
    if (!select || typeof select.matches !== "function") return;
    if (!select.matches("[data-project-select] select")) return;
    if (select.form) select.form.submit();
  });
})();
`;
