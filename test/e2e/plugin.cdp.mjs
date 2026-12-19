// plugin.cdp.mjs: E1-E10 (DESIGN §4) plus X1-X3 (refusal, re-locate/abort, point-anchor edit) against a real, isolated Obsidian driven over CDP with trusted input.
// usage: node test/e2e/plugin.cdp.mjs   (Windows, Obsidian installed in %LOCALAPPDATA%\Programs\Obsidian)
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, strip } from '../../skill/doc-iterate/ccformat.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, 'test/e2e/out');
const OBSIDIAN = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Obsidian', 'Obsidian.exe');
const ID = 'claude-code-comments';
const CTRL = 2, SHIFT = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FIXTURES = {
  'Basics.md': 'Hello world from the fixture.\n\nAnother line here.\n',
  'E3.md': 'She walked slowly to the door.\n\nThe end.\n',
  'E5.md': '# Heading five\n\nFirst para line.\n\nSecond para line.\n\n```js\nconst fence = 1;\n```\n\n| h1 | h2 |\n|----|----|\n| c1 | c2 |\n| c3 | c4 |\n\nEnd.\n',
  'E6.md': 'Research {==this claim==}{>>cc-r5r5 research: verify it<<} please.\n\n| x | y |\n|---|---|\n| alpha | beta |\n| gamma | delta |\n\nAfter the table.\n',
  'E7.md': 'Why three phases and not two?\n\nThe {==gate==}{>>cc-r1r1 question: which gate?<<}{>>cc-r1r1 reply: Phase 2 has a gate.<<} matters.\n',
  'E8.md': 'Draft {==text==}{>>cc-e8e8 comment: tighten<<} here.\n',
  'E9.md': 'Alpha {==one==}{>>cc-e9a1 question: why?<<} beta.\n',
  'X1.md': 'Intro para.\n\n```js\nlet open = 1;\nstill code\n',
  'X2.md': 'Alpha beta gamma.\n\nDelta epsilon.\n',
  'X3.md': '# Title words\n\nBody.\n',
};

class Fail extends Error {}
const ok = (cond, msg) => {
  if (!cond) throw new Fail(msg);
};
const show = (s) => JSON.stringify(s);

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

async function waitFor(fn, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Fail(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

async function connect(port) {
  const page = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((t) => t.type === 'page' && t.url.startsWith('app://obsidian.md'));
  }, 30000, 'the Obsidian page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
  let seq = 0;
  const pending = new Map(), handlers = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    } else handlers.forEach((h) => h(m));
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, on: (h) => handlers.push(h), close: () => ws.close() };
}

function killInstance(ud) {
  const needle = ud.replace(/'/g, "''");
  const ps = `Get-CimInstance Win32_Process -Filter "Name='Obsidian.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore' });
}

async function main() {
  const built = spawnSync('npm run build', { cwd: root, stdio: 'inherit', shell: true });
  if (built.status !== 0) {
    console.log('FAIL setup npm run build failed');
    console.log('RESULT 0/1');
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ccc-e2e-'));
  const vault = path.join(tmp, 'vault'), ud = path.join(tmp, 'ud');
  const results = [];
  const errors = [];
  let cdp, child;
  try {
    mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
    for (const [name, text] of Object.entries(FIXTURES)) writeFileSync(path.join(vault, name), text);
    mkdirSync(ud, { recursive: true });
    writeFileSync(path.join(ud, 'obsidian.json'), JSON.stringify({ vaults: { c0ffee00c0ffee00: { path: vault, ts: Date.now(), open: true } } }));
    const port = await freePort();
    child = spawn(OBSIDIAN, [`--user-data-dir=${ud}`, `--remote-debugging-port=${port}`], { stdio: 'ignore' });
    child.on('error', (e) => errors.push(`spawn: ${e.message}`));
    const version = await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), 30000, '/json/version');
    if (!/obsidian\//i.test(version['User-Agent'] ?? '')) throw new Error(`port ${port} is not Obsidian: ${version['User-Agent']}`);
    console.log(`# ${version['User-Agent'].match(/obsidian\/\S+/i)[0]} on port ${port}, vault ${vault}`);
    cdp = await connect(port);
    cdp.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        errors.push(`${d.exception?.description ?? d.text} @ ${d.url ?? ''} ${(d.stackTrace?.callFrames ?? []).map((f) => f.url).join(' ')}`);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        errors.push(`${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')} @ ${(m.params.stackTrace?.callFrames ?? []).map((f) => f.url).join(' ')}`);
      } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        errors.push(`${m.params.entry.text} @ ${m.params.entry.url ?? ''}`);
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });

    const run = async (fn, ...args) => {
      const r = await cdp.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    };
    const mouse = async ({ x, y }, button = 'left') => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
      await sleep(150);
    };
    const KEYS = { Enter: ['Enter', 13], Escape: ['Escape', 27], M: ['KeyM', 77], z: ['KeyZ', 90], a: ['KeyA', 65] };
    const key = async (k, modifiers = 0) => {
      const [code, vk] = KEYS[k];
      const text = k === 'Enter' && !modifiers ? '\r' : undefined;
      await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', modifiers, key: k, code, windowsVirtualKeyCode: vk, text });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: k, code, windowsVirtualKeyCode: vk });
      await sleep(150);
    };
    const type = async (text) => {
      await cdp.send('Input.insertText', { text });
      await sleep(100);
    };
    const shot = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(outDir, `${name}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    };
    const disk = (name) => readFileSync(path.join(vault, name), 'utf8');

    const openNote = (name) =>
      run(async (name) => {
        const leaf = app.workspace.getLeaf(false);
        await leaf.openFile(app.vault.getAbstractFileByPath(name), { active: true });
        const st = leaf.getViewState();
        await leaf.setViewState({ ...st, state: { ...st.state, mode: 'source', source: false } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await new Promise((r) => setTimeout(r, 300));
        app.workspace.activeEditor.editor.focus();
        return true;
      }, name);
    const setMode = (mode, source) =>
      run(async (mode, source) => {
        const leaf = app.workspace.activeLeaf;
        const st = leaf.getViewState();
        await leaf.setViewState({ ...st, state: { ...st.state, mode, source } });
        await new Promise((r) => setTimeout(r, 500));
        return leaf.view.getMode();
      }, mode, source);
    const select = (needle, caret = -1) =>
      run((needle, caret) => {
        const ed = app.workspace.activeEditor.editor;
        const doc = ed.getValue(), i = doc.indexOf(needle);
        if (i < 0 || doc.indexOf(needle, i + 1) >= 0) throw new Error(`not unique in the note: ${needle}`);
        const a = ed.offsetToPos(caret < 0 ? i : i + caret), b = ed.offsetToPos(caret < 0 ? i + needle.length : i + caret);
        ed.focus();
        ed.setSelection(a, b);
        ed.scrollIntoView({ from: a, to: b }, true);
        return true;
      }, needle, caret);
    const selectionPoint = () =>
      run(() => {
        const ed = app.workspace.activeEditor.editor;
        const a = ed.posToOffset(ed.getCursor('from')), b = ed.posToOffset(ed.getCursor('to'));
        const r = ed.cm.coordsAtPos(a === b ? a : (a + b) >> 1);
        return { x: r.left + 1, y: (r.top + r.bottom) / 2 };
      });
    const center = (selector) =>
      run((selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, selector);
    const menuItems = () =>
      run(() => {
        const items = [...document.querySelectorAll('.menu .menu-item')];
        return items.length
          ? items.map((i) => {
              const r = i.getBoundingClientRect();
              return { title: (i.querySelector('.menu-item-title') ?? i).textContent.trim(), section: i.dataset.section ?? i.closest('[data-section]')?.dataset.section ?? null, x: r.left + 20, y: r.top + r.height / 2 };
            })
          : null;
      });
    const modal = () =>
      run(() => {
        const m = document.querySelector('.modal.ccc-modal');
        if (!m) return null;
        return {
          title: m.querySelector('.modal-title')?.textContent ?? '',
          quote: m.querySelector('.ccc-quote')?.textContent ?? '',
          pressed: m.querySelector('.ccc-kind[aria-pressed="true"]')?.dataset.kind ?? null,
          kinds: m.querySelectorAll('button.ccc-kind').length,
          value: m.querySelector('.ccc-textarea')?.value ?? null,
          notes: [...m.querySelectorAll('.ccc-note')].map((n) => n.textContent),
          focused: document.activeElement?.classList.contains('ccc-textarea') ?? false,
          saveDisabled: m.querySelector('.ccc-save')?.disabled ?? null,
        };
      });
    const waitModal = () => waitFor(modal, 5000, 'the comment modal');
    const waitClosed = () => waitFor(() => run(() => !document.querySelector('.modal-container')), 5000, 'the modal to close');
    const save = () => run(async () => (await app.workspace.activeLeaf.view.save(), true));
    const statusText = () => run(() => {
      const el = document.querySelector(`.status-bar-item.plugin-claude-code-comments`);
      return el && el.style.display !== 'none' ? el.textContent : null;
    });
    const addComment = async (needle, body) => {
      await select(needle);
      await key('M', CTRL | SHIFT);
      await waitModal();
      await type(body);
      await key('Enter', CTRL);
      await waitClosed();
      await save();
    };

    await waitFor(() => run(() => typeof app !== 'undefined' && !!app.workspace?.layoutReady), 30000, 'the vault to open');
    ok(!(await run(() => !!document.querySelector('.modal-container'))), 'a dialog is open on a vault without plugins');
    const inst = spawnSync(process.execPath, [path.join(root, 'scripts/install.mjs'), '--vault', vault, '--plugin-only'], { encoding: 'utf8' });
    if (inst.status !== 0) throw new Error(`install.mjs failed: ${inst.stderr}`);
    ok(await run(async (id) => {
      await app.plugins.setEnable(true);
      await app.plugins.loadManifests();
      await app.plugins.enablePluginAndSave(id);
      return !!app.plugins.plugins[id];
    }, ID), 'the plugin did not load');

    const CHECKS = [
      ['E1', 'right-click menu item in section "selection" opens the modal', async () => {
        await openNote('Basics.md');
        await select('world from');
        await mouse(await selectionPoint(), 'right');
        const items = await waitFor(menuItems, 3000, 'the editor menu');
        const ours = items.find((i) => i.title === 'Claude Code comment');
        ok(ours, `no "Claude Code comment" item in ${show(items.map((i) => i.title))}`);
        ok(ours.section === 'selection', `item section is ${show(ours.section)}`);
        await shot('E1-menu');
        await mouse(ours);
        const m = await waitModal();
        ok(m.title === 'Claude Code comment', `title ${show(m.title)}`);
        ok(m.quote === 'world from', `quote ${show(m.quote)}`);
        ok(m.kinds === 3 && m.focused, `kinds ${m.kinds}, textarea focused ${m.focused}`);
        return shot('E1');
      }],
      ['E2', 'Mod+Shift+M is bound only to add-comment and opens the modal', async () => {
        const bound = await run(() => {
          const hm = app.hotkeyManager;
          const isIt = (h) => h.key.toUpperCase() === 'M' && h.modifiers.length === 2 && h.modifiers.includes('Shift') && (h.modifiers.includes('Mod') || h.modifiers.includes('Ctrl'));
          return app.commands.listCommands().map((c) => c.id).filter((id) => (hm.getHotkeys(id) ?? hm.getDefaultHotkeys(id) ?? []).some(isIt));
        });
        ok(show(bound) === show([`${ID}:add-comment`]), `bound to Mod+Shift+M: ${show(bound)}`);
        await openNote('Basics.md');
        await select('Another line');
        await key('M', CTRL | SHIFT);
        const m = await waitModal();
        ok(m.title === 'Claude Code comment' && m.quote === 'Another line', `modal ${show(m)}`);
        return shot('E2');
      }],
      ['E3', 'Research note with | newline $ is written encoded at the selection', async () => {
        const orig = FIXTURES['E3.md'];
        await openNote('E3.md');
        await select('slowly to the door');
        await key('M', CTRL | SHIFT);
        await waitModal();
        await mouse(await center('.ccc-modal .ccc-kind[data-kind="research"]'));
        await type('a|b');
        await key('Enter');
        await type('c$5');
        const m = await modal();
        ok(m.pressed === 'research' && m.value === 'a|b\nc$5', `modal ${show(m)}`);
        await shot('E3-modal');
        await key('Enter', CTRL);
        await waitClosed();
        await save();
        const text = disk('E3.md');
        const id = /\{>>cc-([a-z0-9]{4}) /.exec(text)?.[1];
        const want = orig.replace('slowly to the door', `{==slowly to the door==}{>>cc-${id} research: a&#124;b<br>c&#36;5<<}`);
        ok(id && text === want, `disk ${show(text)}`);
        ok(strip(text).text === orig, 'strip(disk) differs from the original');
        const data = JSON.parse(readFileSync(path.join(vault, '.obsidian/plugins', ID, 'data.json'), 'utf8'));
        ok(data.lastKind === 'research', `data.json ${show(data)}`);
        return shot('E3');
      }],
      ['E4', 'one Ctrl+Z restores the original bytes', async () => {
        ok(disk('E3.md') !== FIXTURES['E3.md'], 'nothing to undo: E3 left the note unchanged');
        await run(() => (app.workspace.activeEditor.editor.focus(), true));
        await key('z', CTRL);
        await save();
        ok(disk('E3.md') === FIXTURES['E3.md'], `disk ${show(disk('E3.md'))}`);
        return shot('E4');
      }],
      ['E5', 'multi-paragraph, fence, heading and table-cell selections give own-paragraph point anchors', async () => {
        const orig = FIXTURES['E5.md'];
        await openNote('E5.md');
        for (const [name, needle] of [['multi-paragraph', 'line.\n\nSecond'], ['code fence', 'fence = 1'], ['heading', 'Heading five'], ['two table cells', 'c1 | c2']]) {
          const before = parse(disk('E5.md')).threads.map((t) => t.id);
          await addComment(needle, `note on ${name}`);
          const text = disk('E5.md');
          const { threads, malformed } = parse(text);
          const t = threads.find((x) => !before.includes(x.id));
          ok(t, `${name}: no new thread in ${show(text)}`);
          ok(t.anchor.point && t.anchor.pointFrom !== undefined, `${name}: not a point anchor in its own paragraph: ${show(text.slice(t.anchor.from - 20, t.anchor.to + 5))}`);
          ok(!malformed.length, `${name}: malformed ${show(malformed)}`);
          ok(strip(text).text === orig, `${name}: strip(disk) differs from the original`);
        }
        await setMode('preview', false);
        const cells = await run(() => [...document.querySelectorAll('.workspace-leaf.mod-active .markdown-reading-view table tr')].map((tr) => tr.querySelectorAll('th, td').length));
        const file = await shot('E5');
        await setMode('source', false);
        ok(show(cells) === '[2,2,2]', `Reading view table cells per row ${show(cells)}`);
        return file;
      }],
      ['E6', 'ccc-hl/ccc-raw in Live Preview and Source; a table-cell comment keeps the cell count', async () => {
        const decor = () => run(() => ({
          hl: document.querySelectorAll('.workspace-leaf.mod-active .cm-content .ccc-hl.ccc-research').length,
          raw: document.querySelectorAll('.workspace-leaf.mod-active .cm-content .ccc-raw').length,
        }));
        const lpCells = () => run(() => [...document.querySelectorAll('.workspace-leaf.mod-active .cm-content table tr')].map((tr) => tr.querySelectorAll('th, td').length));
        await openNote('E6.md');
        await select('After the table', 0);
        const lp = await decor();
        const before = await lpCells();
        await shot('E6-live-preview');
        ok(await setMode('source', true) === 'source', 'could not switch to Source mode');
        const src = await decor();
        await shot('E6-source');
        ok(lp.hl > 0 && lp.raw > 0, `Live Preview decorations ${show(lp)}`);
        ok(src.hl > 0 && src.raw > 0, `Source mode decorations ${show(src)}`);
        await addComment('gamma', 'cell note');
        ok(/\| \{==gamma==\}\{>>cc-[a-z0-9]{4} [a-z]+: cell note<<\} \| delta \|/.test(disk('E6.md')), `disk ${show(disk('E6.md'))}`);
        await setMode('source', false);
        await select('After the table', 0);
        await sleep(300);
        const after = await lpCells();
        ok(show(before) === '[2,2,2]' && show(after) === show(before), `Live Preview cells per row before ${show(before)}, after ${show(after)}`);
        return shot('E6');
      }],
      ['E7', 'edit mode: change body, follow-up after a reply keeps the id, Remove restores the bytes', async () => {
        await openNote('E7.md');
        await select('gate==}', 2);
        await mouse(await selectionPoint(), 'right');
        const items = await waitFor(menuItems, 3000, 'the editor menu');
        const edit = items.find((i) => i.title === 'Edit Claude Code comment');
        ok(edit, `no "Edit Claude Code comment" item in ${show(items.map((i) => i.title))}`);
        await mouse(edit);
        const m = await waitModal();
        ok(m.title === 'Edit Claude Code comment' && m.value === '', `follow-up modal ${show(m)}`);
        ok(m.notes.length === 2 && m.notes[1].startsWith('Claude') && m.notes[1].includes('Phase 2 has a gate.'), `notes ${show(m.notes)}`);
        await shot('E7-follow-up');
        await type('which phase?');
        await key('Enter', CTRL);
        await waitClosed();
        await save();
        const withFollowUp = disk('E7.md');
        ok(/\{>>cc-r1r1 reply: Phase 2 has a gate\.<<\}\{>>cc-r1r1 (question|comment|research): which phase\?<<\}/.test(withFollowUp), `follow-up ${show(withFollowUp)}`);

        await addComment('three phases', 'why not two?');
        const id = parse(disk('E7.md')).threads.find((t) => t.id !== 'r1r1')?.id;
        ok(id, `no new thread in ${show(disk('E7.md'))}`);
        await select('three phases', 3);
        await key('M', CTRL | SHIFT);
        const e = await waitModal();
        ok(e.title === 'Edit Claude Code comment' && e.value === 'why not two?', `edit modal ${show(e)}`);
        await key('a', CTRL);
        await type('why not four?');
        await shot('E7-edit');
        await key('Enter', CTRL);
        await waitClosed();
        await save();
        const edited = disk('E7.md');
        ok(new RegExp(`\\{>>cc-${id} [a-z]+: why not four\\?<<\\}`).test(edited) && !edited.includes('why not two?'), `edited ${show(edited)}`);

        await select('three phases', 3);
        await key('M', CTRL | SHIFT);
        await waitModal();
        await mouse(await center('.ccc-modal .ccc-remove'));
        await waitClosed();
        await save();
        ok(disk('E7.md') === withFollowUp, `after Remove ${show(disk('E7.md'))}`);
        return shot('E7');
      }],
      ['E8', 'Copy puts /doc-iterate "<abs path>" on the clipboard and saves the buffer (command and status bar)', async () => {
        const want = `/doc-iterate "${path.join(vault, 'E8.md')}"`;
        await openNote('E8.md');
        const copied = async (trigger, typed) => {
          await run(() => {
            const ed = app.workspace.activeEditor.editor;
            ed.focus();
            ed.setCursor(ed.offsetToPos(ed.getValue().length));
            require('electron').clipboard.writeText('');
            document.querySelectorAll('.notice').forEach((n) => n.remove());
            return true;
          });
          await type(typed);
          const buffer = await run(() => app.workspace.activeEditor.editor.getValue());
          ok(buffer.endsWith(typed) && disk('E8.md') !== buffer, `${trigger}: typing did not reach the unsaved buffer: ${show(buffer)}`);
          if (trigger === 'command') {
            ok(await run(() => app.commands.executeCommandById('claude-code-comments:copy-doc-iterate') && document.activeElement?.closest('.cm-editor') !== null), 'command: not run with the editor focused');
          } else {
            const status = await center('.status-bar-item.plugin-claude-code-comments');
            ok(status, 'no status bar item');
            await mouse(status);
          }
          await waitFor(() => run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.includes('Copied: paste into Claude Code'))), 3000, `${trigger}: the Copied notice`);
          const clip = await run(() => require('electron').clipboard.readText());
          ok(clip === want, `${trigger}: clipboard ${show(clip)}`);
          ok(disk('E8.md') === buffer, `${trigger}: disk ${show(disk('E8.md'))} != buffer ${show(buffer)}`);
        };
        await copied('command', ' one');
        await copied('status bar', ' two');
        return shot('E8');
      }],
      ['E9', 'an external write updates highlights and the status bar', async () => {
        await openNote('E9.md');
        const before = await waitFor(statusText, 3000, 'the status bar');
        ok(before === 'Claude: 1 open · 0 waiting', `status before ${show(before)}`);
        const next = FIXTURES['E9.md'].replace('why?<<}', 'why?<<}{>>cc-e9a1 reply: because.<<}') + '\nMore {==two==}{>>cc-e9b2 comment: expand<<} text.\n';
        writeFileSync(path.join(vault, 'E9.md'), next);
        await waitFor(async () => (await run(() => app.workspace.activeEditor.editor.getValue())) === next, 15000, 'Obsidian to load the external write');
        const after = await waitFor(async () => ((await statusText()) === 'Claude: 1 open · 1 waiting' ? true : null), 3000, 'the status bar to update').catch(async () => statusText());
        ok(after === true, `status after ${show(after)}`);
        const hl = await run(() => ({
          all: document.querySelectorAll('.workspace-leaf.mod-active .cm-content .ccc-hl').length,
          waiting: document.querySelectorAll('.workspace-leaf.mod-active .cm-content .ccc-hl.ccc-waiting').length,
        }));
        ok(hl.all === 2 && hl.waiting === 1, `highlights ${show(hl)}`);
        return shot('E9');
      }],
      ['X1', 'a point anchor that would land in a masked region (unclosed fence) is refused with a Notice', async () => {
        await openNote('X1.md');
        await select('open = 1;\nstill');
        await key('M', CTRL | SHIFT);
        await waitFor(() => run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.startsWith("Can't add a Claude Code comment here"))), 3000, 'the refusal notice');
        const file = await shot('X1');
        ok(!(await modal()), 'the modal opened anyway');
        ok((await run(() => app.workspace.activeEditor.editor.getValue())) === FIXTURES['X1.md'], 'the note changed');
        return file;
      }],
      ['X2', 'doc changed while the modal is open: the note re-locates, or aborts with a Notice and the body on the clipboard', async () => {
        await openNote('X2.md');
        await select('beta');
        await key('M', CTRL | SHIFT);
        await waitModal();
        await type('moved');
        await run(() => (app.workspace.activeEditor.editor.replaceRange('Inserted line.\n\n', { line: 0, ch: 0 }), true));
        await key('Enter', CTRL);
        await waitClosed();
        await save();
        const id = /\{>>cc-([a-z0-9]{4}) /.exec(disk('X2.md'))?.[1];
        const moved = `Inserted line.\n\nAlpha {==beta==}{>>cc-${id} research: moved<<} gamma.\n\nDelta epsilon.\n`;
        ok(disk('X2.md') === moved, `re-located ${show(disk('X2.md'))}`);
        await select('epsilon');
        await key('M', CTRL | SHIFT);
        await waitModal();
        await type('lost');
        await run(() => {
          const ed = app.workspace.activeEditor.editor;
          const i = ed.getValue().indexOf('epsilon');
          ed.replaceRange('zeta', ed.offsetToPos(i), ed.offsetToPos(i + 7));
          require('electron').clipboard.writeText('');
          return true;
        });
        await key('Enter', CTRL);
        await waitClosed();
        await waitFor(() => run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.startsWith('Claude Code comment not saved'))), 3000, 'the abort notice');
        const file = await shot('X2');
        await save();
        ok(disk('X2.md') === moved.replace('epsilon', 'zeta'), `after abort ${show(disk('X2.md'))}`);
        ok((await run(() => require('electron').clipboard.readText())) === 'lost', 'the body is not on the clipboard');
        return file;
      }],
      ['X3', 'editing a point anchor shows the body without its [on "..."] quote and keeps the quote', async () => {
        await openNote('X3.md');
        await addComment('Title', 'first body');
        const id = /\{>>cc-([a-z0-9]{4}) /.exec(disk('X3.md'))?.[1];
        ok(disk('X3.md') === `# Title words\n\n{>>cc-${id} research: &#91;on "Title"&#93; first body<<}\n\nBody.\n`, `added ${show(disk('X3.md'))}`);
        await select(`{>>cc-${id}`, 3);
        await key('M', CTRL | SHIFT);
        const m = await waitModal();
        ok(m.quote === 'Title' && m.value === 'first body', `edit modal ${show(m)}`);
        await key('a', CTRL);
        await type('second body');
        const file = await shot('X3');
        await key('Enter', CTRL);
        await waitClosed();
        await save();
        ok(disk('X3.md') === `# Title words\n\n{>>cc-${id} research: &#91;on "Title"&#93; second body<<}\n\nBody.\n`, `edited ${show(disk('X3.md'))}`);
        return file;
      }],
      ['E10', 'no console errors from the plugin', async () => {
        const fromPlugin = () => errors.filter((e) => e.includes('claude-code-comments'));
        const ours = fromPlugin();
        if (errors.length) console.log(`# console errors seen: ${errors.length}\n${errors.map((e) => `#   ${e.slice(0, 300)}`).join('\n')}`);
        const file = await shot('E10');
        await run((id) => (setTimeout(() => app.plugins.plugins[id].refreshStatus.call({})), true), ID);
        await waitFor(async () => fromPlugin().length === ours.length + 1, 3000, 'the probe error (the error observer is blind)');
        ok(!ours.length, `${ours.length} plugin errors: ${ours[0]}`);
        return file;
      }],
    ];

    for (const [name, desc, fn] of CHECKS) {
      try {
        if (await run(() => !!document.querySelector('.modal-container'))) {
          await key('Escape');
          await waitClosed();
        }
        const file = await Promise.race([fn(), sleep(60000).then(() => Promise.reject(new Fail('check timed out after 60 s')))]);
        results.push(true);
        console.log(`PASS ${name} ${desc}  [${path.relative(root, file)}]`);
      } catch (e) {
        results.push(false);
        const file = await shot(name).catch(() => null);
        console.log(`FAIL ${name} ${desc} ${e instanceof Fail ? e.message : e.stack}${file ? `  [${path.relative(root, file)}]` : ''}`);
      }
    }
  } catch (e) {
    results.push(false);
    console.log(`FAIL setup ${e.stack}`);
  } finally {
    cdp?.close();
    killInstance(ud);
    child?.kill();
    await sleep(1000);
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  const passed = results.filter(Boolean).length;
  console.log(`RESULT ${passed}/${results.length}`);
  process.exit(results.length && passed === results.length ? 0 : 1);
}

await main();
