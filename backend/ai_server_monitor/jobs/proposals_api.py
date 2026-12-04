"""HTTP API of the proposals: what the LLM suggests and the owner decides."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request

from ..context import AppContext
from .proposals import ProposalClosed, ProposalError, ProposalNotFound
from .schemas import Proposal, ProposalList

router = APIRouter()


def _ctx(request: Request) -> AppContext:
    return request.app.state.ctx


@router.get("/api/proposals")
async def list_proposals(
    request: Request,
    status: Annotated[Literal["pending", "approved", "rejected", "failed"] | None, Query()] = None,
) -> ProposalList:
    """Newest first; `?status=` keeps one status."""
    ctx = _ctx(request)
    rows = await ctx.proposals.list(status)
    return ProposalList(proposals=[await ctx.proposals.view(r) for r in rows])


@router.get("/api/proposals/{proposal_id}")
async def get_proposal(request: Request, proposal_id: int) -> Proposal:
    ctx = _ctx(request)
    try:
        return await ctx.proposals.view(await ctx.proposals.get(proposal_id))
    except ProposalNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None


async def _decide(request: Request, proposal_id: int, approve: bool) -> Proposal:
    ctx = _ctx(request)
    try:
        decided = await ctx.proposals.decide(proposal_id, approve, "web")
    except ProposalNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except (ProposalClosed, ProposalError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    return await ctx.proposals.view(decided)


@router.post("/api/proposals/{proposal_id}/approve")
async def approve_proposal(request: Request, proposal_id: int) -> Proposal:
    """Apply the change. A change that does not apply leaves the proposal `failed` with the
    error (the answer is still 200). 409: decided already, or its check was deleted."""
    return await _decide(request, proposal_id, True)


@router.post("/api/proposals/{proposal_id}/reject")
async def reject_proposal(request: Request, proposal_id: int) -> Proposal:
    return await _decide(request, proposal_id, False)
