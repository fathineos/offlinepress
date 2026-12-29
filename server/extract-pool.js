// Readability and jsdom are synchronous and CPU-heavy: run them in worker
// threads so the server keeps answering phones while a big fetch runs.
import os from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { config } from './config.js';
import { extractArticle } from './extract.js';
import { log } from './util.js';

// Without a limit each worker lets its memory grow for as long as pages keep coming (GBs
// together, in a big run). With it they clean up sooner; only a page of several MB, nearly all
// links, needs more: it is dropped, and its worker replaced.
const MEMORY = { maxOldGenerationSizeMb: 1024, maxYoungGenerationSizeMb: 32 };
const TIMEOUT_MS = 60e3; // a page that takes longer is dropped (and its worker replaced)

if (!isMainThread) {
  parentPort.on('message', ({ id, html, url, item, site }) => {
    try { parentPort.postMessage({ id, art: extractArticle(html, url, item, site) }); }
    catch (e) { parentPort.postMessage({ id, error: e.message }); }
  });
}

const size = config.extractWorkers || Math.max(1, Math.min(4, os.availableParallelism() - 2));
const idle = [];          // workers waiting for a page
const queue = [];         // pages waiting for a worker
const busy = new Map();   // worker -> its task
let workers = 0;
let seq = 0;
let reaper = null;

function spawn() {
  const w = new Worker(new URL(import.meta.url), { resourceLimits: MEMORY });
  workers++;
  w.on('message', ({ id, art, error }) => {
    const task = busy.get(w);
    if (!task || task.id !== id) return;
    finish(w, task);
    if (error) task.reject(new Error(error)); else task.resolve(art);
  });
  w.on('error', (e) => log(`extract worker error: ${e.message}`));
  w.on('exit', () => {
    workers--;
    const i = idle.indexOf(w);
    if (i >= 0) idle.splice(i, 1);
    const task = busy.get(w);
    if (task) { busy.delete(w); clearTimeout(task.timer); task.reject(new Error('extraction crashed')); }
    next();
  });
  return w;
}

function finish(w, task) {
  clearTimeout(task.timer);
  busy.delete(w);
  idle.push(w);
  next();
}

function next() {
  while (queue.length && (idle.length || workers < size)) {
    const w = idle.pop() || spawn();
    const task = queue.shift();
    w.ref();
    busy.set(w, task);
    task.timer = setTimeout(() => { // stuck on a pathological page: start over with a fresh worker
      busy.delete(w);
      task.reject(new Error('extraction timed out'));
      w.terminate();
    }, TIMEOUT_MS);
    w.postMessage({ id: task.id, html: task.html, url: task.url, item: task.item, site: task.site });
  }
  // Idle workers don't keep the process alive (the one-shot CLI exits), and
  // after a quiet minute they go, to free their memory.
  for (const w of idle) w.unref();
  clearTimeout(reaper);
  if (!busy.size) { reaper = setTimeout(() => { for (const w of idle.splice(0)) w.terminate(); }, 60e3); reaper.unref(); }
}

/** extractArticle(), in a worker thread. */
export function extract(html, url, item = {}, site = {}) {
  return new Promise((resolve, reject) => {
    queue.push({ id: ++seq, html, url, item, site, resolve, reject });
    next();
  });
}
