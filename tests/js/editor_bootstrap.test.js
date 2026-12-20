// This file is part of Moodle - http://moodle.org/
//
// Moodle is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Moodle is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with Moodle.  If not, see <http://www.gnu.org/licenses/>.

// Resilience script inlined by editor/index.php (exelearning/exelearning issue 2476).
//
// Worker registration belongs to the editor. Only explicit saves upload a project.
const fs = require('fs');
const path = require('path');

/** Extracts the resilience block of the bootstrap script and runs it. */
function runBootstrap(window) {
    const source = fs.readFileSync(path.join(__dirname, '../../editor/index.php'), 'utf8');
    const start = source.indexOf("// The static editor's ResourceFetcher rejects");
    const end = source.indexOf('</script>', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    // The block lives in a PHP heredoc, which escapes "$" as "\$".
    const block = source.slice(start, end).replace(/\\\$/g, '$');
    new Function('window', 'navigator', block)(window, window.navigator);
}

describe('editor bootstrap', () => {
    it('keeps the save settings in Moodle and supplies the project URL to the editor', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../editor/index.php'), 'utf8');
        expect(source).toContain("'initialProjectUrl'");
        expect(source).not.toContain("'saveUrl'");
        expect(source).not.toContain('__MOODLE_EXE_CONFIG__');
        const host = fs.readFileSync(path.join(__dirname, '../../view.php'), 'utf8');
        expect(host).toContain("'data-saveurl'");
        expect(source).toContain('Referrer-Policy: strict-origin');
        expect(source).not.toMatch(/previewSnapshot|previewHttp|preview_session\.php|\/preview\.php/);
    });

    it('forwards only save shortcuts to the configured parent', () => {
        const script = fs.readFileSync(path.join(__dirname, '../../js/moodle_exe_bridge.js'), 'utf8');
        const parent = {postMessage: vi.fn()};
        const document = {addEventListener: vi.fn()};
        const origin = 'https://school.example';
        const init = new Function('window', 'document', script);
        init({parent}, document);
        expect(document.addEventListener).not.toHaveBeenCalled();
        init({parent, __EXE_EMBEDDING_CONFIG__: {parentOrigin: origin}}, document);
        const [type, onKey] = document.addEventListener.mock.calls[0];
        expect(type).toBe('keydown');
        const preventDefault = vi.fn();
        onKey({key: 's', preventDefault});
        onKey({ctrlKey: true, key: 'p', preventDefault});
        expect(parent.postMessage).not.toHaveBeenCalled();
        onKey({ctrlKey: true, key: 's', preventDefault});
        onKey({metaKey: true, key: 'S', preventDefault});
        expect(preventDefault).toHaveBeenCalledTimes(2);
        expect(parent.postMessage).toHaveBeenCalledTimes(2);
        expect(parent.postMessage).toHaveBeenCalledWith({source: 'exeweb-editor', type: 'request-save'}, origin);
    });

    it('leaves navigator.serviceWorker.register to the editor', () => {
        const register = vi.fn();
        const window = { navigator: { serviceWorker: { register } } };

        runBootstrap(window);

        expect(window.navigator.serviceWorker.register).toBe(register);
    });
});
