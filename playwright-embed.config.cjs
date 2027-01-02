// Playwright config for the external-media browser tests, separate from any Moodle/Behat
// setup. Serves the plugin root over a static server so the harness loads the vendored
// js/exe_external_media bundles and js/external_media_boot.js exactly as shipped, with the
// package in an opaque-origin sandboxed iframe, and runs in the three engines.
// Run with: npx playwright test -c playwright-embed.config.cjs
const { defineConfig, devices } = require('@playwright/test');

const PORT = 8126;

module.exports = defineConfig({
    testDir: 'tests/e2e',
    testMatch: /.*\.spec\.cjs$/,
    timeout: 30000,
    fullyParallel: false,
    use: { baseURL: 'http://localhost:' + PORT },
    webServer: {
        command: 'python3 -m http.server ' + PORT,
        port: PORT,
        reuseExistingServer: false,
        timeout: 30000,
    },
    projects: [
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
        { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
        { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    ],
});
