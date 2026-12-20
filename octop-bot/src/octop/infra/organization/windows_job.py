"""Contain the complete process tree for a private text-only ACP session on Windows."""

from __future__ import annotations

import asyncio
from importlib import import_module

from octop.infra.run_control import ControlError


class WindowsJob:
    def __init__(self) -> None:
        self.handle = None
        try:
            self.api = import_module("win32api")
            self.jobs = import_module("win32job")
            self.constants = import_module("win32con")
            self.psutil = import_module("psutil")
            self.handle = self.jobs.CreateJobObject(None, "")
            info = self.jobs.JobObjectExtendedLimitInformation
            limits = self.jobs.QueryInformationJobObject(self.handle, info)
            limits["BasicLimitInformation"]["LimitFlags"] |= (
                self.jobs.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            )
            self.jobs.SetInformationJobObject(self.handle, info, limits)
        except Exception as exc:
            self.close()
            raise ControlError("external_isolation_unavailable") from exc

    def close(self) -> None:
        if self.handle is not None:
            self.handle.Close()
            self.handle = None

    @property
    def flags(self) -> int:
        # npx must not be able to spawn a child before it belongs to the job.
        return int(self.constants.CREATE_SUSPENDED | self.constants.CREATE_NO_WINDOW)

    def attach(self, pid: int) -> None:
        access = self.constants.PROCESS_SET_QUOTA | self.constants.PROCESS_TERMINATE
        process = self.api.OpenProcess(access, False, pid)
        try:
            self.jobs.AssignProcessToJobObject(self.handle, process)
        finally:
            process.Close()
        self.psutil.Process(pid).resume()

    def active(self) -> bool:
        info = self.jobs.QueryInformationJobObject(
            self.handle, self.jobs.JobObjectBasicAccountingInformation
        )
        return bool(info["ActiveProcesses"])

    async def finish(self, proc: asyncio.subprocess.Process) -> None:
        if proc.stdin:
            proc.stdin.close()
        try:
            try:
                async with asyncio.timeout(1):
                    await proc.wait()
            except TimeoutError:
                pass
            if self.active():
                self.jobs.TerminateJobObject(self.handle, 1)
            async with asyncio.timeout(3):
                await proc.wait()
                while self.active():
                    await asyncio.sleep(0.03)
        except Exception as exc:
            raise ControlError("external_exit_unconfirmed") from exc
