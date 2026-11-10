<!-- code-review-graph MCP tools -->
## MCP Tools: code-review-graph

**IMPORTANT: This project has a knowledge graph. ALWAYS use the
code-review-graph MCP tools BEFORE using Grep/Glob/Read to explore
the codebase.** The graph is faster, cheaper (fewer tokens), and gives
you structural context (callers, dependents, test coverage) that file
scanning cannot.

### When to use graph tools FIRST

- **Exploring code**: `semantic_search_nodes` or `query_graph` instead of Grep
- **Understanding impact**: `get_impact_radius` instead of manually tracing imports
- **Code review**: `detect_changes` + `get_review_context` instead of reading entire files
- **Finding relationships**: `query_graph` with callers_of/callees_of/imports_of/tests_for
- **Architecture questions**: `get_architecture_overview` + `list_communities`

Fall back to Grep/Glob/Read **only** when the graph doesn't cover what you need.

### Key Tools

| Tool | Use when |
| ------ | ---------- |
| `detect_changes` | Reviewing code changes — gives risk-scored analysis |
| `get_review_context` | Need source snippets for review — token-efficient |
| `get_impact_radius` | Understanding blast radius of a change |
| `get_affected_flows` | Finding which execution paths are impacted |
| `query_graph` | Tracing callers, callees, imports, tests, dependencies |
| `semantic_search_nodes` | Finding functions/classes by name or keyword |
| `get_architecture_overview` | Understanding high-level codebase structure |
| `refactor_tool` | Planning renames, finding dead code |

### Workflow

1. The graph auto-updates on file changes (via hooks).
2. Use `detect_changes` for code review.
3. Use `get_affected_flows` to understand impact.
4. Use `query_graph` pattern="tests_for" to check coverage.

---

## SmartWill India — Permanent Engineering Governance Protocol

This protocol is permanently locked for all tasks in this repository.

### Core Non-Negotiable Principle
**Antigravity must never declare its own work independently verified simply because its implementation and tests pass.**
All substantive changes must be submitted to independent external adversarial review (ChatGPT) with complete diffs and unvarnished execution evidence before release approval.

---

### 1. Cross-Boundary Contract Symmetry & Type Validation
- Never inspect or modify a component in isolation.
- For every data object created (API request/response, Firestore document, event payload), trace both sides:
  * **Producer:** What exact keys and types are written?
  * **Consumer:** What exact keys and types are read?
- Field names must either match 1:1 across boundaries, or any intentional transformation (e.g., `uploadId` to `evidenceId`) must be explicitly documented, type-validated, and covered by contract tests.
- The producer's output must completely satisfy the consumer's expected schema.

### 2. Strict Fail-Closed Architecture (Zero Synthetic Fallbacks)
- Security, cryptographic, and statutory verification boundaries must NEVER fail open or use synthetic fallback calculations (e.g., never hash paths/metadata as a fallback for unreadable storage bytes).
- Distinguish security fallbacks from safe operational retries: Bounded retries for transient network/I/O errors are permitted. What must NEVER happen is accepting unverified identity, evidence, signatures, or statutory facts because a dependency is degraded or unavailable.
- If Cloud Storage, database, or network verification permanently fails, the operation MUST immediately abort and throw a fail-closed error.

### 3. End-to-End Pipeline Testing Over Siloed Mocks
- Passing unit tests with isolated mocks are not sufficient.
- Testing must cover unit, contract, integration, and end-to-end flows.
- Always verify that the real output of the upstream function successfully satisfies the downstream consumer in an integrated pipeline.

### 4. Evidence-Based Adversarial Self-Audit (Red Team Gate)
- Before reporting any task complete or submitting for external review, execute a dedicated adversarial pass.
- Record concrete audit evidence:
  * What attacks and failure modes were attempted.
  * What malicious/malformed inputs were tested.
  * What edge cases failed or passed.
  * What remains untested or blocked.
- Inspect raw `git diff` for schema drift, whitespace errors, and protected file preservation.

### 5. Repository and Change-Scope Protection
- Before every code modification:
  * Identify the actual Git repository root, active branch, baseline commit, and current working-tree state.
  * Inspect existing modifications before editing.
  * Never overwrite or discard unrelated user changes.
  * Trace relevant imports, exports, callers, dependencies, and configuration before changing a shared component.
  * Preserve all explicitly protected files.
  * Do not commit, push, merge, or deploy without explicit authorization.
  * Do not silently introduce new dependencies, change API contracts, or modify production configuration.
- Every implementation must have a documented list of files expected to change. Unexpected changes must be investigated immediately.

### 6. Evidence-Based Verification and Reporting
- Every verification result must be classified as one of:
  * **PASS** — The command executed and the required assertion succeeded.
  * **FAIL** — The command executed and the required assertion failed.
  * **BLOCKED** — Verification could not be completed because of an identified dependency or environment issue.
  * **NOT RUN** — Verification was not executed.
  * **SKIPPED** — A test or check was explicitly skipped, including its documented reason.
- For every test report, provide:
  * Exact command and working directory.
  * Runtime and relevant tool versions.
  * Actual process exit code.
  * Actual number of tests passed, failed, and skipped.
  * Relevant standard output and error output.
  * Confirmation that required emulators or services actually ran.
- Never report a skipped emulator test as a passed emulator test.
- Never claim production readiness using unit-test results alone.

### 7. Independent Completion Gate
Before declaring any task ready for review:
1. Review the complete Git diff, including added, deleted, renamed, and untracked files.
2. Inspect all producer-consumer contracts affected by the changes.
3. Verify authentication, authorization, ownership, and tenant isolation.
4. Test malformed inputs, missing dependencies, expired tokens, invalid signatures, replay attempts, duplicate requests, and concurrent operations where relevant.
5. Verify persistence and rollback behavior.
6. Check for secrets, insecure logging, dependency changes, and configuration mismatches.
7. Execute applicable unit, contract, integration, and end-to-end tests.
8. Verify protected files remain unchanged (0-diff).
9. Generate a final verification report that distinguishes confirmed results from untested assumptions.
- A task cannot be marked complete while a confirmed critical or high-severity defect remains unresolved.
- When required source code, logs, configuration, or environment information is missing, explicitly request it. Never invent missing evidence or silently substitute mocked results for real integration verification.

### 8. End-to-End Integration & Production Flow Verification
- **No Isolated-Function Approval:** Do not declare a feature complete merely because individual functions, unit tests, or acceptance tests pass. Verify that the complete production workflow works from its actual entry point to its final consumer.
- **Mandatory End-to-End Flow Trace:** For every security-sensitive or legal feature, document and verify:
  1. Actual user entry point (browser/UI).
  2. Authentication and authorization.
  3. API or Cloud Function entry point.
  4. Input validation and ownership verification.
  5. Server-side context or token issuance.
  6. Cryptographic and statutory verification.
  7. Database and storage operations.
  8. Final response generation.
  9. Actual downstream consumer and its interpretation.
  Every producer must have a matching consumer. Every contract must have verified field names, types, purpose, identity bindings, expiry and error behavior.
- **Real Integration Testing:** Tests must exercise the actual production handler or callable function. Do not claim end-to-end verification when a test only calls an individual helper function, mocks the entire feature being tested, manually constructs a trusted context and bypasses its production issuance, tests token generation without testing its actual consumption, or tests an API response without verifying its downstream legal evaluation. Use Firebase Emulators or controlled integration dependencies where appropriate. Do not deploy production code merely to perform verification.
- **Positive and Negative Integration Scenarios:** For every critical workflow, verify:
  * Valid authenticated user and valid Will ownership.
  * Unauthorized or unauthenticated user.
  * Cross-user and cross-Will access.
  * Valid, expired, forged and wrong-purpose tokens.
  * Missing, malformed and tampered data.
  * Legacy and current schema compatibility.
  * Database or storage failure.
  * Correct final response and downstream behavior.
  A successful intermediate API response must never be treated as proof that the complete legal operation succeeded.
- **Mandatory Integration Evidence:** For each workflow, provide:
  * Production entry point (exact file and function).
  * Producer-to-consumer mapping (complete).
  * Data contract (actual fields and types).
  * Positive integration test (PASS/FAIL).
  * Negative integration test (PASS/FAIL).
  * Downstream result (demonstrated).
  * Raw execution evidence (included).
  Use the statuses PASS, FAIL, BLOCKED, NOT RUN and SKIPPED accurately. A test that was not run must never be reported as passed.
- **Regression and Scope Protection:** Preserve all existing functionality. Do not modify protected files or unrelated modules without authorization. Run the complete regression suite and production build after integration corrections. Do not introduce unnecessary architecture redesigns or new theoretical blockers.
- **Independent Completion Gate:** Antigravity must not declare a feature or stage independently verified just because its implementation and tests pass. Submit the actual patch, integration evidence, test logs and build results for independent adversarial review.
- **Final Principle:** A feature is complete only when its entire real production workflow works correctly—not merely when its individual functions pass tests.

---

### SmartWill Engineering Lifecycle
1. **Understand:** Inspect source, repository state, dependencies, callers, and existing contracts.
2. **Plan:** Identify root cause, affected files, risks, protected files, and required tests.
3. **Implement:** Make the smallest compatible code change. Preserve existing functionality.
4. **Verify:** Test both sides of every affected contract and execute real integration tests.
5. **Red Team:** Attempt realistic attacks against authentication, ownership, signatures, persistence, and concurrency.
6. **Independent Review:** Submit full diff and unvarnished verification evidence to external reviewer (ChatGPT).
7. **Release Gate:** Approve only after all required checks pass and unresolved blockers are disclosed.
