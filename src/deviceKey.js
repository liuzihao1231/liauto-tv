// Keep a non-exportable signing key in this browser's origin-scoped IndexedDB.
function storage() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("liauto-phone", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function transact(db, pair) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("keys", pair ? "readwrite" : "readonly");
    const store = tx.objectStore("keys");
    const req = pair ? store.add(pair, "phone") : store.get("phone");
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error);
  });
}
export async function deviceKey(create = false) {
  let db;
  try {
    db = await storage();
    const pair = await transact(db);
    if (pair || !create) return pair;
    const fresh = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ]);
    await transact(db, fresh);
    return await transact(db);
  } catch {
    throw new Error("当前浏览器无法保存手机密钥。请更新微信并允许保存网站数据。");
  } finally {
    db?.close();
  }
}
const encode = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export async function proof(pair, message) {
  if (!pair) throw new Error("请先用这台手机扫描绑定码");
  const pub = await crypto.subtle.exportKey("spki", pair.publicKey);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    pair.privateKey,
    new TextEncoder().encode(message),
  );
  return { pub: encode(pub), signature: encode(signature) };
}
