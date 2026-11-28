// End-to-end check of the SPL Library dashboard in a running Splunk.
// Exits non-zero if any check fails; screenshots go to OUT_DIR.
//
// Env: SPLUNK_URL (http://localhost:8000), SPLUNK_USER (admin),
//      SPLUNK_PASSWORD (Changeme123!), OUT_DIR (test/screenshots),
//      CHROMIUM_PATH (optional: use this Chromium instead of Playwright's)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = process.env.SPLUNK_URL || 'http://localhost:8000';
const USER = process.env.SPLUNK_USER || 'admin';
const PASSWORD = process.env.SPLUNK_PASSWORD || 'Changeme123!';
const OUT = process.env.OUT_DIR || path.join(__dirname, 'screenshots');

const failures = [];
function check(ok, what) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) failures.push(what);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  let dialogs = 0;
  page.on('dialog', d => { dialogs++; d.accept(); });
  const snap = name => page.screenshot({ path: path.join(OUT, `${name}.png`) });
  const cards = () => page.locator('#spl-library-root .sl-card');
  const active = sel => page.evaluate(s => !!document.activeElement.closest(s), sel);
  const hash = () => decodeURIComponent(new URL(page.url()).hash);
  // Records in a KV Store collection matching a field value
  const kvFind = (coll, field, value) => page.evaluate(async ([coll, field, value]) => {
    const q = encodeURIComponent(JSON.stringify({ [field]: value }));
    const r = await fetch(`/en-US/splunkd/__raw/servicesNS/nobody/spl_library/storage/collections/data/${coll}?query=${q}&output_mode=json`);
    return r.ok ? r.json() : [];
  }, [coll, field, value]);
  // Holds the app's KV Store writes for a moment, as a slow network would
  const slowWrites = (re, ms) => page.route(re, async r => {
    if (r.request().method() === 'POST') await new Promise(res => setTimeout(res, ms));
    r.continue();
  });
  const focusedFid = () => page.evaluate(() => document.activeElement.getAttribute('data-fid'));

  await page.goto(`${BASE}/en-US/account/login`);
  await page.fill('#username', USER);
  await page.fill('#password', PASSWORD);
  await Promise.all([page.waitForNavigation(), page.click('input[type=submit]')]);

  // Splunk caches app static files under a versioned URL and can keep serving an
  // old library.js; bumping the version makes it serve the files on disk
  await page.goto(`${BASE}/en-US/_bump`);
  await Promise.all([page.waitForNavigation(), page.click('input[type=submit]')]);

  // On a fresh Splunk the KV Store may still be starting, so retry the first load
  let loaded = false;
  for (let attempt = 0; attempt < 6 && !loaded; attempt++) {
    await page.goto(`${BASE}/en-US/app/spl_library/library`);
    loaded = await page.waitForSelector('#spl-library-root .sl-card', { timeout: 30000 })
      .then(() => true, () => false);
  }
  check(loaded, 'library loads and shows queries');
  if (!loaded) { await snap('load-failed'); throw new Error('library never loaded'); }
  const total = await cards().count();

  check(!(await page.isVisible('.dashboard-header')), "Splunk's duplicate dashboard title is hidden");

  // Full page: the app fills Splunk's content area, with no gutters, to the bottom of the window
  const fill = await page.evaluate(() => {
    const r = document.getElementById('spl-library-root').getBoundingClientRect();
    const area = document.querySelector('.dashboard-body').getBoundingClientRect();
    return { left: r.left - area.left, right: area.right - r.right, top: r.top - area.top,
             minFill: Math.round(r.bottom + scrollY) >= innerHeight };
  });
  check(fill.left === 0 && fill.right === 0 && fill.top === 0, `the app fills Splunk's content area edge to edge (${JSON.stringify(fill)})`);
  check(fill.minFill, 'the app reaches the bottom of the window');
  check(await page.textContent('.sl-page-title') === 'All queries', 'the page heading names the current view');
  await page.locator('.sl-cat-btn', { hasText: 'Security' }).click();
  check(await page.textContent('.sl-page-title') === 'Security' && await page.isVisible('.sl-page-title .sl-page-dot'),
    'choosing a category changes the heading, with its colour');
  check(await page.getAttribute('.sl-cat-btn[data-fid="cat:All"]', 'aria-pressed') === 'false',
    '"All queries" is not shown as chosen while a category narrows the list');
  check(await page.evaluate(() => getComputedStyle(document.querySelector('.sl-page-title')).fontSize) === '22px',
    'the page heading keeps its own size over Splunk\u2019s');
  await page.focus('.sl-topnav-link[data-fid="nav:search"]');
  check(await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow) === 'none',
    'focused links show the app\u2019s outline only, without Splunk\u2019s glow');
  await page.locator('.sl-cat-btn').first().click();
  const bar = await page.evaluate(() => {
    const c = s => { const r = document.querySelector(s).getBoundingClientRect(); return r.top + r.height / 2; };
    return Math.abs(c('.sl-search-input') - c('.sl-topbar'));
  });
  check(bar <= 1, `the search box is centred in the top bar (off by ${bar}px)`);
  await page.fill('.sl-search-input', 'zzzz-nothing');
  await page.waitForTimeout(200);
  check(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1 &&
    Math.round(document.querySelector('.sl-side-col').getBoundingClientRect().bottom) >= innerHeight - 1),
    'a short page fills the window exactly, with the sidebar column to the bottom');
  await page.fill('.sl-search-input', '');
  await page.waitForTimeout(200);
  await snap('dark');

  await page.mouse.click(5, 5);
  await page.keyboard.press('/');
  check(await active('.sl-search-input'), '"/" focuses the search box');
  await page.keyboard.type('dns');
  await page.waitForTimeout(200);
  check((await cards().count()) < total, 'typing in search filters the list');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check((await cards().count()) === total, 'Escape clears the search');

  await page.focus('.sl-card-toggle');
  check(await page.evaluate(() => getComputedStyle(document.querySelector('.sl-card-header')).outlineStyle) === 'solid',
    'a focused card title rings the whole card header');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check((await page.locator('.sl-card.open').count()) === 1, 'Enter expands a card');
  check(await active('.sl-card-toggle'), 'focus stays on the card after expanding');
  check(await page.getAttribute('.sl-card.open .sl-card-toggle', 'aria-expanded') === 'true', 'the title button reports the card as expanded');
  check(await page.locator('.sl-card-header .sl-tag-btn').count() === 0, 'tag buttons sit outside the card’s toggle area');
  check(await page.evaluate(() => {
    const c = document.querySelector('.sl-card.open'), t = c && c.querySelector('.sl-card-tags');
    return !t || t.getBoundingClientRect().top - c.querySelector('.sl-card-header').getBoundingClientRect().bottom >= 4;
  }), 'the focus ring on a card header has room above the tag row');
  await snap('dark-expanded');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  // the empty right-hand part of the header is still a mouse target
  const hb = await cards().first().locator('.sl-card-header').boundingBox();
  await page.mouse.click(hb.x + hb.width - 80, hb.y + 12);
  await page.waitForTimeout(250);
  check((await page.locator('.sl-card.open').count()) === 1, 'clicking the card header expands it');
  await page.mouse.click(hb.x + hb.width - 80, hb.y + 12);
  await page.waitForTimeout(250);

  // Focus is visible on the sort menu, the same as on buttons
  await page.focus('.sl-sort-select');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle) === 'solid'
    && await active('.sl-sort-select'), 'the sort menu shows a focus ring');

  await page.click('.sl-btn-theme');
  await page.waitForTimeout(300);
  check(await page.getAttribute('#spl-library-root', 'data-theme') === 'light', 'theme toggle switches to light');
  await snap('light');

  // Splunk pins <body> at min-width 960px, so narrow the panel directly
  await page.evaluate(() => { document.getElementById('spl-library-root').style.width = '480px'; });
  await page.waitForTimeout(300);
  const dir = await page.evaluate(() => getComputedStyle(document.querySelector('.sl-sidebar')).flexDirection);
  check(dir === 'row', 'narrow panel turns categories into a chip row');
  await page.waitForTimeout(200);
  const strip = await page.evaluate(() => {
    const side = document.querySelector('.sl-sidebar');
    const items = [...side.children].filter(e => e.offsetParent);
    const last = items.sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left)[0];
    return { fades: side.classList.contains('sl-scroll-more'), manageLast: !!last.querySelector('.sl-side-manage') };
  });
  check(strip.fades, 'the category strip fades at the edge while more chips are hidden');
  check(strip.manageLast, 'Manage is the last chip in the strip');
  await page.locator('#spl-library-root').screenshot({ path: path.join(OUT, 'light-narrow.png') });
  await page.evaluate(() => { const s = document.querySelector('.sl-sidebar'); s.scrollLeft = s.scrollWidth; });
  await page.waitForTimeout(200);
  check(!(await page.evaluate(() => document.querySelector('.sl-sidebar').classList.contains('sl-scroll-more'))),
    'the fade goes once the strip is scrolled to the end');
  await page.evaluate(() => { document.getElementById('spl-library-root').style.width = ''; });

  // Keyboard focus stays on a control after it re-renders the page
  const keepsFocus = async (sel, key, what, fidWant) => {
    await page.focus(sel);
    const before = await focusedFid();
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    check(await focusedFid() === (fidWant || before), `${what} keeps keyboard focus`);
  };
  await keepsFocus('.sl-cat-btn >> nth=3', 'Enter', 'choosing a category');
  await keepsFocus('.sl-cat-btn >> nth=0', 'Enter', 'choosing All');
  await keepsFocus('.sl-side-tag >> nth=0', 'Enter', 'choosing a popular tag');
  await keepsFocus('.sl-card-tags .sl-tag-btn >> nth=0', 'Enter', 'choosing a tag on a card');
  await keepsFocus('.sl-tag-filter', 'Enter', 'removing the tag filter chip (focus moves to search)', 'search');
  await keepsFocus('.sl-view-btn >> nth=1', 'Enter', 'switching to compact view');
  await keepsFocus('.sl-view-btn >> nth=0', 'Enter', 'switching back to card view');
  await keepsFocus('.sl-sort-select', 'ArrowDown', 'changing the sort with the arrow keys');
  await keepsFocus('.sl-sort-select', 'ArrowDown', 'a second arrow-key sort change');
  check(await page.inputValue('.sl-sort-select') === 'used', 'arrow keys step through the sort options');
  await page.selectOption('.sl-sort-select', 'newest');
  await keepsFocus('.sl-btn-theme', 'Enter', 'the theme toggle');
  await keepsFocus('.sl-btn-theme', 'Enter', 'the theme toggle (back)');

  // Touch-sized star and an accessible name for Open in Search
  const starBox = await page.locator('.sl-star').first().boundingBox();
  check(starBox.width >= 28 && starBox.height >= 28, `the star is a 28px touch target (${starBox.width}x${starBox.height})`);
  await cards().first().locator('.sl-card-toggle').click();
  const openName = await page.locator('.sl-card.open .sl-btn-open').evaluate(a =>
    [...a.childNodes].filter(n => !(n.nodeType === 1 && n.getAttribute('aria-hidden') === 'true')).map(n => n.textContent).join('').trim());
  check(openName === 'Open in Search (opens in new tab)', `Open in Search says it opens a new tab ("${openName}")`);
  await cards().first().locator('.sl-card-toggle').click();

  // Empty results offer real buttons, including one that clears the search
  await page.fill('.sl-search-input', 'zzzz-no-such-query');
  await page.waitForTimeout(200);
  await page.focus('.sl-search-input');
  let reachedEmpty = false;
  for (let i = 0; i < 90 && !reachedEmpty; i++) {
    await page.keyboard.press('Tab');
    reachedEmpty = await active('.sl-empty-clear');
  }
  check(reachedEmpty, 'the empty state’s Clear button is reachable by Tab');
  check(await page.locator('.sl-empty-add').evaluate(b => b.tagName === 'BUTTON'), 'Add a new query in the empty state is a button');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check(await page.inputValue('.sl-search-input') === '' && (await cards().count()) === total && await active('.sl-search-input'),
    'Clear search and filters shows everything and returns to the search box');

  // Sidebar filters: sections, live counts, Clear all, and the full tag list
  check((await page.locator('.sl-sidebar > .sl-side-heading, .sl-sidebar .sl-side-heading-row .sl-side-heading').allTextContents()).join('|').startsWith('Library|Categories|Tags|When|Indexes|Sourcetypes|Commands'),
    'the sidebar has Library, Categories, Tags, When, Indexes, Sourcetypes and Commands sections');
  check((await page.locator('.sl-cat-btn .sl-cat-left').allTextContents()).slice(0, 3).join('|') === 'All queries|Starred|My queries',
    'the Library section lists All queries, Starred and My queries');
  check(!(await page.isVisible('.sl-side-clear')), 'Clear all is hidden while nothing is filtered');
  const countOf = cat => page.locator(`.sl-cat-btn[data-fid="cat:${cat}"] .sl-cat-count`).textContent().then(Number);
  await page.focus('.sl-search-input');
  await page.keyboard.type('dns');
  await page.waitForTimeout(300);
  const shownNow = await cards().count();
  check(await countOf('All') === shownNow && shownNow < total, 'the All count follows the search as you type');
  check(await active('.sl-search-input') && await page.inputValue('.sl-search-input') === 'dns',
    'typing in search is not interrupted by the sidebar updating');
  const catSum = await page.evaluate(() => [...document.querySelectorAll('.sl-cat-btn')].slice(3)
    .reduce((n, b) => n + Number(b.querySelector('.sl-cat-count').textContent), 0));
  check(catSum === shownNow, 'category counts add up to the matching queries');
  check(await page.locator('.sl-cat-btn.sl-none').count() > 0, 'categories with no matches are shown quieter');
  check(/, 1 query$|, \d+ queries$/.test(await page.getAttribute('.sl-cat-btn[data-fid="cat:All"]', 'aria-label')),
    'sidebar buttons are announced as name and count');
  const tagsNow = await page.locator('.sl-side-tag').evaluateAll(ts => ts.map(t => t.dataset.tag));
  const cardTags = await cards().evaluateAll(cs => [...new Set(cs.flatMap(c => [...c.querySelectorAll('.sl-card-tags .sl-tag-btn')].map(t => t.textContent.toLowerCase())))]);
  check(tagsNow.length > 0 && tagsNow.every(t => cardTags.includes(t)), 'the tag list narrows to tags in the results');
  check(await page.isVisible('.sl-side-clear'), 'Clear all appears while filtering');
  await page.locator('.sl-cat-btn', { hasText: 'Security' }).click();
  await page.focus('.sl-side-clear');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check(await page.inputValue('.sl-search-input') === '' && (await cards().count()) === total &&
    await page.getAttribute('.sl-cat-btn[data-fid="cat:All"]', 'aria-pressed') === 'true' && await active('.sl-search-input'),
    'Clear all resets the search and category and returns to the search box');
  const tagTotal = await page.evaluate(() => {
    const keys = new Set();
    document.querySelectorAll('.sl-card-tags .sl-tag-btn').forEach(t => keys.add(t.textContent.toLowerCase()));
    return keys.size;
  });
  if (tagTotal > 10) {
    check(await page.locator('.sl-side-tag').count() === 10 && (await page.textContent('.sl-side-more')) === `Show all ${tagTotal} tags`,
      'ten tags are listed, with Show all for the rest');
    await page.focus('.sl-side-more');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    check(await page.locator('.sl-side-tag').count() === tagTotal && await focusedFid() === 'tags-more',
      'Show all lists every tag and keeps focus on the button');
    if (tagTotal > 12) {
      await page.focus('.sl-tag-find');
      await page.keyboard.type('auth');
      const hits = await page.locator('.sl-side-tag:not([hidden])').evaluateAll(ts => ts.map(t => t.dataset.tag));
      check(hits.length > 0 && hits.every(t => t.includes('auth')) && await active('.sl-tag-find'),
        'Find a tag narrows the list as you type');
      await page.keyboard.press('Escape');
      check(await page.inputValue('.sl-tag-find') === '' && await page.locator('.sl-side-tag:not([hidden])').count() === tagTotal,
        'Escape clears the tag finder');
    }
    const lastTag = await page.locator('.sl-side-tag').last().getAttribute('data-tag');
    await page.locator('.sl-side-tag').last().click();
    await page.click('.sl-side-more');
    await page.waitForTimeout(300);
    check(await page.locator(`.sl-side-tag[data-tag="${lastTag}"].active`).count() === 1,
      'the active tag stays listed when the list is collapsed');
    await page.click('.sl-tag-filter');
    await page.waitForTimeout(200);
  }

  // Clicking a tag filters to queries with that tag; the filter is in the URL
  await page.locator('.sl-tag-btn', { hasText: /^security$/ }).first().click();
  await page.waitForTimeout(200);
  const tagSets = await cards().evaluateAll(cs => cs.map(c => [...c.querySelectorAll('.sl-tag-btn')].map(t => t.textContent)));
  check(tagSets.length > 0 && tagSets.length < total && tagSets.every(ts => ts.includes('security')),
    'clicking a tag shows only queries with that tag');
  check(hash().includes('tag=security'), 'the tag filter is in the URL');
  await snap('light-tag-filter');
  await page.click('.sl-tag-filter');
  await page.waitForTimeout(200);
  check((await cards().count()) === total, 'removing the tag chip clears the filter');

  // Long SPL lines wrap by default; turning wrapping off is remembered
  const longCard = cards().filter({ hasText: 'Microsoft 365' });
  if (!/\bopen\b/.test(await longCard.getAttribute('class'))) await longCard.locator('.sl-card-toggle').click();
  const narrowRoot = w => page.evaluate(w => { document.getElementById('spl-library-root').style.width = w; }, w);
  const splFits = () => longCard.locator('.sl-spl').evaluate(e => e.scrollWidth <= e.clientWidth + 1);
  await narrowRoot('560px');
  check(await splFits(), 'long SPL lines wrap by default');
  await page.uncheck('.sl-wrap-toggle input');
  check(!(await splFits()), 'turning wrapping off keeps long lines on one line');
  await page.reload();
  await longCard.waitFor({ timeout: 30000 });
  check(!(await page.isChecked('.sl-wrap-toggle input')), 'the wrap setting is remembered');
  await page.check('.sl-wrap-toggle input');
  await narrowRoot('');

  // The top bar and sidebar stay in view while scrolling a long list
  await cards().last().scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(300);
  const pos = await page.evaluate(() => {
    const top = s => document.querySelector(s).getBoundingClientRect();
    return { root: top('#spl-library-root').top, bar: top('.sl-topbar'), side: top('.sl-sidebar') };
  });
  check(pos.root < -50, 'the page scrolled past the top of the app');
  check(pos.bar.top >= 0 && pos.bar.top <= 60, 'the top bar stays at the top while scrolling');
  check(pos.side.top >= pos.bar.bottom && pos.side.top <= pos.bar.bottom + 40, 'the sidebar stays in view below the top bar');
  await snap('light-sticky');
  await page.evaluate(() => window.scrollTo(0, 0));

  // Compact view: collapsed queries become one-line rows; the choice is remembered
  await page.click('.sl-view-btn[data-view="compact"]');
  await page.waitForTimeout(200);
  const rowHeights = await cards().evaluateAll(cs =>
    cs.filter(c => !c.classList.contains('open')).map(c => c.getBoundingClientRect().height));
  check(rowHeights.length > 0 && rowHeights.every(h => h < 50), 'compact view shows one-line rows');
  check(await page.locator('#sl-main .sl-card:not(.open) .sl-card-desc').first().isHidden(),
    'compact rows hide the description');
  await snap('light-compact');
  await page.reload();
  await cards().first().waitFor({ timeout: 30000 });
  check(await page.getAttribute('.sl-view-btn[data-view="compact"]', 'aria-pressed') === 'true',
    'compact view is remembered after a reload');
  await page.click('.sl-view-btn[data-view="cards"]');

  // Escape and Tab in dialogs, and focus returning to the button that opened them
  const addButton = '.sl-topbar .sl-btn-primary';
  await page.click(addButton);
  await page.keyboard.press('Escape');
  check(!(await page.isVisible('.sl-modal')), 'Escape closes an untouched form');
  check(await active('.sl-topbar'), 'closing the form returns focus to "+ Add query"');
  await page.click(addButton);
  await page.fill('.sl-modal .sl-input >> nth=0', 'draft');
  await page.keyboard.press('Escape');
  check(await page.isVisible('.sl-modal .sl-discard'), 'Escape with changes asks before discarding');
  await page.keyboard.press('Escape');
  check(!(await page.isVisible('.sl-modal .sl-discard')) &&
    await page.inputValue('.sl-modal .sl-input >> nth=0') === 'draft', 'Escape on that prompt keeps editing');
  await page.focus('.sl-modal .sl-btn-primary');
  await page.keyboard.press('Tab');
  check(await active('.sl-modal') && await page.evaluate(() => document.activeElement.classList.contains('sl-input')),
    'Tab from the last button wraps to the first field');
  await page.keyboard.press('Shift+Tab');
  check(await page.evaluate(() => document.activeElement.classList.contains('sl-btn-primary')),
    'Shift+Tab from the first field wraps to the last button');
  await page.mouse.click(5, 5);
  await page.keyboard.press('Tab');
  check(await active('.sl-modal'), 'Tab cannot move focus behind the dialog');
  await page.keyboard.press('Escape');
  await page.click('.sl-btn-discard');

  // The app's menu is in its own top bar; Splunk's app bar (the left rail) is hidden here
  // (Splunk still renders the rail's links, but hidden)
  check(!(await page.locator('a[href="library#cat=Starred"]').first().isVisible()) &&
    await page.evaluate(() => document.getElementById('spl-library-root').getBoundingClientRect().left) === 0,
    "Splunk's left app rail is hidden and the app starts at the left edge");
  const menu = () => page.locator('.sl-topnav-link').allTextContents();
  check((await menu()).join('|') === 'Query Library|Starred|Search', 'the top menu lists Query Library, Starred and Search');
  check(await page.getAttribute('.sl-topnav-link[aria-current="page"]', 'data-fid') === 'nav:library',
    'Query Library is marked as the current page');
  await page.focus('.sl-topnav-link[data-fid="nav:starred"]');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check(await page.getAttribute('.sl-cat-starred', 'aria-pressed') === 'true' &&
    await page.getAttribute('.sl-topnav-link[data-fid="nav:starred"]', 'aria-current') === 'page',
    'the Starred menu item opens the Starred filter and is marked current');
  check(await focusedFid() === 'nav:starred', 'keyboard focus stays on the menu item');
  await page.click('.sl-topnav-link[data-fid="nav:library"]');
  await page.waitForTimeout(400);
  check(await page.getAttribute('.sl-cat-btn >> nth=0', 'aria-pressed') === 'true', 'Query Library goes back to all queries');
  check(await page.getAttribute('.sl-topnav-link[data-fid="nav:search"]', 'href') === 'search', "Search goes to the app's Search page");
  // Links into the page (as used from the app's other pages) still work
  await page.evaluate(() => { location.hash = 'new'; });
  check(await page.locator('.sl-modal').waitFor({ timeout: 5000 }).then(() => true, () => false),
    'a #new link opens the add form');
  await page.keyboard.press('Escape');
  await page.locator('.sl-cat-btn').first().click();
  const servedIcon = await page.evaluate(async () => {
    const r = await fetch('/en-US/splunkd/__raw/servicesNS/nobody/spl_library/static/appIcon.png');
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin);
  });
  const ownIcon = fs.readFileSync(path.join(__dirname, '..', 'spl_library', 'static', 'appIcon.png')).toString('base64');
  check(servedIcon === ownIcon, 'Splunk serves the app’s own icon, not its default badge');

  // Cancel asks before throwing away a draft
  await page.click('.sl-topbar .sl-btn-primary');
  await page.click('.sl-modal .sl-btn-cancel');
  check(!(await page.isVisible('.sl-modal')), 'Cancel closes an untouched form straight away');
  await page.click('.sl-topbar .sl-btn-primary');
  await page.fill('.sl-modal .sl-input >> nth=0', 'draft title');
  await page.click('.sl-modal .sl-btn-cancel');
  check(await page.isVisible('.sl-modal .sl-discard'), 'Cancel with changes asks before discarding');
  await snap('light-discard');
  await page.click('.sl-discard-keep');
  check(await page.inputValue('.sl-modal .sl-input >> nth=0') === 'draft title', 'Keep editing returns to the draft');
  await page.click('.sl-modal .sl-btn-cancel');
  await page.click('.sl-btn-discard');
  check(!(await page.isVisible('.sl-modal')), 'Discard closes the form');

  // The feature checks below use a temporary query that is deleted at the end,
  // so the library, its usage counts and favorites are left as they were.
  const token = `uitest${Date.now()}`;
  const title = `UI test ${token}`;
  await page.click('.sl-topbar .sl-btn-primary');
  await page.waitForTimeout(300);
  check(await active('.sl-modal'), 'add-query form focuses its first field');
  await page.mouse.click(5, 5);
  check(await page.isVisible('.sl-modal'), 'clicking outside does not close the form');

  // Removing a tag in the form: named buttons, and focus stays in the tag list
  for (const t of ['alpha', 'beta']) { await page.fill('.sl-tagrow .sl-input', t); await page.keyboard.press('Enter'); }
  check(await page.getAttribute('.sl-modal .sl-tag-rm >> nth=0', 'aria-label') === 'Remove tag alpha', 'tag remove buttons are named');
  await page.focus('.sl-modal .sl-tag-rm >> nth=0');
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => document.activeElement.getAttribute('aria-label')) === 'Remove tag beta',
    'removing a tag focuses the next one');
  await page.keyboard.press('Enter');
  check(await active('.sl-tagrow .sl-input'), 'removing the last tag returns to the tag field');

  // Placeholders use the app's own muted text colour, not Splunk's faint grey
  const ph = await page.evaluate(() => {
    const i = document.querySelector('.sl-modal .sl-input');
    const muted = getComputedStyle(document.getElementById('spl-library-root')).getPropertyValue('--sl-text-muted').trim();
    const probe = document.createElement('span');
    probe.style.color = muted;
    document.body.appendChild(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(i, '::placeholder').color === want;
  });
  check(ph, 'form placeholders use the muted text colour');

  // Saving with required fields empty marks those fields and links the message
  await page.click('.sl-modal .sl-btn-primary');
  await page.waitForTimeout(200);
  const invalid = await page.locator('.sl-modal [aria-invalid="true"]').evaluateAll(es => es.map(e => e.tagName + ':' + e.getAttribute('aria-describedby')));
  check(invalid.join(',') === 'INPUT:sl-form-error,TEXTAREA:sl-form-error', 'empty Title and SPL are marked invalid and point at the error');
  check(await active('.sl-modal .sl-input.sl-invalid'), 'focus moves to the first empty required field');
  await snap('light-form-invalid');
  await page.keyboard.type('x');
  check(await page.locator('.sl-modal .sl-input.sl-invalid').count() === 0 && await page.isVisible('.sl-modal .sl-form-error'),
    'typing a title clears its mark but keeps the message while SPL is empty');
  await page.fill('.sl-modal .sl-textarea', 'x');
  check(await page.locator('.sl-modal .sl-invalid').count() === 0 && !(await page.isVisible('.sl-modal .sl-form-error')),
    'filling both fields removes the error');
  await page.fill('.sl-modal .sl-input >> nth=0', title);
  await page.fill('.sl-modal .sl-textarea',
    `index=_internal sourcetype=splunkd ${token}\n| stats count by component\n| where count > 5`);
  await snap('light-modal');

  // A failed save is announced, focuses Save, and keeps the draft
  const queriesRe = /storage\/collections\/data\/spl_library_queries(\?|$)/;
  await page.route(queriesRe, r => r.request().method() === 'POST' ? r.fulfill({ status: 503, body: '{}' }) : r.continue());
  await page.click('.sl-modal .sl-btn-primary');
  await page.waitForTimeout(400);
  check(await page.getAttribute('.sl-modal .sl-form-error', 'role') === 'alert', 'a failed save is announced as an alert');
  check(await active('.sl-modal-actions .sl-btn-primary') && !(await page.isDisabled('.sl-modal .sl-btn-primary')),
    'after a failed save, focus is on the Save button, ready to try again');
  check(await page.inputValue('.sl-modal .sl-input >> nth=0') === title, 'a failed save keeps the draft');
  await page.unroute(queriesRe);

  // Clicking Save twice, then pressing Ctrl+Enter, on a slow network saves once
  await slowWrites(queriesRe, 1200);
  await page.dblclick('.sl-modal .sl-btn-primary');
  check(await page.isDisabled('.sl-modal .sl-btn-primary') && (await page.textContent('.sl-modal .sl-btn-primary')) === 'Saving…',
    'Save is disabled and says Saving… while it works');
  await page.keyboard.press('Control+Enter');
  const card = cards().filter({ hasText: title });
  check(await card.waitFor({ timeout: 15000 }).then(() => true, () => false), 'saved query appears in the list');
  await page.unroute(queriesRe);
  await page.waitForTimeout(1500);
  check((await kvFind('spl_library_queries', 'title', title)).length === 1 && (await card.count()) === 1,
    'double-clicking Save stores the query once');
  check(await page.locator('.sl-toast', { hasText: 'Query added' }).isVisible(), 'a notification confirms the new query');
  const key = await card.getAttribute('data-key');
  const menuAction = async (c, item) => { await c.locator('.sl-more').click(); await page.click(`.sl-menu ${item}`); };
  const kvGet = (coll, k) => page.evaluate(async ([coll, k]) => {
    const r = await fetch(`/en-US/splunkd/__raw/servicesNS/nobody/spl_library/storage/collections/data/${coll}/${encodeURIComponent(k)}?output_mode=json`);
    return { status: r.status, body: r.ok ? await r.json() : null };
  }, [coll, k]);
  const isOpen = async (c = card) => /\bopen\b/.test(await c.getAttribute('class'));
  const expand = async () => { if (!(await isOpen())) await card.locator('.sl-card-toggle').click(); };

  // Syntax highlighting and search-match highlighting
  await expand();
  const tokens = cls => card.locator(`.sl-spl .sl-tk-${cls}`).allTextContents();
  check((await tokens('cmd')).join(',') === 'stats,where', 'SPL commands are highlighted');
  check((await tokens('fld')).includes('sourcetype'), 'SPL field names are highlighted');
  check((await tokens('kw')).includes('by'), 'SPL keywords are highlighted');
  await page.fill('.sl-search-input', token);
  await page.waitForTimeout(200);
  check((await cards().count()) === 1, 'search finds a query by a word inside its SPL');
  check((await card.locator('mark.sl-hit').count()) >= 2, 'search matches are highlighted in the title and SPL');
  check(await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(document.getElementById('spl-library-root')).getPropertyValue('--sl-text-primary');
    document.body.appendChild(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('#sl-main mark.sl-hit, #sl-main mark.sl-hit *')].every(m => getComputedStyle(m).color === want);
  }), 'highlighted words use the primary text colour, including inside SPL colouring');
  await snap('light-search-highlight');

  // Shareable URL: view state is written to the URL and restored on reload
  check(hash().includes(`q=${token}`) && hash().includes(`open=${key}`), 'search and the open query are in the URL');
  await page.reload();
  await card.waitFor({ timeout: 30000 });
  check(await page.inputValue('.sl-search-input') === token, 'reloading the URL restores the search');
  check(await isOpen(), 'reloading the URL re-opens the query');
  await page.fill('.sl-search-input', '');
  await page.waitForTimeout(200);

  // Search syntax: words in any order, "phrases", field:value and -exclusions
  const results = async q => {
    await page.fill('.sl-search-input', q);
    await page.waitForTimeout(250);
    return (await cards().evaluateAll(cs => cs.map(c => c.dataset.key))).join();
  };
  check(await results(`where ${token}`) === key, 'several search words match anywhere, in any order');
  check(await results(`"stats count" ${token}`) === key && await results(`"count stats" ${token}`) === '',
    'quoted words match as a phrase');
  check(await results(`title:${token}`) === key && await results(`desc:${token}`) === '', 'title: and desc: search one field');
  check(await results(`cmd:where index:_internal sourcetype:splunkd ${token}`) === key,
    'cmd:, index: and sourcetype: search values read from the SPL');
  check(await results(`${token} -cmd:where`) === '' && await results(`${token} -nothinglikethis`) === key, 'a leading - excludes');
  check(await page.inputValue('.sl-sort-select') === 'best', 'searching switches the sort to Best match');
  check((await card.locator('mark.sl-hit').count()) >= 2, 'search words are highlighted');
  const facetVals = k => page.locator(`.sl-side-${k} .sl-side-chip`).evaluateAll(cs => cs.map(c => c.dataset.value).sort().join());
  check(await facetVals('index') === '_internal' && await facetVals('sourcetype') === 'splunkd' && await facetVals('cmd') === 'stats,where',
    'Indexes, Sourcetypes and Commands list what the matching SPL uses');
  await page.fill('.sl-search-input', '');
  await page.waitForTimeout(200);
  check(await page.inputValue('.sl-sort-select') === 'newest' && await page.locator('.sl-sort-select option[value="best"]').count() === 0,
    'clearing the search goes back to Newest');
  await page.evaluate(t => { location.hash = 'q=' + t; }, token);
  await page.waitForTimeout(300);
  check(await page.inputValue('.sl-sort-select') === 'best' && !hash().includes('sort='),
    'a search arriving in a link also sorts by Best match');
  // A matched word inside a chosen (solid) tag stays legible
  const someTag = await page.locator('.sl-side-tag').last().getAttribute('data-tag').catch(() => null);
  await page.evaluate(() => { location.hash = ''; });
  await page.waitForTimeout(300);
  const tagNow = someTag || await page.locator('.sl-side-tag').first().getAttribute('data-tag');
  await page.evaluate(t => { location.hash = 'q=' + t + '&tag=' + t; }, tagNow);
  await page.waitForTimeout(300);
  check(await page.evaluate(() => {
    const m = document.querySelector('#sl-main .sl-tag-btn.active mark.sl-hit');
    return !!m && getComputedStyle(m).backgroundColor === 'rgb(253, 230, 138)' && getComputedStyle(m).color === 'rgb(15, 23, 42)';
  }), 'a search match inside a chosen tag is dark text on solid yellow');
  await page.evaluate(() => { location.hash = ''; });
  await page.waitForTimeout(300);

  // Facet filters from the SPL, as a chip that removes them
  await page.evaluate(() => { location.hash = 'cmd=where&index=_internal'; });
  await page.waitForTimeout(400);
  check((await cards().count()) >= 1 && await card.isVisible(), 'filtering by a command and an index shows the matching queries');
  check((await page.locator('.sl-filter-chip').allTextContents()).join('|') === 'index=_internal×|| where×',
    'each active filter shows as a removable chip');
  await page.click('.sl-filter-chip[data-fid="chip:cmd:where"]');
  await page.waitForTimeout(200);
  check(!hash().includes('cmd=') && hash().includes('index=_internal'), 'removing a chip removes only that filter');
  await page.click('.sl-side-clear');
  await page.waitForTimeout(200);

  // Several categories at once, and several tags (any or all)
  const sideCount = cat => page.locator(`.sl-cat-btn[data-fid="cat:${cat}"] .sl-cat-count`).textContent().then(Number);
  const [sec, net] = [await sideCount('Security'), await sideCount('Network')];
  await page.click('.sl-cat-btn[data-fid="cat:Security"]');
  await page.click('.sl-cat-btn[data-fid="cat:Network"]');
  await page.waitForTimeout(200);
  const badges = await cards().evaluateAll(cs => cs.map(c => c.querySelector('.sl-badge').textContent));
  check(badges.length === sec + net && badges.every(b => b === 'Security' || b === 'Network'),
    'choosing two categories shows queries in either');
  check(await page.textContent('.sl-page-title') === 'Security, Network', 'the heading names both categories');
  await page.click('.sl-cat-btn[data-fid="cat:All"]');
  const twoTags = await page.locator('.sl-side-tag').evaluateAll(ts => ts.slice(0, 2).map(t => t.dataset.tag));
  for (const t of twoTags) await page.click(`.sl-side-tag[data-tag="${t}"]`);
  await page.waitForTimeout(200);
  const tagsOfCards = () => cards().evaluateAll(cs => cs.map(c => [...c.querySelectorAll('.sl-card-tags .sl-tag-btn')].map(t => t.textContent.toLowerCase())));
  const anyRows = await tagsOfCards();
  check(anyRows.length > 0 && anyRows.every(ts => twoTags.some(t => ts.includes(t))), 'two tags with Any shows queries with either');
  await page.click('.sl-mode-btn[data-fid="tagmode:all"]');
  await page.waitForTimeout(200);
  const allRows = await tagsOfCards();
  check(allRows.length <= anyRows.length && allRows.every(ts => twoTags.every(t => ts.includes(t))) && hash().includes('tagmode=all'),
    'with All, only queries with both tags');
  check(await page.isVisible('.sl-chips-clear'), 'Clear all appears beside the chips once there are several');
  await page.click('.sl-chips-clear');
  await page.waitForTimeout(200);

  // When: added, edited or used recently; Added by
  await page.selectOption('.sl-time-select', 'added:7');
  await page.waitForTimeout(200);
  const optText = await page.locator('.sl-time-select option[value="added:7"]').textContent();
  check(await card.isVisible() && optText.endsWith(`(${await cards().count()})`), 'Added in the last 7 days shows new queries, with a count');
  await page.selectOption('.sl-time-select', '');
  await page.waitForTimeout(200);
  if (await page.locator(`.sl-side-author .sl-side-chip[data-value="${USER}"]`).count()) {
    await page.click(`.sl-side-author .sl-side-chip[data-value="${USER}"]`);
    await page.waitForTimeout(200);
    check(await card.isVisible() && (await cards().count()) === await sideCount('Mine'), 'Added by filters by who added a query');
    await page.click('.sl-side-clear');
    await page.waitForTimeout(200);
  }

  // No results: the empty state says which filter to drop
  await page.click('.sl-cat-btn[data-fid="cat:Network"]');
  await page.fill('.sl-search-input', token);
  await page.waitForTimeout(250);
  const tip = page.locator('.sl-empty-tip', { hasText: 'Network' });
  check(await tip.count() === 1 && /: 1 query$/.test(await tip.textContent()), 'with no results, a tip says how many dropping a filter would show');
  await tip.click();
  await page.waitForTimeout(200);
  check(await card.isVisible() && !hash().includes('cat=Network'), 'following the tip drops that filter');
  await page.click('.sl-side-clear');
  await page.waitForTimeout(200);

  // Narrow screens: a Filters button opens every filter in a panel
  await page.evaluate(() => { document.getElementById('spl-library-root').style.width = '480px'; });
  await page.waitForTimeout(300);
  check(await page.isVisible('.sl-filters-btn'), 'narrow screens show a Filters button');
  await page.focus('.sl-filters-btn');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check(await page.isVisible('.sl-drawer') && await active('.sl-drawer-close'), 'it opens the filters panel, focused on Close');
  const panelTag = await page.locator('.sl-drawer .sl-side-tag').first().getAttribute('data-tag');
  await page.focus('.sl-drawer .sl-side-tag');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check(await active('.sl-drawer') && await focusedFid() === `ptag:${panelTag}`, 'choosing a filter in the panel keeps focus there');
  await snap('light-filters-panel');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check(!(await page.isVisible('.sl-drawer')) && await active('.sl-filters-btn') &&
    (await page.textContent('.sl-filters-n')) === '1', 'Escape closes the panel, back on Filters, which counts the active filter');
  await page.click('.sl-filter-chip');
  await page.evaluate(() => { document.getElementById('spl-library-root').style.width = ''; });
  await page.waitForTimeout(200);

  // Copy link, then follow it in a new tab
  await expand();
  await menuAction(card, '.sl-menu-link');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  check(link.endsWith(`#open=${encodeURIComponent(key)}`), 'Copy link puts a link to the query on the clipboard');
  await card.locator('.sl-more').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  check(await focusedFid() === `more:${key}`, 'Copy link from the keyboard returns focus to the More button');
  const tab = await ctx.newPage();
  await tab.goto(link);
  const linked = tab.locator(`.sl-card.open[data-key="${key}"]`);
  check(await linked.waitFor({ timeout: 30000 }).then(() => true, () => false), 'a copied link opens the query');
  check(await linked.evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }),
    'a copied link scrolls the query into view');
  await tab.screenshot({ path: path.join(OUT, 'linked.png') });
  await tab.goto(`${BASE}/en-US/app/spl_library/library#open=no-such-query`);
  check(await tab.locator('.sl-notice').waitFor({ timeout: 30000 }).then(() => true, () => false),
    'a link to a missing query shows a notice');
  await tab.close();

  // Favorites, saved per user in the KV Store
  const starred = async () => Number(await page.locator('.sl-cat-starred .sl-cat-count').textContent());
  const starredBefore = await starred();
  await card.locator('.sl-star').click();
  await page.waitForTimeout(300);
  check(await starred() === starredBefore + 1, 'starring a query adds it to Starred');
  await page.click('.sl-cat-starred');
  await page.waitForTimeout(200);
  check(await card.isVisible() && hash().includes('cat=Starred'), 'the Starred filter shows it and is in the URL');
  await snap('light-starred');
  await page.waitForTimeout(500);
  await page.reload();
  await card.waitFor({ timeout: 30000 });
  check(/\bon\b/.test(await card.locator('.sl-star').getAttribute('class')), 'stars survive a reload');
  await page.locator('.sl-cat-btn').first().click();

  // Usage counts and sorting
  await expand();
  await card.locator('.sl-btn-copy').click();
  await card.locator('.sl-btn-copy').click();
  check((await card.locator('.sl-uses').textContent()) === '2 uses', 'copying the SPL counts as a use');
  await page.selectOption('.sl-sort-select', 'used');
  await page.waitForTimeout(200);
  check(await cards().first().getAttribute('data-key') === key, 'Most used puts the most-copied query first');
  await page.selectOption('.sl-sort-select', 'title');
  await page.waitForTimeout(200);
  const titles = await page.locator('.sl-card-title').allTextContents();
  const sorted = [...titles].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  check(JSON.stringify(titles) === JSON.stringify(sorted), 'Title sort orders queries A to Z');
  await page.reload();
  await card.waitFor({ timeout: 30000 });
  check(await page.inputValue('.sl-sort-select') === 'title', 'the sort order is restored from the URL');
  await page.selectOption('.sl-sort-select', 'newest');

  // More menu: four actions, arrow keys, Escape, clicking elsewhere
  await expand();
  const moreBtn = card.locator('.sl-more');
  await moreBtn.click();
  check(await page.locator('.sl-menu .sl-menu-item').count() === 4, 'the More menu lists Copy link, Duplicate, Edit and Delete');
  check(await page.evaluate(() => document.activeElement.classList.contains('sl-menu-link')), 'opening the menu focuses its first item');
  await page.keyboard.press('ArrowDown');
  check(await page.evaluate(() => document.activeElement.classList.contains('sl-menu-duplicate')), 'arrow keys move through the menu');
  await snap('light-menu');
  await page.keyboard.press('Escape');
  check(!(await page.isVisible('.sl-menu')) && await page.evaluate(() => document.activeElement.classList.contains('sl-more')),
    'Escape closes the menu and returns focus to the ⋯ button');
  await moreBtn.click();
  await page.mouse.click(5, 5);
  check(!(await page.isVisible('.sl-menu')), 'clicking elsewhere closes the menu');

  // Duplicate, and the live SPL preview in the form
  await menuAction(card, '.sl-menu-duplicate');
  check(await page.inputValue('.sl-modal .sl-input >> nth=0') === `Copy of ${title}` &&
    (await page.inputValue('.sl-modal .sl-textarea')).includes(token), 'Duplicate opens the add form pre-filled');
  const previewCmds = () => page.locator('.sl-form-preview .sl-tk-cmd').allTextContents();
  check((await previewCmds()).join(',') === 'stats,where', 'the form previews the SPL with syntax highlighting');
  await page.fill('.sl-modal .sl-textarea', 'index=main | timechart count');
  check((await previewCmds()).join(',') === 'timechart', 'the preview updates while typing');
  await snap('light-form-preview');
  await page.keyboard.press('Escape');
  await page.click('.sl-btn-discard');

  // Edit history: who last edited a query, and when
  await menuAction(card, '.sl-menu-edit');
  await page.fill('.sl-modal .sl-input >> nth=1', 'edited by the UI test');
  await page.click('.sl-modal .sl-btn-primary');
  check(await page.locator('.sl-toast', { hasText: 'Query saved' }).waitFor({ timeout: 15000 }).then(() => true, () => false),
    'a notification confirms the edit');
  check(await page.evaluate(() => document.activeElement.classList.contains('sl-more')), 'saving returns focus to the ⋯ button');
  await expand();
  check(new RegExp(`Edited today by ${USER}`).test(await card.locator('.sl-meta-text').textContent()),
    'the card shows who last edited it and when');
  check(((await kvGet('spl_library_queries', key)).body || {}).updated_by === USER, 'the editor is saved with the query');

  // Mine and Popular tags match what is stored
  const stored = await page.evaluate(async () => (await (await fetch(
    '/en-US/splunkd/__raw/servicesNS/nobody/spl_library/storage/collections/data/spl_library_queries?output_mode=json')).json()));
  const mine = stored.filter(q => q.author === USER).length;
  check(Number(await page.textContent('.sl-cat-mine .sl-cat-count')) === mine, 'the Mine count matches the queries you added');
  await page.click('.sl-cat-mine');
  await page.waitForTimeout(200);
  check((await cards().count()) === mine && await card.isVisible() && hash().includes('cat=Mine'),
    'the Mine filter shows exactly your queries');
  await page.locator('.sl-cat-btn').first().click();
  const tagCounts = {};
  stored.forEach(q => [...new Set(String(q.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean))]
    .forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; }));
  const top = Object.keys(tagCounts).sort((a, b) => tagCounts[b] - tagCounts[a] || a.localeCompare(b))[0];
  const firstTag = page.locator('.sl-side-tag').first();
  check((await firstTag.textContent()) === `${top}${tagCounts[top]}`, `the most-used tag (${top}) heads Popular tags with its count`);
  await firstTag.click();
  await page.waitForTimeout(200);
  check((await cards().count()) === tagCounts[top] && await page.isVisible('.sl-tag-filter'),
    'clicking a popular tag filters by it');
  await snap('light-popular-tag');
  await page.locator('.sl-side-tag').first().click();
  await page.waitForTimeout(200);
  check(!(await page.isVisible('.sl-tag-filter')), 'clicking it again clears the filter');

  // Deleting the query also removes its usage count and its star
  await expand();
  await menuAction(card, '.sl-menu-delete');
  check(await card.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false),
    'deleted query disappears from the list');
  await page.waitForTimeout(1000);
  check((await kvGet('spl_library_usage', key)).status === 404, 'deleting a query removes its usage count');
  const fav = await kvGet('spl_library_favorites', USER);
  check(!(fav.body && (fav.body.keys || []).includes(key)), 'deleting a query removes it from favorites');
  check(await starred() === starredBefore, 'Starred count is back to where it started');
  // Undo brings the query back with the same key, use count and star
  check(await page.locator('.sl-toast', { hasText: 'Deleted' }).isVisible(), 'deleting shows a notification with Undo');
  check(await active('.sl-toast-action'), 'after deleting, focus is on Undo');
  await page.screenshot({ path: path.join(OUT, 'light-undo.png') });
  await page.click('.sl-toast-action');
  check(await card.waitFor({ timeout: 15000 }).then(() => true, () => false) &&
    await card.getAttribute('data-key') === key, 'Undo restores the query under the same key');
  check(await focusedFid() === `toggle:${key}`, 'after Undo, focus is on the restored query');
  await page.waitForTimeout(1000);
  check((await kvGet('spl_library_queries', key)).status === 200, 'the restored query is saved');
  check(Number(((await kvGet('spl_library_usage', key)).body || {}).count) === 2, 'Undo restores its use count');
  const favBack = await kvGet('spl_library_favorites', USER);
  check(!!(favBack.body && (favBack.body.keys || []).includes(key)), 'Undo restores its star');
  check(await page.locator('.sl-toast', { hasText: 'restored' }).isVisible(), 'a notification confirms the restore');

  // Delete it again for good, from the keyboard: Undo waits while it has focus,
  // and Escape dismisses it, moving focus to the neighbouring query
  await expand();
  const neighbour = await page.evaluate(k => {
    const all = [...document.querySelectorAll('#sl-main .sl-card')].map(c => c.dataset.key);
    const i = all.indexOf(k);
    return all[i + 1] || all[i - 1];
  }, key);
  await card.locator('.sl-more').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  check(await card.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false),
    'the query can be deleted again');
  await page.waitForTimeout(9000);
  check(await page.isVisible('.sl-toast-action') && await active('.sl-toast-action'),
    'Undo stays available past its 8 seconds while it has focus');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check(!(await page.isVisible('.sl-toast')) && await focusedFid() === `toggle:${neighbour}`,
    'Escape dismisses Undo and focuses the neighbouring query');
  await page.waitForTimeout(1000);
  check(dialogs === 0, 'no browser confirm popups were used');

  // Loading: placeholders while waiting, and automatic retries while the KV Store starts
  {
    const queriesGet = /storage\/collections\/data\/spl_library_queries\?output_mode/;
    const tab = await ctx.newPage();
    let refused = 0;
    await tab.route(queriesGet, route => {
      if (route.request().method() === 'GET' && refused < 2) {
        refused++;
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      }
      return route.continue();
    });
    await tab.goto(`${BASE}/en-US/app/spl_library/library`);
    check(await tab.locator('.sl-sk-card').first().waitFor({ timeout: 30000 }).then(() => true, () => false),
      'placeholder cards show while the library loads');
    check(await tab.locator('.sl-retry-notice').waitFor({ timeout: 15000 }).then(() => true, () => false),
      'a temporary KV Store error shows a retry notice');
    await tab.screenshot({ path: path.join(OUT, 'loading-retry.png') });
    check(await tab.locator('.sl-card').first().waitFor({ timeout: 30000 }).then(() => true, () => false) && refused === 2,
      'the library loads by itself once the KV Store answers');
    await tab.unroute(queriesGet);
    let blocked = true;
    await tab.route(queriesGet, route => (blocked && route.request().method() === 'GET')
      ? route.fulfill({ status: 403, contentType: 'application/json', body: '{}' }) : route.continue());
    await tab.reload();
    check(await tab.locator('.sl-btn-retry').waitFor({ timeout: 30000 }).then(() => true, () => false),
      'a permanent error offers Try again instead of retrying');
    blocked = false;
    await tab.click('.sl-btn-retry');
    check(await tab.locator('.sl-card').first().waitFor({ timeout: 30000 }).then(() => true, () => false),
      'Try again reloads the library');
    await tab.close();
  }

  // Categories: admins can add, recolor, rename, reorder and delete them
  const t = Date.now();
  const cat1 = `CLI ${t}`, cat2 = `Ops ${t}`;
  const catNames = () => page.$$eval('.sl-cat-name', els => els.map(e => e.value));
  const sidebarCats = () => page.locator('.sl-cat-btn .sl-cat-left').allTextContents();
  const saveCats = async () => { await page.click('.sl-cat-modal .sl-btn-primary'); await page.waitForTimeout(800); };
  check(await page.isVisible('.sl-side-manage'), 'admins see the Manage categories button');
  await page.click('.sl-side-manage');
  await page.click('.sl-cat-add');
  let names = await catNames();
  const newRow = names.length - 2;
  await page.fill(`.sl-cat-row >> nth=${newRow} >> .sl-cat-name`, 'security');
  await saveCats();
  check(/two categories/.test(await page.textContent('.sl-cat-modal .sl-form-error') || ''),
    'a duplicate category name is refused');
  await page.fill(`.sl-cat-row >> nth=${newRow} >> .sl-cat-name`, cat1);
  await page.selectOption(`.sl-cat-row >> nth=${newRow} >> .sl-cat-color`, 'pink');
  await page.screenshot({ path: path.join(OUT, 'light-categories.png') });
  const catsRe = /spl_library_categories\/batch_save/;
  await slowWrites(catsRe, 1200);
  await page.dblclick('.sl-cat-modal .sl-btn-primary');
  check(await page.isDisabled('.sl-cat-modal .sl-btn-primary'), 'Save categories is disabled while it works');
  await page.locator('.sl-cat-modal').waitFor({ state: 'detached', timeout: 15000 });
  await page.unroute(catsRe);
  check(!(await page.isVisible('.sl-cat-modal')) && (await sidebarCats()).includes(cat1),
    'a new category appears in the sidebar');
  check((await kvFind('spl_library_categories', 'name', cat1)).length === 1, 'double-clicking Save categories stores it once');

  // Put a temporary query in it
  const catQuery = `Category test ${t}`;
  await page.click('.sl-topbar .sl-btn-primary');
  await page.fill('.sl-modal .sl-input >> nth=0', catQuery);
  await page.selectOption('.sl-modal .sl-select', cat1);
  await page.fill('.sl-modal .sl-textarea', 'index=_internal | head 1');
  await page.click('.sl-modal .sl-btn-primary');
  const catCard = cards().filter({ hasText: catQuery });
  await catCard.waitFor({ timeout: 15000 });
  const catKey = await catCard.getAttribute('data-key');
  const storedCategory = () => page.evaluate(async k => {
    const r = await fetch(`/en-US/splunkd/__raw/servicesNS/nobody/spl_library/storage/collections/data/spl_library_queries/${k}?output_mode=json`);
    return (await r.json()).category;
  }, catKey);
  check((await catCard.locator('.sl-badge').textContent()) === cat1, 'queries can be filed under the new category');

  // Rename it and move it up one place
  await page.click('.sl-side-manage');
  names = await catNames();
  let idx = names.indexOf(cat1);
  await page.fill(`.sl-cat-row >> nth=${idx} >> .sl-cat-name`, cat2);
  await page.click(`.sl-cat-row >> nth=${idx} >> .sl-cat-move >> nth=0`);
  await saveCats();
  const order = await sidebarCats();
  check(order.includes(cat2) && !order.includes(cat1), 'renaming a category updates the sidebar');
  // The sidebar lists All, Starred and Mine before the categories
  check(order.indexOf(cat2) === idx + 3 - 1, 'moving a category up changes the sidebar order');
  check((await catCard.locator('.sl-badge').textContent()) === cat2 && await storedCategory() === cat2,
    'renaming a category moves its queries along with it');
  await page.reload();
  await catCard.waitFor({ timeout: 30000 });
  check((await sidebarCats()).includes(cat2), 'category changes are saved');

  // Delete it: its query falls back to Other
  await page.click('.sl-side-manage');
  idx = (await catNames()).indexOf(cat2);
  await page.click(`.sl-cat-row >> nth=${idx} >> .sl-cat-delete`);
  await saveCats();
  check(!(await sidebarCats()).includes(cat2), 'a deleted category leaves the sidebar');
  check((await catCard.locator('.sl-badge').textContent()) === 'Other' && await storedCategory() === 'Other',
    'queries in a deleted category move to Other');
  check(await page.isDisabled('.sl-side-manage') === false, 'Manage stays available');
  await page.click('.sl-side-manage');
  const otherRow = (await catNames()).indexOf('Other');
  check(await page.isDisabled(`.sl-cat-row >> nth=${otherRow} >> .sl-cat-delete`), 'Other cannot be deleted');
  await page.click('.sl-cat-modal .sl-btn-cancel');
  if (!/\bopen\b/.test(await catCard.getAttribute('class'))) await catCard.locator('.sl-card-toggle').click();
  await menuAction(catCard, '.sl-menu-delete');
  await catCard.waitFor({ state: 'detached', timeout: 15000 });

  // Users without write access to categories never see Manage, and Splunk refuses their writes
  const user = `uitest_${t}`, userPw = 'UiTest-Passw0rd!';
  const rest = (method, url, form) => page.evaluate(async ([method, url, form]) => {
    const csrf = (document.cookie.match(/splunkweb_csrf_token_[^=]*=([^;]+)/) || [])[1] || '';
    const r = await fetch(url, { method, body: form || undefined, headers: {
      'X-Splunk-Form-Key': decodeURIComponent(csrf), 'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded' } });
    return r.status;
  }, [method, url, form]);
  const created = await rest('POST', '/en-US/splunkd/__raw/services/authentication/users',
    `name=${user}&password=${encodeURIComponent(userPw)}&roles=user&force-change-pass=0`);
  check(created === 201, 'created a temporary non-admin user');
  {
    const userCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const up = await userCtx.newPage();
    await up.goto(`${BASE}/en-US/account/login`);
    await up.fill('#username', user);
    await up.fill('#password', userPw);
    await Promise.all([up.waitForNavigation(), up.click('input[type=submit]')]);
    await up.goto(`${BASE}/en-US/app/spl_library/library`);
    const ok = await up.locator('.sl-card').first().waitFor({ timeout: 60000 }).then(() => true, () => false);
    check(ok && !(await up.isVisible('.sl-side-manage')), 'users without write access do not see Manage');
    const status = await up.evaluate(async () => {
      const csrf = (document.cookie.match(/splunkweb_csrf_token_[^=]*=([^;]+)/) || [])[1] || '';
      const r = await fetch('/en-US/splunkd/__raw/servicesNS/nobody/spl_library/storage/collections/data/spl_library_categories/batch_save?output_mode=json', {
        method: 'POST', body: JSON.stringify([{ _key: 'other', name: 'Hacked', color: 'red', order: 0 }]),
        headers: { 'Content-Type': 'application/json', 'X-Splunk-Form-Key': decodeURIComponent(csrf), 'X-Requested-With': 'XMLHttpRequest' } });
      return r.status;
    });
    check(status === 403, `Splunk refuses category changes from those users (HTTP ${status})`);
    await userCtx.close();
  }
  check(await rest('DELETE', `/en-US/splunkd/__raw/services/authentication/users/${user}`) === 200,
    'removed the temporary user');

  await page.click('.sl-btn-theme');
  check(pageErrors.length === 0, 'no JavaScript errors' + (pageErrors.length ? ': ' + pageErrors.join('; ') : ''));
  await browser.close();

  console.log(`\n${failures.length ? failures.length + ' check(s) failed' : 'all checks passed'}; screenshots in ${OUT}`);
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
