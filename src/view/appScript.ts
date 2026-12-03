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
 *   before this node (criteria 6, 7). A second, independent poll of
 *   that same route, `versionPath()`, runs every `SAFETY_POLL_MS`
 *   regardless — the "safety poll" the specification of P2-N025
 *   names — so a commit made on GitHub by hand, which the marker is
 *   never told about, still reaches an open page (criterion 8).
 * - When the answered SHA differs from the page's own `data-sha`, it
 *   fetches the skeleton (`data-tree-base`, node P5-N020, X3) rather
 *   than the whole page and patches each existing row's badge, title,
 *   stage, attention mark and below-counts flags, and D222's own
 *   quasi-status flag, from it in place (node P5-N037). When a node
 *   was added or removed since the rows were rendered — the one case
 *   a patch cannot do —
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
 * clears the panel. A poll's `replacePage` keeps the open panel
 * across the swap by re-fetching it once the new body is in.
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
 * The folds and the unfold mode survive a reload (node P5-N020, X3;
 * D224): on load, with no `?open=` of its own, a fold state kept in
 * `localStorage` for this deployment overlays the server's defaults
 * (which `<details>` open, which `[data-open-mode]` reads as active),
 * and every toggle of a node's own `<details>` saves the new state.
 * Visiting a link that does carry `?open=` — the shareable link,
 * D224 — instead remembers what that produced as the new preference.
 * Nothing survives where `localStorage` is unavailable (private
 * browsing, blocked storage): the page simply shows the server's
 * defaults every time, never an error.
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
/** The safety poll's own period (node P2-N025, C3; the specification
 * of P2-N025, "C3 — the view off GitHub"): a slower, independent
 * check of `versionPath()` — the one call that still reads GitHub
 * (src/view/routes.ts, src/planRegister/registerFetcher.ts's
 * `fetchDefaultBranch` and `resolveCommitSha`) — so a commit made on
 * GitHub by hand, which never updates the marker (only a write this
 * service makes does, src/model/store.ts), still reaches an open page
 * (criterion 8). Runs beside the marker poll below, not instead of
 * it: the marker poll alone would never notice a commit the marker
 * itself was never told about. Exported so a test can check the
 * stated bound without parsing the script. */
export const SAFETY_POLL_MS = 60000;

export const VIEW_APP_SCRIPT = `(function () {
  "use strict";

  var POLL_MS = ${POLL_MS};
  var SAFETY_POLL_MS = ${SAFETY_POLL_MS};
  var ACTION_TIMEOUT_MS = ${ACTION_TIMEOUT_MS};
  var TEXT_FIELDS = 'input[type="text"], input:not([type]), textarea';
  var ACTION_FORMS = "form.decide, form.act";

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

  /** The folds and the unfold mode survive a reload (D224; node
   * P5-N020, X3): one \`localStorage\` key for this deployment, the
   * same pattern as \`LAST_SEEN_SHA_KEY\` below. Which nodes are
   * folded is the per-id state \`detailsState\` already reads; the
   * mode is read from whichever \`[data-open-mode]\` element the
   * server rendered as the active one. */
  var FOLD_STATE_KEY = "view-fold-state";
  var OPEN_MODES = ["owner", "active", "all", "roots"];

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

  function saveFoldState(mode, folds) {
    try {
      window.localStorage.setItem(
        scopedKey(FOLD_STATE_KEY),
        JSON.stringify({ mode: mode, folds: folds }),
      );
    } catch (e) {
      // No storage: folds simply do not survive a reload.
    }
  }

  function currentMode() {
    var active = document.querySelector("strong[data-open-mode]");
    return active ? active.getAttribute("data-open-mode") : null;
  }

  function rememberFoldState() {
    if (!document.querySelector("[data-tree]")) return;
    var mode = currentMode();
    if (!mode) return;
    saveFoldState(mode, detailsState());
  }

  /** Swaps which \`[data-open-mode]\` element is the active one
   * (a \`<strong>\`, no link) without a navigation, so a mode
   * remembered from \`localStorage\` reads back as active after a
   * plain reload that carried no \`?open=\` of its own. */
  function setActiveMode(mode) {
    if ((OPEN_MODES.indexOf(mode) === -1)) return;
    var all = document.querySelectorAll("[data-open-mode]");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var m = el.getAttribute("data-open-mode");
      var isActive = el.tagName === "STRONG";
      if (m === mode && !isActive) {
        var strong = document.createElement("strong");
        strong.setAttribute("data-open-mode", m);
        strong.textContent = el.textContent;
        el.parentNode.replaceChild(strong, el);
      } else if (m !== mode && isActive) {
        var a = document.createElement("a");
        a.setAttribute("data-open-mode", m);
        var params = new URLSearchParams(location.search);
        params.delete("open");
        if (m !== "owner") params.set("open", m);
        var query = params.toString();
        var base = projectPath() || "/view";
        a.setAttribute("href", query ? base + "?" + query : base);
        a.textContent = el.textContent;
        el.parentNode.replaceChild(a, el);
      }
    }
  }

  /** Every node's own \`<details>\` remembers its fold state on toggle
   * (node P5-N020, X3). Re-run after any replacement of the tree's
   * markup, since a fresh \`<details>\` carries no listener of its
   * own. */
  function attachFoldListeners() {
    var all = document.querySelectorAll("li[data-node] > details");
    for (var i = 0; i < all.length; i++) {
      all[i].addEventListener("toggle", rememberFoldState);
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
    setActiveMode(stored.mode);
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

  function selectNode(id) {
    var panel = panelContainer();
    var base = panel && panel.getAttribute("data-panel-base");
    if (!panel || !base) return;
    panel.removeAttribute("hidden");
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
    panel.setAttribute("hidden", "");
    panel.removeAttribute("data-selected");
    panel.innerHTML = "";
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

  document.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || typeof target.closest !== "function") return;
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
    var selector = target.closest("[data-select]");
    if (!selector || !panelContainer()) return;
    if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
      return; // a modified click opens the full page instead
    }
    ev.preventDefault();
    selectNode(selector.getAttribute("data-select"));
  });

/** The tree's own \`[data-tree-base]\` (node P5-N020, X3): the
   * skeleton's full path, with no id to append, unlike the node
   * panel and changed-since bases. Null on a page carrying no tree. */
  function treeBase() {
    var el = document.querySelector("[data-tree]");
    return el ? el.getAttribute("data-tree-base") : null;
  }

  var BADGE_TEXT = {
    gated: "waiting on the owner",
    blocked: "blocked",
    "in-flight": "in flight",
    "in-progress": "in progress",
    waiting: "waiting on a dependency",
    actionable: "ready",
    paused: "paused above",
    done: "done",
    parked: "parked",
  };
  var CLASS_LABEL = {
    gated: "waiting on the owner",
    blocked: "blocked",
    "in-flight": "in flight",
    "in-progress": "in progress, its children carry the work",
    waiting: "waiting on a dependency",
    actionable: "ready, starts automatically",
    paused: "paused by a hold or a park above",
    done: "done",
    parked: "parked",
  };

  /** The flags over what is below a row, in the order treePage.ts's
   * \`flags()\` renders them: waiting on the owner, in flight, ready,
   * recently finished — each the subtree's count minus this node's
   * own (treePage.ts, \`flags\`, \`Below\`). */
  var BELOW_FLAGS = [
    {
      attr: "data-below-owner",
      cls: "f-owner",
      count: function (below, own) {
        return below.owner - own.owner + (below.decisions - own.decisions);
      },
      label: function (count) {
        return count + " waiting on you below";
      },
    },
    {
      attr: "data-below-flight",
      cls: "f-flight",
      count: function (below, own) {
        return below.inFlight - own.inFlight;
      },
      label: function (count) {
        return count + " in flight below";
      },
    },
    {
      attr: "data-below-ready",
      cls: "f-ready",
      count: function (below, own) {
        return below.actionable - own.actionable;
      },
      label: function (count) {
        return count + " ready below";
      },
    },
    {
      attr: "data-below-quasi",
      cls: "f-quasi",
      count: function (below, own) {
        return below.quasi - own.quasi;
      },
      label: function (count) {
        return count + " recently finished below";
      },
    },
  ];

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

  /** Creates, updates or removes each below-count flag on a row, kept
   * in the order they are rendered server-side, anchored right after
   * \`.stage\` (treePage.ts, \`flags\`). */
  function patchBelowFlags(row, n) {
    var body = ownRowBody(row);
    if (!body) return;
    var anchor = body.querySelector(".stage");
    for (var i = 0; i < BELOW_FLAGS.length; i++) {
      var spec = BELOW_FLAGS[i];
      var count = spec.count(n.below, n.own);
      var existing = body.querySelector("[" + spec.attr + "]");
      if (count > 0) {
        if (!existing) {
          existing = document.createElement("span");
          existing.className = "flag " + spec.cls;
          if (anchor) anchor.insertAdjacentElement("afterend", existing);
          else body.appendChild(existing);
        }
        existing.setAttribute(spec.attr, String(count));
        existing.textContent = spec.label(count);
        anchor = existing;
      } else if (existing) {
        existing.parentNode.removeChild(existing);
      }
    }
  }

  /** Creates, updates or removes this row's own "recently finished"
   * flag (D222), right after its badge (treePage.ts, \`treeRow\`). */
  function patchOwnQuasi(row, n) {
    var body = ownRowBody(row);
    if (!body) return;
    var existing = body.querySelector("[data-quasi]");
    if (n.own.quasi > 0) {
      var strong = n.quasiKind === "questioned";
      if (!existing) {
        existing = document.createElement("span");
        var badge = body.querySelector("[data-class]");
        if (badge) badge.insertAdjacentElement("afterend", existing);
        else body.appendChild(existing);
      }
      existing.className = "flag f-quasi" + (strong ? " f-quasi-strong" : "");
      existing.setAttribute("data-quasi", "");
      if (strong) existing.setAttribute("data-quasi-strong", "");
      else existing.removeAttribute("data-quasi-strong");
      existing.textContent = strong ? "needs a look" : "recently finished";
    } else if (existing) {
      existing.parentNode.removeChild(existing);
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

  /** Patches one row's always-present fields (badge, title, stage)
   * from its skeleton entry, together with the marks the owner's
   * attention and D222's quasi-status depend on: whether it needs the
   * owner, its below-counts flags, and its own recently-finished flag
   * (node P5-N037). What is left — the outcome, the hold's reason,
   * open decisions — is "the tree without its prose" (the
   * specification's "Terms introduced") and stays as it was until a
   * real reload. */
  function patchRow(row, n) {
    var title = row.querySelector(".row-title");
    if (title) title.textContent = n.title;
    var badge = row.querySelector("[data-class]");
    if (badge) {
      badge.setAttribute("data-class", n.status);
      badge.setAttribute("class", "badge c-" + n.status);
      badge.setAttribute("title", CLASS_LABEL[n.status] || n.status);
      badge.textContent = BADGE_TEXT[n.status] || n.status;
    }
    var stage = row.querySelector(".stage");
    if (stage) {
      stage.textContent = n.stage === "done" ? "done" : "[" + n.stage + "]";
    }
    patchOwnQuasi(row, n);
    patchBelowFlags(row, n);
    patchAttention(row, n);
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
        window.scrollTo(scrollX, scrollY);
        if (selected) selectNode(selected);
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

  /** The main poll via \`versionPath()\` (the Lambda route, same as
   * every page before this node): the fallback once the marker URL
   * has expired, and the whole mechanism on a page with no marker
   * configured. \`safety\`, set only by \`safetyPoll\` below, marks the
   * request so the server answers it from its own slow, per-project
   * cache (\`SAFETY_POLL_MS\`) rather than the fast one this call would
   * otherwise share with the main poll — so the route's own GitHub
   * reads stay flat at criterion 8's bound whatever the number of open
   * tabs, each running this same interval on its own clock. */
  function pollVersionPath(safety) {
    var path = versionPath();
    if (safety) {
      path += (path.indexOf("?") === -1 ? "?" : "&") + "poll=safety";
    }
    fetch(path, { credentials: "same-origin" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data && data.sha) applySha(data.sha);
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
        if (data && data.sha) applySha(data.sha);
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

  /** The safety poll (node P2-N025, C3, criterion 8): always via
   * \`versionPath()\`, on its own slower interval, so a commit made on
   * GitHub by hand still reaches an open page even while the main
   * poll above is reading the marker and seeing nothing change.
   * Skipped once \`markerExpired\`: the main poll already covers
   * \`versionPath()\` at the faster \`POLL_MS\` cadence by then, so a
   * second, slower check of the same route would only add Lambda
   * calls with nothing left for it to catch sooner. */
  function safetyPoll() {
    if (!isLive() || markerExpired) return;
    pollVersionPath(true);
  }

  if (isLive()) {
    window.setInterval(function () {
      if (document.visibilityState === "visible") poll();
    }, POLL_MS);
    window.setInterval(function () {
      if (document.visibilityState === "visible") safetyPoll();
    }, SAFETY_POLL_MS);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") poll();
    });
  }

  checkChangedSince();
  restoreFoldState();
  attachFoldListeners();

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
  function applyWriteAnswer(data) {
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
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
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
        applyWriteAnswer(data);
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
