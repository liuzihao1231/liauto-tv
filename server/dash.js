// Bilibili supplies a single indexed fragmented MP4 per track. Expose each
// fragment as a separate same-origin resource so libmedia can seek by time.
const invalid = () => {
  throw new Error("无法读取 DASH 分段索引");
};
function range(s) {
  if (!/^\d{1,9}-\d{1,9}$/.test(s)) invalid();
  const [from, to] = s.split("-").map(Number);
  if (to < from || to >= 1024 * 1024) invalid();
  return { from, to };
}

export function segmentIndex(bytes, end) {
  if (
    bytes.length < 32 ||
    bytes.readUInt32BE(0) !== bytes.length ||
    bytes.toString("ascii", 4, 8) !== "sidx" ||
    bytes[8] > 1
  )
    invalid();
  const timescale = bytes.readUInt32BE(16);
  const large = bytes[8] === 1;
  let cursor = large ? 40 : 32;
  if (!timescale || bytes.length < cursor) invalid();
  const count = bytes.readUInt16BE(cursor - 2);
  if (!count || count > 20000 || bytes.length !== cursor + count * 12) invalid();
  let from = end + 1 + (large ? Number(bytes.readBigUInt64BE(28)) : bytes.readUInt32BE(24));
  const segments = [];
  for (; cursor < bytes.length; cursor += 12) {
    const length = bytes.readUInt32BE(cursor),
      duration = bytes.readUInt32BE(cursor + 4);
    // Only flat references to media segments, never nested SIDX boxes.
    if (!duration || !length || length > 128 * 1024 * 1024 || !Number.isSafeInteger(from + length)) invalid();
    segments.push({ from, to: from + length - 1, duration });
    from += length;
  }
  return { timescale, segments };
}
export async function dashSource(data, requested, getUrls, readBytes) {
  const tracks = data.dash;
  const usable = (v) => Number.isSafeInteger(v.id) && getUrls(v).length;
  const videos = tracks.video
    .filter((v) => /^avc1\.[\da-f]{6}$/i.test(v.codecs) && usable(v))
    .sort((a, b) => b.id - a.id);
  const audio = tracks.audio
    .filter((v) => v.codecs === "mp4a.40.2" && usable(v))
    .sort((a, b) => b.bandwidth - a.bandwidth)[0];
  const video = videos.find((v) => v.id <= requested) ?? videos.at(-1);
  if (!audio || !video || !(data.timelength > 0) || !Number.isSafeInteger(data.timelength)) invalid();
  async function track(v) {
    const base = v.segment_base ?? v.SegmentBase;
    const init = range(base.initialization ?? base.Initialization);
    const index = range(base.index_range ?? base.indexRange);
    if (init.from !== 0 || init.to >= index.from) invalid();
    const urls = getUrls(v);
    const bytes = await readBytes(urls, index);
    const { timescale, segments } = segmentIndex(bytes, index.to);
    return {
      urls,
      timescale,
      segments: [init, ...segments],
      codecs: v.codecs,
      bandwidth: Number(v.bandwidth) || 1,
      width: Number(v.width),
      height: Number(v.height),
    };
  }
  const [picture, sound] = await Promise.all([track(video), track(audio)]);
  const qualities = [...new Set(videos.map((v) => v.id))].map((id) => {
    const i = data.accept_quality?.indexOf(id);
    return { id, name: data.accept_description?.[i] || videos.find((v) => v.id === id).height + "P" };
  });
  return { dash: { video: picture, audio: sound, duration: data.timelength }, quality: video.id, qualities };
}
export function manifest(dash) {
  function adaptation(type, id) {
    const t = dash[type];
    const size =
      type === "video" && t.width > 0 && t.height > 0
        ? ' width="' + t.width + '" height="' + t.height + '"'
        : "";
    return `<AdaptationSet contentType="${type}" mimeType="${type}/mp4">
<Representation id="${id}" bandwidth="${t.bandwidth}" codecs="${t.codecs}"${size}>
<SegmentTemplate timescale="${t.timescale}" startNumber="1" initialization="${type}/0.m4s" media="${type}/$Number$.m4s">
<SegmentTimeline>${t.segments
      .slice(1)
      .map((s) => '<S d="' + s.duration + '"/>')
      .join("")}</SegmentTimeline>
</SegmentTemplate></Representation></AdaptationSet>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" minBufferTime="PT2S" mediaPresentationDuration="PT${dash.duration / 1000}S">
<Period start="PT0S">${adaptation("video", 1)}${adaptation("audio", 2)}</Period></MPD>`;
}
