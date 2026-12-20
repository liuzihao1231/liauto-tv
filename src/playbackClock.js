// The audio and video workers publish their positions independently (~500 ms
// apart). Compare them at the same instant, not as if both updates were fresh.
export function playbackClock(player) {
  let audio, video, rate, lastTime, lastProgress;
  let comparedAt = -1;
  let drift = 0;
  let nextCorrection = 0;

  function observe(previous, pts, now) {
    if (previous?.pts === pts) return previous;
    return { pts, at: now, moving: previous?.pts > 0 && pts > previous.pts };
  }

  return function sample(now, active) {
    if (!active) {
      audio = video = lastTime = undefined;
      drift = 0;
      return false;
    }
    const time = Number(player.currentTime);
    if (time !== lastTime) lastProgress = now;
    lastTime = time;

    const stats = player.getStats();
    const speed = player.getPlaybackRate();
    if (speed !== rate) {
      audio = video = undefined;
      drift = 0;
      rate = speed;
    }
    audio = observe(audio, Number(stats.audioCurrentTime), now);
    video = observe(video, Number(stats.videoCurrentTime), now);

    // Only revise the master clock after three fresh, consistent observations.
    // Do not seek the file or issue new network requests during an underrun.
    if (!audio.moving || !video.moving || now - Math.min(audio.at, video.at) > 650) {
      drift = 0;
    } else if (Math.min(audio.at, video.at) > comparedAt) {
      comparedAt = now;
      const offset = (audio.pts - video.pts) / rate + video.at - audio.at;
      const direction = Math.abs(offset) > 300 ? Math.sign(offset) : 0;
      drift = direction && Math.sign(drift) === direction ? drift + direction : direction;
      if (Math.abs(drift) >= 3 && now >= nextCorrection) {
        player.onMasterTimerUpdate(BigInt(Math.round(audio.pts + (now - audio.at) * rate)));
        nextCorrection = now + 5000;
        drift = 0;
      }
    }
    return now - lastProgress > 1500;
  };
}
