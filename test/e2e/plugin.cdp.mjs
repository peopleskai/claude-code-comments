// plugin.cdp.mjs: E1-E13, X1-X3 (refusal, re-locate/abort, point-anchor edit) and RT-RX (regressions) against a real,
// isolated Obsidian driven over CDP with trusted input.
// usage: node test/e2e/plugin.cdp.mjs   (set OBSIDIAN to the executable when it is not in a usual install folder)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, strip } from '../../skill/doc-iterate/ccformat.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, 'test/e2e/out');
const OBSIDIAN = process.env.OBSIDIAN ?? [
  path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Obsidian', 'Obsidian.exe'),
  '/Applications/Obsidian.app/Contents/MacOS/Obsidian',
  path.join(os.homedir(), 'Applications/Obsidian.app/Contents/MacOS/Obsidian'),
  '/opt/Obsidian/obsidian',
  '/usr/bin/obsidian',
].find((f) => existsSync(f));
const ID = 'claude-code-comments';
const ALT = 1, CTRL = 2, META = 4, SHIFT = 8;
const MAC = process.platform === 'darwin';
/** Obsidian's Mod key. */
const MOD = MAC ? META : CTRL;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FIXTURES = {
  'Basics.md': 'Hello world from the fixture.\n\nAnother line here.\n',
  'E3.md': 'She walked slowly to the door.\n\nThe end.\n',
  'E5.md': '# Heading five\n\nFirst para line.\n\nSecond para line.\n\n```js\nconst fence = 1;\n```\n\n| h1 | h2 |\n|----|----|\n| c1 | c2 |\n| c3 | c4 |\n\nEnd.\n',
  'E6.md': 'Research ==this claim=={>>cc-r5r5 research: verify it<<} please, ==not this one==.\n\nAlso {==that claim==}{>>cc-r6r6 research: and this<<} here.\n\n| x | y |\n|---|---|\n| alpha | beta |\n| gamma | delta |\n\nAfter the table.\n',
  'E7.md': 'Why three phases and not two?\n\nThe {==gate==}{>>cc-r1r1 question: which gate?<<}{>>cc-r1r1 reply: Phase 2 has a gate.<<} matters.\n',
  'E8.md': 'Draft ==text=={>>cc-e8e8 comment: tighten<<} here.\n',
  'E9.md': 'Alpha ==one=={>>cc-e9a1 question: why?<<} beta.\n',
  'E11.md': 'One two three four.\n',
  'E12.md': 'Alpha beta gamma.\n\nDelta epsilon.\n',
  'X1.md': 'Intro para.\n\n```js\nlet open = 1;\nstill code\n',
  'X2.md': 'Alpha beta gamma.\n\nDelta epsilon.\n',
  'X3.md': '# Title words\n\nBody.\n',
  'RT-hr.md': '# Title\n---\nBody\n',
  'RT-ol.md': '# Steps\n2. two\n3. three\n',
  'RT-table-src.md': '# Data\n| a | b |\n|---|---|\n| 1 | 2 |\n',
  'RT-table-lp.md': '# Data\n| a | b |\n|---|---|\n| 1 | 2 |\n',
  'RU.md': 'Intro.\n\n| col a | col b |\n|---|---|\n| alpha word | beta two |\n\nAfter.\n',
  'RV.md': 'Open C:\\Users now and ==hl1== x\n\nPath C:\\dir\\ and ==hl2== y\n\nSome **bold** and ==hl3== end\n\nKeep **strong** plus ==hl4== too\n',
  'RW.md': 'Say this word ==alpha=={>>cc-aaaa comment: one<<}, then more words.\n',
  'RX.md': '# Say "hi"] now\n\nBody.\n',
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

async function connect(port, match = (t) => t.type === 'page' && t.url.startsWith('app://obsidian.md'), what = 'the Obsidian page target') {
  const page = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find(match);
  }, 30000, what);
  return openSocket(page.webSocketDebuggerUrl);
}

async function openSocket(url) {
  const ws = new WebSocket(url);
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

/** Quits the Obsidian this test started, and no other. */
async function quit(child, browserUrl) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((res) => child.once('exit', res));
  if (browserUrl) await openSocket(browserUrl).then((b) => Promise.race([b.send('Browser.close'), sleep(2000)])).catch(() => {});
  if (await Promise.race([exited.then(() => true), sleep(5000)])) return;
  child.kill('SIGKILL');
  await exited;
}

async function main() {
  if (!OBSIDIAN) {
    console.log('FAIL setup Obsidian not found: set OBSIDIAN to its executable');
    process.exit(1);
  }
  const built = spawnSync('npm run build', { cwd: root, stdio: 'inherit', shell: true });
  if (built.status !== 0) {
    console.log('FAIL setup npm run build failed');
    console.log('RESULT 0/1');
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'ccc-e2e-')));
  const vault = path.join(tmp, 'vault'), ud = path.join(tmp, 'ud');
  const results = [];
  const errors = [];
  let cdp, child, browserUrl;
  try {
    mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
    // macOS shows native menus by default, which are not in the page.
    writeFileSync(path.join(vault, '.obsidian/app.json'), JSON.stringify({ nativeMenus: false }));
    for (const [name, text] of Object.entries(FIXTURES)) writeFileSync(path.join(vault, name), text);
    mkdirSync(ud, { recursive: true });
    writeFileSync(path.join(ud, 'obsidian.json'), JSON.stringify({ vaults: { c0ffee00c0ffee00: { path: vault, ts: Date.now(), open: true } } }));
    const port = await freePort();
    child = spawn(OBSIDIAN, [`--user-data-dir=${ud}`, `--remote-debugging-port=${port}`], { stdio: 'ignore' });
    child.on('error', (e) => errors.push(`spawn: ${e.message}`));
    const version = await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), 30000, '/json/version');
    if (!/obsidian\//i.test(version['User-Agent'] ?? '')) throw new Error(`port ${port} is not Obsidian: ${version['User-Agent']}`);
    browserUrl = version.webSocketDebuggerUrl;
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

    // run, mouse and shot act on one window: the main one, or the Settings window (see openSettings).
    const runIn = (win) => async (fn, ...args) => {
      const r = await win.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    };
    const mouseIn = (win) => async ({ x, y }, button = 'left') => {
      await win.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (const type of ['mousePressed', 'mouseReleased']) await win.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
      await sleep(150);
    };
    const shotIn = (win) => async (name) => {
      const { data } = await win.send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(outDir, `${name}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    };
    const run = runIn(cdp), mouse = mouseIn(cdp), shot = shotIn(cdp);
    const KEYS = { Enter: ['Enter', 13], Escape: ['Escape', 27], M: ['KeyM', 77], z: ['KeyZ', 90], a: ['KeyA', 65] };
    const key = async (k, modifiers = 0) => {
      const [code, vk] = KEYS[k];
      // On macOS the app menu, which these events skip, turns Cmd+A into selectAll, so the event names the command.
      // Enter and Shift+Enter type a character, so they need text; with Ctrl, Cmd or Alt it is a raw key, as in Chromium.
      const text = k === 'Enter' && !(modifiers & (CTRL | META | ALT)) ? '\r' : undefined;
      await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', modifiers, key: k, code, windowsVirtualKeyCode: vk, text, commands: k === 'a' ? ['selectAll'] : [] });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: k, code, windowsVirtualKeyCode: vk });
      await sleep(150);
    };
    const type = async (text) => {
      await cdp.send('Input.insertText', { text });
      await sleep(100);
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
    // Opens our settings tab. Obsidian 1.15 shows Settings in its own window when the vault config settingsPopoutWindow is
    // on (the default in a fresh vault), so the returned run/mouse/shot act on that window over its own CDP target.
    const openSettings = async () => {
      const popout = await run(async (id) => {
        app.setting.open();
        app.setting.openTabById(id);
        await new Promise((r) => setTimeout(r, 300));
        return app.setting.modalEl.ownerDocument !== document;
      }, ID);
      const win = popout ? await connect(port, (t) => t.type === 'page' && t.title.startsWith('Settings'), 'the Settings window') : cdp;
      const s = { run: runIn(win), mouse: mouseIn(win), shot: shotIn(win) };
      s.item = (name) =>
        waitFor(() => s.run((name) => {
          const item = [...document.querySelectorAll('.mod-settings .vertical-tab-content .setting-item')].find((i) => i.querySelector('.setting-item-name')?.textContent.startsWith(name));
          const ctl = item?.querySelector('.checkbox-container, select');
          if (!ctl) return null;
          const r = ctl.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, on: ctl.classList.contains('is-enabled'), value: ctl.tagName === 'SELECT' ? ctl.value : null, options: ctl.tagName === 'SELECT' ? [...ctl.options].map((o) => o.text) : null };
        }, name), 5000, `the setting "${name}"`);
      s.close = async () => {
        if (win !== cdp) win.close();
        await run(() => (app.setting.close(), true));
        await waitFor(() => run(() => !app.setting.modalEl.isConnected), 5000, 'Settings to close');
      };
      return s;
    };
    const statusText = () => run(() => {
      const el = document.querySelector(`.status-bar-item.plugin-claude-code-comments`);
      return el && el.style.display !== 'none' ? el.textContent : null;
    });
    const addComment = async (needle, body) => {
      await select(needle);
      await key('M', MOD | SHIFT);
      await waitModal();
      await type(body);
      await key('Enter', MOD);
      await waitClosed();
      await save();
    };
    // The active note's blocks and highlights as Reading view renders them; it returns to Live Preview.
    const structure = async () => {
      await setMode('preview', false);
      const r = await run(() => {
        const el = document.querySelector('.workspace-leaf.mod-active .markdown-reading-view');
        return {
          hr: el.querySelectorAll('hr').length,
          headings: [...el.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => `${h.tagName} ${h.textContent}`),
          ol: el.querySelectorAll('ol > li').length,
          ul: el.querySelectorAll('ul > li').length,
          cells: [...el.querySelectorAll('table tr')].map((tr) => tr.querySelectorAll('th, td').length),
          marks: [...el.querySelectorAll('mark')].map((m) => m.textContent),
        };
      });
      await setMode('source', false);
      return r;
    };

    await waitFor(() => run(() => typeof app !== 'undefined' && !!app.workspace?.layoutReady), 30000, 'the vault to open');
    ok(!(await run(() => !!document.querySelector('.modal-container'))), 'a dialog is open on a vault without plugins');
    const inst = spawnSync(process.execPath, [path.join(root, 'scripts/install.mjs'), '--vault', vault, '--plugin-only'], { encoding: 'utf8' });
    if (inst.status !== 0) throw new Error(`install.mjs failed: ${inst.stderr}`);
    ok(await run(async (id) => {
      await app.plugins.setEnable(true);
      await app.plugins.loadManifests();
      await app.plugins.enablePluginAndSave(id);
      // The plugin ships no hotkey, so the checks bind one the way a user does in Settings > Hotkeys.
      app.hotkeyManager.setHotkeys(`${id}:add-comment`, [{ modifiers: ['Mod', 'Shift'], key: 'M' }]);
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
      ['E2', 'no command ships a default hotkey, and a hotkey the user binds opens the modal', async () => {
        const [count, bound] = await run((id) => {
          const ours = Object.keys(app.commands.commands).filter((c) => c.startsWith(`${id}:`));
          return [ours.length, ours.filter((c) => app.hotkeyManager.getDefaultHotkeys(c)?.length)];
        }, ID);
        ok(count === 3 && !bound.length, `${count} commands, with a default hotkey: ${show(bound)}`);
        await openNote('Basics.md');
        await select('Another line');
        await key('M', MOD | SHIFT);
        const m = await waitModal();
        ok(m.title === 'Claude Code comment' && m.quote === 'Another line', `modal ${show(m)}`);
        return shot('E2');
      }],
      ['E3', 'Research note with | Shift+Enter newline $ is saved by a plain Enter, written encoded at the selection', async () => {
        const orig = FIXTURES['E3.md'];
        await openNote('E3.md');
        await select('slowly to the door');
        await key('M', MOD | SHIFT);
        await waitModal();
        await mouse(await center('.ccc-modal .ccc-kind[data-kind="research"]'));
        await type('a|b');
        await key('Enter', SHIFT);
        await type('c$5');
        const m = await modal();
        ok(m.pressed === 'research' && m.value === 'a|b\nc$5', `modal ${show(m)}`);
        await shot('E3-modal');
        await key('Enter');
        await waitClosed();
        await save();
        const text = disk('E3.md');
        const id = /\{>>cc-([a-z0-9]{4}) /.exec(text)?.[1];
        const want = orig.replace('slowly to the door', `==slowly to the door=={>>cc-${id} research: a&#124;b<br>c&#36;5<<}`);
        ok(id && text === want, `disk ${show(text)}`);
        ok(strip(text).text === orig, 'strip(disk) differs from the original');
        const data = JSON.parse(readFileSync(path.join(vault, '.obsidian/plugins', ID, 'data.json'), 'utf8'));
        ok(data.lastKind === 'research', `data.json ${show(data)}`);
        return shot('E3');
      }],
      ['E4', 'one undo restores the original bytes', async () => {
        ok(disk('E3.md') !== FIXTURES['E3.md'], 'nothing to undo: E3 left the note unchanged');
        await run(() => (app.workspace.activeEditor.editor.focus(), true));
        await key('z', MOD);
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
      ['E6', 'ccc-hl/ccc-raw in Live Preview and Source, our colour over Obsidian\'s highlight in both forms; a table-cell comment goes after the table and keeps the cell count', async () => {
        // Each of our highlights: its text, its own background, the background of any Obsidian highlight span around or
        // inside it (must be transparent so ours shows), and the character shown just before it.
        const decor = () => run(() => {
          const bg = (n) => getComputedStyle(n).backgroundColor;
          const hls = [...document.querySelectorAll('.workspace-leaf.mod-active .cm-content .ccc-hl.ccc-research')];
          return {
            hl: hls.length,
            raw: document.querySelectorAll('.workspace-leaf.mod-active .cm-content .ccc-raw').length,
            nativeOnUserHighlight: document.querySelectorAll('.workspace-leaf.mod-active .cm-content .cm-highlight:not(:has(.ccc-hl)):not(.ccc-hl *)').length,
            spans: hls.map((el) => {
              const line = el.closest('.cm-line');
              const range = document.createRange();
              range.setStart(line, 0);
              range.setEnd(el, 0);
              return { text: el.textContent, own: bg(el), native: [el.closest('.cm-highlight'), ...el.querySelectorAll('.cm-highlight')].filter(Boolean).map(bg), shownBefore: range.toString().slice(-3) };
            }),
          };
        });
        const clear = 'rgba(0, 0, 0, 0)';
        const coloured = (d) => d.spans.length >= 2 && d.spans.every((s) => s.own !== clear && s.native.every((n) => n === clear));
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
        ok(coloured(lp) && coloured(src), `our colour must win over Obsidian's highlight: Live Preview ${show(lp.spans)}, Source ${show(src.spans)}`);
        const plain = lp.spans.find((s) => s.text === 'this claim');
        ok(plain && !plain.shownBefore.includes('{'), `the plain anchor shows a brace before its text in Live Preview: ${show(plain)}`);
        ok(lp.nativeOnUserHighlight > 0, `the user's own ==highlight== is not an Obsidian highlight in Live Preview: ${show(lp)}`);
        await addComment('gamma', 'cell note');
        ok(/\n\| gamma \| delta \|\n\n\{>>cc-[a-z0-9]{4} [a-z]+: &#91;on "gamma"&#93; cell note<<\}\n\nAfter the table\./.test(disk('E6.md')), `disk ${show(disk('E6.md'))}`);
        ok(strip(disk('E6.md')).text === strip(FIXTURES['E6.md']).text, `strip(disk) differs from strip(fixture): ${show(disk('E6.md'))}`);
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
        await key('Enter', MOD);
        await waitClosed();
        await save();
        const withFollowUp = disk('E7.md');
        ok(/The \{==gate==\}\{>>cc-r1r1 question: which gate\?<<\}\{>>cc-r1r1 reply: Phase 2 has a gate\.<<\}\{>>cc-r1r1 (question|comment|research): which phase\?<<\}/.test(withFollowUp), `follow-up must keep the CriticMarkup anchor with the plain setting: ${show(withFollowUp)}`);

        await addComment('three phases', 'why not two?');
        const id = parse(disk('E7.md')).threads.find((t) => t.id !== 'r1r1')?.id;
        ok(id, `no new thread in ${show(disk('E7.md'))}`);
        await select('three phases', 3);
        await key('M', MOD | SHIFT);
        const e = await waitModal();
        ok(e.title === 'Edit Claude Code comment' && e.value === 'why not two?', `edit modal ${show(e)}`);
        await key('a', MOD);
        await type('why not four?');
        await shot('E7-edit');
        await key('Enter', MOD);
        await waitClosed();
        await save();
        const edited = disk('E7.md');
        ok(new RegExp(`\\{>>cc-${id} [a-z]+: why not four\\?<<\\}`).test(edited) && !edited.includes('why not two?'), `edited ${show(edited)}`);

        await select('three phases', 3);
        await key('M', MOD | SHIFT);
        await waitModal();
        await mouse(await center('.ccc-modal .ccc-remove'));
        await waitClosed();
        await save();
        ok(disk('E7.md') === withFollowUp, `after Remove ${show(disk('E7.md'))}`);
        return shot('E7');
      }],
      ['E13', 'right-click "Remove Claude Code comment" on an anchor removes the whole thread in one undo step', async () => {
        await openNote('E7.md');
        await save();
        const before = disk('E7.md');
        ok(parse(before).threads.some((t) => t.id === 'r1r1'), `fixture has no r1r1 thread: ${show(before)}`);
        await select('gate==}', 2);
        await mouse(await selectionPoint(), 'right');
        const items = await waitFor(menuItems, 3000, 'the editor menu');
        const remove = items.find((i) => i.title === 'Remove Claude Code comment');
        ok(remove, `no "Remove Claude Code comment" item in ${show(items.map((i) => i.title))}`);
        await shot('E13-menu');
        await mouse(remove);
        await sleep(150);
        await save();
        const after = disk('E7.md');
        ok(!after.includes('cc-r1r1') && after.includes('The gate') && !/\{==|==\}/.test(after.replace(/\{>>cc-[^\n]*?<<\}/g, '')), `after Remove ${show(after)}`);
        await key('z', MOD);
        await sleep(150);
        await save();
        ok(disk('E7.md') === before, `one undo must restore the thread: ${show(disk('E7.md'))}`);
        return shot('E13');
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
        const next = FIXTURES['E9.md'].replace('why?<<}', 'why?<<}{>>cc-e9a1 reply: because.<<}') + '\nMore ==two=={>>cc-e9b2 comment: expand<<} text.\n';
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
        await key('M', MOD | SHIFT);
        await waitFor(() => run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.startsWith("Can't add a Claude Code comment here"))), 3000, 'the refusal notice');
        const file = await shot('X1');
        ok(!(await modal()), 'the modal opened anyway');
        ok((await run(() => app.workspace.activeEditor.editor.getValue())) === FIXTURES['X1.md'], 'the note changed');
        return file;
      }],
      ['X2', 'doc changed while the modal is open: the note re-locates, or aborts with a Notice and the body on the clipboard', async () => {
        await openNote('X2.md');
        await select('beta');
        await key('M', MOD | SHIFT);
        await waitModal();
        await type('moved');
        await run(() => (app.workspace.activeEditor.editor.replaceRange('Inserted line.\n\n', { line: 0, ch: 0 }), true));
        await key('Enter', MOD);
        await waitClosed();
        await save();
        const id = /\{>>cc-([a-z0-9]{4}) /.exec(disk('X2.md'))?.[1];
        const moved = `Inserted line.\n\nAlpha ==beta=={>>cc-${id} research: moved<<} gamma.\n\nDelta epsilon.\n`;
        ok(disk('X2.md') === moved, `re-located ${show(disk('X2.md'))}`);
        await select('epsilon');
        await key('M', MOD | SHIFT);
        await waitModal();
        await type('lost');
        await run(() => {
          const ed = app.workspace.activeEditor.editor;
          const i = ed.getValue().indexOf('epsilon');
          ed.replaceRange('zeta', ed.offsetToPos(i), ed.offsetToPos(i + 7));
          require('electron').clipboard.writeText('');
          return true;
        });
        await key('Enter', MOD);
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
        await key('M', MOD | SHIFT);
        const m = await waitModal();
        ok(m.quote === 'Title' && m.value === 'first body', `edit modal ${show(m)}`);
        await key('a', MOD);
        await type('second body');
        const file = await shot('X3');
        await key('Enter', MOD);
        await waitClosed();
        await save();
        ok(disk('X3.md') === `# Title words\n\n{>>cc-${id} research: &#91;on "Title"&#93; second body<<}\n\nBody.\n`, `edited ${show(disk('X3.md'))}`);
        return file;
      }],
      ['RT', 'a point anchor never runs into the next line: a heading right above a rule, a "2." list or a table keeps them (Live Preview and Source)', async () => {
        for (const [f, sourceMode] of [['RT-hr.md', false], ['RT-ol.md', false], ['RT-table-src.md', true], ['RT-table-lp.md', false]]) {
          const orig = FIXTURES[f];
          await openNote(f);
          const before = await structure();
          if (sourceMode) ok(await setMode('source', true) === 'source', 'could not switch to Source mode');
          await addComment(/^# (\S+)/.exec(orig)[1], 'why?');
          await sleep(300);
          await save();
          const text = disk(f);
          const t = parse(text).threads[0];
          ok(t?.anchor.point && t.anchor.pointFrom !== undefined, `${f}: not a point anchor in its own paragraph: ${show(text)}`);
          ok(strip(text).text === orig, `${f}: strip(disk) differs from the original: ${show(text)}`);
          const after = await structure();
          ok(show(after) === show(before), `${f}: Reading view before ${show(before)}, after ${show(after)}`);
        }
        return shot('RT');
      }],
      ['RU', 'Live Preview: a comment on a word in a table cell goes after the table, so the table editor leaves the table as it was', async () => {
        await openNote('RU.md');
        await select('After.', 0);
        await sleep(400);
        const cell = await run(() => {
          const td = [...document.querySelectorAll('.workspace-leaf.mod-active .cm-content table td')].find((t) => t.textContent.includes('alpha'));
          const r = td.getBoundingClientRect();
          return { x: r.left + 10, y: r.top + r.height / 2 };
        });
        await mouse(cell);
        await sleep(400);
        const before = await run(() => app.workspace.activeEditor.editor.getValue());
        await run(() => {
          const ed = app.workspace.activeEditor.editor;
          const i = ed.getValue().indexOf('word');
          ed.setSelection(ed.offsetToPos(i), ed.offsetToPos(i + 4));
          return true;
        });
        await key('M', MOD | SHIFT);
        await waitModal();
        await type('cell q');
        await key('Enter', MOD);
        await waitClosed();
        await sleep(400);
        await save();
        // Leave the table with a trusted click, as a user would: a table cell editor left open by a programmatic selection
        // later writes its cell into whatever note the leaf shows.
        await select('After.', 0);
        await mouse(await selectionPoint());
        await sleep(300);
        ok(await run(() => !document.activeElement?.closest('table')), 'the focus is still in the table');
        const text = disk('RU.md');
        ok(parse(text).threads[0]?.anchor.point && /\| alpha word +\| beta two +\|\n\n\{>>cc-/.test(text), `not a point anchor after the table: ${show(text)}`);
        ok(strip(text).text === before, `strip(disk) ${show(strip(text).text)} differs from the buffer before the comment ${show(before)}`);
        const cells = await run(() => [...document.querySelectorAll('.workspace-leaf.mod-active .cm-content table tr')].map((tr) => tr.querySelectorAll('th, td').length));
        ok(show(cells) === '[2,2]', `Live Preview cells per row ${show(cells)}`);
        return shot('RU');
      }],
      ['RV', 'plain ==: an escaped opener or closer, or a selection across an unbalanced **, gets a point anchor, so the user\'s highlights and ours all pair', async () => {
        await openNote('RV.md');
        for (const needle of ['Users', 'C:\\dir\\', 'bold** and', 'plus']) await addComment(needle, 'why?');
        const text = disk('RV.md');
        const kinds = parse(text).threads.map((t) => (t.anchor.point ? 'point' : t.anchor.text));
        ok(show(kinds) === show(['point', 'point', 'point', 'plus']), `anchors ${show(kinds)}: ${show(text)}`);
        ok(strip(text).text === FIXTURES['RV.md'], `strip(disk) differs from the original: ${show(text)}`);
        const want = ['hl1', 'hl2', 'hl3', 'plus', 'hl4'];
        const lp = await run(() => {
          const ed = app.workspace.activeEditor.editor;
          ed.setCursor(ed.offsetToPos(ed.getValue().length));
          return new Promise((done) => setTimeout(() => {
            // Runs of highlighted text in document order, without the == that Live Preview shows on the cursor's line.
            const runs = [];
            let cur = '';
            const walk = document.createTreeWalker(document.querySelector('.workspace-leaf.mod-active .cm-content'), NodeFilter.SHOW_TEXT);
            for (let n; (n = walk.nextNode()); ) {
              if (n.parentElement.closest('.cm-highlight') && !n.parentElement.closest('.cm-formatting')) cur += n.textContent;
              else if (cur) (runs.push(cur), (cur = ''));
            }
            if (cur) runs.push(cur);
            done(runs);
          }, 300));
        });
        const file = await shot('RV');
        const reading = (await structure()).marks;
        ok(show(lp) === show(want), `Live Preview highlights ${show(lp)}, want ${show(want)}`);
        ok(show(reading) === show(want), `Reading view <mark>s ${show(reading)}, want ${show(want)}`);
        return file;
      }],
      ['RW', 'a selection that only touches an anchor starts a new comment; a bare cursor touching it opens the anchor', async () => {
        await openNote('RW.md');
        for (const needle of ['this word ', ', then more']) {
          await select(needle);
          await key('M', MOD | SHIFT);
          const m = await waitModal();
          ok(m.title === 'Claude Code comment' && m.quote === needle.trim() && m.value === '', `${show(needle)}: modal ${show(m)}`);
          await key('Escape');
          await waitClosed();
        }
        await select('<<}', 3);
        await key('M', MOD | SHIFT);
        const e = await waitModal();
        ok(e.title === 'Edit Claude Code comment' && e.value === 'one', `cursor touching the anchor: modal ${show(e)}`);
        const file = await shot('RW');
        await key('Escape');
        await waitClosed();
        await save();
        ok(disk('RW.md') === FIXTURES['RW.md'], `the note changed: ${show(disk('RW.md'))}`);
        return file;
      }],
      ['RX', 'a point quote holding "] reads back whole: the edit modal shows the quote and the body apart, and an edit keeps the quote', async () => {
        await openNote('RX.md');
        await addComment('Say "hi"] now', 'why?');
        const body = () => parse(disk('RX.md')).threads[0]?.anchor.notes[0].body;
        ok(body() === '[on "Say \\"hi\\"] now"] why?', `body ${show(body())}: ${show(disk('RX.md'))}`);
        await select('{>>cc-', 3);
        await key('M', MOD | SHIFT);
        const m = await waitModal();
        ok(m.quote === 'Say "hi"] now' && m.value === 'why?', `edit modal ${show(m)}`);
        await key('a', MOD);
        await type('why not?');
        const file = await shot('RX');
        await key('Enter', MOD);
        await waitClosed();
        await save();
        ok(body() === '[on "Say \\"hi\\"] now"] why not?', `edited body ${show(body())}`);
        ok(strip(disk('RX.md')).text === FIXTURES['RX.md'], `strip(disk) differs from the original: ${show(disk('RX.md'))}`);
        return file;
      }],
      ['E11', 'Save comment with: per setting, trusted Enter, Shift+Enter and Mod+Enter save or type a newline as set, IME Enter never saves, the hint follows', async () => {
        const dataFile = path.join(vault, '.obsidian/plugins', ID, 'data.json');
        const dataJson = () => (existsSync(dataFile) ? JSON.parse(readFileSync(dataFile, 'utf8')) : {});
        const setSaveKey = async (value, file) => {
          const s = await openSettings();
          const at = await s.item('Save comment with');
          ok(show(at.options) === show(['Enter', 'Ctrl/Cmd+Enter', 'None']), `dropdown options ${show(at.options)}`);
          await s.run((value) => {
            const sel = [...document.querySelectorAll('.mod-settings .setting-item')].find((i) => i.querySelector('.setting-item-name')?.textContent === 'Save comment with').querySelector('select');
            sel.value = value;
            sel.dispatchEvent(new Event('change'));
            return true;
          }, value);
          await waitFor(async () => dataJson().saveKey === value && (await s.item('Save comment with')).value === value, 3000, `data.json saveKey ${value}`);
          if (file) await s.shot(file);
          await s.close();
        };
        const open = async (word) => {
          await openNote('E11.md');
          await select(word);
          await key('M', MOD | SHIFT);
          await waitModal();
          await waitFor(async () => (await modal()).focused, 2000, 'the textarea focus');
        };
        const hint = () => run(() => document.querySelector('.ccc-modal .ccc-hint')?.textContent ?? null);
        // IME: Chromium marks a keydown made while a composition is open with isComposing, keyCode 229. CDP cannot type
        // one, so these are dispatched on the textarea; the plugin's listeners and Obsidian's keymap both see them.
        const imeEnter = async (mod, what) => {
          const r = await run((mod, mac) => {
            for (const init of [{ isComposing: true, keyCode: 229 }, { isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
              const ta = document.querySelector('.ccc-modal .ccc-textarea');
              if (!ta) return `saved by the IME ${mod ? 'Mod+' : ''}Enter before ${JSON.stringify(init)}`;
              ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: mod && !mac, metaKey: mod && mac, bubbles: true, cancelable: true, ...init }));
            }
            return document.querySelector('.ccc-modal') ? 'open' : `saved by the IME ${mod ? 'Mod+' : ''}Enter`;
          }, mod, MAC);
          ok(r === 'open', `${what}: ${r}`);
        };
        const stillOpen = async (want, what) => {
          await sleep(300);
          const m = await modal();
          ok(m && m.value === want, `${what}: the modal must stay open with ${show(want)}, got ${show(m)}`);
        };
        const saved = async (word, body, what) => {
          await waitClosed().catch(() => { throw new Fail(`${what}: the modal did not close`); });
          await save();
          const t = parse(disk('E11.md')).threads.find((x) => x.anchor.text === word);
          ok(t && t.anchor.notes[0].body === body, `${what}: want ${show(body)} on ${word}, disk ${show(disk('E11.md'))}`);
        };
        const before = disk('E11.md');

        await setSaveKey('enter');
        await open('One');
        ok(await hint() === 'Enter to save · Shift+Enter for a new line · Esc to cancel', `hint ${show(await hint())}`);
        await type('a');
        await key('Enter', SHIFT);
        await stillOpen('a\n', 'enter: Shift+Enter');
        await type('b');
        await imeEnter(true, 'enter');
        await imeEnter(false, 'enter');
        await stillOpen('a\nb', 'enter: IME Mod+Enter and IME Enter');
        ok(disk('E11.md') === before, `an IME Enter changed the note: ${show(disk('E11.md'))}`);
        await key('Enter');
        await saved('One', 'a\nb', 'enter: Enter');
        await open('two');
        await type('c');
        await key('Enter', MOD);
        await saved('two', 'c', 'enter: Mod+Enter');

        await setSaveKey('mod-enter');
        await open('three');
        ok(await hint() === `${MAC ? '⌘' : 'Ctrl'}+Enter to save · Esc to cancel`, `hint ${show(await hint())}`);
        await type('a');
        await key('Enter');
        await key('Enter', SHIFT);
        await type('b');
        await imeEnter(true, 'mod-enter');
        await stillOpen('a\n\nb', 'mod-enter: Enter, Shift+Enter and IME Mod+Enter');
        await key('Enter', MOD);
        await saved('three', 'a\n\nb', 'mod-enter: Mod+Enter');

        await setSaveKey('none', 'E11-settings-none');
        await open('four');
        ok(await hint() === 'Enter for a new line · Esc to cancel', `hint ${show(await hint())}`);
        await type('a');
        await key('Enter');
        await key('Enter', SHIFT);
        await key('Enter', MOD);
        await type('b');
        await stillOpen('a\n\n\nb', 'none: Enter, Shift+Enter and Mod+Enter');
        const file = await shot('E11-none-modal');
        await mouse(await center('.ccc-modal .ccc-save'));
        await saved('four', 'a\n\n\nb', 'none: the Add comment button');

        await setSaveKey('enter');
        ok(strip(disk('E11.md')).text === FIXTURES['E11.md'], 'strip(disk) differs from the original');
        return file;
      }],
      ['E12', 'settings tab: CriticMarkup on writes {==…==}, off writes ==…==, an edit keeps its anchor\'s form, data.json keeps lastKind', async () => {
        const dataFile = path.join(vault, '.obsidian/plugins', ID, 'data.json');
        const dataJson = () => (existsSync(dataFile) ? JSON.parse(readFileSync(dataFile, 'utf8')) : {});
        const toggle = async (want) => {
          const s = await openSettings();
          const at = await s.item('Use CriticMarkup highlights');
          if (at.on !== want) await s.mouse(at);
          await waitFor(async () => dataJson().criticMarkup === want && (await s.item('Use CriticMarkup highlights')).on === want, 3000, `the toggle and data.json criticMarkup ${want}`);
          await s.shot(want ? 'E12-settings-on' : 'E12-settings-off');
          await s.close();
        };
        const lastKind = dataJson().lastKind ?? 'comment';
        await toggle(true);
        ok(dataJson().lastKind === lastKind, `data.json lost lastKind: ${show(dataJson())}`);
        await openNote('E12.md');
        await addComment('beta', 'in critic');
        const id = /\{>>cc-([a-z0-9]{4}) /.exec(disk('E12.md'))?.[1];
        ok(new RegExp(`^Alpha \\{==beta==\\}\\{>>cc-${id} [a-z]+: in critic<<\\} gamma\\.\\n`).test(disk('E12.md')), `toggle on: ${show(disk('E12.md'))}`);
        await toggle(false);
        await openNote('E12.md');
        await addComment('epsilon', 'in plain');
        ok(/\nDelta ==epsilon==\{>>cc-[a-z0-9]{4} [a-z]+: in plain<<\}\.\n$/.test(disk('E12.md')), `toggle off: ${show(disk('E12.md'))}`);
        await select('beta', 2);
        await key('M', MOD | SHIFT);
        await waitModal();
        await key('a', MOD);
        await type('edited in plain mode');
        await key('Enter', MOD);
        await waitClosed();
        await save();
        ok(new RegExp(`^Alpha \\{==beta==\\}\\{>>cc-${id} [a-z]+: edited in plain mode<<\\} gamma\\.\\n`).test(disk('E12.md')), `edit changed the form: ${show(disk('E12.md'))}`);
        ok(strip(disk('E12.md')).text === FIXTURES['E12.md'], 'strip(disk) differs from the original');
        return shot('E12');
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

    // E2E_ONLY=E6,E12 runs just those checks (E10 always runs last), for a quick loop while editing one check.
    const only = process.env.E2E_ONLY?.split(',');
    for (const [name, desc, fn] of CHECKS.filter(([n]) => !only || only.includes(n) || n === 'E10')) {
      try {
        if (await run(() => app.setting.modalEl.isConnected && (app.setting.close(), true))) await sleep(300);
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
    await quit(child, browserUrl);
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  const passed = results.filter(Boolean).length;
  console.log(`RESULT ${passed}/${results.length}`);
  process.exit(results.length && passed === results.length ? 0 : 1);
}

await main();
