import type { SafeStorage } from "electron";

import { desktopLog } from "../log/desktop-log";
import { DeviceCredentialStore, type CredentialCipher } from "./device-credential";

type Keychain = Pick<
  SafeStorage,
  | "isAsyncEncryptionAvailable"
  | "getSelectedStorageBackend"
  | "encryptStringAsync"
  | "decryptStringAsync"
>;

/**
 * Encrypt the device credential with the OS keychain (Keychain on macOS, DPAPI
 * on Windows, libsecret/kwallet on Linux) via Electron's `safeStorage`.
 *
 * The asynchronous API leaves the event loop running, but a locked keychain
 * can leave initialization pending forever. Bound every OS call, including
 * migration and session renewal. A timeout is sticky for this launch: a late
 * result must never replace the session's in-memory credential.
 *
 * Linux needs the extra backend check. The provider is picked from the desktop
 * environment, not by probing it: an unrecognised session (server, container,
 * WSL, CI) falls back to `basic_text`, where the key is a hardcoded passphrase.
 * `isAsyncEncryptionAvailable()` still reports true in that state, so trusting it
 * alone would store "encrypted" data that anyone can read.
 *
 * DeviceCredentialStore keeps secrets in memory when storage is unavailable.
 */
export function safeStorageCipher(
  safeStorage: Keychain,
  {
    platform = process.platform,
    timeoutMs = 3_000,
  }: { platform?: NodeJS.Platform; timeoutMs?: number } = {},
): CredentialCipher {
  let timedOut = false;
  let warned = false;
  let probe: Promise<boolean> | undefined;

  async function bounded<T>(action: string, call: () => Promise<T>): Promise<T> {
    if (timedOut) throw new Error("OS keychain unavailable for this launch");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        call(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            desktopLog().warn(
              `[desktop] OS keychain ${action} timed out after ${timeoutMs} ms; using memory for this launch`,
            );
            reject(new Error("OS keychain timed out"));
          }, timeoutMs);
        }),
      ]);
      // Another operation may have timed out while this one was in flight.
      if (timedOut) throw new Error("OS keychain unavailable for this launch");
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function check(): Promise<boolean> {
    try {
      const available = await bounded("probe", () => safeStorage.isAsyncEncryptionAvailable());
      if (available && !(platform === "linux" && hasPlaintextBackend(safeStorage))) return true;
    } catch {
      // A temporarily locked keychain can reject the probe.
    }
    if (!warned && !timedOut) {
      warned = true;
      desktopLog().warn(
        "[desktop] no usable OS keychain — the device credential stays in memory for this launch",
      );
    }
    return false;
  }

  return {
    available(): Promise<boolean> {
      // Multiple requests can arrive before device registration completes.
      if (timedOut) return Promise.resolve(false);
      probe ??= check().finally(() => {
        probe = undefined;
      });
      return probe;
    },
    async encrypt(plain: string): Promise<string> {
      const encrypted = await bounded("encryption", () => safeStorage.encryptStringAsync(plain));
      return encrypted.toString("base64");
    },
    async decrypt(payload: string): Promise<string> {
      // `shouldReEncrypt` is ignored on purpose: the payload is a single secret
      // that is rewritten whenever the shell re-registers, so a stale key never
      // outlives the next registration.
      const { result } = await bounded("decryption", () =>
        safeStorage.decryptStringAsync(Buffer.from(payload, "base64")),
      );
      return result;
    },
  };
}

/** Linux only: true when nothing but the hardcoded passphrase is behind safeStorage. */
function hasPlaintextBackend(safeStorage: Keychain): boolean {
  const backend = safeStorage.getSelectedStorageBackend();
  return backend === "basic_text" || backend === "unknown";
}

/**
 * Leave the native keychain idle on a normal boot. Even a background probe
 * can prompt the OS and keep Electron from exiting while it waits for a reply.
 * Only a legacy plaintext credential needs a migration before serving requests.
 */
export async function openDeviceCredentials(
  octopHome: string,
  safeStorage: Keychain,
): Promise<DeviceCredentialStore> {
  const credentialStore = new DeviceCredentialStore(octopHome, safeStorageCipher(safeStorage));
  try {
    await credentialStore.migrate();
  } catch (err) {
    desktopLog().warn(`[desktop] device credential migration failed: ${String(err)}`);
  }
  return credentialStore;
}
