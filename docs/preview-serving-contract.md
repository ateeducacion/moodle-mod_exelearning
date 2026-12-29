# Draft preview and activity delivery

The embedded editor previews the current project in the browser. The trusted
editor owns the draft and the browser resources. It mounts untrusted pages in
an opaque sandbox and transfers the preview over a private message channel.
It refreshes local resources on edits and releases them on close. A detached
preview uses the editor's `app/preview.html` shell. Neither preview needs an
upload, a temporary Moodle session or a server cleanup task.

Moodle authenticates the teacher and supplies the original package, the style
registry and the save endpoint. The bootstrap uses `Referrer-Policy: strict-origin`
because its address includes a session key. Only an explicit save goes through
`editor/save.php` and the normal package validation and revision process.

The activity's **teacher preview** (`view.php?mode=preview`) shows the saved
revision without recording grades. Like the learner view, it needs authenticated
[package delivery and a read grant](TRACKING.md). Moodle uses its native File
API to serve this content. It needs no separate PHP content delivery library.

## Build and rollout

1. Build the matching eXeLearning static editor first. The first core change
   selecting local opaque previews for embedded static editors was
   [e71f09c37](https://github.com/ateeducacion/exelearning/commit/e71f09c37d44b4652c11e39424a84b22b7606af0).
   Use the complete editor at [d7d78d97f](https://github.com/ateeducacion/exelearning/commit/d7d78d97f03a555b5cc7aa2d1bc00a68ec42b091)
   or a release containing those changes. Check the version, build and supported
   messages in the editor's `app/embedding/manifest.json` against the ZIP being tested.
   Ctrl/Cmd+S must reach Moodle without
   downloading a local copy. The [player source](../README.md) identifies only
   the shared media runtime. Its [manifest](../js/exe_external_media/exe-external-media.manifest.json)
   records the exact build, including the `viewer-lifecycle-v1` capability.
2. To reproduce the draft build, fetch the exact commit from the fork.
   The Makefile accepts a commit ID through the branch fetch path.

   ```sh
   EXELEARNING_EDITOR_REPO_URL=https://github.com/ateeducacion/exelearning.git \
   EXELEARNING_EDITOR_REF=d7d78d97f03a555b5cc7aa2d1bc00a68ec42b091 \
   EXELEARNING_EDITOR_REF_TYPE=branch make build-editor
   ```

   Version v4.0.6 predates isolated previews. An old build disables in-place
   editing, including in the Playground while it pins that version.
3. Wait for a compatible numbered editor release before preparing the Moodle
   release. Update `.editor-version` and the blueprint together via the normal
   release preparation PR. CI and packaging run `make verify-player` against
   the build hash pinned in `Makefile`. Packaging also requires the local preview
   page, the embedding modules and the capabilities listed by the shared verifier.
   `make verify-editor` checks both media distributions against the reviewed build hash.
   There is no runtime download or build step for administrators.
4. Replace the whole module directory and run Moodle's upgrade. For a test
   deployment that used the retired ZIP prototype, check that
   `editor/preview_session.php` and `preview.php` are gone and that the old
   scheduled task has disappeared. Only the old draft directory
   `$CFG->tempdir/mod_exelearning/preview-snapshots/` can be discarded.

## Regression check

Open the editor as a teacher, change text without saving, preview it twice,
navigate, detach and close. Confirm that the changed text is visible and
the network log shows no preview archive upload or request to the retired
routes. Check that the saved activity remains unchanged. Then save, reopen
and verify the change, teacher preview and learner tracking separately.
