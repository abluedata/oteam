import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { DeviceCredentialStore } from "./device-credential";
import { openDeviceCredentials, safeStorageCipher } from "./safe-storage-cipher";

type Storage = Parameters<typeof safeStorageCipher>[0];

function storage(overrides: Partial<Storage> = {}): Storage {
  return {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptStringAsync: async () => Buffer.from("sealed"),
    decryptStringAsync: async () => ({ result: "test-secret", shouldReEncrypt: false }),
    ...overrides,
  };
}

async function tempHome(t: TestContext): Promise<string> {
  const home = await fs.mkdtemp(join(tmpdir(), "oteam-keychain-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

const options = { timeoutMs: 20, platform: "darwin" } as const;

test("startup without a device credential never prompts the OS or leaves a keychain worker behind", async (t) => {
  const home = await tempHome(t);
  let probes = 0;
  const store = await openDeviceCredentials(
    home,
    storage({
      isAsyncEncryptionAvailable: async () => {
        probes++;
        return true;
      },
    }),
  );
  assert.equal(await store.read(), null);
  assert.equal(probes, 0);
  await store.write("test-secret");
  assert.equal(probes, 1);
  assert.equal(await store.read(), "test-secret");
});

test("concurrent session checks share a bounded probe, even if the OS never replies", async () => {
  let resolve!: (value: boolean) => void;
  const stalled = new Promise<boolean>((done) => {
    resolve = done;
  });
  let probes = 0;
  const cipher = safeStorageCipher(
    storage({
      isAsyncEncryptionAvailable: () => {
        probes++;
        return stalled;
      },
    }),
    options,
  );

  const startup = Promise.all([cipher.available(), cipher.available()]);
  let timer: NodeJS.Timeout | undefined;
  const states = await Promise.race([
    startup,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("startup still waiting on keychain")), 750);
    }),
  ]).finally(() => clearTimeout(timer));
  assert.deepEqual(states, [false, false]);
  resolve(true);
  // A delayed reply must not change storage policy part-way through this launch.
  await Promise.resolve();
  assert.equal(await cipher.available(), false);
  assert.equal(probes, 1);
});

test(
  "a late OS rejection leaves an existing encrypted file untouched and renewal in memory",
  { timeout: 2000 },
  async (t) => {
    const home = await tempHome(t);
    const healthy = new DeviceCredentialStore(home, safeStorageCipher(storage(), options));
    await healthy.write("test-secret");
    const original = await fs.readFile(healthy.path);
    let reject!: (err: Error) => void;
    const stalled = new Promise<boolean>((_, fail) => {
      reject = fail;
    });
    const store = new DeviceCredentialStore(
      home,
      safeStorageCipher(
        storage({
          isAsyncEncryptionAvailable: () => stalled,
        }),
        options,
      ),
    );
    const fresh = await store.getOrCreate();
    reject(new Error("OS cancelled"));
    assert.equal(fresh.created, true);
    assert.equal(await store.read(), fresh.secret);
    assert.deepEqual(await fs.readFile(store.path), original);
    assert.equal(await healthy.read(), "test-secret");
  },
);

test(
  "a stuck encryption during v1 migration cannot hang startup or leave plaintext behind",
  { timeout: 2000 },
  async (t) => {
    const home = await tempHome(t);
    let finish!: (value: Buffer) => void;
    const stalled = new Promise<Buffer>((done) => {
      finish = done;
    });
    const cipher = safeStorageCipher(storage({ encryptStringAsync: () => stalled }), options);
    const store = new DeviceCredentialStore(home, cipher);
    await fs.writeFile(store.path, JSON.stringify({ v: 1, encrypted: false, secret: "legacy" }));
    await store.migrate();
    finish(Buffer.from("late"));
    assert.equal(await store.read(), "legacy");
    assert.equal(await cipher.available(), false);
    await assert.rejects(fs.stat(store.path), { code: "ENOENT" });
  },
);

test(
  "stalled decryption never overwrites a recoverable credential",
  { timeout: 2000 },
  async (t) => {
    const home = await tempHome(t);
    const cipher = safeStorageCipher(
      storage({
        decryptStringAsync: () => new Promise(() => {}),
      }),
      options,
    );
    const store = new DeviceCredentialStore(home, cipher);
    await store.write("test-secret");
    const original = await fs.readFile(store.path);
    const fallback = await store.getOrCreate();
    assert.equal(fallback.created, true);
    assert.equal(await cipher.available(), false);
    assert.equal(await store.read(), fallback.secret);
    assert.deepEqual(await fs.readFile(store.path), original);
  },
);

test("a working OS keychain is used and a completed probe does not time out later", async () => {
  const cipher = safeStorageCipher(storage(), options);
  assert.equal(await cipher.available(), true);
  const payload = await cipher.encrypt("test-secret");
  assert.equal(payload, Buffer.from("sealed").toString("base64"));
  await new Promise((done) => setTimeout(done, 35));
  assert.equal(await cipher.available(), true);
  assert.equal(await cipher.decrypt(payload), "test-secret");
});

test("failed probes and unsafe Linux providers cannot enable disk persistence", async () => {
  for (const probe of [
    async () => false,
    async () => {
      throw new Error("locked");
    },
  ]) {
    const cipher = safeStorageCipher(storage({ isAsyncEncryptionAvailable: probe }), options);
    assert.equal(await cipher.available(), false);
  }
  for (const backend of ["unknown", "basic_text", "gnome_libsecret"] as const) {
    const cipher = safeStorageCipher(storage({ getSelectedStorageBackend: () => backend }), {
      ...options,
      platform: "linux",
    });
    assert.equal(await cipher.available(), backend === "gnome_libsecret");
  }
});
