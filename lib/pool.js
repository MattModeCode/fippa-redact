'use strict';

// A set of threads. A document that freezes or crashes one of them costs that document only.
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const assets = require('./assets.js');

const TIMEOUT_MS = 60 * 1000;
let compiled = null;
const pdfModule = () => { compiled ||= WebAssembly.compile(assets.pdfProgram()); return compiled; };

async function createPool({ size = os.availableParallelism(), timeoutMs = TIMEOUT_MS, workerData = {} } = {}) {
  if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError('Use positive integers for pool size and timeout.');
  const shared = { ...workerData, pdfModule: await pdfModule() };
  const queue = [];
  let taken = 0; // how much of the queue is under way or done
  const urgent = [];
  const threads = new Set();
  let calls = 0;
  let isClosed = false;

  function start() {
    const thread = { worker: new Worker(...assets.worker({ workerData: shared })), job: null, timer: null, own: [] };
    threads.add(thread);
    thread.worker.on('message', ({ call, value, error, reason }) => {
      const { job } = thread;
      if (!job || job.call !== call) return;
      settle(thread);
      if (error) job.reject(Object.assign(new Error(error), { reason })); else job.resolve({ ...value, thread });
      next();
    });
    const fail = () => {
      if (!threads.delete(thread)) return;
      const { job } = thread;
      settle(thread);
      thread.isGone = true;
      job?.reject(Object.assign(new Error('it took too long or could not be read'), { reason: 'resource' }));
      for (const waiting of thread.own) waiting.reject(Object.assign(new Error('its thread stopped'), { reason: 'again' }));
      next();
    };
    thread.fail = fail;
    thread.worker.on('error', fail);
    thread.worker.on('exit', fail);
    return thread;
  }
  function settle(thread) { clearTimeout(thread.timer); thread.job = null; if (!isClosed) thread.worker.unref(); }
  function give(thread, job) {
    thread.job = job;
    thread.worker.ref();
    thread.timer = setTimeout(() => { void thread.worker.terminate(); thread.fail(); }, timeoutMs);
    thread.worker.postMessage({ ...job.input, call: job.call });
  }
  function next() {
    if (isClosed) return;
    for (const thread of threads) {
      if (thread.job) continue;
      const job = thread.own.shift() || urgent.shift() || queue[taken];
      if (!job) continue;
      if (job === queue[taken]) { queue[taken] = undefined; taken += 1; }
      give(thread, job);
    }
    while (threads.size < size && urgent.length) give(start(), urgent.shift());
    while (threads.size < size && taken < queue.length) { const job = queue[taken]; queue[taken] = undefined; taken += 1; give(start(), job); }
  }
  return {
    // `thread` sends the call to the thread that an earlier answer came from. Both that and `isUrgent` go ahead of new work.
    call: (task, input, { thread = null, isUrgent = false } = {}) => new Promise((resolve, reject) => {
      if (isClosed) { reject(new Error('The pool is closed.')); return; }
      if (thread?.isGone) { reject(Object.assign(new Error('its thread stopped'), { reason: 'again' })); return; }
      const job = { call: calls += 1, input: { ...input, task }, resolve, reject };
      (thread ? thread.own : isUrgent ? urgent : queue).push(job);
      next();
    }),
    close: async () => {
      isClosed = true;
      const error = new Error('The pool is closed.');
      for (const waiting of [...urgent, ...queue.slice(taken)]) waiting.reject(error);
      await Promise.all([...threads].map((thread) => {
        threads.delete(thread);
        thread.job?.reject(error);
        for (const waiting of thread.own) waiting.reject(error);
        settle(thread);
        return thread.worker.terminate();
      }));
    },
  };
}

module.exports = { createPool };
