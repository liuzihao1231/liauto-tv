// Keep the active member in this tab only, never in a shared cookie or localStorage.
let member = "main";
export function selectMember(id) {
  member = id;
}

export async function api(path, body, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          body: JSON.stringify(body),
        }),
    ...options,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(member !== "main" && /^\/api\/(emby|drama)\//.test(path) ? { "X-Liauto-Member": member } : {}),
      ...options.headers,
    },
  });
  if (response.status === 401 && path !== "/api/login" && path !== "/api/pair/login")
    window.dispatchEvent(new Event("signedout"));
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw Object.assign(new Error(details.message || details.error || "连接失败，请重试"), {
      status: response.status,
    });
  }
  return response.json();
}
