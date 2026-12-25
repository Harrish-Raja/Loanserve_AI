# LoanServe: one image serving the REST API and Swagger on port 8000.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10 \
    HF_HOME=/opt/huggingface
WORKDIR /app

# constraints.txt pins the versions the project was tested with. The trained models are
# pickles, so scikit-learn in particular must not drift.
COPY requirements.txt constraints.txt ./

# CPU-only torch in its own layer, so requirements.txt never pulls the large CUDA build.
RUN pip install torch -c constraints.txt --index-url https://download.pytorch.org/whl/cpu \
        --extra-index-url https://pypi.org/simple
RUN pip install -r requirements.txt -c constraints.txt

# Bake in the embedding model, then stay offline: no download when a question arrives.
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('all-MiniLM-L6-v2')"
ENV HF_HUB_OFFLINE=1

# The service does not run as root. /app/state is the only folder kept between containers.
RUN useradd --create-home --uid 10001 loanserve && mkdir -p state && chown loanserve state
COPY --chown=loanserve:loanserve . .
USER loanserve

ENV LOANSERVE_DATABASE_URL=sqlite:////app/state/api.db \
    LOANSERVE_CHECKPOINTS=/app/state/assistant_threads.sqlite \
    LOANSERVE_AUDIT_LOG=/app/state/logs/audit.log \
    LOANSERVE_REQUEST_LOG=/app/state/logs/request.log
EXPOSE 8000
CMD ["python", "serve.py"]
