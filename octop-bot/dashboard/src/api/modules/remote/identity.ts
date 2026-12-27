// IndexedDB stores the non-extractable CryptoKey via structured cloning. A
// browser without secure key storage must pair from a supported secure origin.
export type Identity = {
  route?: string;
  device_id: string;
  privateKey: CryptoKey;
  verification_code?: string;
};
export type Claim = {
  route?: string;
  keys: CryptoKeyPair;
  name: string;
  code: string;
};

export function createKeys() {
  return crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
}

function base64(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export async function prove(identity: Identity | Claim, challenge: string) {
  const claiming = "keys" in identity;
  const signature = base64(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      claiming ? identity.keys.privateKey : identity.privateKey,
      new TextEncoder().encode(challenge),
    ),
  );
  if (!claiming)
    return { type: "authenticate", device_id: identity.device_id, signature };
  const public_key = base64(
    await crypto.subtle.exportKey("spki", identity.keys.publicKey),
  );
  return {
    type: "claim",
    name: identity.name,
    code: identity.code,
    signature,
    public_key,
  };
}

const storeName = "paired";
function transact<T>(
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("oteam-remote", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName);
    open.onerror = open.onblocked = () => reject(new Error("storage"));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(storeName, "readwrite");
        const req = action(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export const identityStore = {
  read: () => transact<Identity | undefined>((store) => store.get("device")),
  save: (identity: Identity) =>
    transact((store) => store.put(identity, "device")),
  clear: () => transact((store) => store.delete("device")),
};

// The signing key and per-identity journal key have disjoint usages. An
// IndexedDB add (never put) prevents two new tabs replacing each other's key.
export async function journalKey(identity: string, create: boolean) {
  const name = "journal:" + identity;
  const read = () =>
    transact<CryptoKey | undefined>((store) => store.get(name));
  const existing = await read();
  if (existing) return existing;
  if (!create) throw new Error("storage");
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  try {
    await transact((store) => store.add(key, name));
    return key;
  } catch (error) {
    const winner = await read();
    if (winner) return winner;
    throw error;
  }
}

export const forgetJournalKey = (identity: string) =>
  transact((store) => store.delete("journal:" + identity));
