"""Production entry point: builds the LoanServe API from environment variables and serves it.

One process only: accounts, the rate limiter and the assistant's paused runs assume it.
"""
import os

import uvicorn

from config.constants import JWT_SECRET_KEY
from loanserve.api.application_factory import create_application

MINIMUM_SECRET_CHARACTERS = 32


def check_settings():
    """Refuses to start with a signing key that anyone could guess, or with login switched off."""
    secret = os.environ.get("LOANSERVE_JWT_SECRET", "")
    if len(secret) < MINIMUM_SECRET_CHARACTERS or secret == JWT_SECRET_KEY:
        raise SystemExit(
            "LOANSERVE_JWT_SECRET must be a private random value of at least "
            f"{MINIMUM_SECRET_CHARACTERS} characters (try: openssl rand -hex 32)."
        )
    if os.environ.get("LOANSERVE_OPEN_MODE") == "1":
        raise SystemExit("LOANSERVE_OPEN_MODE=1 removes login; it is not allowed here.")


def main():
    check_settings()
    application = create_application(
        database_url=os.environ.get("LOANSERVE_DATABASE_URL") or None,
        request_log_path=os.environ.get("LOANSERVE_REQUEST_LOG") or None,
    )
    uvicorn.run(
        application,
        host=os.environ.get("HOST", "0.0.0.0"),
        port=int(os.environ.get("PORT", "8000")),
        root_path=os.environ.get("ROOT_PATH", "").rstrip("/"),
    )


if __name__ == "__main__":
    main()
