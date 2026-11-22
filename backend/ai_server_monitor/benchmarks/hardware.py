"""The machine's load while a model plays: GPU busy, VRAM, GPU power, CPU and RAM.

A speed number alone says little ("12 t/s" at 20 GB of VRAM is not "12 t/s" at 6 GB), so while a
thinking level of a model is played a sampler reads the host every `SAMPLE_S` seconds and the
readings are kept with the level.

The readings are the ones the sidebar meters use (`hardware.gpu_use`: one `nvidia-smi` call in the
jobs' host shell; RAM from psutil). They are the monitor's host, all programs together: whether the
LLM server runs on that host is not guessed. CPU is made here from the difference of psutil's
CPU times between two readings, so the sidebar's own polling cannot cut its window short.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any

import psutil

from ..hardware import gpu_use

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

SAMPLE_S = 2.0
"""Seconds between two readings. Fixed, not a setting; a level also gets a reading when it starts
and one when it ends, so even a short level has two."""
FIELDS = ("gpu_util", "vram_used", "power_w", "cpu", "ram_used")
"""The readings summed up per level (average and peak)."""


def _cpu_busy(times: Any) -> tuple[float, float]:
    """(busy, total) seconds of psutil's `cpu_times`; guest time is already inside user."""
    fields = {k: v for k, v in times._asdict().items() if k not in ("guest", "guest_nice")}
    total = float(sum(fields.values()))
    idle = float(fields.get("idle", 0.0) + fields.get("iowait", 0.0))
    return total - idle, total


class HardwareSampler:
    """Reads the host in the background from `start()` to `stop()`; keeps the readings in
    `samples`, the names of the GPUs seen in `gpus`."""

    def __init__(self, app: AppContext, interval_s: float = SAMPLE_S) -> None:
        self.app = app
        self.interval_s = interval_s
        self.samples: list[dict[str, Any]] = []
        self.gpus: list[str] = []
        self._cpu_times: Any = psutil.cpu_times()
        self._task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        """Take the first reading now, then one every interval."""
        await self._sample()
        self._task = asyncio.create_task(self._loop(), name="benchmark-hardware")

    async def stop(self) -> None:
        """End the loop and take the last reading."""
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            await self._sample()

    async def _loop(self) -> None:
        while True:
            await asyncio.sleep(self.interval_s)
            await self._sample()

    async def _sample(self) -> None:
        try:
            self.samples.append(await self._read())
        except asyncio.CancelledError:
            raise
        except Exception:  # one bad reading must not stop the recording or the run
            log.debug("hardware reading failed", exc_info=True)

    async def _read(self) -> dict[str, Any]:
        now = psutil.cpu_times()
        busy0, total0 = _cpu_busy(self._cpu_times)
        busy1, total1 = _cpu_busy(now)
        self._cpu_times = now
        cpu = round((busy1 - busy0) / (total1 - total0) * 100, 1) if total1 > total0 else None
        memory = psutil.virtual_memory()
        try:
            gpus = await gpu_use(self.app)
        except Exception:
            log.debug("GPU reading failed", exc_info=True)
            gpus = []
        for gpu in gpus:
            if gpu.name not in self.gpus:
                self.gpus.append(gpu.name)
        powers = [g.power_w for g in gpus if g.power_w is not None]
        return {
            "ts": time.time(),
            "gpu_util": max((g.util_percent for g in gpus), default=None),
            "vram_used": sum(g.vram_used for g in gpus) if gpus else None,
            "vram_total": sum(g.vram_total for g in gpus) if gpus else None,
            "power_w": round(sum(powers), 1) if powers else None,
            "cpu": cpu,
            "ram_used": memory.total - memory.available,
            "ram_total": memory.total,
        }


def stats(samples: Sequence[dict[str, Any]]) -> dict[str, Any] | None:
    """{n, vram_total, ram_total, <field>: {avg, peak} | None} over some readings; None when
    there are none."""
    if not samples:
        return None
    out: dict[str, Any] = {"n": len(samples)}
    for field in FIELDS:
        values = [s[field] for s in samples if s.get(field) is not None]
        out[field] = (
            {"avg": round(sum(values) / len(values), 1), "peak": max(values)} if values else None
        )
    for field in ("vram_total", "ram_total"):
        values = [s[field] for s in samples if s.get(field) is not None]
        out[field] = max(values) if values else None
    return out
