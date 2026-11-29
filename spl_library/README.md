# SPL Library v3.0 — Cloud Ready

A modern library for storing, searching, and managing your Splunk queries.

## Cloud compatibility

Passes Splunk AppInspect 4.4.0 with the default (Splunkbase), cloud,
private_victoria and private_classic check sets (0 failures; every build is
checked), and leaves update checks on, as Splunkbase requires:
- No custom REST handlers, no restmap.conf, no web.conf changes
- No binaries or Python in bin/
- No inline JavaScript in views — all code lives in appserver/static/
- No external CDN resources; only Splunk-provided libraries (jQuery, splunkjs)
- Storage is the standard App Key Value Store (KV Store)

## Features

- Full-page layout: the app fills Splunk's content area below its header, with
  a full-height filter sidebar, a heading naming the current view, and the
  query list centred at a readable width on wide screens
- Card-based interface with light and dark themes (toggle in the top bar)
- Layout adapts to the window width; categories become a chip strip on narrow screens
- Search across titles, descriptions, tags and SPL, with matches highlighted:
  words match in any order, "quoted words" match as a phrase, field:word
  searches one field (title, desc, tag, spl, index, sourcetype, cmd, author,
  cat) and -word excludes. While searching, results are sorted by best match
  (title matches first)
- A filter sidebar: Library (All queries, Starred, My queries), Categories,
  Tags, When (added, edited or used in the last 7 or 30 days), and Indexes,
  Sourcetypes and Commands read automatically from each query's SPL, plus
  Added by once several people have added queries. Every count follows the
  search and the other filters as you type
- Choose several categories, tags or values at once (a query matches any of
  them; tags can require all instead). Each active filter shows as a chip above
  the results that removes it, and Clear all resets everything
- Tags and the other value lists show the most common first, with Show all
  for the rest and a find box when there are many
- When nothing matches, the page says which filter to drop to get results back
- On narrow screens a Filters button opens every filter in a side panel
- Admins can add, rename, recolor, reorder and delete categories (Manage, next
  to the Category heading). Renaming carries the queries along; deleting a
  category moves its queries to Other, which cannot be removed
- Card view or a compact one-line-per-query view (remembered per browser)
- The top bar and category list stay in view while scrolling
- Placeholder cards while loading; if Splunk's KV Store is still starting, the
  app retries for about a minute, then offers Try again
- Each card previews its SPL (the matching line while searching); expand it to
  view the full query with syntax highlighting (long lines wrap; turn off
  "Wrap lines" to scroll them instead, remembered per browser)
- Copy SPL and Open in Search on each card; Copy link, Duplicate, Edit and
  Delete are in its More (⋯) menu
- The query form shows a live, highlighted preview of the SPL as you type
- Star queries to collect them under Starred; stars are saved per user
- Sort by newest, title, or most used (each Copy SPL and Open in Search click
  counts as a use)
- Shareable links: the address bar always reflects the current search, category,
  sort and open query, and "Copy link" on a card copies a link that opens it
- Keyboard friendly: press / to search, Esc to clear, Tab to a card's title and
  press Enter/Space to expand it, Ctrl/Cmd+Enter to save in the query form, Esc
  to close a form (asking first if it has changes); Tab stays inside open forms
- Accessible colours: text (search highlights included), form fields and
  focus rings meet WCAG 2.2 AA contrast in both themes, every control shows a
  visible focus ring, and the selected filter is marked by a bar as well as
  colour
- Keyboard focus stays on the control you used when filters, views, sort or
  theme change; after a delete it moves to Undo, which stays until you move on
  (Esc dismisses it)
- Save buttons show "Saving…" and ignore repeat clicks, so a double-click or a
  slow network never stores a query or category twice
- When nothing matches, "Clear search and filters" brings everything back
- Copy SPL to clipboard with one click
- "Open in Search" — runs the saved query directly in the Search app
- Add / edit / delete queries via a modal form with tag management; Cancel
  asks before discarding unsaved changes. Saving with Title or SPL empty
  outlines those fields and announces the error to screen readers
- Deleting a query shows an Undo notification that restores it completely,
  including its use count and star; saves are confirmed the same way
- The app's menu (Query Library, Starred, Search) is in its own top bar; on
  the library page Splunk's left app rail is hidden so the app uses the full
  width (Splunk's header and app switcher stay). On the app's other pages,
  Splunk's menu still links to Starred and to the add-query form
- Auto-seeds example queries on first load (into an empty collection only)
- Records who added each query and when, and who last edited it ("Edited
  today by …" on the card)

## Storage

Queries live in the spl_library_queries KV Store collection. Stars are kept
in spl_library_favorites (one record per user) and use counts in
spl_library_usage (one record per query), and categories in
spl_library_categories (seeded with the six defaults on first load). The
queries collection is also exposed
as the spl_library_lookup lookup so you can use the library in SPL:

    | inputlookup spl_library_lookup
    | inputlookup spl_library_lookup | search category=Security

## Installation

Splunk Cloud: install via Apps > Manage Apps > Install app from file,
or through self-service app install / Admin Config Service (ACS),
depending on your stack's policy. Private apps must pass AppInspect;
this app is structured for the cloud check set.

Splunk Enterprise: extract to $SPLUNK_HOME/etc/apps/ or install the
.tar.gz from Manage Apps, then restart.

## Permissions

All users can read and add queries. To restrict who can write, edit the
[collections] stanza in metadata/default.meta.

The app's views, nav and lookup can be changed by admin, power and sc_admin
(the Splunk Cloud administrator role). The same roles can manage categories;
Splunk enforces this through the [collections/spl_library_categories] stanza
in metadata/default.meta, and the Manage button only appears for users who can
write that collection.
