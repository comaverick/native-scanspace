/**
 * Turns the cloud sync state into one 0-1 progress value and a step label for the processing screen.
 * The cloud worker reports its real stage (and DA3 chunk counts) in {scanId}/progress.json; inside a stage that has
 * no counts, the bar eases forward by elapsed time and stops short of the stage's end until the next stage arrives.
 */

// Steps in order. Worker steps: download, prepare, depth, mesh, save, outlines, fill. Phone steps: the rest. Each step's
// share of the bar is its expected time for this scan, so the bar moves at about the same speed the whole way.
const ORDER = ['upload', 'queued', 'download', 'prepare', 'depth', 'mesh', 'save', 'finish', 'outlines', 'fill'];
// Measured on the L4 worker (09385e1f, 13 Dec 2026): DA3 runs of 8 photos take about 8.5 s; keyframes go in runs
// stepping 4, shape photos in runs of 8. The mesh step takes about 90 s plus 0.3 s per shape photo.
const DA3_RUN_SEC = 8.5;
const SHAPE_PHOTO_BYTES = 140 * 1024;
const UPLOAD_BYTES_PER_SEC = 1.5 * 1024 * 1024;
// Without any report from the worker (an older worker), the whole cloud part eases over about this long
const CLOUD_ONLY_SEC = 600;
// Seconds without any worker report before the bar treats the worker as one that does not report
const NO_REPORT_SEC = 75;

/** Expected seconds of each step for this scan. */
function expectedSeconds(sync) {
  const geo = Math.max(0, Number(sync?.geoPhotoCount) || 0);
  const kf = Math.max(1, Number(sync?.keyframeCount) || 64);
  const bytes = (Number(sync?.bundleBytes) || 0) + geo * SHAPE_PHOTO_BYTES;
  const depthRuns = Math.max(1, Math.ceil(Math.max(0, kf - 8) / 4) + 1) + Math.ceil(geo / 8);
  return {
    upload: Math.max(4, bytes / UPLOAD_BYTES_PER_SEC),
    queued: 40,
    download: 4 + bytes / (20 * 1024 * 1024),
    prepare: 10 + geo * 0.03,
    depth: depthRuns * DA3_RUN_SEC,
    mesh: 90 + geo * 0.3,
    save: 6,
    finish: 6,
    // (the room's mesh is on the phone by now; its furniture and wall fills are not: the room opens after both)
    outlines: 30,
    fill: 260
  };
}

function rangesFor(expected) {
  const total = ORDER.reduce((sum, key) => sum + expected[key], 0);
  const out = {};
  let at = 0;
  for (const key of ORDER) {
    const share = expected[key] / total;
    out[key] = [at, at + share];
    at += share;
  }
  return out;
}

/**
 * Share of a step done after elapsedSec: steady up to 85% at the expected time, then slower toward 97%, so the bar
 * keeps moving when a step runs long instead of stopping.
 */
function ease(elapsedSec, expectedSec) {
  if (!(elapsedSec > 0) || !(expectedSec > 0)) return 0;
  if (elapsedSec <= expectedSec) return 0.85 * (elapsedSec / expectedSec);
  return 0.85 + 0.12 * (1 - Math.exp(-(elapsedSec - expectedSec) / expectedSec));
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
  const expected = expectedSeconds(sync);
  const ranges = rangesFor(expected);
  const within = (key, fraction) => {
    const [a, b] = ranges[key] || ranges.queued;
    return a + (b - a) * Math.min(1, Math.max(0, fraction));
  };
  const result = (value, label = stage) => ({ value: Math.min(1, Math.max(0, value)), stage: label, done, total });

  if (stage === 'done') return result(1);
  if (stage === 'upload') return result(within('upload', ease(sec, expected.upload)));
  // No report from the worker yet. A cold start loads the model first; after that, an older worker that never
  // reports is assumed, and the bar eases slowly across the whole cloud part instead.
  if (stage === 'queued' && !sync?.workerProgress) {
    const cloudSec = Math.max(0, (now - (Number(sync?.cloudStartedAt) || started)) / 1000);
    const startValue = within('queued', ease(Math.min(cloudSec, NO_REPORT_SEC), expected.queued));
    if (cloudSec <= NO_REPORT_SEC) return result(startValue);
    const [, b] = ranges.fill;
    return result(startValue + (b - startValue) * ease(cloudSec - NO_REPORT_SEC, CLOUD_ONLY_SEC), 'cloud');
  }
  if (stage === 'depth' && total > 0) {
    // Finished runs count fully; the running one moves by the average run time so far
    const sinceLast = Math.max(0, (now - (Number(sync?.phaseDoneAt) || started)) / 1000);
    const perRun = done > 0
      ? Math.max(2, ((Number(sync?.phaseDoneAt) || now) - started) / 1000 / done)
      : expected.depth / total;
    const running = done < total ? Math.min(0.95, ease(sinceLast, perRun)) : 0;
    return result(within('depth', (Math.min(done, total) + running) / total));
  }
  if (ranges[stage]) return result(within(stage, ease(sec, expected[stage] || 20)));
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
    case 'outlines':
      return 'Finding your furniture…';
    case 'fill':
      return 'Cleaning up furniture and walls…';
    default:
      return 'Opening your room…';
  }
}
