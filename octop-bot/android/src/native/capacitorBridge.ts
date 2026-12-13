import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { StatusBar, Style } from "@capacitor/status-bar";

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

export function syncNativeStatusBar(dark: boolean): void {
  if (!Capacitor.isNativePlatform()) return;
  void StatusBar.setStyle({
    style: dark ? Style.Dark : Style.Light,
  }).catch(() => undefined);
  if (Capacitor.getPlatform() === "android") {
    void StatusBar.setBackgroundColor({
      color: dark ? "#171926" : "#ffffff",
    }).catch(() => undefined);
  }
}

export function tapHaptic(): void {
  if (!Capacitor.isNativePlatform()) return;
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
}

export function bindAppForegroundResume(onResume: () => void): () => void {
  if (!Capacitor.isNativePlatform()) return () => undefined;
  let removed = false;
  let cleanup: (() => void) | undefined;
  void CapApp.addListener("appStateChange", ({ isActive }) => {
    if (isActive && !removed) onResume();
  }).then((handle) => {
    if (removed) void handle.remove();
    else cleanup = () => void handle.remove();
  });
  return () => {
    removed = true;
    cleanup?.();
  };
}

export function bindAndroidBackButton(onBack: () => boolean): () => void {
  if (!Capacitor.isNativePlatform()) return () => undefined;
  let removed = false;
  let cleanup: (() => void) | undefined;
  void CapApp.addListener("backButton", () => {
    if (removed) return;
    const handled = onBack();
    if (!handled) {
      void CapApp.minimizeApp().catch(() => undefined);
    }
  }).then((handle) => {
    if (removed) void handle.remove();
    else cleanup = () => void handle.remove();
  });
  return () => {
    removed = true;
    cleanup?.();
  };
}
