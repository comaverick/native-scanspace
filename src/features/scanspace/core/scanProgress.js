/**
 * Turns the cloud sync state into one 0-1 progress value and a step label for the processing screen.
 * The cloud worker reports its real stage (and DA3 chunk counts) in {scanId}/progress.json; inside a stage that has
 * no counts, the bar eases forward by elapsed time and stops short of the stage's end until the next stage arrives.
 */

// Share of the bar per stage, in order. Worker stages: download, prepare, depth, mesh, save. Phone stages: the rest.
const STAGES = [
  ['upload', 0.08],
  ['queued', 0.06], // waiting for the GPU to start and load the model
  ['download', 0.03],
  ['prepare', 0.05],
  ['depth', 0.38],
  ['mesh', 0.31],
  ['save', 0.03],
  ['finish', 0.06]
];

// Seconds a stage usually takes, for easing inside stages without counts
const EXPECTED_SEC = { queued: 40, download: 4, prepare: 10, depth: 120, mesh: 90, save: 6, finish: 6 };
// Without any report from the worker (an older worker), the whole cloud part eases over about this long
const CLOUD_ONLY_SEC = 240;
// Seconds without any worker report before the bar treats the worker as one that does not report
const NO_REPORT_SEC = 75;
const UPLOAD_BYTES_PER_SEC = 1.5 * 1024 * 1024;
// A stage never fills past this share of its slot on time alone
const EASE_CAP = 0.92;

const RANGES = (() => {
  const out = {};
  let at = 0;
  for (const [key, share] of STAGES) {
    out[key] = [at, at + share];
    at += share;
  }
  return out;
})();

/** 0 at start, approaching cap as elapsed grows; reaches about 63% of cap at expectedSec. */
function ease(elapsedSec, expectedSec, cap = EASE_CAP) {
  if (!(elapsedSec > 0) || !(expectedSec > 0)) return 0;
  return cap * (1 - Math.exp(-elapsedSec / expectedSec));
}

function within(stage, fraction) {
  const [a, b] = RANGES[stage] || RANGES.queued;
  return a + (b - a) * Math.min(1, Math.max(0, fraction));
}

/**
 * @param {object} sync state from getScanCloudSyncState()
 * @param {number} now Date.now()
 * @returns {{ value: number, stage: string, done: number, total: number }}
 */
export function estimateScanProgress(sync, now) {
  const stage = sync?.phase || '';
  const started = Number(sync?.phaseStartedAt) || now;
  const sec = Math.max(0, (now - started) / 1000);
  const done = Number(sync?.phaseDone) || 0;
  const total = Number(sync?.phaseTotal) || 0;
  const result = (value, label = stage) => ({ value: Math.min(1, Math.max(0, value)), stage: label, done, total });

  if (stage === 'done') return result(1);
  if (stage === 'upload') {
    const expected = Math.max(4, (Number(sync?.bundleBytes) || 0) / UPLOAD_BYTES_PER_SEC);
    return result(within('upload', ease(sec, expected)));
  }
  // No report from the worker yet. A cold start loads the model first; after that, an older worker that never
  // reports is assumed, and the bar eases slowly across the whole cloud part instead.
  if (stage === 'queued' && !sync?.workerProgress) {
    const cloudSec = Math.max(0, (now - (Number(sync?.cloudStartedAt) || started)) / 1000);
    const startValue = within('queued', ease(Math.min(cloudSec, NO_REPORT_SEC), EXPECTED_SEC.queued));
    if (cloudSec <= NO_REPORT_SEC) return result(startValue);
    const [, b] = RANGES.save;
    return result(startValue + (b - startValue) * ease(cloudSec - NO_REPORT_SEC, CLOUD_ONLY_SEC / 2.3), 'cloud');
  }
  if (stage === 'depth' && total > 0) {
    // Finished chunks count fully; the running one eases by the average chunk time so far
    const sinceLast = Math.max(0, (now - (Number(sync?.phaseDoneAt) || started)) / 1000);
    const perChunk = done > 0
      ? Math.max(2, ((Number(sync?.phaseDoneAt) || now) - started) / 1000 / done)
      : EXPECTED_SEC.depth / total;
    const running = done < total ? ease(sinceLast, perChunk, 0.9) : 0;
    return result(within('depth', (Math.min(done, total) + running) / total));
  }
  if (RANGES[stage]) return result(within(stage, ease(sec, EXPECTED_SEC[stage] || 20)));
  return result(0);
}

/** Short label for the step under way. */
export function scanProgressLabel({ stage, done, total }, megabytesText = '') {
  switch (stage) {
    case 'upload':
      return `Uploading scan…${megabytesText}`;
    case 'queued':
      return 'Starting the cloud GPU…';
    case 'cloud':
      return 'Building high-quality 3D room…';
    case 'download':
    case 'prepare':
      return 'Preparing your photos…';
    case 'depth':
      return total > 0 ? `Measuring depth (${Math.min(done + 1, total)} of ${total})…` : 'Measuring depth…';
    case 'mesh':
      return 'Building the 3D room…';
    case 'save':
      return 'Saving your room…';
    case 'finish':
      return 'Downloading to your phone…';
    default:
      return 'Opening your room…';
  }
}
