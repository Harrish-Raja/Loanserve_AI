from contextlib import contextmanager
from pathlib import Path
from threading import Lock
import os
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.types import Command

from config.constants import CHECKPOINT_DATABASE_PATH, LOW_CONFIDENCE_REFUSAL
from loanserve.assistant.graph import build_assistant_graph
from loanserve.assistant.state import new_assistant_state

# Two managers deciding the same request at once must not both succeed.
DECISION_LOCK = Lock()


class RequestNotFound(LookupError):
    """No assistant run is saved under this thread identifier."""


class RequestNotWaiting(ValueError):
    """The run exists but is not waiting for a manager."""


@contextmanager
def saved_runs(checkpoint_path=None):
    """Opens the checkpoint store and yields it with the graph that reads it."""
    p = Path(checkpoint_path or os.environ.get("LOANSERVE_CHECKPOINTS", CHECKPOINT_DATABASE_PATH))
    p.parent.mkdir(parents=True, exist_ok=True)
    with SqliteSaver.from_conn_string(str(p)) as saver:
        saver.setup()
        yield saver, build_assistant_graph(checkpointer=saver)


def is_waiting(snapshot):
    """True when a saved run is paused at the approval gate."""
    return "approval" in snapshot.next and bool(snapshot.interrupts)


def list_waiting_requests(checkpoint_path=None):
    """Returns every request waiting for a manager, oldest first."""
    waiting = []
    with saved_runs(checkpoint_path) as (saver, graph):
        rows = saver.conn.execute(
            "SELECT thread_id FROM checkpoints WHERE checkpoint_ns = '' "
            "GROUP BY thread_id ORDER BY MAX(checkpoint_id)"
        ).fetchall()
        for (thread_id,) in rows:
            snapshot = graph.get_state({"configurable": {"thread_id": thread_id}})
            if is_waiting(snapshot):
                waiting.append({
                    "thread_id": thread_id,
                    "question": snapshot.values["question"],
                    "draft": snapshot.values.get("draft") or "",
                    "asked_at": snapshot.created_at,
                })
    return waiting


def read_request(thread_id, checkpoint_path=None):
    """Returns the saved state of one run and whether it is still waiting."""
    with saved_runs(checkpoint_path) as (_saver, graph):
        snapshot = graph.get_state({"configurable": {"thread_id": thread_id}})
    if not snapshot.values:
        raise RequestNotFound(thread_id)
    return snapshot.values, is_waiting(snapshot)


def decide_request(thread_id, approved, checkpoint_path=None):
    """Resumes a paused run with the manager's decision and returns its final state."""
    config = {"configurable": {"thread_id": thread_id}}
    with DECISION_LOCK, saved_runs(checkpoint_path) as (_saver, graph):
        snapshot = graph.get_state(config)
        if not snapshot.values:
            raise RequestNotFound(thread_id)
        if not is_waiting(snapshot):
            raise RequestNotWaiting(thread_id)
        return graph.invoke(Command(resume=bool(approved)), config)


def run_assistant(question, thread_id="default-thread", checkpoint_path=None):
    """Runs the assistant graph against a customer question with SQLite state checkpointing."""
    db_file = checkpoint_path or os.environ.get(
        "LOANSERVE_CHECKPOINTS", CHECKPOINT_DATABASE_PATH
    )
    p = Path(db_file)
    p.parent.mkdir(parents=True, exist_ok=True)

    config = {"configurable": {"thread_id": thread_id}}

    with SqliteSaver.from_conn_string(str(p)) as saver:
        graph = build_assistant_graph(checkpointer=saver)
        init_state = new_assistant_state(question)
        final_state = graph.invoke(init_state, config)

    waiting_for_approval = "__interrupt__" in final_state

    # If refused, ensure answer is LOW_CONFIDENCE_REFUSAL
    if final_state.get("refused") and not final_state.get("answer"):
        final_state["answer"] = LOW_CONFIDENCE_REFUSAL

    return final_state, waiting_for_approval


if __name__ == "__main__":
    q = "what is the monthly instalment on a 15 lakh loan at 9.5 percent over 120 months"
    state, waiting = run_assistant(q, "test-cli-run")
    print(f"steps: {state['steps']}")
    print(f"answer: {state['answer']}")
