export function neighbor(current, step) {
  if (!current?.drama || !current.episodes) return null;
  const episodeIndex = current.episodeIndex + step;
  const target = current.episodes[episodeIndex];
  if (!target || target.locked) return null;
  return { ...target, episodes: current.episodes, episodeIndex };
}

// Keep one NAS preparation request. An early skip can await it while it is still running.
export function episodeBuffer(load) {
  let next;
  return {
    clear() {
      next = undefined;
    },
    prefetch(episode, notify) {
      if (!episode || episode.locked) return;
      const entry = { episode, ready: load(episode) };
      next = entry;
      notify("正在缓存下一集");
      entry.ready.then(
        () => {
          if (next === entry) notify("下一集已缓存");
        },
        () => {
          if (next !== entry) return;
          next = undefined;
          notify("下一集将在切换时重试");
        },
      );
    },
    async take(episode) {
      const entry = next;
      next = undefined;
      if (entry && entry.episode.id === episode.id && entry.episode.series === episode.series) {
        try {
          return await entry.ready;
        } catch {
          // A prefetch that failed during the transition gets one foreground retry.
        }
      }
      return load(episode);
    },
  };
}
