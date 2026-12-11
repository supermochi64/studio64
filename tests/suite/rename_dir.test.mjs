// renameDir (tools/lib/toolchain.mjs): the setup moves a freshly unpacked folder into place, and on
// Windows an antivirus or the search indexer can still hold one of its files open for a moment, so a
// plain rename fails with EPERM. renameDir waits and tries again, then falls back to a copy.
// No browser. The lock only blocks a rename on Windows; elsewhere the checks still pass.
// @tags smoke build
// @timeout 60
import { suite } from '../lib/harness.mjs';
import { renameDir } from '../../tools/lib/toolchain.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

await suite('rename dir', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio64-rename-'));
  try {
    const from = path.join(root, 'a.tmp'), to = path.join(root, 'a');
    fs.mkdirSync(path.join(from, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(from, 'sub', 'f.txt'), 'x');

    // a file inside stays open for 700 ms in another thread, as an antivirus scan would
    const opened = new Promise((resolve) => {
      const w = new Worker(
        "const fs=require('fs'),{parentPort,workerData}=require('worker_threads');const fd=fs.openSync(workerData,'r');parentPort.postMessage(1);setTimeout(()=>fs.closeSync(fd),700)",
        { eval: true, workerData: path.join(from, 'sub', 'f.txt') });
      w.once('message', resolve);
    });
    await opened;
    const start = Date.now();
    renameDir(from, to);
    t.log(`renamed after ${Date.now() - start} ms`);
    t.check('the folder is in its new place', fs.readFileSync(path.join(to, 'sub', 'f.txt'), 'utf8') === 'x');
    t.check('the old folder is gone', !fs.existsSync(from));

    // other errors are not retried
    let code = null;
    try { renameDir(path.join(root, 'missing'), path.join(root, 'b')); } catch (err) { code = err.code; }
    t.check('a missing folder still throws ENOENT', code === 'ENOENT', code);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
