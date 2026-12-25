import uuid
from fastapi import APIRouter, HTTPException, Request

from loanserve.api import schemas
from loanserve.assistant.workflow import (
    RequestNotFound,
    RequestNotWaiting,
    decide_request,
    list_waiting_requests,
    read_request,
    run_assistant,
)

router = APIRouter(prefix="/assistant", tags=["assistant"])


@router.post("/ask", response_model=schemas.AssistantResponse)
def ask_assistant(submitted: schemas.AssistantRequest, request: Request):
    """Processes a question through the multi-agent graph."""
    thread_id = submitted.thread_id or f"thread-{uuid.uuid4().hex[:8]}"
    state, waiting = run_assistant(submitted.question, thread_id)

    narration = [str(m.content) for m in state.get("messages", []) if hasattr(m, "content")]

    return schemas.AssistantResponse(
        question=submitted.question,
        answer=state.get("answer", ""),
        steps=state.get("steps", []),
        refused=state.get("refused"),
        narration=narration,
        waiting_for_approval=waiting,
        thread_id=thread_id,
    )


def require_manager(request):
    """Returns the administrator's user name, or refuses anyone else."""
    access_control = request.app.state.access_control
    if access_control.open_mode:
        return "open-mode"
    claims = access_control.read_token(request.headers.get("Authorization", ""))
    if claims.get("role") != "administrator":
        raise HTTPException(status_code=403, detail="Only an administrator can review approvals")
    return claims["sub"]


def describe_run(thread_id, state, waiting):
    return schemas.AssistantResponse(
        question=state["question"],
        answer=state.get("answer") or "",
        steps=state.get("steps", []),
        refused=state.get("refused"),
        narration=[],
        waiting_for_approval=waiting,
        thread_id=thread_id,
    )


@router.get("/requests/{thread_id}", response_model=schemas.AssistantResponse)
def read_assistant_request(thread_id: str):
    """Reads one earlier question, so the person who asked can see the decision."""
    try:
        state, waiting = read_request(thread_id)
    except RequestNotFound as missing:
        raise HTTPException(status_code=404, detail="Request not found") from missing
    return describe_run(thread_id, state, waiting)


@router.get("/approvals", response_model=list[schemas.WaitingRequest])
def list_approvals(request: Request):
    """Lists the requests waiting for a manager. Administrators only."""
    require_manager(request)
    return list_waiting_requests()


@router.post("/approvals/{thread_id}", response_model=schemas.AssistantResponse)
def decide_approval(thread_id: str, decision: schemas.ApprovalDecision, request: Request):
    """Approves or declines a waiting request. Administrators only."""
    manager = require_manager(request)
    try:
        state = decide_request(thread_id, decision.approved)
    except RequestNotFound as missing:
        raise HTTPException(status_code=404, detail="Request not found") from missing
    except RequestNotWaiting as settled:
        raise HTTPException(status_code=409, detail="This request has already been decided") from settled
    verdict = "approved" if decision.approved else "declined"
    # repr keeps a caller-chosen thread identifier on one line of the audit log.
    request.app.state.access_control.record_audit_entry(manager, f"{verdict} assistant request {thread_id!r}")
    return describe_run(thread_id, state, False)
