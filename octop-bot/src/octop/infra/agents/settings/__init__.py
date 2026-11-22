"""Agent-scoped settings: stores, profile columns, runtime knobs, tool catalog."""

from __future__ import annotations

from typing import Any

__all__ = [
    "ACPSettingsStore",
    "MEDIA_PROVIDER_PRESETS",
    "LangfuseSettings",
    "LangfuseSettingsStore",
    "MediaGenerationSettings",
    "MediaGenerationSettingsStore",
    "MediaProviderName",
    "MediaProviderSettings",
    "MediaProviderUpdate",
    "verify_langfuse_credentials",
]


def __getattr__(name: str) -> Any:
    if name == "ACPSettingsStore":
        from octop.infra.agents.settings.acp import ACPSettingsStore

        return ACPSettingsStore
    if name in {"LangfuseSettings", "LangfuseSettingsStore", "verify_langfuse_credentials"}:
        from octop.infra.agents.settings import langfuse

        return getattr(langfuse, name)
    if name in {
        "MEDIA_PROVIDER_PRESETS",
        "MediaGenerationSettings",
        "MediaGenerationSettingsStore",
        "MediaProviderName",
        "MediaProviderSettings",
        "MediaProviderUpdate",
    }:
        from octop.infra.agents.settings import media_generation

        return getattr(media_generation, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
