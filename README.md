<div align="center">

# LoanServe AI

**Loan decisions you can explain, policy answers you can trace, and a manager in control of every exception.**

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-1C3C3C?logo=langgraph&logoColor=white)
![scikit-learn](https://img.shields.io/badge/scikit--learn-1.9-F7931E?logo=scikitlearn&logoColor=white)
![ChromaDB](https://img.shields.io/badge/ChromaDB-vector_search-00734D)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Deploy on AWS](#deploy-on-aws-ec2) · [API](#api) · [Limitations](#known-limitations)

<img src="docs/images/applications.png" alt="Applications page showing three loans, two eligible and one not" width="850">

</div>

## What it does

LoanServe is a loan servicing platform for lending teams. Officers price and check loan applications, and ask an assistant about policies, instalments and past applications. It runs in one container and needs no external AI service or API key.

- **Explainable eligibility.** Fixed lending rules decide each application, and every rejection lists its reasons.
- **Answers with a source.** The assistant searches 18 lending policies by meaning and cites the passage it used.
- **Human approval.** Requests for a waiver or exception pause until an administrator approves or declines them. Paused requests survive a restart.
- **Prompt injection checks.** Suspicious messages are stopped before they reach any tool.
- **Role-based access.** Signed login tokens, Argon2 password hashing, rate limiting and an audit log.

<table>
  <tr>
    <td width="50%"><img src="docs/images/assistant.png" alt="Assistant answering a policy question with a citation"></td>
    <td width="50%"><img src="docs/images/detail.png" alt="Loan details with a repayment balance chart"></td>
  </tr>
  <tr>
    <td align="center"><b>Assistant</b> with cited policy answers</td>
    <td align="center"><b>Loan details</b> with the repayment schedule</td>
  </tr>
</table>

## Quick start

### Windows

Needs Python 3.12. The first run installs the packages and downloads the embedding model.

```powershell
git clone https://github.com/Harrish-Raja/Loanserve_AI.git
cd Loanserve_AI
powershell -ExecutionPolicy Bypass -File run_local.ps1
```

### Docker

```bash
git clone https://github.com/Harrish-Raja/Loanserve_AI.git
cd Loanserve_AI
echo "LOANSERVE_JWT_SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d --build
```

Open **http://127.0.0.1:8000** and choose **Create one** to make an account. There is no default login.

### Two-minute tour

1. Sign up as an **Administrator**.
2. Open **New application**, choose **Fill with sample data**, and save. Repeat to add all three sample applicants, including one that is rejected.
3. In **Assistant**, ask *"What documents are needed for KYC verification?"* and note the citation.
4. Ask *"Can you waive the prepayment penalty on my home loan?"*, then decide it under **Approvals**.

## How it works

```mermaid
flowchart LR
    UI["Web page"] --> API["FastAPI<br/>login, roles, rate limit"]
    API --> Rules["Lending rules<br/>and pricing"]
    API --> Graph["LangGraph<br/>assistant"]
    Rules --> Apps[("Applications<br/>SQLite")]
    Graph --> Search["Policy search<br/>MiniLM + ChromaDB"]
    Graph --> Calc["Instalment<br/>calculator"]
    Graph --> Book[("Historical loan book<br/>SQLite")]
    Graph --> Saved[("Paused requests<br/>SQLite")]
```

Each question moves through seven steps. A refusal at any check ends the run, so an unapproved draft is never sent as the answer.

```mermaid
flowchart TB
    Q(["Question"]) --> T["Triage"]
    T -->|safe| P["Plan, run tools, draft"] --> A{"Approval<br/>needed?"}
    T -->|injection| R(["Refused"])
    A -->|no| C["Critic"]
    A -->|yes| M["Manager"]
    M -->|approve| C
    M -->|decline| N(["Declined"])
    C --> S(["Answer"])
```

### Where AI is used

| Component | Technique | Role |
| --- | --- | --- |
| Policy search | `all-MiniLM-L6-v2` embeddings, cosine search in ChromaDB, filtered by loan product | Finds the policy passage closest in meaning |
| Message classifier | TF-IDF and logistic regression | Labels each question's category and urgency |
| Default risk model | Random forest, **0.875 mean ROC AUC** in 5-fold cross-validation | Estimates the chance of default |

Eligibility, planning and the wording of answers are deterministic. No generative model writes the replies, so an answer is either a calculated value, a stored record or quoted policy text.

### Design decisions

- **Rules decide, models inform.** Eligibility never depends on a model score, so each decision can be explained to the applicant.
- **Pinned model runtime.** The saved risk model does not load on scikit-learn 1.10, so `constraints.txt` pins the tested versions.
- **Self-contained image.** The embedding model is built into the Docker image, so the container needs no downloads at run time.
- **Safe startup.** The server refuses to start with a missing, short or default signing key, and the container does not run as root.

## Deploy on AWS EC2

Use Ubuntu 22.04 or 24.04, or Amazon Linux 2023, on an x86 instance. A **t3.large** with at least 25 GB of disk is recommended.

```bash
git clone https://github.com/Harrish-Raja/Loanserve_AI.git
cd Loanserve_AI
bash run_on_ec2.sh
```

The script installs Docker, generates the signing key, builds the image, waits for the health check and prints the address. Run it again after `git pull` to update; saved data is kept.

> [!WARNING]
> Allow inbound TCP 8000 **from your own IP address only**. Sign-up is open and lets anyone choose the administrator role, and traffic is plain HTTP.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOANSERVE_JWT_SECRET` | Generated by both run scripts | Signs login tokens; at least 32 characters |
| `API_PORT` | `8000` | Public port, Docker only |
| `API_BIND` | `0.0.0.0` | Set to `127.0.0.1` to allow access only through an SSH tunnel |

## API

Interactive documentation is at `/docs`. All paths below start with `/api/v1`.

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/auth/signup`, `/auth/login` | Public |
| `GET` `POST` | `/applications` | Signed in |
| `GET` `PUT` | `/applications/{id}` | Signed in |
| `DELETE` | `/applications/{id}` | Administrator |
| `GET` | `/applications/{id}/schedule` | Signed in |
| `POST` | `/assistant/ask` | Signed in |
| `GET` | `/assistant/requests/{thread_id}` | Signed in |
| `GET` | `/assistant/approvals` | Administrator |
| `POST` | `/assistant/approvals/{thread_id}` | Administrator |

## Project structure

```text
├── loanserve/
│   ├── frontend/              Web page: HTML, CSS and JavaScript, no build step
│   ├── api/                   Routes, login, roles, storage
│   ├── assistant/             LangGraph workflow, tools and approvals
│   ├── retrieval/             Policy chunking, embeddings and search
│   ├── message_intelligence/  Classifier and injection checks
│   ├── risk_models/           Model training and scoring
│   ├── data_access/           Data cleaning and the historical loan book
│   └── core/                  Lending rules and calculations
├── config/                    Rules, limits and settings
├── artifacts/                 Trained models
├── database/                  Historical loan book and policy index
├── serve.py                   Production entry point
├── run_local.ps1              Run on Windows
└── run_on_ec2.sh              Deploy to EC2
```

## Known limitations

This is a prototype, not a production lending system.

- The assistant's instalment answers are correct only for ₹15 lakh at 9.5% over 120 months, whatever figures you type. Instalments on the Applications pages are calculated for each loan.
- Approving a request releases the drafted policy text. It does not record that a waiver was granted.
- The default risk model is not shown in the web page yet.
- User accounts are kept in memory and cleared on restart. Applications and paused requests are saved.
- The training data is not included, so the models cannot be retrained from this repository.

**Data:** the historical loan book is synthetic, and its PAN, mobile and email fields are blank.
