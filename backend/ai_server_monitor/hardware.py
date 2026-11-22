"""What the hardware is doing now, for the meters in the page's sidebar: CPU and RAM through
psutil, NVIDIA GPUs through one `nvidia-smi` call in the jobs' read-only host shell. Nothing
is stored, logged or traced; every request reads anew."""

from __future__ import annotations

from typing import TYPE_CHECKING

import psutil

from .agent.tools import app_shell
from .api_models import GpuUse, HardwareResponse

if TYPE_CHECKING:
    from .context import AppContext

GPU_QUERY = (
    "nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,power.draw "
    "--format=csv,noheader,nounits"
)
MIB = 1024 * 1024
GPU_OUTPUT_CHARS = 4000
"""Most of the `nvidia-smi` output that is read (a line per GPU)."""

# psutil measures CPU use between two calls; the first call has nothing to compare with and
# answers 0.0. This first call at start makes the first request's answer the use since start.
psutil.cpu_percent(interval=None)


def parse_gpus(output: str) -> list[GpuUse]:
    """One GPU per line of `GPU_QUERY`'s output: "name, util %, used MiB, total MiB, power W". A
    line whose utilization or memory cannot be read (e.g. "[N/A]") is left out; a power that
    cannot be read (a GPU that does not report it) leaves only the power empty."""
    gpus = []
    for line in output.splitlines():
        parts = line.rsplit(",", 4)
        if len(parts) != 5:
            continue
        name, util, used, total, power = (p.strip() for p in parts)
        try:
            gpus.append(
                GpuUse(
                    name=name,
                    util_percent=float(util),
                    vram_used=int(float(used) * MIB),
                    vram_total=int(float(total) * MIB),
                    power_w=_watts(power),
                )
            )
        except ValueError:
            continue
    return gpus


def _watts(text: str) -> float | None:
    try:
        return float(text)
    except ValueError:
        return None


async def gpu_use(app: AppContext) -> list[GpuUse]:
    """The NVIDIA GPUs as `nvidia-smi` lists them; none when it is missing, fails or lists
    nothing. Runs in the same shell and with the same time and output limits as the jobs'
    `bash`, but not as a tool: no approval, no audit or log row."""
    result = await app_shell(app).run(
        GPU_QUERY,
        timeout_s=app.settings.chat.command_timeout.total_seconds(),
        max_chars=GPU_OUTPUT_CHARS,
    )
    if not result.ok:
        return []
    return parse_gpus(result.output)


async def hardware(app: AppContext) -> HardwareResponse:
    memory = psutil.virtual_memory()
    return HardwareResponse(
        cpu_percent=psutil.cpu_percent(interval=None),
        ram_used=memory.total - memory.available,
        ram_total=memory.total,
        gpus=await gpu_use(app),
    )
