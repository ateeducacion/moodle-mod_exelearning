# CHANGELOG

User-visible changes per release. Each version matches a [GitHub release](https://github.com/exelearning/moodle-mod_exelearning/releases) whose ZIP bundles the corresponding eXeLearning editor build. Drafts are prepared with the `changelog` agent skill (`.agents/skills/changelog/`).

## Unreleased

### Added

- External videos embedded in a package (YouTube, Vimeo, Dailymotion, EducaMadrid) play in their place in the package when the learner presses Play. Nothing is requested from the provider before that. A new setting, "External embed policy", decides whether anything else may be shown
- The embedded editor's preview can run the author's own scripts, in an isolated frame that Moodle serves. It needs an editor build that has that preview
- When a learner's results cannot be saved, the activity page says so and offers to try again. Until now the failure was silent

### Changed

- Spanish strings are now the reviewed human translations instead of machine-translated placeholders
- A package now runs isolated from Moodle: its scripts can no longer read or change the Moodle page, its cookies or the session. Scores are saved as before. A package's own data kept in the browser (for example the teacher-mode choice) no longer survives leaving the page. A new setting, "Content security policy profile", lets a site allow packages that load images, media or scripts from other sites
- An Interactive Video whose video is on Mediateca EducaMadrid can be watched, but no longer asks its questions. Those with a YouTube video or a video file of the package keep them
- Pages embedded from sites that are not a known video provider (GeoGebra, H5P, maps) and PDF files shown inside a page become links. The "External embed policy" setting can let the activity page show the embedded pages beside the package
- A link of a package that opens a new tab opens the other site isolated too: its scripts cannot use cookies or storage, so a site that asks to log in may not work from there
- Guests and visitors who are not logged in can no longer open an activity: they are told to log in
- Access to a package's files ends when the viewer logs out, and within two hours otherwise

### Fixed

- An embedded website in the package's content resources can load inside the course
- Rubrics marked as graded now get their column in the gradebook. They were the only activity that was not detected
- Rubrics, adaptive quizzes, 3DMol and electrical circuits are shown by their name, not by an internal code
- Saving or synchronizing an activity and a learner submitting a score no longer make a hidden overall grade column visible again. With the overall grade model, hiding the column in the gradebook (or hiding it until a date) was silently undone by the next student submission or activity synchronization
- Pages with JavaScript no longer hang when Moodle rebuilds its JavaScript cache on servers with output buffering on (the common php.ini default). The editor bridge script was shipped as an AMD module without being one, which corrupted the bundle Moodle sends to every page
- Two answers to the same iDevice given within one second from two tabs no longer end with the earlier one when it arrives last
- Deleting a student attempt asks for confirmation, so a stray click or a link prefetch can no longer discard grades
- Uploading a style package no longer reports internal server details when it fails
- The help text for "Graded activity" no longer claims that turning it off stops attempt tracking, which it never did
- Turning "Graded activity" off and back on restores the grades of learners who had already been assessed. The columns used to come back empty until someone triggered a recalculation, even though the attempt history had been preserved all along
- Turning "Graded activity" off now really removes the activity from the gradebook. A learner submitting after the switch went off used to bring the grade column back, carrying a score reported by the browser; attempts and completion keep being recorded as before
- Work a learner does while "Graded activity" is off is no longer turned into a mark if the setting is switched back on later. It stays in the attempts report and still counts for completion, as before. This applies to work recorded from this version onwards; attempts already in the database are left as gradable, since there is no way to tell after the fact which of them were recorded while the switch was off
- Backing up and restoring a course no longer turns work done while "Graded activity" was off into gradable work
- Work done while "Graded activity" was off no longer uses up the learner's allowed attempts, so turning grading on later still leaves them attempts to be graded on
- The bundled editor's entry page is no longer served outside the activity editor, and direct web access to the bundle is denied on Apache (`dist/.htaccess`; nginx needs the equivalent rule and the README a post-installation check). Opened as a plain page it accepted a `?url=` parameter that fetched and opened any package named in the link

### Removed

- Grading over xAPI. Every package is graded through SCORM 1.2 again, which reports the same per-iDevice scores and a correctly weighted total. Existing grades, attempts and reports are unaffected
- The xAPI tracking log. Upgrading removes the audit/idempotency metadata recorded by v4.0.2 and v4.0.3 alongside the grades, and the site setting that switched the channel on. Grades, attempts and reports are stored separately and are unaffected

## v4.0.2 – 2026-07-07

### Added

- Existing `mod_exeweb` and `mod_exescorm` activities can be migrated in bulk from Site administration, leaving the originals untouched
- Progress can be reported over xAPI in addition to SCORM 1.2
- The Moodle App and other external clients can read attempts and grades and submit tracking
- Attempts report: downloadable as CSV, Excel, ODS or JSON

### Changed

- Completion can require a specific activity status in addition to a passing grade

### Fixed

- Uploading a replacement package no longer destroys the existing content when extraction fails
- Uploading a style package no longer prevents the settings page from saving

## v4.0.1 – 2026-06-09

### Added

- Activities can be created and authored from scratch in the embedded editor, with no package to upload first
- Packages can be uploaded as `.zip` as well as `.elpx`
- Added Spanish, Catalan, Basque and Galician language packs

### Fixed

- Gradebook: every gradable iDevice now reaches its own column, including the ones inside encrypted blocks
- Gradebook: students see their course total again when per-iDevice grading is in use
- Scores are routed by stable iDevice identifier, so editing a package can no longer send them to the wrong column

## v4.0.0 – 2026-05-29

Initial release.

### Added

- Activity module that embeds eXeLearning v4 packages (`.elpx`) while preserving the package's native sidebar navigation
- One gradebook column per gradable iDevice, or a single aggregated column, selectable per activity
- Attempts with configurable aggregation, an optional cap, student review and completion by passing grade
- Embedded eXeLearning editor for creating and editing packages without leaving Moodle
- Teacher attempts report, Privacy API support, and backup and restore
