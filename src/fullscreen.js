// A layout hint only. Browser strings and logical screen sizes can change.
export function identifyDisplay({ userAgent, maxTouchPoints }, screen, ratio) {
  if (/\bTesla\b/i.test(userAgent)) return "特斯拉车机";
  if (/\b(?:LiAuto|Li Auto|LiXiang|LiOS)\b/i.test(userAgent)) return "理想车机";
  if (/\b(?:Android Automotive|Automotive|CarBrowser|CarLife|BYD|NIO|XPeng|Zeekr)\b/i.test(userAgent))
    return "车机浏览器";
  const width = Math.max(screen.width, screen.height) * ratio;
  const height = Math.min(screen.width, screen.height) * ratio;
  const largeTouch = maxTouchPoints >= 10 && width >= 1800 && Math.abs(width / height - 1.6) < 0.025;
  if (largeTouch && /X11; Linux x86_64/.test(userAgent) && /Chrome\//.test(userAgent))
    return "疑似车机 · 触控大屏";
  return null;
}

export const activeElement = () => document.fullscreenElement || document.webkitFullscreenElement;
export const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

export async function enterFullscreen(root) {
  if (!root.requestFullscreen) {
    if (!root.webkitRequestFullscreen) throw new Error("unsupported");
    return root.webkitRequestFullscreen();
  }
  try {
    await root.requestFullscreen({ navigationUI: "hide" });
  } catch (error) {
    // Older implementations may reject the options dictionary.
    if (error.name !== "TypeError" && error.name !== "NotSupportedError") throw error;
    await root.requestFullscreen();
  }
}

export async function leaveFullscreen() {
  if (!activeElement()) return;
  return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
}
