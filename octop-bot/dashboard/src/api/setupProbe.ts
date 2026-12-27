/** Share the pending install check with AuthGuard. Import lazily so i18n
 * initialization does not evaluate request.ts before the locale is ready. */
export async function probeSetupRequired(): Promise<boolean> {
  try {
    const { authApi } = await import("./modules/auth");
    return (await authApi.getAuthStatus()).setup_required;
  } catch {
    return true;
  }
}
