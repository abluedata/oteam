"""OctopServer — process-level orchestrator."""

from __future__ import annotations

import asyncio
import logging
import os
import uuid
from contextlib import suppress
from dataclasses import dataclass
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path
from typing import TYPE_CHECKING, Any

from octop_harness.plugins.registry import PluginRegistry

from octop.config import OctopConfig, load_config
from octop.infra import network
from octop.infra.agents.experts.catalog import ExpertCatalog, default_library_root
from octop.infra.agents.manager import AgentManager
from octop.infra.agents.plugins.manager import PluginManager
from octop.infra.agents.providers.store import sync_provider_preset_models
from octop.infra.agents.subagents.catalog import SubagentCatalog, default_package_root
from octop.infra.control.mobile.config_probe import ensure_mobile_capabilities_probed
from octop.infra.cron.manager import CronManager
from octop.infra.db.factory import open_database, should_defer_control_plane_db
from octop.infra.db.migrate import run_migrations
from octop.infra.db.services import SharedServices, build_shared_services
from octop.infra.gateway.gateway import Gateway
from octop.infra.proactive.scheduler import ProactiveCareScheduler
from octop.infra.proactive.service import ProactiveCareService
from octop.infra.server_logging import (
    DEFAULT_LOG_MAX_BYTES,
    DEFAULT_LOG_RETENTION_DAYS,
    SizeTimedRotatingFileHandler,
    _attach_log_handler,
    _build_log_handler,
    _dated_log_namer,
    _iter_rotated_logs,
    _migrate_legacy_rotated_logs,
    _OctopLogFormatter,
    _parse_log_compress,
    _parse_log_max_bytes,
    _parse_log_retention_days,
    _purge_stale_logs,
    acquire_server_log_handler,
    delaycompress_rotated_logs,
    gzip_rotated_log,
    release_server_log_handler,
)
from octop.infra.setup import password_file as _wizard_pw
from octop.infra.setup.wizard_tokens import WizardTokenStore
from octop.infra.users.manager import UserManager
from octop.infra.utils.paths import PathLayout
from octop.infra.utils.process_resources import ensure_nofile_limit

if TYPE_CHECKING:
    from octop.infra.auth.ldap.service import LdapAuthService
    from octop.infra.auth.ldap.throttle import LdapBindThrottle
    from octop.infra.auth.sso.service import SsoService
    from octop.infra.db.services import SharedServices
    from octop.infra.history.trajectory.service import TrajectoryService

logger = logging.getLogger(__name__)

__all__ = [
    "AppRuntime",
    "DEFAULT_LOG_MAX_BYTES",
    "DEFAULT_LOG_RETENTION_DAYS",
    "OctopServer",
    "SizeTimedRotatingFileHandler",
    "_OctopLogFormatter",
    "_attach_log_handler",
    "_build_log_handler",
    "_dated_log_namer",
    "_iter_rotated_logs",
    "_migrate_legacy_rotated_logs",
    "_parse_log_compress",
    "_parse_log_max_bytes",
    "_parse_log_retention_days",
    "_purge_stale_logs",
    "delaycompress_rotated_logs",
    "gzip_rotated_log",
]


@dataclass
class AppRuntime:
    """Live singletons — constructed after boot."""

    agent_registry: AgentManager
    gateway: Gateway
    cron_manager: CronManager
    user_manager: UserManager
    proactive_scheduler: ProactiveCareScheduler
    trajectory_service: TrajectoryService | None = None
    bridge_manager: Any | None = None

    def replace_services(self, services: SharedServices, config: OctopConfig) -> None:
        """Retarget all runtime singletons onto a new SharedServices / config.

        Used when the setup wizard hot-swaps the control-plane DB while empty.
        """
        self.user_manager.replace_services(services)
        self.agent_registry.replace_persistence(services.repos, config)
        self.gateway.replace_repos(services.repos)
        self.cron_manager.replace_repos(services.repos)
        self.proactive_scheduler.replace_persistence(
            config_repo=services.repos.proactive_care_config_repo,
            session_repo=services.repos.session_repo,
            care_push_repo=services.repos.care_push_repo,
            thread_repo=services.repos.thread_repo,
        )
        if self.trajectory_service is not None:
            from octop.infra.history.trajectory.store import TrajectoryStore  # noqa: PLC0415

            self.trajectory_service.replace_store(TrajectoryStore(services.trajectory_event_repo))


class OctopServer:
    def __init__(self, home: Path | None = None) -> None:
        self._home = home or PathLayout.from_env().root
        self.paths = PathLayout(self._home)
        self.config: OctopConfig | None = None
        self.services: SharedServices | None = None
        self.app_runtime: AppRuntime | None = None
        self.expert_catalog: ExpertCatalog | None = None
        self.subagent_catalog: SubagentCatalog | None = None
        self.plugin_manager: PluginManager | None = None
        self.wizard_tokens = WizardTokenStore(ttl_seconds=300)
        self._started = False
        self._room_recovery: asyncio.Task[None] | None = None
        self._started_at: int | None = None
        self.instance_id = uuid.uuid4().hex
        self._serve_background = True
        self._started_extensions: tuple[str, ...] = ()
        self._sso_service: SsoService | None = None
        self._ldap_service: LdapAuthService | None = None
        self._ldap_bind_throttle: LdapBindThrottle | None = None
        self._ldap_bind_throttle_services: SharedServices | None = None
        self._owned_log_handler: TimedRotatingFileHandler | None = None

    # Backward compat: expose user_manager directly
    @property
    def user_manager(self) -> UserManager | None:
        return self.app_runtime.user_manager if self.app_runtime else None

    @property
    def sso_service(self) -> SsoService:
        """Process-level SSO service so discovery/JWKS cache survives across requests."""
        from octop.infra.auth.sso.service import SsoService as SsoServiceCls  # noqa: PLC0415

        if self.services is None or self.user_manager is None:
            raise RuntimeError("SSO service requires a started server with user manager")
        if (
            self._sso_service is None
            or getattr(self._sso_service, "_services", None) is not self.services
            or getattr(self._sso_service, "_user_manager", None) is not self.user_manager
        ):
            self._sso_service = SsoServiceCls(self.services, self.user_manager)
        return self._sso_service

    @property
    def ldap_service(self) -> LdapAuthService:
        """Process-level LDAP service, rebound whenever services are swapped."""
        from octop.infra.auth.ldap.service import (
            LdapAuthService as LdapAuthServiceCls,  # noqa: PLC0415
        )

        if self.services is None or self.user_manager is None:
            raise RuntimeError("LDAP service requires a started server with user manager")
        if (
            self._ldap_service is None
            or getattr(self._ldap_service, "_services", None) is not self.services
            or getattr(self._ldap_service, "_user_manager", None) is not self.user_manager
        ):
            self._ldap_service = LdapAuthServiceCls(self.services, self.user_manager)
        return self._ldap_service

    @property
    def ldap_bind_throttle(self) -> LdapBindThrottle:
        """Process-level brute-force backoff for directory binds."""
        from octop.infra.auth.ldap.throttle import LdapBindThrottle as ThrottleCls  # noqa: PLC0415

        if self.services is None:
            raise RuntimeError("LDAP throttle requires a started server")
        if (
            self._ldap_bind_throttle is None
            or self._ldap_bind_throttle_services is not self.services
        ):
            config = self.services.config
            self._ldap_bind_throttle = ThrottleCls(
                max_attempts=config.login_max_attempts,
                window_seconds=60,
                block_seconds=config.login_lockout_seconds,
            )
            self._ldap_bind_throttle_services = self.services
        return self._ldap_bind_throttle

    @property
    def database_bound(self) -> bool:
        return self.services is not None and self.app_runtime is not None

    async def start(self, *, serve_background: bool = True) -> None:
        if self._started:
            return
        self._serve_background = serve_background
        self.paths.ensure_root()
        # 容器或受限宿主内非 root 用户场景：把用户级 npm 全局 bin 目录（~/.npm-global）
        # 纳入进程 PATH，保证连接器 CLI（wecom-cli / lark-cli）可被检测与调用。
        from octop.infra.connectors.gateway.cli_install import ensure_cli_path  # noqa: PLC0415

        ensure_cli_path()
        from octop.infra.utils.env_file import apply_env_file, env_file_path  # noqa: PLC0415

        apply_env_file(env_file_path(self.paths.root))
        self._setup_logging()
        try:
            ensure_nofile_limit()
            from octop.infra.backend.grep_safety import install_safe_grep_fallback  # noqa: PLC0415
            from octop.infra.backend.shell_output import (
                install_shell_output_decoding,  # noqa: PLC0415
            )

            install_safe_grep_fallback()
            install_shell_output_decoding()
            config = ensure_mobile_capabilities_probed(self.paths.config)
            self.config = config

            self.expert_catalog = ExpertCatalog(
                default_library_root(),
                extra_roots=[self.paths.expert_market_dir],
            )
            self.expert_catalog.refresh()
            self.subagent_catalog = SubagentCatalog(default_package_root())
            self.subagent_catalog.refresh()

            self.plugin_manager = PluginManager(
                plugins_dir=self.paths.plugins_dir,
                config_path=self.paths.config,
            )
            self.plugin_manager.seed_bundled()
            self.plugin_manager.load_installed(install_deps=True)
            self._apply_plugin_channels()

            import time  # noqa: PLC0415

            self._started_at = int(time.time())

            if should_defer_control_plane_db(config, self.paths):
                from octop.infra.history.retire_v2 import has_history_v2  # noqa: PLC0415

                if has_history_v2(self.paths):
                    raise ValueError(
                        "Cannot migrate history v2 without its original control-plane database"
                    )
                self._started = True
                self._emit_wizard_password(user_count=0)
                logger.info("control-plane database deferred until setup wizard chooses a backend")
                return

            await self._open_control_plane(config)
            self._started = True
            assert self.user_manager is not None
            self._emit_wizard_password(user_count=self.user_manager.count())
        except BaseException:
            self._teardown_logging()
            raise

    async def bind_control_plane(self) -> None:
        """Open the configured control-plane DB and boot runtime (first-run wizard).

        Idempotent when already bound: no-op. Call after persisting ``database``
        into ``config.json``. Does not rebind an existing live pool — use
        ``rebind_control_plane`` only when swapping while ``user_count == 0``.
        """
        if self.database_bound:
            return
        config = load_config(self.paths.config)
        self.config = config
        await self._open_control_plane(config)
        logger.info("control-plane database bound driver=%s", config.database.driver)

    async def _open_control_plane(self, config: OctopConfig) -> None:
        """Open the DB and boot the runtime; on failure, undo it so a retry starts clean."""
        db = open_database(config, self.paths)
        try:
            run_migrations(db)
            self.services = build_shared_services(db=db, paths=self.paths, config=config)
            from octop.infra.auth.captcha import boot_from_services  # noqa: PLC0415

            cfg_task = asyncio.create_task(asyncio.to_thread(network.configure, self.services))
            try:
                await asyncio.shield(cfg_task)
            except asyncio.CancelledError:
                with suppress(Exception):
                    await cfg_task
                raise
            boot_from_services(self.services.settings_repo, self.services.secret_repo)
            self._ensure_jwt_secret()
            await self._boot_runtime(config)
        except BaseException:
            if self.services is None:
                db.close()
            else:
                try:
                    await self._teardown_runtime()
                except Exception:
                    logger.exception("cleanup after a failed control-plane boot failed")
            raise

    async def _boot_runtime(self, config: OctopConfig) -> None:
        assert self.services is not None
        assert self.expert_catalog is not None
        assert self.plugin_manager is not None

        added = await asyncio.get_running_loop().run_in_executor(
            None, sync_provider_preset_models, self.services.provider_repo
        )
        if added:
            logger.info("Added %d newly bundled provider models", added)

        from octop.infra.agents.experts.snapshot_store import (  # noqa: PLC0415
            adopt_local_snapshots,
        )
        from octop.infra.users.profile_avatar import adopt_local_avatars  # noqa: PLC0415

        adopt_local_avatars(
            self.services.profile_avatar_repo,
            self.services.settings_repo,
            self.paths,
        )
        adopt_local_snapshots(
            self.services.control_file_repo,
            self.services.settings_repo,
            self.paths.published_experts_dir,
        )
        self.plugin_manager.attach_control_plane(
            self.services.control_file_repo,
            self.services.settings_repo,
        )
        self.plugin_manager.seed_bundled()
        self.plugin_manager.load_installed(install_deps=True)

        from octop.infra.utils.browser_media import (  # noqa: PLC0415
            configure_browser_idle_timeout,
        )

        configure_browser_idle_timeout(config.browser_idle_timeout_minutes)

        registry = AgentManager(
            repos=self.services.repos,
            paths=self.paths,
            config=config,
            expert_catalog=self.expert_catalog,
            plugin_manager=self.plugin_manager,
        )

        from octop.infra.history.retire_v2 import migrate_history_v2  # noqa: PLC0415

        # Keep services attached so _open_control_plane can release the host policy and DB.
        await asyncio.to_thread(migrate_history_v2, self.paths, self.services.db, registry)

        from octop.infra.history.trajectory.live import TrajectoryLiveBus  # noqa: PLC0415
        from octop.infra.history.trajectory.service import TrajectoryService  # noqa: PLC0415
        from octop.infra.history.trajectory.store import TrajectoryStore  # noqa: PLC0415

        trajectory_service = TrajectoryService(
            TrajectoryStore(self.services.trajectory_event_repo),
            TrajectoryLiveBus(),
        )

        from octop.infra.bot_groups.im import GroupImRouter

        gateway = Gateway(
            agent_manager=registry,
            repos=self.services.repos,
            trajectory_service=trajectory_service,
            instance_id=self.instance_id,
            group_im=GroupImRouter(lambda: self.services, lambda: self.app_runtime),
        )
        await gateway.boot(serve_background=self._serve_background)

        from octop import __version__  # noqa: PLC0415

        started_at = self._started_at
        if started_at is None:
            import time  # noqa: PLC0415

            started_at = int(time.time())
        gateway.set_slash_meta(version=__version__, started_at=started_at)
        self._started_at = started_at

        from octop.infra.cron.delivery import CronDeliveryService  # noqa: PLC0415

        cron_delivery = CronDeliveryService(
            gateway=gateway,
            agent_manager=registry,
            repos=self.services.repos,
        )
        cron_mgr = CronManager(
            gateway=gateway,
            delivery_service=cron_delivery,
            repos=self.services.repos,
            timezone=config.default_timezone,
            instance_id=self.instance_id,
        )
        await cron_mgr.boot(serve_background=self._serve_background)

        if self._serve_background:
            from octop.infra.setup.tls.renewal import install_auto_renewal_job

            install_auto_renewal_job(cron_mgr, paths=self.paths)

            from octop.infra.backup.auto import install_auto_backup_job
            from octop.infra.workspace_apps.sources import install_app_sync

            install_auto_backup_job(cron_mgr, server=self)
            install_app_sync(cron_mgr, self)

        registry.set_cron_manager(cron_mgr)
        registry.set_team_processor(gateway.processor.teams)
        hitl_session_store = gateway.processor.hitl_coordinator.session_policies
        hitl_session_store.replace_repo(self.services.repos.thread_repo)
        registry.set_hitl_session_store(hitl_session_store)

        care_service = ProactiveCareService(
            gateway=gateway,
            care_push_repo=self.services.repos.care_push_repo,
            agent_manager=registry,
            timezone=config.default_timezone,
        )
        proactive_scheduler = ProactiveCareScheduler(
            care_service=care_service,
            config_repo=self.services.repos.proactive_care_config_repo,
            session_repo=self.services.repos.session_repo,
            agent_repo=self.services.repos.agent_repo,
            user_repo=self.services.repos.user_repo,
            thread_repo=self.services.repos.thread_repo,
            care_push_repo=self.services.repos.care_push_repo,
            is_agent_busy=registry.is_agent_active,
            default_timezone=config.default_timezone,
        )
        registry.set_proactive_scheduler(proactive_scheduler)

        await registry.boot()
        registry.schedule_idle_reclaim_sweep()
        await gateway.refresh_media_backends()

        user_mgr = UserManager(self.services)
        await user_mgr.boot()
        await proactive_scheduler.start_all()

        from octop.infra.auth.mfa import MfaService

        MfaService(self.services).prune()

        from octop.infra.auth.tokens import PURPOSE_ACCESS, sign_token
        from octop.infra.bridge.manager import BridgeManager, public_base_url_from_config

        services = self.services
        if services is None:
            raise RuntimeError("shared services not ready for bridge")

        def _sign_user_token(user: Any) -> str:
            secret = services.secret_repo.get("jwt")
            if secret is None:
                raise RuntimeError("jwt secret missing")
            ttl = services.config.access_token_ttl_seconds
            row = services.user_repo.get(int(user.id))
            mfa_version = int(row.mfa_version) if row is not None else 0
            password_version = int(row.password_version) if row is not None else 0
            return sign_token(
                secret,
                sub=int(user.id),
                uname=str(user.username),
                role=str(user.role),
                purpose=PURPOSE_ACCESS,
                ttl_seconds=ttl,
                mfa_version=mfa_version,
                password_version=password_version,
            )

        advertise = public_base_url_from_config(config.bind_host, config.port)
        bridge_mgr = BridgeManager(
            bridge_repo=services.bridge_connection_repo,
            secret_repo=services.secret_repo,
            user_repo=services.user_repo,
            advertise_base_url=advertise,
            token_signer=_sign_user_token,
        )

        self.app_runtime = AppRuntime(
            agent_registry=registry,
            gateway=gateway,
            cron_manager=cron_mgr,
            user_manager=user_mgr,
            proactive_scheduler=proactive_scheduler,
            trajectory_service=trajectory_service,
            bridge_manager=bridge_mgr,
        )
        if self._serve_background:
            from octop.infra.bot_groups.turns import recover_room_turns

            self._room_recovery = asyncio.create_task(
                recover_room_turns(self.services, self.app_runtime)
            )
        from octop.infra.knowledge.gate import (  # noqa: PLC0415
            warn_if_local_embedding_deps_missing,
        )
        from octop.infra.knowledge.graph import resume_pending_graph_jobs  # noqa: PLC0415
        from octop.infra.knowledge.jobs import resume_pending_index_jobs  # noqa: PLC0415
        from octop.infra.knowledge.ocr import warn_if_local_ocr_deps_missing  # noqa: PLC0415

        warn_if_local_embedding_deps_missing(
            self.services.settings_repo.get,
            self.services.provider_repo,
        )
        warn_if_local_ocr_deps_missing(
            self.services.settings_repo.get,
            self.services.provider_repo,
        )
        resume_pending_index_jobs(self.services)
        resume_pending_graph_jobs(self.services)

        # Resume Bridge links that opted into auto-reconnect (best-effort).
        async def _resume_bridges() -> None:
            with suppress(Exception):
                await bridge_mgr.resume_auto_connections()

        asyncio.create_task(_resume_bridges(), name="bridge-auto-resume")

        from octop.infra.setup.completion import seal_setup_wizard_if_installed  # noqa: PLC0415

        seal_setup_wizard_if_installed(self)

        from octop.infra.extensions import run_startup_hooks  # noqa: PLC0415

        self._started_extensions = await run_startup_hooks(self)

    async def refresh_plugin_channels(self) -> None:
        """Reconcile only changed kinds and report registration failures to callers."""
        from octop.infra.errors import ErrorCode, OctopError
        from octop.infra.gateway.plugin_channels import (
            changed_plugin_channel_kinds,
            current_registration_errors,
        )

        changed = changed_plugin_channel_kinds(PluginRegistry())
        if self.app_runtime is not None:
            await self.app_runtime.gateway.reload_plugin_channels(
                self._apply_plugin_channels, kinds=changed
            )
        else:
            self._apply_plugin_channels()
        errors = current_registration_errors()
        if errors:
            raise OctopError(
                ErrorCode.PLUGIN_INSTALL_FAILED,
                "plugin channel registration failed",
                details={"registration_errors": errors},
            )

    def _apply_plugin_channels(self) -> None:
        """Register plugin-contributed channel kinds with the gateway.

        Called after every plugin load/reload so channel kinds are always in
        sync with the plugin registry. Best-effort: a failure in one plugin's
        registration never blocks boot (already handled inside
        ``apply_plugin_channels``).
        """
        if self.plugin_manager is None:
            return
        try:
            from octop.infra.gateway.plugin_channels import apply_plugin_channels  # noqa: PLC0415

            apply_plugin_channels(registry=PluginRegistry())
        except Exception:
            logger.exception("applying plugin channel kinds failed")

    def _emit_wizard_password(self, *, user_count: int) -> None:
        config = self.config
        if config is None:
            return
        wizard_home = self.paths.root
        if config.require_setup_password:
            try:
                new_pw = _wizard_pw.boot_self_heal(
                    wizard_home,
                    user_count=user_count,
                    legacy_home=Path.home(),
                )
            except OSError as err:
                logger.warning("wizard self-heal failed: %s", err)
                new_pw = None
        else:
            new_pw = None
        if new_pw is not None:
            file_path = _wizard_pw.resolve_password_path(wizard_home, legacy_home=Path.home())
            try:
                rel = file_path.relative_to(Path.home())
                display_file = f"~/{rel.as_posix()}"
            except ValueError:
                display_file = str(file_path)
            file_label = f"File: {display_file}"
            if len(file_label) > 54:
                file_label = f"File: ...{str(file_path)[-(54 - 9) :]}"
            banner = (
                "\n\033[33m"
                "╔══════════════════════════════════════════════════════════╗\n"
                "║  Octop first-run wizard password (one-time use):          ║\n"
                f"║  {new_pw:<54}  ║\n"
                "║  Open the dashboard and paste it into the setup wizard.  ║\n"
                f"║  {file_label:<54}  ║\n"
                "╚══════════════════════════════════════════════════════════╝"
                "\033[0m\n"
            )
            print(banner, flush=True)
            logger.info(
                "wizard password generated; file=%s",
                file_path,
            )

    async def stop(self) -> None:
        if not self._started:
            self._teardown_logging()
            return
        try:
            await self._teardown_runtime()
        finally:
            self._started = False
            logger.info("octop server stopped")
            self._teardown_logging()

    async def _teardown_runtime(self) -> None:
        """Stop extensions and the runtime, close the DB, and clear both handles."""
        try:
            started, self._started_extensions = self._started_extensions, ()
            if started:
                from octop.infra.extensions import run_shutdown_hooks  # noqa: PLC0415

                await run_shutdown_hooks(self, started)
            from octop.infra.connectors.gateway import agently_auth

            await agently_auth.close()
            if self._room_recovery is not None:
                self._room_recovery.cancel()
                with suppress(asyncio.CancelledError):
                    await self._room_recovery
                self._room_recovery = None
            if self.app_runtime is not None:
                rt = self.app_runtime
                await rt.proactive_scheduler.shutdown()
                await rt.cron_manager.shutdown()
                await rt.gateway.shutdown()
                await rt.agent_registry.shutdown()
                await rt.user_manager.shutdown_all()
            from octop.infra.backend.browse import dispose_all_browse_sessions

            dispose_all_browse_sessions()
        finally:
            if self.services is not None:
                network.release(self.services)
                self.services.db.close()
            self.services = None
            self.app_runtime = None

    # ----- helpers -----

    def _teardown_logging(self) -> None:
        handler, self._owned_log_handler = self._owned_log_handler, None
        release_server_log_handler(handler)

    def _setup_logging(self) -> None:
        self._teardown_logging()
        log_dir = self.paths.logs_dir
        log_dir.mkdir(parents=True, exist_ok=True)
        log_path = self.paths.log

        # Migrate the legacy single-file log (~/.octop/octop.log) into the new logs dir.
        legacy = self.paths.root / "octop.log"
        if legacy.exists() and not log_path.exists():
            with suppress(OSError):
                legacy.replace(log_path)

        retention_days = _parse_log_retention_days()
        max_bytes = _parse_log_max_bytes()
        compress_rotated = _parse_log_compress()
        _migrate_legacy_rotated_logs(log_dir)
        _purge_stale_logs(log_dir, retention_days)
        # Catch up: gzip older plains, leave the newest rotated file plain (delaycompress).
        delaycompress_rotated_logs(log_dir, enabled=compress_rotated)

        root = logging.getLogger()
        self._owned_log_handler = acquire_server_log_handler(
            log_path,
            retention_days,
            max_bytes=max_bytes,
            compress_rotated=compress_rotated,
        )

        level = os.environ.get("OCTOP_LOG_LEVEL", "info").upper()
        root.setLevel(getattr(logging, level, logging.INFO))
        if root.level > logging.DEBUG:
            # httpx logs full request URLs at INFO, leaking query-string
            # secrets (OAuth access_token, corpsecret) into the log file.
            logging.getLogger("httpx").setLevel(logging.WARNING)
            logging.getLogger("httpcore").setLevel(logging.WARNING)

    def _ensure_jwt_secret(self) -> None:
        assert self.services is not None
        self.services.secret_repo.get_or_create("jwt", lambda: os.urandom(32))
