# Opaque editor preview — Moodle adapter

The published activity always uses an opaque frame in Secure mode. The embedded
editor's preview transport depends on the editor build.

- The hosted preview starts with filtered content and a bundled style. Opting
  into custom scripts or a custom theme sends a complete ZIP to Moodle. The
  response gives the editor a private link to the sandboxed document. A failed
  upload leaves the filtered preview available.
- The experimental browser-only preview runs the complete package in an opaque
  frame and reuses local file handles. It does not need these endpoints. The
  shield indicates author scripts independently of the theme.

This document describes the hosted transport.

## The two endpoints

| | Request | Result |
|---|---|---|
| Management | `POST editor/preview_session.php?cmid&sesskey` | multipart `snapshot=<zip>`, optional `previewId` → `{previewId}` |
| Management | `DELETE editor/preview_session.php?cmid&sesskey&previewId` | drops the snapshot |
| Serving | `GET preview.php/{previewId}/{path}` | the snapshot, authless |

Management is gated by `require_login` + `require_sesskey` +
`moodle/course:manageactivities` on the activity context, and every snapshot is
bound to both the authoring user and the `cmid`. Replacing a capability owned by
someone else, or bound to another activity, is refused — the id alone is not
enough to write.

Serving deliberately has **no** authentication: `NO_MOODLE_COOKIES` is set, so an
auth cookie cannot influence the response. The unguessable id plus the idle TTL
is the whole credential. The iframe sandbox and response CSP omit
`allow-same-origin`, giving the document an opaque origin. An opaque document
can still initiate network requests, subject to the resource directives below.

## Why one whole snapshot

The editor sends the project whole on each content refresh, and the same capability is
replaced in place. Uploading only what changed (assets once, then document
revisions) would save bytes on a large project at the price of a protocol to keep
in step with the editor and a store with state to reconcile. A preview is
short-lived and private to its author, so the simple contract wins: one request,
one tree, nothing to reconcile.

## Storage

    $CFG->tempdir/mod_exelearning/preview-snapshots/{previewId}/
      meta.json    ownerUserId, cmid
      access       empty marker; its mtime is the idle-TTL clock
      content/     the extracted snapshot

Content sits in its own subdirectory so no author path can collide with the
store's own files — there are no reserved names to police. A write is staged
beside the live tree and swapped in, so a reader sees the previous snapshot or
the new one, never a half-written one.

## What an archive must survive before extraction

The PHP files in `lib/content-delivery` come from
[Content Delivery 20816de47](https://github.com/ateeducacion/exelearning-content-delivery/tree/20816de47e93c0829cede02117f828d9fafc45d7).
From that checkout, set `PLUGIN` to the absolute plugin directory and run

```sh
php tools/embed.php ExeLearningMoodle "$PLUGIN/lib/content-delivery"
```

The preview adapter delegates to the bundled library.
It checks names and declared sizes before extraction, then verifies each stream
inside the private staging directory. A failed replacement leaves the old snapshot available.

- file and directory count, including implicit parent directories counted once;
- uncompressed size, actual bytes per file and CRC;
- canonical, distinct names, including ASCII case aliases;
- `serving::normalize_content_path()`, the same rule the serving side applies, so
  an entry that could not be requested back can never be stored. The rule takes a
  name as it is, never as a piece of a URL: `Tema #1.pdf` and `100% natural.jpg`
  are the names of files, and the web server has decoded a request before it gets
  here (`serving::request_path()` reads the path after `preview.php`; a `file`
  parameter in the query belongs to the page being previewed);
- Unix symlinks, stored as a tiny entry whose contents are a path, which would
  otherwise pass every size and name check;
- an `index.html` must be present, or it is not a preview.

New preview ZIPs require portable names. A replacement containing `what?.txt` is refused
and the existing snapshot remains available. On Unix a literal `?` in an older file is
still readable as `%3F` in the URL. The usual capability and containment checks apply.

Limits default to 1 GB / 10 000 entries and are configurable. A non-positive
value falls back to the default: the guard cannot be switched off.

## Required response headers (on every response, including 404s)

```
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
Access-Control-Allow-Origin: *          (authless + cookieless; NEVER with credentials)
Content-Type: <the file's real MIME type>
```

`Cache-Control` is tiered: a scriptable document is `no-store` (it is rewritten on
every refresh), everything else is `no-cache` with an `ETag` and Range support —
a stale or weak `If-Range` validator requests the whole current video. Those files are sent from
disk a piece at a time (`serving::send_body()`), never held in memory: a player
asks for a video whole (`bytes=0-`).

On **every scriptable document type** — `text/html`, **`image/svg+xml`**,
`application/xml`, `text/xml`, `application/xhtml+xml` — additionally emit the
sandbox-first CSP **verbatim**:

```
Content-Security-Policy:
  sandbox allow-scripts allow-forms allow-downloads; default-src OWN;
  script-src OWN 'unsafe-inline' 'unsafe-eval'; style-src OWN 'unsafe-inline';
  img-src OWN data: blob: https:; media-src OWN data: blob: https:;
  font-src OWN data:; connect-src OWN; worker-src OWN blob:;
  frame-src OWN; child-src OWN;
  object-src 'none'; base-uri 'none'; form-action OWN; frame-ancestors 'self';
```

`OWN` is `{wwwroot}/mod/exelearning/preview.php/`: the preview may load its own files and
nothing else of the site. It is not `'self'`, which for a document without an origin
still means the whole site.

Not just HTML: an author-supplied SVG runs its inline `<script>` when opened
top-level, and `nosniff` does not help — SVG is already a scriptable type.

`serving::csp_header()` emits this as a single line joined by `; ` with no
trailing `;`. Core sends the `sandbox` directive alone; the resource directives are
this plugin's. What must agree with core is checked against core itself:
`tests/fixtures/preview-policy.v1.json` is a copy of core's
`test/fixtures/preview-policy/v1.json`, which a core spec holds to
`src/shared/security/previewSandbox.ts`, and `serving_test` reads it. Moodle omits
`allow-presentation` and does not send the policy with a PDF. Both reject popup
permissions. In a viewer the host checks frame focus and user activation before
opening an HTTP(S) link without an opener.

`frame-src` is the preview alone. No provider's player works in a document without an
origin, so the trusted editor owns the player. Editors supporting inline playback
can align it with the original video slot. Driven videos keep a panel for questions.
Opening `frame-src` would allow the browser to request the provider's frame before
the editor's box takes its place.
Two additions keep the previewed package's downloads working: `allow-downloads`
(the bundled editor's preview iframe attribute already grants it, and a framed
document's effective sandbox is the intersection of attribute and CSP, so without
it the browser drops `<a download>` links and the download-source-file iDevice's
"Download .elpx" button, exelearning/exelearning#2488), and `worker-src 'self' blob:`
(that button compresses with fflate in `blob:` workers; editors before
exelearning/exelearning#2489 otherwise hang at "Processing... 100%").

> **The preview is always opaque.** The preview CSP hardcodes its sandbox tokens
> and does **not** reuse `player_iframe::sandbox_tokens()`: that helper can add
> `allow-same-origin` under the published-content dev-only legacy escape hatch,
> which would defeat the preview boundary. The two policies are deliberately
> independent.

## Lifetime

Snapshots expire after 30 idle minutes. Serving one pushes its clock back, so a
preview in use never expires under the author.
`\mod_exelearning\task\preview_session_cleanup` (registered in `db/tasks.php`,
every 15 minutes) sweeps, and so does every replace — the store never depends on
cron to bound its size. The sweep also takes the working directories (`.staging-*`,
`*.old-*`) of a request that died before it could remove its own.

## Tests

`snapshot_store_test.php` covers the store, the archive inspector and
`serving::serve()`; `serving_test.php` covers the response primitives, including
the CSP drift check against core.

By hand, with an editor build that has the opaque preview, open an activity's
editor, enable the preview and check in the browser's network panel that:

1. `POST editor/preview_session.php?cmid=…&sesskey=…` carries the whole project as
   one ZIP (multipart field `snapshot`) and answers `{"success":true,"previewId":"…"}`;
2. the preview frame loads `preview.php/{previewId}/index.html`, its sandbox has no
   `allow-same-origin`, and scriptable responses carry the sandbox CSP;
3. editing a page posts the project again, now with `previewId`: the snapshot is
   replaced in place and the capability URL stays the same;
4. with a build that supports snapshot reuse, pinning and unpinning the preview
   leaves the URL unchanged and sends no new POST;
5. closing the editor (`DELETE …&previewId=…`) removes the snapshot, and so does
   the sweep once it has gone 30 minutes without a request.

An editor build without the opaque preview ignores the `previewSnapshot` block and
keeps its filtered preview.

## Client wiring (editor bootstrap)

`editor/index.php` injects a `previewSnapshot` block into
`window.__EXE_EMBEDDING_CONFIG__`:

```jsonc
"previewSnapshot": {
  "managementUrl":     ".../editor/preview_session.php?cmid=…&sesskey=…",
  "servingBaseUrl":    ".../preview.php",
  "deleteUrlTemplate": ".../editor/preview_session.php?cmid=…&sesskey=…&previewId={previewId}"
}
```

The template is not optional: the editor's default delete target appends
`/{previewId}` to `managementUrl`, and the URL constructor drops the query string
when it does — taking `cmid` and `sesskey` with it.

The address of `editor/index.php` itself carries the `sesskey`, and that page frames the
preview. It is served with `Referrer-Policy: strict-origin`: what it frames or requests
learns the site's origin and nothing more, so the author's code cannot read the key from
`document.referrer`. The origin stays because video providers refuse a player that sends
no referrer at all. A preview-capable editor also marks its preview frames
`referrerpolicy="no-referrer"`.

Under the php-wasm Playground the block is **omitted**. A service worker cannot
back a genuinely opaque iframe, so a preview-capable editor fails closed there
with a visible error rather than silently downgrading the isolation boundary.
