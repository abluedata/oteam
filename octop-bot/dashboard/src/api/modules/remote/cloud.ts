// The public phone build pins one desktop key. Each connection uses a fresh
// non-exportable ephemeral private key and ordered authenticated messages.
const encode = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
};
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const nonce = (n: number) => {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(n));
  return { name: "AES-GCM", iv };
};

export function cloudSocket(url: string, pin: string) {
  const ws = new WebSocket(url);
  const suite = { name: "ECDH", namedCurve: "P-256" };
  const local = crypto.subtle.generateKey(suite, false, ["deriveBits"]);
  let incoming: CryptoKey | undefined, outgoing: CryptoKey | undefined;
  let sent = 0,
    received = 0;
  let reads = Promise.resolve(),
    writes = Promise.resolve();
  let ended = false;
  const fail = () => {
    if (ended) return;
    ended = true;
    ws.close();
    socket.onclose?.();
  };
  const socket = {
    get readyState() {
      return ws.readyState;
    },
    onmessage: null as ((message: { data: string }) => Promise<void>) | null,
    onerror: null as (() => void) | null,
    onclose: null as (() => void) | null,
    close() {
      ended = true;
      ws.close();
    },
    send(text: string) {
      const key = outgoing;
      if (!key || ended) throw Error("Not connected");
      writes = writes
        .then(async () => {
          if (ended) return;
          const payload = await crypto.subtle.encrypt(
            nonce(sent++),
            key,
            new TextEncoder().encode(text),
          );
          if (!ended) ws.send(JSON.stringify(["sealed", encode(payload)]));
        })
        .catch(fail);
    },
  };
  ws.onopen = () => {
    void local
      .then(async (pair) => {
        const pub = await crypto.subtle.exportKey("raw", pair.publicKey);
        if (!ended) ws.send(JSON.stringify(["key", encode(pub)]));
      })
      .catch(fail);
  };
  ws.onmessage = ({ data }) => {
    reads = reads
      .then(async () => {
        if (ended) return;
        const [kind, body] = JSON.parse(data);
        if (!incoming && kind === "salt") {
          const salt = decode(body);
          if (salt.length !== 32) throw Error("Bad salt");
          const peer = await crypto.subtle.importKey(
            "raw",
            decode(pin),
            suite,
            false,
            [],
          );
          const bits = await crypto.subtle.deriveBits(
            { name: "ECDH", public: peer },
            (await local).privateKey,
            256,
          );
          const source = await crypto.subtle.importKey(
            "raw",
            bits,
            "HKDF",
            false,
            ["deriveBits"],
          );
          const material = await crypto.subtle.deriveBits(
            {
              name: "HKDF",
              hash: "SHA-256",
              salt,
              info: new TextEncoder().encode("oteam-phone-v1"),
            },
            source,
            512,
          );
          incoming = await crypto.subtle.importKey(
            "raw",
            material.slice(0, 32),
            "AES-GCM",
            false,
            ["decrypt"],
          );
          outgoing = await crypto.subtle.importKey(
            "raw",
            material.slice(32),
            "AES-GCM",
            false,
            ["encrypt"],
          );
          return;
        }
        if (!incoming || kind !== "sealed") throw Error("Bad envelope");
        const bytes = await crypto.subtle.decrypt(
          nonce(received++),
          incoming,
          decode(body),
        );
        if (!ended)
          await socket.onmessage?.({ data: new TextDecoder().decode(bytes) });
      })
      .catch(fail);
  };
  // Allow the last encrypted receipt to be decoded before treating a close as offline.
  ws.onclose = ws.onerror = () => {
    void reads.then(fail);
  };
  return socket;
}

export function parsePhoneLink(text: string) {
  const fragment = text.trim().split("#").pop() || "";
  const parts = /^([A-Z2-9]{12})\.([a-f0-9]{64}\.[A-Za-z0-9_-]{87})$/.exec(
    fragment,
  );
  return parts ? { code: parts[1], route: parts[2] } : undefined;
}

// A fresh QR may point at a different installation on the same public domain.
export function canResumePhone(route: string | undefined, invitation: string) {
  const target = parsePhoneLink(invitation);
  return !target || target.route === route;
}
