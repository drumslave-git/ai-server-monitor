"""Benchmarks: models run the same scenarios against a fake server with invented data.

Kept light on purpose: `lock` is imported by the chat engine and the job runner, so nothing
here may import them at module level.
"""
