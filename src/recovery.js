// Compare rendered frames with audible progress. A still image in the film
// still renders frames, and a short PCM refill is not a decoder failure.
export function stallMonitor() {
  let frame, position, lastFrame, lastProgress, lastPoll;
  return function sample(now, active, stats, time, waiting) {
    if (!active || !Number.isFinite(time)) {
      lastPoll = undefined;
      return false;
    }
    const count = Number(stats.videoFrameRenderCount ?? stats.videoCurrentTime);
    if (lastPoll === undefined || now - lastPoll > 1500) {
      lastProgress = lastFrame = now;
      position = time;
      frame = count;
    }
    lastPoll = now;
    if (Math.abs(time - position) > 40) {
      lastProgress = now;
      position = time;
    }
    if (waiting || !Number.isFinite(count) || frame !== count) {
      frame = count;
      lastFrame = now;
    }
    return (
      (now - lastFrame >= 4000 && now - lastProgress < 1000) ||
      (now - lastProgress >= 15000 && (waiting || now - lastFrame >= 4000))
    );
  };
}

export function nextRecovery(attempt, ext, playing) {
  if (attempt >= 3) return null;
  // Give the selected DASH quality one fresh session after a mid-play stall.
  // A manifest/decoder startup failure goes straight to progressive MP4.
  return { attempt: attempt + 1, mp4Only: ext === "mp4" || (ext === "mpd" && (!playing || attempt >= 1)) };
}
