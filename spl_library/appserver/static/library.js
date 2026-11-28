/* ════════════════════════════════════════════════════════════════
   SPL Library — dashboard application
   Cloud-compatible: all logic in appserver/static, KV Store backed,
   no custom REST handlers, no external resources.
   ════════════════════════════════════════════════════════════════ */

require([
  'jquery',
  'splunkjs/mvc',
  'splunkjs/mvc/simplexml/ready!'
], function ($, mvc) {
  'use strict';

  /* ── Config ───────────────────────────────────────────────── */
  var APP = 'spl_library';
  var COLLECTION = 'spl_library_queries';
  var FAV_COLLECTION = 'spl_library_favorites';   // one doc per user: { _key: username, keys: [...] }
  var USAGE_COLLECTION = 'spl_library_usage';     // one doc per query: { _key: query key, count }
  var STARRED = 'Starred';
  var MINE = 'Mine';                   // queries the current user added
  // 'best' (relevance) is offered only while searching
  var SORTS = { best: 'Best match', newest: 'Newest', title: 'Title (A–Z)', used: 'Most used' };
  // Filters read from each query: SPL-derived ones, plus who added it
  var FACETS = ['index', 'sourcetype', 'cmd', 'author'];
  var FACET_TITLES = { index: 'Indexes', sourcetype: 'Sourcetypes', cmd: 'Commands', author: 'Added by' };
  var TIMES = {
    'added:7': 'Added in the last 7 days', 'added:30': 'Added in the last 30 days',
    'edited:7': 'Edited in the last 7 days', 'edited:30': 'Edited in the last 30 days',
    'used:7': 'Used in the last 7 days', 'used:30': 'Used in the last 30 days'
  };

  var CAT_COLLECTION = 'spl_library_categories'; // { _key, name, color, order }
  var OTHER = 'Other';                 // fallback category: cannot be renamed or deleted
  var RESERVED_NAMES = ['all', 'starred', 'mine'];
  var PALETTE = {
    // accent colours dots and stripes; text (where given) is the darker shade used
    // for category names, which needs 4.5:1 on the badge tint and the selected filter
    blue:   { dark: { bg: '#1a2740', accent: '#4f8ef7', text: '#7eb8f7' }, light: { bg: '#e6eefd', accent: '#2563eb', text: '#1d4ed8' } },
    green:  { dark: { bg: '#1a2c28', accent: '#3ecf8e' }, light: { bg: '#e1f7ec', accent: '#059669', text: '#047857' } },
    purple: { dark: { bg: '#2a1f38', accent: '#b085f5' }, light: { bg: '#f2e9fb', accent: '#7c3aed' } },
    amber:  { dark: { bg: '#2a2010', accent: '#f5a623' }, light: { bg: '#fdf1de', accent: '#d97706', text: '#92400e' } },
    teal:   { dark: { bg: '#102a2a', accent: '#2dd4bf' }, light: { bg: '#dff6f4', accent: '#0d9488', text: '#0f766e' } },
    pink:   { dark: { bg: '#331a2a', accent: '#f472b6' }, light: { bg: '#fce7f3', accent: '#db2777', text: '#be185d' } },
    red:    { dark: { bg: '#331a1d', accent: '#f87171' }, light: { bg: '#fee2e2', accent: '#dc2626', text: '#b91c1c' } },
    indigo: { dark: { bg: '#1e1f3a', accent: '#818cf8' }, light: { bg: '#e0e7ff', accent: '#4f46e5' } },
    slate:  { dark: { bg: '#1e2030', accent: '#8899aa' }, light: { bg: '#e9ecf2', accent: '#475569' } }
  };
  // Fixed keys make first-run seeding idempotent if two admins load the app at once
  var DEFAULT_CATEGORIES = [
    ['security', 'Security', 'blue'], ['network', 'Network', 'green'],
    ['application', 'Application', 'purple'], ['database', 'Database', 'amber'],
    ['performance', 'Performance', 'teal'], ['other', OTHER, 'slate']
  ].map(function (c, i) { return { _key: c[0], name: c[1], color: c[2], order: i }; });

  function categoryNames() { return state.categories.map(function (c) { return c.name; }); }
  function findCategory(name) {
    for (var i = 0; i < state.categories.length; i++) if (state.categories[i].name === name) return state.categories[i];
    return null;
  }
  function catStyle(name) {
    var c = findCategory(name);
    var swatch = PALETTE[c && c.color] || PALETTE.slate;
    var t = swatch[state.theme] || swatch.dark;
    return { bg: t.bg, accent: t.accent, text: t.text || t.accent };
  }

  /* ── Theme ────────────────────────────────────────────────── */
  var THEME_KEY = 'spl_library_theme';
  function loadTheme() {
    try {
      var t = window.localStorage.getItem(THEME_KEY);
      return t === 'light' ? 'light' : 'dark';
    } catch (e) { return 'dark'; }
  }
  function saveTheme(t) {
    try { window.localStorage.setItem(THEME_KEY, t); } catch (e) {}
  }

  // Per-browser display preferences; not shared or put in links
  var WRAP_KEY = 'spl_library_wrap';
  var VIEW_KEY = 'spl_library_view';
  function loadPref(key, fallback) {
    try { return window.localStorage.getItem(key) || fallback; } catch (e) { return fallback; }
  }
  function savePref(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) {}
  }

  /* ── Splunk plumbing ──────────────────────────────────────── */
  function localePrefix() {
    // e.g. /en-US/app/spl_library/library  ->  /en-US
    var parts = window.location.pathname.split('/');
    return parts.length > 1 && parts[1] ? '/' + parts[1] : '/en-US';
  }
  var KV_ROOT = localePrefix() + '/splunkd/__raw/servicesNS/nobody/' + APP +
                '/storage/collections/data/';

  function csrfToken() {
    var m = document.cookie.match(/splunkweb_csrf_token_[^=]*=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  function kv(method, path, body, collection) {
    return $.ajax({
      url: KV_ROOT + (collection || COLLECTION) + (path || '') + '?output_mode=json',
      type: method,
      contentType: 'application/json',
      data: body ? JSON.stringify(body) : undefined,
      headers: { 'X-Splunk-Form-Key': csrfToken(), 'X-Requested-With': 'XMLHttpRequest' }
    });
  }

  function currentUser() {
    try { return (window.$C && window.$C.USERNAME) || 'unknown'; }
    catch (e) { return 'unknown'; }
  }

  function searchUrl(spl) {
    return localePrefix() + '/app/' + APP + '/search?q=' +
           encodeURIComponent(spl.indexOf('|') === 0 ? spl : 'search ' + spl);
  }

  function today() { return new Date().toISOString().slice(0, 10); }

  /* ── State ────────────────────────────────────────────────── */
  var state = {
    queries: [], categories: DEFAULT_CATEGORIES.slice(), canManageCats: false,
    // scope: All, Starred or Mine. cats, tags and facets hold any number of
    // values each (a query matches any of them; tags can require all instead)
    search: '', scope: 'All', cats: [], tags: [], tagMode: 'any',
    facets: { index: [], sourcetype: [], cmd: [], author: [] }, time: '', drawer: false,
    sort: 'newest', view: loadPref(VIEW_KEY, 'cards'), lastUsed: {},
    retrying: null, loadFailed: false, catDraft: null, catError: null,
    favorites: [], usage: {}, wrap: loadPref(WRAP_KEY, 'on') !== 'off',
    modal: null, form: null, tagInput: '', formSnapshot: null, confirmDiscard: false,
    expanded: {}, linkKey: null, pendingOpen: null,
    loading: true, error: null, notice: null, formError: null,
    theme: loadTheme()
  };

  /* ── Shareable URL ────────────────────────────────────────── */
  // View state lives in the fragment (#q=..&cat=..&sort=..&open=..) because
  // Splunk uses query-string parameters for its own dashboard tokens.
  function uniqLower(list) {
    var seen = {};
    return list.filter(function (v) {
      var k = String(v).toLowerCase();
      if (!k || seen[k]) return false;
      seen[k] = true;
      return true;
    });
  }

  // cat may repeat: Starred or Mine set the scope, anything else is a category
  // (so older links such as #cat=Security and #cat=Starred still work)
  function readHash() {
    var p = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    state.scope = 'All';
    state.cats = [];
    p.getAll('cat').forEach(function (c) {
      if (c === STARRED || c === MINE) state.scope = c;
      else if (c && c !== 'All' && state.cats.indexOf(c) === -1) state.cats.push(c);
    });
    state.search = p.get('q') || '';
    state.tags = uniqLower(p.getAll('tag').map(function (t) { return t.toLowerCase(); }));
    state.tagMode = p.get('tagmode') === 'all' ? 'all' : 'any';
    FACETS.forEach(function (k) { state.facets[k] = uniqLower(p.getAll(k).map(function (v) { return v.toLowerCase(); })); });
    state.time = TIMES.hasOwnProperty(p.get('time')) ? p.get('time') : '';
    // Best match is the default while searching, the same as when typing a search
    state.sort = SORTS.hasOwnProperty(p.get('sort')) ? p.get('sort') : (state.search ? 'best' : 'newest');
    state.pendingOpen = p.get('open') || null;
    state.pendingNew = p.has('new');
  }

  function writeHash() {
    var p = new URLSearchParams();
    if (state.search) p.set('q', state.search);
    if (state.scope !== 'All') p.append('cat', state.scope);
    state.cats.forEach(function (c) { p.append('cat', c); });
    state.tags.forEach(function (t) { p.append('tag', t); });
    if (state.tags.length > 1 && state.tagMode === 'all') p.set('tagmode', 'all');
    FACETS.forEach(function (k) { state.facets[k].forEach(function (v) { p.append(k, v); }); });
    if (state.time) p.set('time', state.time);
    if (state.sort !== (state.search ? 'best' : 'newest') && !(state.sort === 'best' && !state.search)) p.set('sort', state.sort);
    if (state.linkKey && state.expanded[state.linkKey]) p.set('open', state.linkKey);
    var hash = p.toString();
    var base = window.location.pathname + window.location.search;
    if (base + (hash ? '#' + hash : '') !== base + window.location.hash) {
      window.history.replaceState(window.history.state, '', base + (hash ? '#' + hash : ''));
    }
  }

  function linkTo(key) {
    var l = window.location;
    return l.origin + l.pathname + l.search + '#' + new URLSearchParams({ open: key }).toString();
  }

  // Expands the query named by an incoming link; returns its key, or null.
  function applyPendingOpen() {
    var key = state.pendingOpen;
    state.pendingOpen = null;
    if (!key) return null;
    if (!findQuery(key)) {
      state.notice = 'The linked query was not found. It may have been deleted.';
      return null;
    }
    if (!filtered().some(function (q) { return q._key === key; })) resetFilters();
    state.expanded[key] = true;
    state.linkKey = key;
    return key;
  }

  /* ── Data ops ─────────────────────────────────────────────── */
  function findQuery(key) {
    for (var i = 0; i < state.queries.length; i++) if (state.queries[i]._key === key) return state.queries[i];
    return null;
  }

  // Resolves with the response, or null on any error, so optional data never blocks loading.
  function soft(req) {
    var d = $.Deferred();
    req.done(function (data) { d.resolve(data); }).fail(function () { d.resolve(null); });
    return d.promise();
  }

  // Seconds between retries while Splunk's KV Store is still starting (about a minute in all)
  var RETRY_DELAYS = [2, 3, 5, 8, 12, 15, 15];
  function retryable(xhr) { return xhr.status === 0 || xhr.status >= 500; }

  function collectionConfig(name) {
    return $.ajax({
      url: localePrefix() + '/splunkd/__raw/servicesNS/nobody/' + APP +
           '/storage/collections/config/' + name + '?output_mode=json',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
  }

  function loadAll(attempt) {
    attempt = attempt || 0;
    var extras = $.when(
      soft(kv('GET', '/' + encodeURIComponent(currentUser()), null, FAV_COLLECTION)),
      soft(kv('GET', '', null, USAGE_COLLECTION)),
      soft(kv('GET', '', null, CAT_COLLECTION)),
      soft(collectionConfig(CAT_COLLECTION))
    );
    kv('GET').done(function (data) {
      state.queries = Array.isArray(data) ? data : [];
      if (state.queries.length === 0) { seed(); return; }
      extras.done(function (fav, usage, cats, catConfig) {
        state.favorites = fav && Array.isArray(fav.keys) ? fav.keys : [];
        state.usage = {};
        (Array.isArray(usage) ? usage : []).forEach(function (u) {
          state.usage[u._key] = Number(u.count) || 0;
          if (u.last_used) state.lastUsed[u._key] = u.last_used;
        });
        var entry = catConfig && catConfig.entry && catConfig.entry[0];
        state.canManageCats = !!(entry && entry.acl && entry.acl.can_write);
        applyCategories(cats);
        state.loading = false; state.retrying = null; state.loadFailed = false; state.error = null;
        normalizeFilters();
        var opened = applyPendingOpen();
        render();
        if (opened) revealCard(opened);
        openPendingNew();
      });
    }).fail(function (xhr) {
      if (retryable(xhr) && attempt < RETRY_DELAYS.length) {
        state.retrying = { attempt: attempt + 1, of: RETRY_DELAYS.length };
        render();
        setTimeout(function () { loadAll(attempt + 1); }, RETRY_DELAYS[attempt] * 1000);
        return;
      }
      state.loading = false; state.retrying = null; state.loadFailed = true;
      state.error = 'Could not load library (HTTP ' + xhr.status + '). ' +
        'Check that the KV Store collection exists and you have read access.';
      render();
    });
  }

  function retryLoad() {
    state.error = null; state.loadFailed = false; state.loading = true;
    render();
    loadAll();
  }

  // Uses the stored categories, or seeds the defaults when the collection is empty.
  // When it could not be read at all (cats is null), the defaults are used without saving.
  function applyCategories(cats) {
    if (Array.isArray(cats) && cats.length) {
      state.categories = cats.map(function (c) {
        return { _key: c._key, name: String(c.name || ''), color: PALETTE[c.color] ? c.color : 'slate',
                 order: Number(c.order) || 0 };
      }).filter(function (c) { return c.name; }).sort(function (a, b) { return a.order - b.order; });
    } else {
      state.categories = DEFAULT_CATEGORIES.map(function (c) { return $.extend({}, c); });
      if (Array.isArray(cats) && state.canManageCats) {
        kv('POST', '/batch_save', state.categories, CAT_COLLECTION);
      }
    }
    if (!findCategory(OTHER)) {
      state.categories.push({ _key: 'other', name: OTHER, color: 'slate', order: state.categories.length });
    }
  }

  function normalizeFilters() {
    state.cats = state.cats.filter(findCategory);
    if (state.scope !== STARRED && state.scope !== MINE) state.scope = 'All';
  }

  function resetFilters() {
    state.search = ''; state.scope = 'All'; state.cats = []; state.tags = []; state.tagMode = 'any';
    FACETS.forEach(function (k) { state.facets[k] = []; });
    state.time = '';
    if (state.sort === 'best') state.sort = 'newest';
  }

  function seed() {
    var seeds = [
      { title: 'Failed Login Attempts (Last 24h)',
        description: 'Detects accounts with more than 5 failed logins — useful for brute-force detection.',
        spl: 'index=security sourcetype=WinEventLog EventCode=4625\n| stats count by Account_Name, src_ip\n| where count > 5\n| sort -count',
        category: 'Security', tags: 'security,authentication,windows' },
      { title: 'Top Bandwidth Consumers',
        description: 'Shows hosts consuming the most network bandwidth.',
        spl: 'index=network sourcetype=netflow\n| stats sum(bytes) as total_bytes by src_ip\n| sort -total_bytes\n| head 20\n| eval total_MB = round(total_bytes/1024/1024, 2)',
        category: 'Network', tags: 'network,bandwidth,performance' },
      { title: 'Error Rate by Service (Last Hour)',
        description: 'Percentage of ERROR-level events per service in the past hour.',
        spl: 'index=app_logs level=ERROR earliest=-1h\n| stats count as errors by service\n| appendcols [search index=app_logs earliest=-1h | stats count as total by service]\n| eval error_rate = round((errors/total)*100, 2)\n| sort -error_rate',
        category: 'Application', tags: 'errors,monitoring,application' },
      { title: 'DNS Lookup Failures',
        description: 'NXDOMAIN responses that may indicate C2 beacon activity or misconfigured hosts.',
        spl: 'index=dns sourcetype=dns_logs rcode=NXDOMAIN\n| stats count by src_ip, query\n| sort -count\n| head 50',
        category: 'Security', tags: 'dns,security,threat-hunting' },
      { title: 'DB Connect Job Duration & Errors',
        description: 'Extracts execution duration, status, and any localized error message from ' +
          'DB Connect (dbx_server) job_manager executions in _internal, useful for monitoring ' +
          'input job health and diagnosing failures.',
        spl: "index=_internal host=\"*\" sourcetype=dbx_server feature=input component=job_manager action=execute\n| rex field=_raw \"\\\"duration\\\":(?<duration>\\d+).*?\\\"status\\\":\\\"(?<status>[^\\\"]+)\\\"\"\n| eval duration_seconds=round(duration/1000,3)\n| rex field=_raw \"localizedMessage\\\":\\\"(?<last_error>.*?)\\\"(?=\\})\"\n| eval last_error=replace(last_error, \"\\\\\\\\\\\"\", \"\\\"\")\n| stats count by status,duration_seconds,name,last_error",
        category: 'Database', tags: 'dbconnect,dbx,internal,job_manager,monitoring' },
      { title: 'Microsoft 365 Add-on: OpenTelemetry Metrics by Data Input',
        description: 'Tracks OpenTelemetry event metrics reported by the Splunk Add-on for ' +
          'Microsoft Office 365, showing the max metric value per data input, useful for ' +
          'monitoring add-on health and per-input throughput.',
        spl: "index=_internal sourcetype=\"splunk:ta:o365:log\"  \"OpenTelemetry Metric: splunk.addon.events\"\n| rex field=_raw \"message=\\\"(?<message_action>[^\\\":]+)\"\n| chart max(value) by datainput",
        category: 'Application', tags: 'microsoft365,o365,addon,opentelemetry,monitoring' }
    ];
    var batch = seeds.map(function (s) {
      s.created_at = today(); s.updated_at = today(); s.author = 'seed';
      return s;
    });
    kv('POST', '/batch_save', batch).always(function () {
      // batch_save may not exist on all versions; fall back to singles
      kv('GET').done(function (data) {
        if (Array.isArray(data) && data.length > 0) {
          state.queries = data; state.loading = false; render();
        } else {
          var done = 0;
          batch.forEach(function (s) {
            kv('POST', '', s).always(function () {
              done++;
              if (done === batch.length) loadAll();
            });
          });
        }
      });
    });
  }

  function createQuery(q) {
    q.created_at = today(); q.updated_at = today(); q.author = currentUser();
    kv('POST', '', q).done(function (res) {
      q._key = res._key;
      state.queries.unshift(q);
      closeModal();
      showToast('Query added');
    }).fail(function (xhr) {
      saveFailed(saveError(xhr));
    });
  }

  function updateQuery(key, q) {
    q.updated_at = today();
    q.updated_by = currentUser();
    delete q._user; delete q._owner;
    kv('POST', '/' + encodeURIComponent(key), q).done(function () {
      for (var i = 0; i < state.queries.length; i++) {
        if (state.queries[i]._key === key) {
          state.queries[i] = $.extend({}, q, { _key: key });
          break;
        }
      }
      closeModal();
      showToast('Query saved');
    }).fail(function (xhr) {
      saveFailed(saveError(xhr));
    });
  }

  function saveFailed(message) {
    state.saving = false;
    state.formError = message;
    state.formInvalid = {};
    render();
    focusModalField('.sl-modal-actions .sl-btn-primary');
  }

  // Deletes straight away and offers Undo, which writes the query back under the
  // same key with its use count and star, so a deleted query can be fully restored.
  function deleteQuery(key) {
    var q = findQuery(key);
    if (!q) return;
    var snapshot = { query: $.extend({}, q), uses: state.usage[key] || 0,
                     starred: isFavorite(key), expanded: !!state.expanded[key] };
    // Where focus goes once the Undo notification has gone: the next card, else the previous
    var visible = filtered().map(function (x) { return x._key; });
    var at = visible.indexOf(key);
    var neighbour = visible[at + 1] || visible[at - 1] || null;
    kv('DELETE', '/' + encodeURIComponent(key)).done(function () {
      state.queries = state.queries.filter(function (q) { return q._key !== key; });
      delete state.expanded[key];
      if (state.linkKey === key) state.linkKey = null;
      if (state.usage[key]) {
        delete state.usage[key];
        kv('DELETE', '/' + encodeURIComponent(key), null, USAGE_COLLECTION);
      }
      if (state.favorites.indexOf(key) !== -1) {
        var prev = state.favorites.slice();
        state.favorites = state.favorites.filter(function (k) { return k !== key; });
        saveFavorites(prev);
      }
      render();
      showToast('Deleted \u201c' + (q.title || 'untitled') + '\u201d', 'Undo', function () { restoreQuery(snapshot); }, {
        focus: true,
        returnFocus: function () {
          if (neighbour && cardEl(neighbour)) focusInCard(neighbour, '.sl-card-toggle');
          else focusSearch();
        }
      });
    }).fail(function (xhr) {
      state.error = 'Delete failed (HTTP ' + xhr.status + '). You may not have write access.';
      render();
    });
  }

  function restoreQuery(snap) {
    var doc = $.extend({}, snap.query);
    delete doc._user;
    kv('POST', '/batch_save', [doc]).done(function () {
      state.queries.push(doc);
      if (snap.uses) {
        state.usage[doc._key] = snap.uses;
        state.lastUsed[doc._key] = new Date().toISOString();
        kv('POST', '/batch_save', [{ _key: doc._key, count: snap.uses, last_used: new Date().toISOString() }],
           USAGE_COLLECTION);
      }
      if (snap.starred && !isFavorite(doc._key)) {
        var prev = state.favorites.slice();
        state.favorites = state.favorites.concat([doc._key]);
        saveFavorites(prev);
      }
      if (snap.expanded) state.expanded[doc._key] = true;
      render();
      revealCard(doc._key);
      focusInCard(doc._key, '.sl-card-toggle');
      showToast('Query restored');
    }).fail(function (xhr) {
      state.error = 'Could not restore the query (HTTP ' + xhr.status + ').';
      render();
    });
  }

  function isFavorite(key) { return state.favorites.indexOf(key) !== -1; }

  function toggleFavorite(key) {
    var prev = state.favorites.slice();
    if (isFavorite(key)) state.favorites = state.favorites.filter(function (k) { return k !== key; });
    else state.favorites = state.favorites.concat([key]);
    saveFavorites(prev);
    render();
    focusInCard(key, '.sl-star');
  }

  // batch_save upserts by _key, so it creates the user's doc on first use.
  function saveFavorites(prev) {
    var keys = state.favorites.filter(findQuery);
    kv('POST', '/batch_save', [{ _key: currentUser(), keys: keys }], FAV_COLLECTION)
      .fail(function (xhr) {
        state.favorites = prev;
        state.error = 'Could not save favorites (HTTP ' + xhr.status + ').';
        render();
      });
  }

  function recordUse(key) {
    var n = (state.usage[key] || 0) + 1;
    state.usage[key] = n;
    state.lastUsed[key] = new Date().toISOString();
    // The KV Store has no atomic increment; simultaneous clicks by two people
    // can drop a count, which is acceptable for a popularity ranking.
    kv('POST', '/batch_save', [{ _key: key, count: n, last_used: new Date().toISOString() }],
       USAGE_COLLECTION);
    var cards = document.querySelectorAll('#sl-main .sl-card');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-key') === key) {
        var u = cards[i].querySelector('.sl-uses');
        if (u) u.textContent = usesText(n);
      }
    }
  }

  function usesText(n) { return n === 1 ? '1 use' : n + ' uses'; }

  function saveError(xhr) {
    if (xhr.status === 403) return 'Save failed: you do not have write permission on this collection.';
    return 'Save failed (HTTP ' + xhr.status + '). Please try again.';
  }

  /* ── Derived ──────────────────────────────────────────────── */
  function tagsOf(q) {
    if (!q.tags) return [];
    return String(q.tags).split(',').map(function (t) { return t.trim(); }).filter(Boolean);
  }

  function filtered() {
    var newest = function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); };
    var byTitle = function (a, b) {
      return String(a.title || '').localeCompare(String(b.title || ''), undefined, { sensitivity: 'base' });
    };
    var scores = {};
    var best = function (a, b) { return scores[b._key] - scores[a._key] || newest(a, b); };
    var order = {
      best: best,
      newest: newest,
      title: byTitle,
      used: function (a, b) { return (state.usage[b._key] || 0) - (state.usage[a._key] || 0) || newest(a, b); }
    }[effectiveSort()] || newest;
    var rows = state.queries.filter(function (q) { return matches(q); });
    if (order === best) rows.forEach(function (q) { scores[q._key] = relevance(q); });
    return rows.sort(order);
  }

  function effectiveSort() { return state.sort === 'best' && !searchTerms().length ? 'newest' : state.sort; }

  function inScope(q, scope) {
    return scope === 'All' || (scope === STARRED ? isFavorite(q._key) : q.author === currentUser());
  }

  /* ── Search syntax ────────────────────────────────────────────
     Words match anywhere, in any order; "quoted words" match as a phrase;
     field:word looks in one field only; a leading - excludes. */
  var SEARCH_FIELDS = {
    title: 'title', desc: 'description', description: 'description', tag: 'tag', tags: 'tag',
    spl: 'spl', author: 'author', by: 'author', cat: 'category', category: 'category',
    index: 'index', sourcetype: 'sourcetype', st: 'sourcetype', cmd: 'cmd', command: 'cmd'
  };
  var parsedFor = null, parsedTerms = [];
  function searchTerms() {
    if (parsedFor === state.search) return parsedTerms;
    var terms = [], re = /(-?)(?:([A-Za-z]+):)?(?:"([^"]*)"?|(\S+))/g, m;
    while ((m = re.exec(state.search))) {
      var field = m[2] ? SEARCH_FIELDS[m[2].toLowerCase()] : null;
      var text = m[3] !== undefined ? m[3] : m[4];
      // "sourcetype:splunk:x" style text that is not one of our fields is searched as typed
      if (m[2] && !field) text = m[2] + ':' + text;
      if (!text) continue;
      terms.push({ neg: m[1] === '-', field: field, text: text.toLowerCase() });
    }
    parsedFor = state.search;
    parsedTerms = terms;
    return terms;
  }

  function fieldText(q, f) {
    if (f === 'title') return q.title;
    if (f === 'description') return q.description;
    if (f === 'tag') return tagsOf(q).join('\n');
    if (f === 'spl') return q.spl;
    if (f === 'author') return q.author;
    if (f === 'category') return q.category;
    if (f === 'index' || f === 'sourcetype' || f === 'cmd') return splMeta(q.spl)[f].join('\n');
    return [q.title, q.description, q.spl, tagsOf(q).join(' ')].join('\n');
  }

  function termHits(q, t) { return String(fieldText(q, t.field) || '').toLowerCase().indexOf(t.text) !== -1; }

  // Higher for matches in the title, then tags, then the description, then the SPL
  function relevance(q) {
    var score = 0;
    searchTerms().forEach(function (t) {
      if (t.neg) return;
      if (t.field) { score += 4; return; }
      var title = String(q.title || '').toLowerCase();
      if (title.indexOf(t.text) !== -1) score += new RegExp('(^|\\W)' + t.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(title) ? 12 : 8;
      if (tagsOf(q).some(function (x) { return x.toLowerCase() === t.text; })) score += 6;
      else if (tagsOf(q).join(' ').toLowerCase().indexOf(t.text) !== -1) score += 3;
      if (String(q.description || '').toLowerCase().indexOf(t.text) !== -1) score += 3;
      if (String(q.spl || '').toLowerCase().indexOf(t.text) !== -1) score += 1;
    });
    return score;
  }

  // Search words to highlight in one field of a card
  function needles(field) {
    return searchTerms().filter(function (t) {
      return !t.neg && (!t.field || t.field === field ||
        (field === 'spl' && (t.field === 'index' || t.field === 'sourcetype' || t.field === 'cmd')));
    }).map(function (t) { return t.text; });
  }

  /* ── Values read from the SPL ─────────────────────────────── */
  var metaCache = {};
  function splMeta(spl) {
    spl = String(spl || '');
    if (metaCache.hasOwnProperty(spl)) return metaCache[spl];
    var m = { index: [], sourcetype: [], cmd: [] };
    var add = function (k, v) {
      v = String(v || '').toLowerCase();
      if (v && v !== '*' && m[k].indexOf(v) === -1) m[k].push(v);
    };
    var re = /(?:^|[^\w.])(index|sourcetype)\s*(?:=|::)\s*(?:"([^"]*)"|'([^']*)'|([^\s|()\[\]"']+))/gi, r;
    while ((r = re.exec(spl))) add(r[1].toLowerCase(), r[2] !== undefined ? r[2] : r[3] !== undefined ? r[3] : r[4]);
    tokenizeSpl(spl).forEach(function (tk) { if (tk.t === 'cmd') add('cmd', spl.slice(tk.s, tk.e)); });
    metaCache[spl] = m;
    return m;
  }

  function facetValues(q, k) {
    return k === 'author' ? [String(q.author || '').toLowerCase()].filter(Boolean) : splMeta(q.spl)[k];
  }

  function inTime(q, spec) {
    var parts = (spec || state.time).split(':'), since = Date.now() - Number(parts[1]) * 864e5;
    var when = parts[0] === 'added' ? q.created_at
      : parts[0] === 'edited' ? (q.updated_by ? q.updated_at : null)
      : state.lastUsed[q._key];
    var t = when ? Date.parse(when) : NaN;
    return !isNaN(t) && t >= since - 864e5;   // dates are whole days, so allow the day itself
  }

  // Whether a query passes every filter; skip leaves one out (scope, cats,
  // tags, a facet, time or search), which is how the live counts are worked out
  function matches(q, skip) {
    if (skip !== 'scope' && !inScope(q, state.scope)) return false;
    if (skip !== 'cats' && state.cats.length && state.cats.indexOf(q.category) === -1) return false;
    if (skip !== 'tags' && state.tags.length) {
      var have = tagsOf(q).map(function (t) { return t.toLowerCase(); });
      var test = function (t) { return have.indexOf(t.toLowerCase()) !== -1; };
      if (!(state.tagMode === 'all' ? state.tags.every(test) : state.tags.some(test))) return false;
    }
    for (var i = 0; i < FACETS.length; i++) {
      var k = FACETS[i], want = state.facets[k];
      if (skip === k || !want.length) continue;
      var vals = facetValues(q, k);
      if (!want.some(function (v) { return vals.indexOf(v) !== -1; })) return false;
    }
    if (skip !== 'time' && state.time && !inTime(q)) return false;
    if (skip === 'search') return true;
    return searchTerms().every(function (t) { return termHits(q, t) !== t.neg; });
  }

  function filtersActive() {
    return !!(state.search || state.scope !== 'All' || state.cats.length || state.tags.length || state.time ||
      FACETS.some(function (k) { return state.facets[k].length; }));
  }

  // How many queries each scope and category would show, given the other filters
  function counts() {
    var c = {};
    var pool = state.queries.filter(function (q) { return matches(q, 'scope'); });
    ['All', STARRED, MINE].forEach(function (sc) {
      c[sc] = pool.filter(function (q) { return inScope(q, sc); }).length;
    });
    pool = state.queries.filter(function (q) { return matches(q, 'cats'); });
    categoryNames().forEach(function (cat) {
      c[cat] = pool.filter(function (q) { return q.category === cat; }).length;
    });
    return c;
  }

  // Values of one facet among the queries the other filters leave, most common first
  function facetCounts(k) {
    var counts = {}, names = {};
    state.queries.forEach(function (q) {
      if (!matches(q, k)) return;
      facetValues(q, k).forEach(function (v) {
        counts[v] = (counts[v] || 0) + 1;
        if (!names[v]) names[v] = k === 'author' ? q.author : v;
      });
    });
    return Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); })
      .map(function (v) { return { value: v, label: names[v], count: counts[v] }; });
  }

  // Tags among the queries the other filters leave, most used first. With
  // "all" selected tags must match together, so counts include the current tags.
  function tagFacets() {
    var counts = {}, names = {};
    state.queries.forEach(function (q) {
      if (!matches(q, state.tagMode === 'all' ? null : 'tags')) return;
      var seen = {};
      tagsOf(q).forEach(function (t) {
        var k = t.toLowerCase();
        if (seen[k]) return;
        seen[k] = true;
        counts[k] = (counts[k] || 0) + 1;
        names[k] = names[k] || t;
      });
    });
    return Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); })
      .map(function (k) { return { value: k, label: names[k], count: counts[k] }; });
  }

  /* ── Render ───────────────────────────────────────────────── */
  var $root = $('#spl-library-root');

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  var SVG_OPEN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
                 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
  var ICONS = {
    search:  SVG_OPEN + '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    filter:  SVG_OPEN + '<path d="M4 6h16M7 12h10M10 18h4"/></svg>',
    sun:     SVG_OPEN + '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4' +
             'M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon:    SVG_OPEN + '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    chevron: SVG_OPEN + '<path d="M6 9l6 6 6-6"/></svg>',
    user:    SVG_OPEN + '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>',
    viewCards: SVG_OPEN + '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/></svg>',
    viewList: SVG_OPEN + '<path d="M9 6h12M9 12h12M9 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/></svg>',
    up:      SVG_OPEN + '<path d="M18 15l-6-6-6 6"/></svg>',
    trash:   SVG_OPEN + '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    star:    SVG_OPEN + '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>'
  };
  ICONS.starOn = ICONS.star.replace('fill="none"', 'fill="currentColor"');
  function icon(cls, name) {
    var s = el('span', cls);
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICONS[name];
    return s;
  }

  function firstLine(text) {
    var lines = String(text || '').split('\n');
    for (var i = 0; i < lines.length; i++) if (lines[i].trim()) return lines[i].trim();
    return '';
  }

  // While searching, preview the line that contains the match instead of the first line.
  function previewLine(spl, words) {
    words = [].concat(words || []).filter(Boolean);
    if (words.length) {
      var lines = String(spl || '').split('\n');
      for (var i = 0; i < lines.length; i++) {
        var low = lines[i].toLowerCase();
        if (words.some(function (w) { return low.indexOf(w.toLowerCase()) !== -1; })) return lines[i].trim();
      }
    }
    return firstLine(spl);
  }

  /* ── SPL syntax highlighting ──────────────────────────────── */
  var KW_ANYCASE = { by: 1, as: 1, over: 1, output: 1, outputnew: 1 };
  var KW_UPPER = { AND: 1, OR: 1, NOT: 1, XOR: 1 };
  var RE_WORD = /[A-Za-z_][\w.:]*/y;
  var RE_NUM = /\d+(?:\.\d+)?/y;
  var RE_FN = /\s*\(/y;
  var RE_CMP = /\s*(?:!=|<=|>=|==|=|<|>)/y;
  function sticky(re, text, at) { re.lastIndex = at; var m = re.exec(text); return m ? m[0] : null; }

  // Splits SPL into spans of {s, e, t}; t is a token class or null for plain text.
  // Commands follow a pipe or an opening bracket; fields precede a comparison.
  function tokenizeSpl(text) {
    var out = [], plain = 0, i = 0, n = text.length, expectCmd = false, w;
    function emit(s, e, t) {
      if (s > plain) out.push({ s: plain, e: s, t: null });
      out.push({ s: s, e: e, t: t });
      plain = e;
    }
    function afterWordChar(at) { return /[\w.]/.test(text.charAt(at - 1)); }
    while (i < n) {
      var ch = text.charAt(i);
      if (text.substr(i, 3) === '```') {
        var close = text.indexOf('```', i + 3);
        var end = close === -1 ? n : close + 3;
        emit(i, end, 'cm'); i = end; expectCmd = false;
      } else if (ch === '"' || ch === "'") {
        var j = i + 1;
        while (j < n && text.charAt(j) !== ch) j += text.charAt(j) === '\\' ? 2 : 1;
        j = Math.min(j + 1, n);
        emit(i, j, ch === '"' ? 'str' : 'fld'); i = j; expectCmd = false;
      } else if (ch === '|' || ch === '[' || ch === ']') {
        emit(i, i + 1, 'pipe'); i++; expectCmd = ch !== ']';
      } else if ((w = sticky(RE_WORD, text, i)) && !afterWordChar(i)) {
        var t = null, after = i + w.length;
        if (expectCmd) t = 'cmd';
        else if (sticky(RE_FN, text, after) !== null) t = 'fn';
        else if (sticky(RE_CMP, text, after) !== null) t = 'fld';
        else if (KW_ANYCASE[w.toLowerCase()] || KW_UPPER[w]) t = 'kw';
        if (t) emit(i, after, t);
        i = after; expectCmd = false;
      } else if ((w = sticky(RE_NUM, text, i)) && !afterWordChar(i)) {
        emit(i, i + w.length, 'num'); i += w.length; expectCmd = false;
      } else {
        if (!/\s/.test(ch)) expectCmd = false;
        i++;
      }
    }
    if (n > plain) out.push({ s: plain, e: n, t: null });
    return out;
  }

  // Ranges of text matching any of the words, merged where they overlap
  function matchRanges(text, words) {
    var out = [], hay = text.toLowerCase();
    // Lower-casing can change length for a few Unicode characters; skip highlighting then
    if (hay.length !== text.length) return out;
    [].concat(words || []).forEach(function (w) {
      var n = String(w || '').toLowerCase();
      if (!n) return;
      for (var i = hay.indexOf(n); i !== -1; i = hay.indexOf(n, i + n.length)) out.push([i, i + n.length]);
    });
    out.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    out.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push(r.slice());
    });
    return merged;
  }

  // Appends text to parent as token spans, wrapping search matches in <mark>.
  // Builds DOM nodes from textContent only, so query text can never inject HTML.
  function appendRich(parent, text, tokens, needle) {
    var ranges = matchRanges(text, needle), r = 0;
    tokens.forEach(function (tk) {
      var pos = tk.s;
      while (pos < tk.e) {
        while (r < ranges.length && ranges[r][1] <= pos) r++;
        var hit = r < ranges.length && ranges[r][0] <= pos;
        var stop = Math.min(tk.e, hit ? ranges[r][1] : (r < ranges.length ? ranges[r][0] : tk.e));
        var piece = text.slice(pos, stop);
        var node = tk.t ? el('span', 'sl-tk-' + tk.t, piece) : document.createTextNode(piece);
        if (hit) { var mark = el('mark', 'sl-hit'); mark.appendChild(node); node = mark; }
        parent.appendChild(node);
        pos = stop;
      }
    });
    return parent;
  }

  function highlighted(tag, cls, text, needle) {
    text = String(text || '');
    return appendRich(el(tag, cls), text, [{ s: 0, e: text.length, t: null }], needle);
  }

  function splBlock(tag, cls, spl, needle) {
    spl = String(spl || '');
    return appendRich(el(tag, cls), spl, tokenizeSpl(spl), needle);
  }

  function copyText(text) {
    function legacyCopy() {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (err) {}
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).catch(legacyCopy);
    } else {
      legacyCopy();
    }
  }

  function confirmButton(btn, label) {
    var original = btn.textContent;
    btn.textContent = '✓ ' + label;
    btn.classList.add('copied');
    setTimeout(function () { btn.textContent = original; btn.classList.remove('copied'); }, 1800);
  }

  function cardEl(key) {
    var cards = document.querySelectorAll('#sl-main .sl-card');
    for (var i = 0; i < cards.length; i++) if (cards[i].getAttribute('data-key') === key) return cards[i];
    return null;
  }

  function focusInCard(key, selector) {
    var c = cardEl(key), f = c && c.querySelector(selector);
    if (f) f.focus();
  }

  function revealCard(key) {
    var c = cardEl(key);
    if (!c) return;
    c.scrollIntoView({ block: 'center' });
    c.classList.add('sl-flash');
    setTimeout(function () { c.classList.remove('sl-flash'); }, 1800);
  }

  // 'YYYY-MM-DD' (as stored) to "today", "yesterday", "3 days ago" or "on 2026-01-02"
  function relativeDay(date) {
    var then = Date.parse(String(date || '') + 'T00:00:00Z'), now = Date.parse(today() + 'T00:00:00Z');
    if (isNaN(then)) return 'recently';
    var days = Math.round((now - then) / 86400000);
    if (days <= 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return days + ' days ago';
    return 'on ' + date;
  }

  function duplicateQuery(q) {
    openModal(null);
    state.form = {
      title: 'Copy of ' + (q.title || ''), description: q.description || '', spl: q.spl || '',
      category: findCategory(q.category) ? q.category : categoryNames()[0], tags: tagsOf(q)
    };
    state.formSnapshot = formSignature(state.form);
    state.returnFocus = function () { focusInCard(q._key, '.sl-more'); };
    render();
    focusModalField('.sl-input');
  }

  /* ── Card "More" menu ──────────────────────────────────────── */
  // Lives at the root with fixed positioning because cards clip their overflow
  // (and .sl-app's containment would anchor position:fixed to itself).
  var menu = null;
  function closeMenu(refocus) {
    if (!menu) return;
    var m = menu;
    menu = null;
    if (m.el.parentNode) m.el.parentNode.removeChild(m.el);
    m.button.setAttribute('aria-expanded', 'false');
    if (refocus && document.body.contains(m.button)) m.button.focus();
  }

  function openMenu(button, q, focusIndex) {
    closeMenu(false);
    var list = el('div', 'sl-menu');
    list.setAttribute('role', 'menu');
    list.setAttribute('aria-label', 'More actions for ' + (q.title || 'query'));
    [
      // the last value says whether focus goes back to the ⋯ button afterwards;
      // the others move it themselves (into a dialog, or to the Undo button)
      ['Copy link', 'sl-menu-link', function () { copyText(linkTo(q._key)); showToast('Link copied'); }, true],
      ['Duplicate', 'sl-menu-duplicate', function () { duplicateQuery(q); }, false],
      ['Edit', 'sl-menu-edit', function () { openModal(q); }, false],
      ['Delete', 'sl-menu-delete', function () { deleteQuery(q._key); }, false]
    ].forEach(function (item) {
      var b = el('button', 'sl-menu-item ' + item[1], item[0]);
      b.type = 'button';
      b.tabIndex = -1;
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', function (e) { e.stopPropagation(); closeMenu(item[3]); item[2](); });
      list.appendChild(b);
    });
    list.addEventListener('keydown', function (e) {
      var items = list.querySelectorAll('.sl-menu-item');
      var i = Array.prototype.indexOf.call(items, document.activeElement);
      var go = function (j) { e.preventDefault(); items[(j + items.length) % items.length].focus({ preventScroll: true }); };
      if (e.key === 'ArrowDown') go(i + 1);
      else if (e.key === 'ArrowUp') go(i - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(items.length - 1);
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
      else if (e.key === 'Tab') closeMenu(true);
    });
    $root[0].appendChild(list);
    button.setAttribute('aria-expanded', 'true');
    menu = { el: list, button: button };
    positionMenu();
    var items = list.querySelectorAll('.sl-menu-item');
    items[focusIndex < 0 ? items.length - 1 : focusIndex].focus({ preventScroll: true });
  }

  // Below the button (above it if there is no room); follows it when the page
  // scrolls, and closes once the button has scrolled out of view
  function positionMenu() {
    if (!menu) return;
    var r = menu.button.getBoundingClientRect(), list = menu.el;
    if (r.bottom < 0 || r.top > window.innerHeight) { closeMenu(false); return; }
    var top = r.bottom + 4;
    if (top + list.offsetHeight > window.innerHeight - 8) top = r.top - list.offsetHeight - 4;
    list.style.top = top + 'px';
    list.style.left = Math.max(8, Math.min(r.right - list.offsetWidth, window.innerWidth - list.offsetWidth - 8)) + 'px';
  }

  function toggleMenu(button, q) {
    if (menu && menu.button === button) closeMenu(true);
    else openMenu(button, q, 0);
  }

  document.addEventListener('mousedown', function (e) {
    if (menu && !menu.el.contains(e.target) && !menu.button.contains(e.target)) closeMenu(false);
  }, true);
  window.addEventListener('scroll', positionMenu, true);
  window.addEventListener('resize', positionMenu);

  /* ── Notifications ─────────────────────────────────────────── */
  // One message at a time at the bottom of the screen; kept across re-renders
  // With an action, opts.focus moves focus to its button so keyboard users can
  // reach it; the notification then stays while it has focus or the pointer, and
  // opts.returnFocus says where focus goes when it closes.
  var toast = null, toastTimer = null, toastReturn = null;
  function showToast(message, actionLabel, action, opts) {
    opts = opts || {};
    hideToast(true);
    toast = el('div', 'sl-toast');
    toast.setAttribute('role', 'status');
    toast.appendChild(el('span', 'sl-toast-text', message));
    var delay = actionLabel ? 8000 : 3000;
    var arm = function () { clearTimeout(toastTimer); toastTimer = setTimeout(function () { hideToast(); }, delay); };
    var b = null;
    if (actionLabel) {
      b = el('button', 'sl-toast-action', actionLabel);
      b.type = 'button';
      b.addEventListener('click', function () { hideToast(true); action(); });
      toast.appendChild(b);
      toastReturn = opts.returnFocus || null;
      var t = toast;
      t.addEventListener('mouseenter', function () { clearTimeout(toastTimer); });
      t.addEventListener('focusin', function () { clearTimeout(toastTimer); });
      t.addEventListener('mouseleave', function () { if (!t.contains(document.activeElement)) arm(); });
      t.addEventListener('focusout', function (e) { if (!t.contains(e.relatedTarget) && !t.matches(':hover')) arm(); });
      t.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideToast(); }
      });
    }
    $root[0].appendChild(toast);
    arm();
    if (b && opts.focus) b.focus({ preventScroll: true });
  }
  // keepFocus: the caller moves focus itself, so returnFocus is not used
  function hideToast(keepFocus) {
    clearTimeout(toastTimer);
    var had = toast && toast.contains(document.activeElement);
    if (toast && toast.parentNode) toast.parentNode.removeChild(toast);
    toast = null;
    var back = toastReturn;
    toastReturn = null;
    if (had && !keepFocus && back) back();
  }

  // "Add query" in Splunk's app menu links to #new
  function openPendingNew() {
    if (!state.pendingNew) return;
    state.pendingNew = false;
    if (!state.modal) openModal(null);
  }

  /* ── Dialog keyboard handling ─────────────────────────────── */
  function focusables(container) {
    return Array.prototype.filter.call(
      container.querySelectorAll('button, input, select, textarea, a[href]'),
      function (e) { return !e.disabled && e.offsetParent !== null; });
  }

  // Escape closes the open dialog (via the discard prompt if there are changes;
  // on the prompt itself it means "Keep editing"), and Tab stays inside it.
  document.addEventListener('keydown', function (e) {
    if (!state.modal) return;
    var modal = $root[0].querySelector('.sl-modal');
    if (!modal) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (state.confirmDiscard) {
        state.confirmDiscard = false;
        render();
        focusModalField('.sl-input:not(:disabled)');
      } else {
        cancelModal();
      }
    } else if (e.key === 'Tab') {
      var f = focusables(modal);
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1], inside = modal.contains(document.activeElement);
      if (!inside) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  function focusSearch(keepSelection) {
    var s = $root[0].querySelector('.sl-search-input');
    if (!s) return;
    s.focus({ preventScroll: true });
    if (!keepSelection) s.select();
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== '/' || state.modal || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    e.preventDefault();
    focusSearch();
  });

  /* ── Keeping focus across re-renders ───────────────────────── */
  // Rendering rebuilds the page, which would drop keyboard focus. Controls carry
  // a stable data-fid; the focused one is found again afterwards. If it has gone
  // (a removed filter chip, say), focus moves to the search box.
  function fid(node, id) { node.setAttribute('data-fid', id); return node; }

  // On narrow panels the categories become a scrolling strip; its right edge
  // fades out while more chips are hidden that way.
  var stripObserver = null;
  function watchStrip(strip) {
    var update = function () {
      strip.classList.toggle('sl-scroll-more', strip.scrollWidth - strip.scrollLeft - strip.clientWidth > 1);
    };
    strip.addEventListener('scroll', update);
    if (stripObserver) stripObserver.disconnect();
    if (window.ResizeObserver) { stripObserver = new ResizeObserver(update); stripObserver.observe(strip); }
    update();
  }

  function keepingFocus(build) {
    var a = document.activeElement;
    var inside = a && a !== document.body && $root[0].contains(a) && !a.closest('.sl-modal, .sl-toast, .sl-menu');
    var id = inside ? a.getAttribute('data-fid') : null;
    var inDrawer = inside && !!a.closest('.sl-drawer');
    build();
    if (!inside || state.modal) return;
    var now = document.activeElement;
    if (now && now !== document.body && document.contains(now)) return;
    // the same control can exist in the page and in the filters panel; prefer the one used
    var scope = (inDrawer && $root[0].querySelector('.sl-drawer')) || $root[0];
    var target = id && scope.querySelector('[data-fid="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
    if (target && target.offsetParent !== null && !target.disabled) target.focus({ preventScroll: true });
    else focusSearch(true);
  }

  function render() { keepingFocus(build); }

  function build() {
    closeMenu(false);
    var oldDrawer = $root[0].querySelector('.sl-drawer .sl-sidebar');
    var drawerScroll = oldDrawer ? oldDrawer.scrollTop : 0;
    $root.empty();
    var root = $root[0];
    if (toast) root.appendChild(toast);
    root.setAttribute('data-theme', state.theme);
    // Container-query wrapper; the modal overlay stays outside it because
    // containment would make it the containing block for position:fixed.
    var app = el('div', 'sl-app');
    root.appendChild(app);

    /* Top bar */
    var topbar = el('div', 'sl-topbar');
    var logo = el('div', 'sl-logo');
    logo.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">' +
      '<rect width="26" height="26" rx="6" fill="#1e3a5f"/>' +
      '<path d="M7 10l6-4 6 4-6 4z" fill="#4f8ef7"/>' +
      '<path d="M7 16l6 4 6-4-6-4z" fill="#7eb8f7" opacity=".7"/></svg>';
    logo.appendChild(el('span', 'sl-logo-text', 'SPL Library'));
    topbar.appendChild(logo);

    // The app's menu. Splunk's own app bar (a rail down the left in Splunk 10)
    // is hidden on this page, so its links live here instead. Library and
    // Starred are views of this page (via the URL hash); Search leaves it.
    var nav = el('nav', 'sl-topnav');
    nav.setAttribute('aria-label', 'SPL Library menu');
    [
      ['Query Library', '#', state.scope !== STARRED, 'nav:library'],
      ['Starred', '#cat=Starred', state.scope === STARRED, 'nav:starred'],
      ['Search', 'search', false, 'nav:search']
    ].forEach(function (item) {
      var a = fid(el('a', 'sl-topnav-link' + (item[2] ? ' active' : ''), item[0]), item[3]);
      a.href = item[1];
      if (item[2]) a.setAttribute('aria-current', 'page');
      nav.appendChild(a);
    });
    topbar.appendChild(nav);
    topbar.appendChild(el('div', 'sl-spacer'));

    var sw = el('div', 'sl-search-wrap' + (state.search ? ' has-value' : ''));
    sw.appendChild(icon('sl-search-icon', 'search'));
    var sInput = fid(el('input', 'sl-search-input'), 'search');
    sInput.type = 'text';
    sInput.placeholder = 'Search queries, tags, SPL…';
    sInput.setAttribute('aria-label', 'Search queries');
    sInput.title = 'Words match in any order. Use "quotes" for a phrase, field:word to search one field ' +
      '(title, desc, tag, spl, index, sourcetype, cmd, author, cat) and -word to exclude.';
    sInput.value = state.search;
    function setSearch(v) {
      // Searching switches the default Newest sort to Best match, and back again
      if (v && !state.search && state.sort === 'newest') state.sort = 'best';
      if (!v && state.sort === 'best') state.sort = 'newest';
      state.search = v;
      sw.classList.toggle('has-value', !!v);
      renderMainOnly();   // also refreshes the sidebar's counts
    }
    sInput.addEventListener('input', function () { setSearch(this.value); });
    sInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && this.value) { e.preventDefault(); this.value = ''; setSearch(''); }
    });
    sw.appendChild(sInput);
    var kbd = el('span', 'sl-search-kbd', '/');
    kbd.title = 'Press / to search';
    sw.appendChild(kbd);
    var clearBtn = el('button', 'sl-search-clear', '×');
    clearBtn.type = 'button';
    clearBtn.setAttribute('aria-label', 'Clear search');
    clearBtn.addEventListener('click', function () { sInput.value = ''; setSearch(''); sInput.focus(); });
    sw.appendChild(clearBtn);
    topbar.appendChild(sw);

    var themeBtn = fid(el('button', 'sl-btn-theme'), 'theme');
    themeBtn.appendChild(icon(null, state.theme === 'light' ? 'moon' : 'sun'));
    themeBtn.type = 'button';
    themeBtn.title = state.theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
    themeBtn.setAttribute('aria-label', themeBtn.title);
    themeBtn.addEventListener('click', function () {
      state.theme = state.theme === 'light' ? 'dark' : 'light';
      saveTheme(state.theme);
      render();
    });
    topbar.appendChild(themeBtn);

    var addBtn = fid(el('button', 'sl-btn-primary', '+ Add query'), 'add');
    addBtn.type = 'button';
    addBtn.disabled = state.loading;
    addBtn.addEventListener('click', function () { openModal(null); });
    topbar.appendChild(addBtn);
    app.appendChild(topbar);

    if (state.loading) {
      app.appendChild(skeleton());
      return;
    }

    /* Layout */
    var layout = el('div', 'sl-layout');

    /* Sidebar */
    var side = buildSidebar();
    // The column runs the full height of the page; the list inside it sticks
    var sideCol = el('nav', 'sl-side-col');
    sideCol.setAttribute('aria-label', 'Filters');
    sideCol.appendChild(side);
    layout.appendChild(sideCol);
    watchStrip(side);

    /* Main */
    var main = el('div', 'sl-main');
    main.id = 'sl-main';
    layout.appendChild(main);
    app.appendChild(layout);
    renderMain(main);

    if (state.drawer) {
      root.appendChild(renderDrawer());
      root.querySelector('.sl-drawer .sl-sidebar').scrollTop = drawerScroll;
    }
    if (state.modal === 'categories') root.appendChild(renderCategoryModal());
    else if (state.modal) root.appendChild(renderModal());
  }

  /* ── Sidebar: filters ─────────────────────────────────────── */
  var TAGS_SHOWN = 10;      // tags listed before "Show all"
  var FACET_SHOWN = 6;      // values listed in the other chip sections
  var FIND_AT = 12;         // with more values than this, a find box appears
  var TAGS_KEY = 'spl_library_all_tags';

  function countLabel(name, n) { return name + ', ' + n + (n === 1 ? ' query' : ' queries'); }

  function toggleIn(list, v) {
    var i = list.indexOf(v);
    if (i === -1) list.push(v); else list.splice(i, 1);
  }

  // Library rows (scope: one at a time) and category rows (any number at once)
  function sideButton(cat, n, isScope) {
    // "All queries" counts as chosen only while no category narrows it
    var active = isScope ? state.scope === cat && (cat !== 'All' || !state.cats.length)
                         : state.cats.indexOf(cat) !== -1;
    var btn = fid(el('button', 'sl-cat-btn' + (active ? ' active' : '') + (n ? '' : ' sl-none') +
      (cat === STARRED ? ' sl-cat-starred' : cat === MINE ? ' sl-cat-mine' : '')), 'cat:' + cat);
    btn.type = 'button';
    var s = isScope ? null : catStyle(cat);
    if (active && s) btn.style.color = s.text;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.setAttribute('aria-label', countLabel(viewLabel(cat), n));
    var left = el('span', 'sl-cat-left');
    if (cat === STARRED) {
      left.appendChild(icon('sl-cat-star', 'starOn'));
    } else if (cat === MINE) {
      left.appendChild(icon('sl-cat-mine-icon', 'user'));
      btn.title = 'Queries you added';
    } else if (s) {
      var dot = el('span', 'sl-cat-dot');
      dot.style.background = s.accent;
      left.appendChild(dot);
      btn.title = active ? 'Stop filtering by ' + cat : 'Show queries in ' + cat + ' (choose several to combine them)';
    }
    left.appendChild(document.createTextNode(viewLabel(cat)));
    btn.appendChild(left);
    btn.appendChild(el('span', 'sl-cat-count', String(n)));
    btn.addEventListener('click', function () {
      if (isScope) {
        state.scope = cat;
        if (cat === 'All') state.cats = [];   // "All queries" really means all of them
      } else {
        toggleIn(state.cats, cat);
      }
      render();
    });
    return btn;
  }

  function clearFilters() {
    resetFilters();
    state.drawer = false;
    render();
    focusSearch();
  }

  // A section of filter chips: tags, indexes, sourcetypes, commands or authors.
  // Values already chosen are always listed, even when nothing else matches them.
  function chipSection(o) {
    var box = el('div', 'sl-side-section ' + o.cls);
    var head = el('div', 'sl-side-heading-row');
    head.appendChild(el('p', 'sl-side-heading', o.title));
    if (o.headExtra) head.appendChild(o.headExtra);
    box.appendChild(head);
    var items = o.items.slice();
    o.selected.slice().reverse().forEach(function (v) {
      if (!items.some(function (i) { return i.value === v; })) items.unshift({ value: v, label: v, count: 0 });
    });
    if (!items.length) {
      box.appendChild(el('p', 'sl-side-none', o.empty));
      return box;
    }
    var all = loadPref(o.prefKey, 'off') === 'on';
    var shown = all ? items : items.slice(0, o.shown);
    if (!all) {
      o.selected.forEach(function (v) {
        if (!shown.some(function (i) { return i.value === v; })) shown = shown.concat(items.filter(function (i) { return i.value === v; }));
      });
    }
    var list = el('div', 'sl-side-tag-list');
    var find = null;
    state.finds = state.finds || {};
    if (all && items.length > FIND_AT) {
      find = fid(el('input', 'sl-input sl-side-find ' + o.findCls), o.findFid);
      find.type = 'text';
      find.placeholder = 'Find ' + o.noun;
      find.setAttribute('aria-label', 'Find ' + o.noun);
      find.value = state.finds[o.key] || '';
      box.appendChild(find);
    }
    shown.forEach(function (item) {
      var on = o.selected.indexOf(item.value) !== -1;
      var b = fid(el('button', 'sl-tag sl-tag-btn ' + o.chipCls + (on ? ' active' : '')), o.chipFid + item.value);
      b.type = 'button';
      b.setAttribute(o.dataAttr, item.value);
      b.appendChild(document.createTextNode(o.prefix ? o.prefix + item.label : item.label));
      b.appendChild(el('span', 'sl-side-tag-count', String(item.count)));
      b.title = on ? 'Stop filtering by ' + item.label : 'Show queries with ' + (o.prefix || '') + item.label;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', countLabel((o.prefix || '') + item.label, item.count));
      b.addEventListener('click', function () { o.onToggle(item.value); render(); });
      list.appendChild(b);
    });
    var noMatch = el('p', 'sl-side-none', 'Nothing matches.');
    noMatch.hidden = true;
    // Narrowing happens in place, so typing in the find box is never interrupted
    var applyFind = function () {
      var needle = (state.finds[o.key] || '').trim().toLowerCase(), any = false;
      Array.prototype.forEach.call(list.children, function (t) {
        var hit = !needle || t.getAttribute(o.dataAttr).indexOf(needle) !== -1;
        t.hidden = !hit;
        if (hit) any = true;
      });
      noMatch.hidden = any;
    };
    if (find) {
      find.addEventListener('input', function () { state.finds[o.key] = this.value; applyFind(); });
      find.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && this.value) {
          e.preventDefault(); e.stopPropagation();
          this.value = ''; state.finds[o.key] = ''; applyFind();
        }
      });
    }
    box.appendChild(list);
    box.appendChild(noMatch);
    if (find) applyFind();
    if (items.length > o.shown) {
      var more = fid(el('button', 'sl-link-btn ' + o.moreCls,
        all ? 'Show fewer' : 'Show all ' + items.length + ' ' + o.plural), o.moreFid);
      more.type = 'button';
      more.setAttribute('aria-expanded', all ? 'true' : 'false');
      more.addEventListener('click', function () {
        savePref(o.prefKey, all ? 'off' : 'on');
        if (all) state.finds[o.key] = '';
        render();
      });
      box.appendChild(more);
    }
    return box;
  }

  function buildSidebar(opts) {
    opts = opts || {};
    var side = el('div', 'sl-sidebar');
    var c = counts();

    // "Filters", with Clear all while anything narrows the list
    var head = el('div', 'sl-side-head');
    head.appendChild(el('h2', 'sl-side-title', 'Filters'));
    if (filtersActive()) {
      var clear = fid(el('button', 'sl-link-btn sl-side-clear', 'Clear all'), 'clear-all');
      clear.type = 'button';
      clear.title = 'Clear the search and every filter';
      clear.addEventListener('click', clearFilters);
      head.appendChild(clear);
    }
    side.appendChild(head);

    side.appendChild(el('p', 'sl-side-heading', 'Library'));
    ['All', STARRED, MINE].forEach(function (sc) { side.appendChild(sideButton(sc, c[sc] || 0, true)); });

    var heading = el('div', 'sl-side-heading-row');
    heading.appendChild(el('p', 'sl-side-heading', 'Categories'));
    if (state.canManageCats && !opts.drawer) {
      var manage = fid(el('button', 'sl-side-manage', 'Manage'), 'manage');
      manage.type = 'button';
      manage.title = 'Add, rename, recolor, reorder or delete categories';
      manage.addEventListener('click', openCategoryModal);
      heading.appendChild(manage);
    }
    side.appendChild(heading);
    categoryNames().forEach(function (cat) { side.appendChild(sideButton(cat, c[cat] || 0, false)); });

    // Tags, with Any / All once more than one is chosen
    var mode = null;
    if (state.tags.length > 1) {
      mode = el('div', 'sl-mode');
      mode.setAttribute('role', 'group');
      mode.setAttribute('aria-label', 'Show queries with');
      [['any', 'Any', 'Queries with any of the chosen tags'], ['all', 'All', 'Queries with all of the chosen tags']].forEach(function (m) {
        var mb = fid(el('button', 'sl-mode-btn' + (state.tagMode === m[0] ? ' active' : ''), m[1]), 'tagmode:' + m[0]);
        mb.type = 'button';
        mb.title = m[2];
        mb.setAttribute('aria-label', m[2]);
        mb.setAttribute('aria-pressed', state.tagMode === m[0] ? 'true' : 'false');
        mb.addEventListener('click', function () { state.tagMode = m[0]; render(); });
        mode.appendChild(mb);
      });
    }
    side.appendChild(chipSection({
      key: 'tags', cls: 'sl-side-tags', title: 'Tags', headExtra: mode,
      items: tagFacets(), selected: state.tags.map(function (t) { return t.toLowerCase(); }),
      onToggle: function (v) { toggleIn(state.tags, v); },
      empty: state.queries.length ? 'No tags in these results.' : 'No tags yet.',
      shown: TAGS_SHOWN, prefKey: TAGS_KEY, noun: 'a tag', plural: 'tags',
      chipCls: 'sl-side-tag', chipFid: 'ptag:', dataAttr: 'data-tag',
      findCls: 'sl-tag-find', findFid: 'tag-find', moreCls: 'sl-side-more', moreFid: 'tags-more'
    }));

    // When: added, edited or used recently
    var when = el('div', 'sl-side-section sl-side-when');
    var whenHead = el('div', 'sl-side-heading-row');
    whenHead.appendChild(el('p', 'sl-side-heading', 'When'));
    when.appendChild(whenHead);
    var pool = state.queries.filter(function (q) { return matches(q, 'time'); });
    var timeSel = fid(el('select', 'sl-select sl-time-select'), 'time');
    timeSel.setAttribute('aria-label', 'When');
    [['', 'Any time']].concat(Object.keys(TIMES).map(function (k) { return [k, TIMES[k]]; })).forEach(function (t) {
      var n = t[0] ? pool.filter(function (q) { return inTime(q, t[0]); }).length : pool.length;
      var o = el('option', null, t[1] + ' (' + n + ')');
      o.value = t[0];
      if (state.time === t[0]) o.selected = true;
      timeSel.appendChild(o);
    });
    timeSel.addEventListener('change', function () { state.time = this.value; render(); });
    when.appendChild(timeSel);
    side.appendChild(when);

    // Values read from the SPL, and who added each query
    FACETS.forEach(function (k) {
      var items = facetCounts(k);
      var selected = state.facets[k];
      // A section appears once some query has a value for it; Added by, once
      // more than one person has added queries
      var distinct = {};
      state.queries.forEach(function (q) { facetValues(q, k).forEach(function (v) { distinct[v] = 1; }); });
      if (!selected.length && Object.keys(distinct).length < (k === 'author' ? 2 : 1)) return;
      side.appendChild(chipSection({
        key: k, cls: 'sl-side-' + k, title: FACET_TITLES[k],
        items: items, selected: selected,
        onToggle: function (v) { toggleIn(state.facets[k], v); },
        empty: 'None in these results.', shown: FACET_SHOWN, prefKey: 'spl_library_all_' + k,
        noun: k === 'cmd' ? 'a command' : k === 'author' ? 'a person' : 'a ' + k,
        plural: FACET_TITLES[k].toLowerCase(), prefix: k === 'cmd' ? '| ' : '',
        chipCls: 'sl-side-chip', chipFid: 'fv:' + k + ':', dataAttr: 'data-value',
        findCls: '', findFid: 'find:' + k, moreCls: 'sl-side-morefacet', moreFid: 'more:' + k
      }));
    });

    side.appendChild(el('hr', 'sl-side-divider'));
    var meta = el('p', 'sl-side-meta');
    meta.innerHTML = state.queries.length + ' saved ' +
      (state.queries.length === 1 ? 'query' : 'queries') +
      '<br><small>Stored in KV Store — shared across this Splunk instance.</small>';
    side.appendChild(meta);
    return side;
  }

  // Every active filter as {id, label, remove}, one per value
  function activeChips() {
    var out = [];
    if (state.search) out.push({ id: 'search', label: '“' + state.search + '”', remove: function () {
      state.search = ''; if (state.sort === 'best') state.sort = 'newest';
    } });
    if (state.scope !== 'All') out.push({ id: 'scope', label: viewLabel(state.scope), remove: function () { state.scope = 'All'; } });
    state.cats.forEach(function (cn) {
      out.push({ id: 'cat:' + cn, label: cn, dot: catStyle(cn).accent, remove: function () { toggleIn(state.cats, cn); } });
    });
    state.tags.forEach(function (t) {
      out.push({ id: 'tag:' + t, label: '#' + t, cls: 'sl-tag-filter', remove: function () { toggleIn(state.tags, t); } });
    });
    FACETS.forEach(function (k) {
      state.facets[k].forEach(function (v) {
        var label = k === 'cmd' ? '| ' + v : k === 'author' ? 'by ' + v : k + '=' + v;
        out.push({ id: k + ':' + v, label: label, remove: function () { toggleIn(state.facets[k], v); } });
      });
    });
    if (state.time) out.push({ id: 'time', label: TIMES[state.time], remove: function () { state.time = ''; } });
    return out;
  }

  // The same filters, one group per kind (what "matches(q, skip)" can leave out)
  function activeChipGroups() {
    var g = [];
    var quote = function (list) { return '“' + list.join(', ') + '”'; };
    if (state.search) g.push({ skip: 'search', label: 'the search ' + quote([state.search]), remove: function () {
      state.search = ''; if (state.sort === 'best') state.sort = 'newest';
    } });
    if (state.scope !== 'All') g.push({ skip: 'scope', label: quote([viewLabel(state.scope)]), remove: function () { state.scope = 'All'; } });
    if (state.cats.length) g.push({ skip: 'cats', label: quote(state.cats), remove: function () { state.cats = []; } });
    if (state.tags.length) g.push({ skip: 'tags', label: quote(state.tags.map(function (t) { return '#' + t; })), remove: function () { state.tags = []; } });
    FACETS.forEach(function (k) {
      if (state.facets[k].length) g.push({ skip: k, label: quote(state.facets[k]), remove: function () { state.facets[k] = []; } });
    });
    if (state.time) g.push({ skip: 'time', label: quote([TIMES[state.time].toLowerCase()]), remove: function () { state.time = ''; } });
    return g;
  }

  /* ── Filters panel for narrow screens ─────────────────────── */
  function activeFilterCount() {
    var n = (state.scope !== 'All' ? 1 : 0) + state.cats.length + state.tags.length + (state.time ? 1 : 0);
    FACETS.forEach(function (k) { n += state.facets[k].length; });
    return n;
  }

  function openDrawer() {
    state.drawer = true;
    render();
    var x = $root[0].querySelector('.sl-drawer-close');
    if (x) x.focus();
  }

  function closeDrawer() {
    state.drawer = false;
    render();
    var b = $root[0].querySelector('.sl-filters-btn');
    if (b && b.offsetParent !== null) b.focus(); else focusSearch(true);
  }

  function renderDrawer() {
    var overlay = el('div', 'sl-drawer-overlay');
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closeDrawer(); });
    var panel = el('div', 'sl-drawer');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Filters');
    var side = buildSidebar({ drawer: true });
    var close = fid(el('button', 'sl-drawer-close', '×'), 'drawer-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close filters');
    close.addEventListener('click', closeDrawer);
    side.querySelector('.sl-side-head').appendChild(close);
    panel.appendChild(side);
    var foot = el('div', 'sl-drawer-foot');
    var n = filtered().length;
    var done = fid(el('button', 'sl-btn-primary sl-drawer-done', 'Show ' + n + (n === 1 ? ' query' : ' queries')), 'drawer-done');
    done.type = 'button';
    done.addEventListener('click', closeDrawer);
    foot.appendChild(done);
    panel.appendChild(foot);
    overlay.appendChild(panel);
    return overlay;
  }

  document.addEventListener('keydown', function (e) {
    if (!state.drawer || state.modal) return;
    var panel = $root[0].querySelector('.sl-drawer');
    if (!panel) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeDrawer();
    } else if (e.key === 'Tab') {
      var f = focusables(panel);
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1], inside = panel.contains(document.activeElement);
      if (!inside) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  // Placeholder layout shown while the library loads, shaped like the real one
  function skeleton() {
    var layout = el('div', 'sl-layout sl-skeleton');
    layout.setAttribute('aria-busy', 'true');
    layout.setAttribute('aria-label', 'Loading queries');
    var side = el('div', 'sl-sidebar');
    for (var i = 0; i < 8; i++) side.appendChild(el('div', 'sl-sk sl-sk-line'));
    var sideCol = el('div', 'sl-side-col');
    sideCol.appendChild(side);
    layout.appendChild(sideCol);
    var main = el('div', 'sl-main');
    main.appendChild(el('div', 'sl-sk sl-sk-heading'));
    if (state.retrying) {
      main.appendChild(el('div', 'sl-notice sl-retry-notice',
        'Waiting for Splunk\u2019s KV Store to start\u2026 retrying (attempt ' +
        state.retrying.attempt + ' of ' + state.retrying.of + ')'));
    }
    for (var j = 0; j < 4; j++) {
      var card = el('div', 'sl-sk-card');
      card.appendChild(el('div', 'sl-sk sl-sk-title'));
      card.appendChild(el('div', 'sl-sk sl-sk-text'));
      card.appendChild(el('div', 'sl-sk sl-sk-text sl-sk-short'));
      card.appendChild(el('div', 'sl-sk sl-sk-code'));
      main.appendChild(card);
    }
    layout.appendChild(main);
    return layout;
  }

  function renderMainOnly() {
    keepingFocus(function () {
      var main = document.getElementById('sl-main');
      if (main) { main.innerHTML = ''; renderMain(main); }
      refreshSidebar();
    });
  }

  // Rebuilds the sidebar in place, keeping its scroll position
  function refreshSidebar() {
    var col = $root[0].querySelector('.sl-side-col');
    var old = col && col.querySelector('.sl-sidebar');
    if (!old || state.loading) return;
    var top = old.scrollTop, left = old.scrollLeft;
    var side = buildSidebar();
    col.replaceChild(side, old);
    side.scrollTop = top;
    side.scrollLeft = left;
    watchStrip(side);
  }

  var VIEW_LABELS = { All: 'All queries' };
  VIEW_LABELS[MINE] = 'My queries';
  function viewLabel(cat) { return VIEW_LABELS[cat] || cat; }

  function pageTitle() {
    var cats = state.cats.join(', ');
    if (state.scope === 'All') return cats || 'All queries';
    return cats ? viewLabel(state.scope) + ' \u00b7 ' + cats : viewLabel(state.scope);
  }

  function renderMain(main) {
    writeHash();
    main.classList.toggle('compact', state.view === 'compact');
    var title = el('h1', 'sl-page-title');
    var tc = state.cats.length === 1 ? catStyle(state.cats[0]) : null;
    if (tc) {
      var tdot = el('span', 'sl-page-dot');
      tdot.style.background = tc.accent;
      title.appendChild(tdot);
    }
    title.appendChild(document.createTextNode(pageTitle()));
    main.appendChild(title);
    if (state.error) {
      var banner = el('div', 'sl-error-banner');
      banner.appendChild(el('span', null, state.error));
      if (state.loadFailed) {
        var again = el('button', 'sl-btn-retry', 'Try again');
        again.type = 'button';
        again.addEventListener('click', retryLoad);
        banner.appendChild(again);
      }
      main.appendChild(banner);
    }
    if (state.notice) {
      var notice = el('div', 'sl-notice');
      notice.appendChild(el('span', null, state.notice));
      var dismiss = el('button', 'sl-notice-close', '\u00d7');
      dismiss.type = 'button';
      dismiss.setAttribute('aria-label', 'Dismiss');
      dismiss.addEventListener('click', function () { state.notice = null; renderMainOnly(); });
      notice.appendChild(dismiss);
      main.appendChild(notice);
    }

    var rows = filtered();
    var toolbar = el('div', 'sl-toolbar');
    var filteredView = filtersActive();
    var noun = filteredView ? (rows.length === 1 ? 'result' : 'results')
                            : (rows.length === 1 ? 'query' : 'queries');
    var left = el('div', 'sl-toolbar-left');
    // narrow screens: the full filter list opens in a panel
    var nActive = activeFilterCount();
    var filtersBtn = fid(el('button', 'sl-filters-btn'), 'filters-btn');
    filtersBtn.type = 'button';
    filtersBtn.appendChild(icon(null, 'filter'));
    filtersBtn.appendChild(document.createTextNode('Filters'));
    if (nActive) filtersBtn.appendChild(el('span', 'sl-filters-n', String(nActive)));
    filtersBtn.setAttribute('aria-label', 'Filters' + (nActive ? ', ' + nActive + ' active' : ''));
    filtersBtn.setAttribute('aria-haspopup', 'dialog');
    filtersBtn.addEventListener('click', openDrawer);
    left.appendChild(filtersBtn);
    left.appendChild(el('p', 'sl-results-info', rows.length + ' ' + noun));
    // Every active filter as a chip that removes it
    var chips = activeChips();
    chips.forEach(function (ch) {
      var chip = fid(el('button', 'sl-filter-chip' + (ch.cls ? ' ' + ch.cls : '')), 'chip:' + ch.id);
      chip.type = 'button';
      chip.title = 'Remove this filter';
      if (ch.dot) {
        var cd = el('span', 'sl-chip-dot');
        cd.style.background = ch.dot;
        chip.appendChild(cd);
      }
      chip.appendChild(el('span', null, ch.label));
      chip.appendChild(el('span', 'sl-tag-filter-x', '\u00d7'));
      chip.setAttribute('aria-label', 'Remove filter ' + ch.label);
      chip.addEventListener('click', function () { ch.remove(); render(); });
      left.appendChild(chip);
    });
    if (chips.length > 1) {
      var clearChips = fid(el('button', 'sl-link-btn sl-chips-clear', 'Clear all'), 'chips-clear');
      clearChips.type = 'button';
      clearChips.addEventListener('click', clearFilters);
      left.appendChild(clearChips);
    }
    toolbar.appendChild(left);
    var right = el('div', 'sl-toolbar-right');
    var wrapLabel = el('label', 'sl-wrap-toggle');
    var wrapBox = fid(el('input'), 'wrap');
    wrapBox.type = 'checkbox';
    wrapBox.checked = state.wrap;
    wrapBox.addEventListener('change', function () {
      state.wrap = this.checked;
      savePref(WRAP_KEY, state.wrap ? 'on' : 'off');
      var blocks = document.querySelectorAll('#sl-main .sl-spl');
      for (var i = 0; i < blocks.length; i++) blocks[i].classList.toggle('wrap', state.wrap);
    });
    wrapLabel.appendChild(wrapBox);
    wrapLabel.appendChild(document.createTextNode('Wrap lines'));
    right.appendChild(wrapLabel);
    var views = el('div', 'sl-view-toggle');
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'Layout');
    [['cards', 'Card view'], ['compact', 'Compact view']].forEach(function (v) {
      var b = fid(el('button', 'sl-view-btn' + (state.view === v[0] ? ' active' : '')), 'view:' + v[0]);
      b.type = 'button';
      b.title = v[1];
      b.setAttribute('aria-label', v[1]);
      b.setAttribute('aria-pressed', state.view === v[0] ? 'true' : 'false');
      b.setAttribute('data-view', v[0]);
      b.appendChild(icon(null, v[0] === 'cards' ? 'viewCards' : 'viewList'));
      b.addEventListener('click', function () {
        state.view = v[0];
        savePref(VIEW_KEY, state.view);
        renderMainOnly();
      });
      views.appendChild(b);
    });
    right.appendChild(views);
    var sortWrap = el('label', 'sl-sort');
    sortWrap.appendChild(document.createTextNode('Sort'));
    var sortSel = fid(el('select', 'sl-sort-select'), 'sort');
    Object.keys(SORTS).forEach(function (k) {
      if (k === 'best' && !searchTerms().length) return;
      var o = el('option', null, SORTS[k]);
      o.value = k;
      if (effectiveSort() === k) o.selected = true;
      sortSel.appendChild(o);
    });
    sortSel.addEventListener('change', function () { state.sort = this.value; renderMainOnly(); });
    sortWrap.appendChild(sortSel);
    right.appendChild(sortWrap);
    toolbar.appendChild(right);
    main.appendChild(toolbar);

    if (rows.length === 0 && !state.error) {
      var empty = el('div', 'sl-empty');
      var onlyScope = state.scope !== 'All' && activeFilterCount() === 1 && !state.search;
      empty.appendChild(el('div', 'sl-empty-icon', onlyScope && state.scope === STARRED ? '\u2606' : '\u25fb'));
      if (onlyScope && state.scope === STARRED) {
        empty.appendChild(el('p', null, 'No starred queries yet.'));
        empty.appendChild(el('p', 'sl-empty-hint', 'Use the star on any query to keep it here.'));
        main.appendChild(empty);
        return;
      }
      empty.appendChild(el('p', null, onlyScope && state.scope === MINE
        ? 'You haven\u2019t added any queries yet.' : 'No queries match.'));
      // Which single filter, if dropped, would bring results back
      var tips = activeChipGroups().map(function (g) {
        return { g: g, n: state.queries.filter(function (q) { return matches(q, g.skip); }).length };
      }).filter(function (t) { return t.n > 0; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 3);
      if (tips.length) {
        var tipList = el('ul', 'sl-empty-tips');
        tips.forEach(function (t) {
          var li = el('li');
          var tb = fid(el('button', 'sl-link-btn sl-empty-tip',
            'Without ' + t.g.label + ': ' + t.n + (t.n === 1 ? ' query' : ' queries')), 'tip:' + t.g.skip);
          tb.type = 'button';
          tb.addEventListener('click', function () { t.g.remove(); render(); });
          li.appendChild(tb);
          tipList.appendChild(li);
        });
        empty.appendChild(tipList);
      }
      var emptyActions = el('div', 'sl-empty-actions');
      if (filteredView) {
        var onlyNav = !state.search && !state.tags.length && !state.time &&
          !FACETS.some(function (k) { return state.facets[k].length; });
        var clear = fid(el('button', 'sl-link-btn sl-empty-clear',
          onlyNav ? 'Show all queries' : 'Clear search and filters'), 'empty-clear');
        clear.type = 'button';
        clear.addEventListener('click', clearFilters);
        emptyActions.appendChild(clear);
      }
      var addLink = fid(el('button', 'sl-link-btn sl-empty-add', 'Add a new query'), 'empty-add');
      addLink.type = 'button';
      addLink.addEventListener('click', function () { openModal(null); });
      emptyActions.appendChild(addLink);
      empty.appendChild(emptyActions);
      main.appendChild(empty);
      return;
    }

    rows.forEach(function (q) { main.appendChild(card(q)); });
  }

  function card(q) {
    var s = catStyle(q.category);
    var open = !!state.expanded[q._key];

    var c = el('div', 'sl-card' + (open ? ' open' : ''));
    c.setAttribute('data-key', q._key || '');
    c.style.borderLeft = '3px solid ' + s.accent;
    if (open) c.style.boxShadow = '0 4px 24px ' + s.accent + '18';

    var hdr = el('div', 'sl-card-header');
    if (state.view === 'compact' && q.description) hdr.title = q.description;
    function toggle(refocus) {
      state.expanded[q._key] = !state.expanded[q._key];
      if (state.expanded[q._key]) state.linkKey = q._key;
      else if (state.linkKey === q._key) state.linkKey = null;
      renderMainOnly();
      if (refocus) focusInCard(q._key, '.sl-card-toggle');
    }
    // The title is the expand/collapse button; the rest of the header is a larger
    // mouse target for it. Other controls stay outside it, so none are nested.
    hdr.addEventListener('click', function (e) {
      if (e.target.closest('button, a, input, select')) return;
      toggle(false);
    });

    var content = el('div', 'sl-card-content');
    var titleRow = el('div', 'sl-title-row');
    var toggleBtn = fid(el('button', 'sl-card-toggle'), 'toggle:' + q._key);
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.appendChild(highlighted('span', 'sl-card-title', q.title || '(untitled)', needles('title')));
    toggleBtn.addEventListener('click', function (e) { e.stopPropagation(); toggle(e.detail === 0); });
    titleRow.appendChild(toggleBtn);
    var badge = el('span', 'sl-badge');
    badge.style.background = s.bg;
    badge.style.color = s.text;
    var bdot = el('span', 'sl-badge-dot');
    bdot.style.background = s.accent;
    badge.appendChild(bdot);
    badge.appendChild(document.createTextNode(q.category || 'Other'));
    titleRow.appendChild(badge);
    var uses = state.usage[q._key] || 0;
    titleRow.appendChild(el('span', 'sl-uses', uses ? usesText(uses) : ''));
    content.appendChild(titleRow);
    if (q.description) content.appendChild(highlighted('p', 'sl-card-desc', q.description, needles('description')));

    var tags = tagsOf(q);
    var tw = null;
    if (tags.length) {
      tw = el('div', 'sl-tags sl-card-tags');
      tags.forEach(function (t) {
        var activeTag = state.tags.indexOf(t.toLowerCase()) !== -1;
        var tb = highlighted('button', 'sl-tag sl-tag-btn' + (activeTag ? ' active' : ''), t, needles('tag'));
        tb.setAttribute('data-fid', 'ctag:' + q._key + ':' + t.toLowerCase());
        tb.type = 'button';
        tb.title = activeTag ? 'Stop filtering by this tag' : 'Show queries tagged ' + t;
        tb.setAttribute('aria-pressed', activeTag ? 'true' : 'false');
        tb.addEventListener('click', function (e) {
          e.stopPropagation();
          toggleIn(state.tags, t.toLowerCase());
          render();
        });
        tw.appendChild(tb);
      });
    }
    if (!open && q.spl) content.appendChild(splBlock('div', 'sl-card-preview', previewLine(q.spl, needles('spl')), needles('spl')));
    hdr.appendChild(content);

    var fav = isFavorite(q._key);
    var star = fid(el('button', 'sl-star' + (fav ? ' on' : '')), 'star:' + q._key);
    star.type = 'button';
    star.title = fav ? 'Remove from starred' : 'Star this query';
    star.setAttribute('aria-label', star.title);
    star.setAttribute('aria-pressed', fav ? 'true' : 'false');
    star.appendChild(icon(null, fav ? 'starOn' : 'star'));
    star.addEventListener('click', function (e) { e.stopPropagation(); toggleFavorite(q._key); });
    var icons = el('div', 'sl-card-icons');
    icons.appendChild(star);
    icons.appendChild(icon('sl-chevron', 'chevron'));
    hdr.appendChild(icons);
    c.appendChild(hdr);
    if (tw) c.appendChild(tw);

    if (open) {
      var exp = el('div', 'sl-card-expanded');
      exp.appendChild(splBlock('pre', 'sl-spl' + (state.wrap ? ' wrap' : ''), q.spl, needles('spl')));

      var footer = el('div', 'sl-card-footer');
      var meta = el('span', 'sl-meta-text', 'Added ' + (q.created_at || '?') + ' by ' + (q.author || '?'));
      if (q.updated_by) {
        meta.appendChild(document.createTextNode(
          ' \u00b7 Edited ' + relativeDay(q.updated_at) + ' by ' + q.updated_by));
        meta.title = 'Last edited ' + (q.updated_at || '?') + ' by ' + q.updated_by;
      }
      footer.appendChild(meta);

      var actions = el('div', 'sl-actions');

      var copyBtn = fid(el('button', 'sl-btn-sm sl-btn-copy', 'Copy SPL'), 'copy:' + q._key);
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        copyText(q.spl || '');
        confirmButton(copyBtn, 'Copied');
        recordUse(q._key);
      });
      actions.appendChild(copyBtn);

      var openLink = fid(el('a', 'sl-btn-sm sl-btn-open', 'Open in Search'), 'open:' + q._key);
      var arrow = el('span', null, '\u2197');
      arrow.setAttribute('aria-hidden', 'true');
      openLink.appendChild(arrow);
      openLink.appendChild(el('span', 'sl-sr-only', ' (opens in new tab)'));
      openLink.href = searchUrl(q.spl || '');
      openLink.target = '_blank';
      openLink.addEventListener('click', function (e) { e.stopPropagation(); recordUse(q._key); });
      actions.appendChild(openLink);

      var more = fid(el('button', 'sl-btn-sm sl-btn-edit sl-more', '\u22ef'), 'more:' + q._key);
      more.type = 'button';
      more.title = 'More actions';
      more.setAttribute('aria-label', 'More actions');
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', function (e) { e.stopPropagation(); toggleMenu(more, q); });
      more.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          openMenu(more, q, e.key === 'ArrowUp' ? -1 : 0);
        }
      });
      actions.appendChild(more);

      footer.appendChild(actions);
      exp.appendChild(footer);
      c.appendChild(exp);
    }
    return c;
  }

  /* ── Modal ────────────────────────────────────────────────── */
  function formSignature(f) {
    return JSON.stringify([f.title, f.description, f.spl, f.category, f.tags]);
  }

  function catSignature(rows) {
    return JSON.stringify(rows.map(function (c) { return [c._key, c.name, c.color]; }));
  }

  function formDirty() {
    if (state.modal === 'categories') return !!state.catDraft && catSignature(state.catDraft) !== state.formSnapshot;
    return !!state.form &&
      (formSignature(state.form) !== state.formSnapshot || !!(state.tagInput || '').trim());
  }

  function openModal(q) {
    state.formError = null;
    state.formInvalid = {};
    state.confirmDiscard = false;
    state.tagInput = '';
    if (q) {
      state.modal = 'edit';
      state.form = {
        _key: q._key, title: q.title || '', description: q.description || '',
        spl: q.spl || '', category: q.category || 'Other',
        tags: tagsOf(q), created_at: q.created_at, author: q.author
      };
    } else {
      state.modal = 'new';
      var cat = state.cats.length === 1 && findCategory(state.cats[0]) ? state.cats[0] : categoryNames()[0];
      state.form = { title: '', description: '', spl: '', category: cat, tags: [] };
    }
    state.formSnapshot = formSignature(state.form);
    state.returnFocus = q
      ? function () { focusInCard(q._key, '.sl-more'); }
      : function () { var b = $root[0].querySelector('.sl-topbar .sl-btn-primary'); if (b) b.focus(); };
    render();
    focusModalField('.sl-input');
  }

  function focusModalField(selector) {
    var f = $root[0].querySelector('.sl-modal ' + selector);
    if (f) f.focus();
  }

  function closeModal() {
    state.saving = false;
    state.modal = null; state.form = null; state.formError = null;
    state.catDraft = null; state.catError = null;
    state.formSnapshot = null; state.confirmDiscard = false;
    var returnFocus = state.returnFocus;
    state.returnFocus = null;
    render();
    if (returnFocus) returnFocus();
  }

  // Cancel/Save buttons, or the "Discard your changes?" prompt in their place
  function modalActions(save) {
    var actions = el('div', 'sl-modal-actions');
    if (state.confirmDiscard) {
      actions.className += ' sl-discard';
      actions.setAttribute('role', 'alert');
      actions.appendChild(el('span', 'sl-discard-text', 'Discard your changes?'));
      var keep = el('button', 'sl-btn-cancel sl-discard-keep', 'Keep editing');
      keep.type = 'button';
      keep.addEventListener('click', function () {
        state.confirmDiscard = false;
        render();
        focusModalField('.sl-input');
      });
      var discard = el('button', 'sl-btn-discard', 'Discard');
      discard.type = 'button';
      discard.addEventListener('click', closeModal);
      actions.appendChild(keep);
      actions.appendChild(discard);
    } else {
      var cancel = el('button', 'sl-btn-cancel', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', cancelModal);
      actions.appendChild(cancel);
      actions.appendChild(save);
    }
    return actions;
  }

  // While a save is in flight the Save button is disabled and says so, which
  // also stops a second click or Ctrl+Enter from saving twice.
  function startSaving(save) {
    state.saving = true;
    save.disabled = true;
    save.textContent = 'Saving\u2026';
    save.closest('.sl-modal').setAttribute('aria-busy', 'true');
  }

  function dialog(modal, save) {
    var overlay = el('div', 'sl-overlay');
    save.type = 'button';
    if (state.saving) {
      save.disabled = true;
      save.textContent = 'Saving\u2026';
      modal.setAttribute('aria-busy', 'true');
    }
    modal.appendChild(modalActions(save));
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !state.confirmDiscard) {
        e.preventDefault();
        save.click();
      }
    });
    overlay.appendChild(modal);
    return overlay;
  }

  function cancelModal() {
    if (!formDirty()) { closeModal(); return; }
    state.confirmDiscard = true;
    render();
    focusModalField('.sl-discard-keep');
  }

  function renderModal() {
    var f = state.form;

    var modal = el('div', 'sl-modal');
    modal.appendChild(el('h2', null, state.modal === 'new' ? 'Add query' : 'Edit query'));
    var errorEl = null;
    if (state.formError) {
      errorEl = el('p', 'sl-form-error', state.formError);
      errorEl.id = 'sl-form-error';
      errorEl.setAttribute('role', 'alert');
      modal.appendChild(errorEl);
    }
    var invalid = state.formInvalid || {};

    // Required fields left empty on Save are outlined and point at the message;
    // typing into one clears its mark, and the message once none are left.
    function markRequired(field, key) {
      if (!invalid[key]) return;
      field.classList.add('sl-invalid');
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'sl-form-error');
      field.addEventListener('input', function () {
        if (!this.value.trim() || !invalid[key]) return;
        delete invalid[key];
        field.classList.remove('sl-invalid');
        field.removeAttribute('aria-invalid');
        field.removeAttribute('aria-describedby');
        if (!Object.keys(invalid).length) {
          state.formError = null;
          if (errorEl && errorEl.parentNode) errorEl.parentNode.removeChild(errorEl);
        }
      });
    }

    function input(label, key, placeholder) {
      modal.appendChild(el('label', 'sl-label', label));
      var i = el('input', 'sl-input');
      i.type = 'text'; i.value = f[key]; i.placeholder = placeholder || '';
      i.addEventListener('input', function () { f[key] = this.value; });
      markRequired(i, key);
      modal.appendChild(i);
    }

    input('Title *', 'title', 'e.g. Failed Logins Last Hour');
    input('Description', 'description', 'What does this query detect or measure?');

    modal.appendChild(el('label', 'sl-label', 'Category'));
    var sel = el('select', 'sl-select');
    var options = categoryNames();
    // Keep a query's category selectable even if it has since been removed
    if (f.category && options.indexOf(f.category) === -1) options.push(f.category);
    options.forEach(function (cat) {
      var o = el('option', null, cat);
      o.value = cat;
      if (f.category === cat) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () { f.category = this.value; });
    modal.appendChild(sel);

    modal.appendChild(el('label', 'sl-label', 'SPL query *'));
    var ta = el('textarea', 'sl-textarea');
    ta.value = f.spl;
    ta.placeholder = 'index=\u2026 sourcetype=\u2026\n| stats count by \u2026';
    var preview = el('div', 'sl-form-preview-wrap');
    function updatePreview() {
      preview.textContent = '';
      preview.hidden = !f.spl.trim();
      if (preview.hidden) return;
      preview.appendChild(el('span', 'sl-label', 'Preview'));
      preview.appendChild(splBlock('pre', 'sl-spl wrap sl-form-preview', f.spl));
    }
    ta.addEventListener('input', function () { f.spl = this.value; updatePreview(); });
    markRequired(ta, 'spl');
    modal.appendChild(ta);
    updatePreview();
    modal.appendChild(preview);

    modal.appendChild(el('label', 'sl-label', 'Tags'));
    var tagRow = el('div', 'sl-tagrow');
    var tagInp = el('input', 'sl-input');
    tagInp.type = 'text';
    tagInp.placeholder = 'security, authentication, \u2026';
    tagInp.value = state.tagInput;
    tagInp.addEventListener('input', function () { state.tagInput = this.value; });
    tagInp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addTag(); }
    });
    var tagBtn = el('button', 'sl-btn-tagadd', 'Add');
    tagBtn.type = 'button';
    tagBtn.addEventListener('click', addTag);
    tagRow.appendChild(tagInp);
    tagRow.appendChild(tagBtn);
    modal.appendChild(tagRow);

    var tagWrap = el('div', 'sl-tags');
    tagWrap.style.marginBottom = '16px';
    f.tags.forEach(function (t, i) {
      var tag = el('span', 'sl-tag', t);
      var rm = el('button', 'sl-tag-rm', '\u00d7');
      rm.type = 'button';
      rm.setAttribute('aria-label', 'Remove tag ' + t);
      rm.addEventListener('click', function () {
        f.tags = f.tags.filter(function (x) { return x !== t; });
        render();
        // focus the tag that took its place, else the previous one, else the tag input
        var rms = $root[0].querySelectorAll('.sl-modal .sl-tag-rm');
        var next = rms[Math.min(i, rms.length - 1)];
        if (next) next.focus(); else focusModalField('.sl-tagrow .sl-input');
      });
      tag.appendChild(rm);
      tagWrap.appendChild(tag);
    });
    modal.appendChild(tagWrap);

    var save = el('button', 'sl-btn-primary', 'Save query');
    save.addEventListener('click', function () {
      if (state.saving) return;
      if (!f.title.trim() || !f.spl.trim()) {
        state.formError = 'Title and SPL query are required.';
        state.formInvalid = {};
        if (!f.title.trim()) state.formInvalid.title = true;
        if (!f.spl.trim()) state.formInvalid.spl = true;
        render();
        focusModalField('.sl-invalid');
        return;
      }
      var payload = {
        title: f.title, description: f.description, spl: f.spl,
        category: f.category, tags: f.tags.join(','),
        created_at: f.created_at || today(), author: f.author || currentUser()
      };
      startSaving(save);
      if (state.modal === 'new') createQuery(payload);
      else updateQuery(f._key, payload);
    });
    return dialog(modal, save);
  }

  function addTag() {
    var t = (state.tagInput || '').trim().toLowerCase().replace(/\s+/g, '-');
    if (t && state.form.tags.indexOf(t) === -1) state.form.tags.push(t);
    state.tagInput = '';
    render();
    focusModalField('.sl-tagrow .sl-input');
  }

  /* ── Category management ──────────────────────────────────── */
  function openCategoryModal() {
    state.modal = 'categories';
    state.confirmDiscard = false;
    state.catError = null;
    state.catDraft = state.categories.map(function (c) {
      return { _key: c._key, name: c.name, color: c.color, origName: c.name };
    });
    state.formSnapshot = catSignature(state.catDraft);
    state.returnFocus = function () { var b = $root[0].querySelector('.sl-side-manage'); if (b) b.focus(); };
    render();
    focusModalField('.sl-cat-name');
  }

  function newCategoryKey(name) {
    var base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'category';
    return base + '-' + Date.now().toString(36);
  }

  function categoryError(rows) {
    var seen = {};
    for (var i = 0; i < rows.length; i++) {
      var name = rows[i].name.trim(), lower = name.toLowerCase();
      if (!name) return 'Every category needs a name.';
      if (name.length > 40) return '"' + name.slice(0, 40) + '…" is too long (40 characters at most).';
      if (RESERVED_NAMES.indexOf(lower) !== -1) return '"' + name + '" is reserved; choose another name.';
      if (seen[lower]) return 'There are two categories called "' + name + '".';
      seen[lower] = true;
    }
    return null;
  }

  // Saves the edited list. Renamed categories carry their queries along, and
  // queries in deleted categories move to Other. Query records are rewritten in
  // full (the KV Store has no partial update), so this is an admin action.
  function saveCategories(save) {
    if (state.saving) return;
    var rows = state.catDraft;
    var err = categoryError(rows);
    if (err) { state.catError = err; render(); return; }
    startSaving(save);

    // A new row keeps the key it is given here, so saving again after a failure
    // updates the same record instead of adding a second one
    var docs = rows.map(function (r, i) {
      if (!r._key) r._key = newCategoryKey(r.name);
      return { _key: r._key, name: r.name.trim(), color: r.color, order: i };
    });
    var kept = {};
    docs.forEach(function (d) { kept[d._key] = true; });
    var removed = state.categories.filter(function (c) { return !kept[c._key]; });
    var moves = {};
    rows.forEach(function (r) {
      if (r.origName && r.origName !== r.name.trim()) moves[r.origName] = r.name.trim();
    });
    removed.forEach(function (c) { moves[c.name] = OTHER; });
    var changed = state.queries.filter(function (q) { return moves.hasOwnProperty(q.category); })
      .map(function (q) {
        var u = $.extend({}, q, { category: moves[q.category], updated_at: today(), updated_by: currentUser() });
        delete u._user;
        return u;
      });

    var requests = [kv('POST', '/batch_save', docs, CAT_COLLECTION)];
    removed.forEach(function (c) {
      // An already-deleted record (404) counts as done
      var d = $.Deferred();
      kv('DELETE', '/' + encodeURIComponent(c._key), null, CAT_COLLECTION)
        .done(function () { d.resolve(); })
        .fail(function (xhr) { if (xhr.status === 404) d.resolve(); else d.reject(xhr); });
      requests.push(d.promise());
    });
    if (changed.length) requests.push(kv('POST', '/batch_save', changed));

    $.when.apply($, requests).done(function () {
      state.categories = docs;
      state.queries.forEach(function (q) {
        if (!moves.hasOwnProperty(q.category)) return;
        q.category = moves[q.category];
        q.updated_at = today();
        q.updated_by = currentUser();
      });
      state.cats = uniqLower(state.cats.map(function (cn) { return moves.hasOwnProperty(cn) ? moves[cn] : cn; }));
      normalizeFilters();
      closeModal();
      showToast('Categories updated');
    }).fail(function (xhr) {
      state.saving = false;
      state.catError = (xhr && xhr.status === 403)
        ? 'You do not have permission to change categories.'
        : 'Could not save categories (HTTP ' + (xhr ? xhr.status : '?') + '). Please try again.';
      render();
      focusModalField('.sl-modal-actions .sl-btn-primary');
    });
  }

  function renderCategoryModal() {
    var rows = state.catDraft;
    var modal = el('div', 'sl-modal sl-cat-modal');
    modal.appendChild(el('h2', null, 'Categories'));
    modal.appendChild(el('p', 'sl-cat-hint',
      'Renaming a category updates the queries in it. Deleting one moves its queries to Other.'));
    if (state.catError) {
      var catErr = el('p', 'sl-form-error', state.catError);
      catErr.setAttribute('role', 'alert');
      modal.appendChild(catErr);
    }

    var counts = {};
    state.queries.forEach(function (q) { counts[q.category] = (counts[q.category] || 0) + 1; });

    var list = el('div', 'sl-cat-list');
    rows.forEach(function (r, i) {
      var isOther = r.origName === OTHER;
      var row = el('div', 'sl-cat-row');

      var dot = el('span', 'sl-cat-swatch');
      dot.style.background = (PALETTE[r.color] || PALETTE.slate)[state.theme].accent;
      row.appendChild(dot);

      var color = el('select', 'sl-cat-color');
      color.setAttribute('aria-label', 'Color for ' + (r.name || 'new category'));
      Object.keys(PALETTE).forEach(function (k) {
        var o = el('option', null, k.charAt(0).toUpperCase() + k.slice(1));
        o.value = k;
        if (r.color === k) o.selected = true;
        color.appendChild(o);
      });
      color.addEventListener('change', function () {
        r.color = this.value;
        dot.style.background = PALETTE[r.color][state.theme].accent;
      });
      row.appendChild(color);

      var name = el('input', 'sl-input sl-cat-name');
      name.type = 'text';
      name.value = r.name;
      name.maxLength = 40;
      name.placeholder = 'Category name';
      name.setAttribute('aria-label', 'Category name');
      if (isOther) { name.disabled = true; name.title = 'Other is the fallback category and cannot be renamed'; }
      name.addEventListener('input', function () { r.name = this.value; });
      row.appendChild(name);

      var n = r.origName ? (counts[r.origName] || 0) : 0;
      row.appendChild(el('span', 'sl-cat-uses', n === 1 ? '1 query' : n + ' queries'));

      function move(delta) {
        var j = i + delta;
        rows.splice(j, 0, rows.splice(i, 1)[0]);
        render();
        var btns = $root[0].querySelectorAll('.sl-cat-row')[j].querySelectorAll('.sl-cat-move');
        (btns[delta < 0 ? 0 : 1] || btns[0]).focus();
      }
      var up = el('button', 'sl-cat-icon-btn sl-cat-move');
      up.type = 'button';
      up.setAttribute('aria-label', 'Move up');
      up.title = 'Move up';
      up.disabled = i === 0;
      up.appendChild(icon(null, 'up'));
      up.addEventListener('click', function () { move(-1); });
      var down = el('button', 'sl-cat-icon-btn sl-cat-move sl-cat-down');
      down.type = 'button';
      down.setAttribute('aria-label', 'Move down');
      down.title = 'Move down';
      down.disabled = i === rows.length - 1;
      down.appendChild(icon(null, 'up'));
      down.addEventListener('click', function () { move(1); });
      var del = el('button', 'sl-cat-icon-btn sl-cat-delete');
      del.type = 'button';
      del.setAttribute('aria-label', 'Delete ' + (r.name || 'category'));
      del.title = isOther ? 'Other cannot be deleted' : 'Delete';
      del.disabled = isOther;
      del.appendChild(icon(null, 'trash'));
      del.addEventListener('click', function () { rows.splice(i, 1); render(); });
      row.appendChild(up);
      row.appendChild(down);
      row.appendChild(del);
      list.appendChild(row);
    });
    modal.appendChild(list);

    var add = el('button', 'sl-btn-tagadd sl-cat-add', '+ Add category');
    add.type = 'button';
    add.addEventListener('click', function () {
      var used = rows.map(function (r) { return r.color; });
      var free = Object.keys(PALETTE).filter(function (k) { return used.indexOf(k) === -1; });
      rows.splice(Math.max(rows.length - 1, 0), 0, { _key: null, name: '', color: free[0] || 'slate', origName: null });
      render();
      var names = $root[0].querySelectorAll('.sl-cat-name');
      names[Math.max(rows.length - 2, 0)].focus();
    });
    modal.appendChild(add);

    var save = el('button', 'sl-btn-primary', 'Save categories');
    save.addEventListener('click', function () { saveCategories(save); });
    return dialog(modal, save);
  }

  /* ── Boot ─────────────────────────────────────────────────── */
  // Pasting a different link into the address bar changes only the hash
  window.addEventListener('hashchange', function () {
    readHash();
    if (state.loading) return;
    normalizeFilters();
    var opened = applyPendingOpen();
    render();
    if (opened) revealCard(opened);
    openPendingNew();
  });

  // Closing or reloading the tab with an unsaved draft triggers the browser's own warning
  window.addEventListener('beforeunload', function (e) {
    if (state.modal && formDirty()) { e.preventDefault(); e.returnValue = ''; }
  });

  // The app fills the window below Splunk's own header, whatever its height
  function measurePage() {
    var top = $root[0].getBoundingClientRect().top + window.pageYOffset;
    $root[0].style.setProperty('--sl-page-top', Math.max(0, Math.round(top)) + 'px');
  }
  window.addEventListener('resize', measurePage);

  readHash();
  render();
  measurePage();
  loadAll();
});
