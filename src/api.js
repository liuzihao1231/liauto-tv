export async function api(path, body, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
    ...options,
  });
  if (response.status === 401 && path !== "/api/login") window.dispatchEvent(new Event("signedout"));
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new Error(details.message || details.error || "连接失败，请重试");
  }
  return response.json();
}
