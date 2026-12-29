/**
 * Preloaded into the API (`node -r ./scripts/bench/loop-stall-meter.cjs dist/main.js`): a timer that asks to fire every 5 ms says how late it was. A stretch of more than 30 ms with no turn of
 * the event loop is one line in STALL_LOG, with the wall time at its end. A garbage collection counts, since it holds every request too. For scripts/bench/loop-stalls.ts.
 *
 * STATEMENT_COUNT_FILE set: the statements sent through pg so far are written there as they grow, so that the bench says how many each request sent (the same before and after a change of how
 * the API writes).
 *
 * PROFILE_DIR set: SIGWINCH (Nest's shutdown hooks take SIGUSR2 and end the process) starts the V8 sampler and the next SIGWINCH writes what it saw as a .cpuprofile there, to say what a long stretch was made of. The file also carries the stretches seen
 * meanwhile, the statements sent through pg (when they went and when their answer came) and a marker (`markerAt`, in performance.now() milliseconds, when the function `stallMarker` ran), by which
 * the sampler's own clock is set against them (loop-stall-profile.py).
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const log = process.env.STALL_LOG;
const countFile = process.env.STATEMENT_COUNT_FILE;
let sentCount = 0;
let writtenCount = -1;
/** STATEMENT_LOG set (with a count file): every statement's text and time, to say which statements a difference in the count is. */
const statementLog = process.env.STATEMENT_LOG ? fs.createWriteStream(process.env.STATEMENT_LOG) : null;
/** The stretches seen while a profile is taken. */
let seen = null;
if (log) {
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const gap = now - last - 5;
    last = now;
    if (countFile && sentCount !== writtenCount) fs.writeFileSync(countFile, String((writtenCount = sentCount)));
    if (gap > 30) {
      fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), gap: Math.round(gap) })}\n`);
      if (seen !== null) seen.push({ end: now, gap });
    }
  }, 5).unref();
}

/** The statements sent while a profile is taken: [sent, answered, rows, the statement's start]. */
let statements = null;

if (process.env.PROFILE_DIR || countFile) {
  const inspector = require('node:inspector');
  const { Client } = require(require.resolve('pg', { paths: [process.cwd()] }));
  const query = Client.prototype.query;
  Client.prototype.query = function (config, ...rest) {
    sentCount += 1;
    if (statementLog) statementLog.write(`${Date.now()}\t${String(typeof config === 'string' ? config : config.text).replace(/\s+/g, ' ')}\n`);
    const sent = performance.now();
    const answer = query.call(this, config, ...rest);
    if (statements !== null && answer && typeof answer.then === 'function') {
      const text = String(typeof config === 'string' ? config : config.text).replace(/\s+/g, ' ').slice(0, 90);
      const into = statements;
      void answer.then(
        (result) => into.push([sent, performance.now(), result.rowCount ?? 0, text]),
        () => into.push([sent, performance.now(), -1, text]),
      );
    }
    return answer;
  };
  let session = null;
  let count = 0;
  let markerAt = 0;
  // Kept busy long enough for the sampler to see it.
  const stallMarker = () => {
    const from = performance.now();
    while (performance.now() - from < 8);
    return from;
  };
  const post = (method, params) => new Promise((resolve, reject) => session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))));
  process.on('SIGWINCH', async () => {
    if (session === null) {
      session = new inspector.Session();
      session.connect();
      await post('Profiler.enable');
      await post('Profiler.setSamplingInterval', { interval: 1000 });
      await post('Profiler.start');
      seen = [];
      statements = [];
      setImmediate(() => {
        markerAt = stallMarker();
      });
      return;
    }
    const { profile } = await post('Profiler.stop');
    session.disconnect();
    session = null;
    fs.writeFileSync(path.join(process.env.PROFILE_DIR, `stretch-${++count}.cpuprofile`), JSON.stringify({ ...profile, markerAt, gaps: seen, statements }));
    seen = null;
    statements = null;
  });
}
