# syntax=docker/dockerfile:1
# Images for the Linux gate (scripts/gate.sh): the jobs of .github/workflows/ci.yml with their dependencies
# already installed, each run as a non-root user as on the GitHub runner. A dependency layer is built again
# only when backend/pyproject.toml or frontend/package.json and its lockfile change; the source is not in the
# images, gate.sh unpacks the working tree over /home/<user>/work at run time.

# ---------------------------------------------------------------- backend: ruff, pytest
FROM python:3.13-slim AS backend
ENV CI=true PIP_DISABLE_PIP_VERSION_CHECK=1
RUN useradd --create-home --uid 1000 runner
USER runner
ENV PATH=/home/runner/venv/bin:$PATH
RUN python -m venv /home/runner/venv && mkdir -p /home/runner/work/backend/ai_server_monitor
WORKDIR /home/runner/work/backend
COPY --chown=runner backend/pyproject.toml backend/README.md ./
# An editable install of an empty package: the real source lands on the same path at run time.
RUN --mount=type=cache,target=/home/runner/.cache/pip,uid=1000,gid=1000 \
    touch ai_server_monitor/__init__.py && pip install -e ".[dev]"

# ---------------------------------------------------------------- frontend: tsc, vite build, vitest
FROM node:22 AS frontend
ENV CI=true IBM_TELEMETRY_DISABLED=true
USER node
RUN mkdir -p /home/node/work/frontend
WORKDIR /home/node/work/frontend
COPY --chown=node frontend/package.json frontend/package-lock.json ./
# `npm install`, not `npm ci`, as in ci.yml: the lockfile is made on Windows and lacks Linux-only optional deps.
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm install --no-audit --no-fund

# ---------------------------------------------------------------- e2e: playwright
# The tag follows @playwright/test in frontend/package.json.
FROM mcr.microsoft.com/playwright:v1.65.0-noble AS e2e
ENV CI=true
USER pwuser
RUN mkdir -p /home/pwuser/work/frontend
WORKDIR /home/pwuser/work/frontend
COPY --from=frontend --chown=pwuser /home/node/work/frontend/node_modules ./node_modules
