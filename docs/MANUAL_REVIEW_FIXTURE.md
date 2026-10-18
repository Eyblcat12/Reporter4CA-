# Manual review HTTP fixture and provisioning boundary (ADR40)

This opt-in backend slice is for a **pre-provisioned case**. It does not create customers, cases, samples, grants, runs, import evidence, start a model/VM, generate a report or publish enterprise history. The legacy desktop app does not mount it. Production IdP, ingress and private evidence-store qualification remain separate gates.

## Explicit server prerequisites

Trusted provisioning must establish the configured workspace and active customer/open case; a hash-only or verified sample with the appropriate provenance and its analysis unit (or indicator-only unit); an analyst and an independent reviewer with current case memberships/action grants; reviewed source rights, current retention controls and applicable hold; and inert evidence captured through `PgEvidenceCustody` into the provisioned `ScopedEvidenceStore`. A browser cannot mark a sample verified, grant itself a role, select a storage root or pass a Principal/PolicyContext. The reviewer must be independent of all persisted draft contributors.

Manual authoring has no `analysis_run` prerequisite. Do not fabricate an IDA/model run, approved snapshot or hostname just to use these routes. Case creation needs its own customer/workspace authority contract; direct repository access is not an authenticated case-management API.

## Trusted factory assembly

```python
from core.malware_analysis.http_boundary import create_app
from core.malware_analysis.http_boundary.dependencies import ReviewHTTPDependencies

app = create_app(
    config=trusted_http_config,
    connection_provider=exclusive_request_connection_provider,
    identity_adapter_factory=request_local_identity_adapters,
    review_dependencies=ReviewHTTPDependencies(provisioned_evidence_store),
)
```

The factory performs no provisioning or listener activation. Omit `review_dependencies` to retain the existing six-route default. Every request keeps checkout, current session, DB work, JSON serialization, fresh delivery finalization and connection return in the same bounded synchronous worker. Evidence/native preview dependencies remain independently opt-in.

## Browser sequence

Use the existing `/auth/bootstrap` → `/auth/login` → `/auth/callback` login flow. The server issues secure HttpOnly session and CSRF cookies. Mutations require the current `X-CSRF-Token`, exact Origin, canonical UUID `X-Request-ID`, a visible-ASCII `Idempotency-Key` of16–128 characters and JSON Content-Type. No URL query/authority overrides, cache/range conditionals, redirects, compressed bodies or alternate framing are supported.

1. `POST /cases/{case_id}/drafts`: strict `SaveDraftCommand` containing the known unit/scope, next analysis revision, complete manually authored `DraftAnalysisContent`, base revision and exact evidence-set digest. Identity and references must match actual provisioned records. Returns `DraftReceipt`.
2. `GET /cases/{case_id}/drafts/{draft_id}`: exact `DraftView`; requires current READ/DERIVE/source rights, captured bytes/locators and historical retention.
3. `GET /cases/{case_id}/drafts/{draft_id}/metadata`: `DraftReceipt` only, for authorized recovery when source prose is no longer usable.
4. `POST /cases/{case_id}/drafts/{draft_id}/submissions`: strict `SubmitReviewCommand` pins draft ID/revision/draft digest/evidence-set digest. URL/body draft identity must agree.
5. A different authorized reviewer uses `POST /cases/{case_id}/drafts/{draft_id}/decisions`: `ReviewDraftCommand` adds decision (`accepted` or `rejected`), audience and rejection reason. `ReviewReceipt` includes a snapshot UUID/content digest only on acceptance. Reviewer identity is never supplied by the browser.

All successful responses use200 with JSON and `no-store` security headers; mutation response echoes only its validated request UUID. Identical mutation retries use the original command/idempotency key and return its stored receipt after fresh authorization. A newly created revision needs a new exact command. Missing/revoked case READ and unknown resources conceal existence with404. Expired identity or stale delivery returns401; CSRF/Origin or authorized review/source denial403; invalid wire400/413/415; authorized stale revision/state/idempotency conflict409; unavailable/integrity failures503. No raw driver/body/path/secrets are exposed. A mutation may have committed even when its response was withheld: retry idempotently, never assume failed HTTP uncommitted it.

Save request cap is2MiB; submission/decision cap8KiB; all JSON uses canonical depth/container/duplicate-key validation. The separate response guard caps serialized JSON at3MiB without changing native preview's64KiB boundary. Existing service methods retain their old model return types and immediate postcommit checks. New `*_for_delivery` returns a private nontransferable exact pending reference; route serializes once, then calls `finalize_delivery` to consume the original exact checkpoint and recheck session/epoch before sending. No new deadline or grant is minted. Failure discards the pending reference. ASGI guards cover expiry before start/body handoff; already handed-off bytes cannot be recalled.

## Reproducible inert test fixture

Use the maintained Python3.12 environment, a **new dedicated UUID-named `analysis_fixture_*` database** on the explicitly approved local fixture server, and `ANALYSIS_TEST_DB_ACK=fixture-only`. Do not point these tests at customer data, the neutral `postgres` seed, or another runner's database. Database creation/migration belongs to the fixture operator; the HTTP app never does it.

```powershell
# Set ANALYSIS_TEST_DSN to that new synthetic fixture DB, not a production DSN.
$env:ANALYSIS_TEST_DB_ACK = 'fixture-only'
& apps/backend/.venv/Scripts/python.exe -m unittest tests.test_malware_analysis_review_http_protocol tests.test_malware_analysis_review_http -v
```

`ReviewHTTPPostgresTests.setUp` composes the existing session/custody fixtures without inheriting/collecting their tests. It provisions a new scope, current rights/controls and actual captured inert UTF8 text, creates the sample/unit, produces a valid manual draft skeleton and keeps its case/unit/evidence IDs in `f.h.scope`, `content` and `evidence`. A synthetic locally signed identity drives the existing login/session flow over in-process HTTPS ASGI. Separate analyst/reviewer subjects use actual persisted browser sessions and current PG grants. This is test identity input, not a production IdP fallback or owner runtime credential.

The test performs the five-route sequence and independently reads the immutable snapshot/retention/audit results from its dedicated DB. Negative cases cover stale pins/idempotency, self-review, revoked source and metadata/rejection recovery, logout/grant mutation **during serialization**, one-use pending identity/thread/copy/reentry/discard, original deadlines across connection return and cancellation while the actual worker remains active. Pure tests cover bounded parsing/raw ASGI and pre-body expiry. Read fixture logs as bounded component evidence; no live provider, IDA, Codex, malware, installed service or enterprise release is qualified by these tests.

## Current schema and qualification checkpoint

This boundary requires the **current schema22**, including accepted ADR41's additive SQL022 custody revocation barrier. A privileged offline fixture/deployment operator applies and verifies the registered migration before opening the restricted request/owner connections. The HTTP app does not migrate, provision roles or weaken preflight. Historical schema21 owner/runtime/bundle receipts do not qualify the current deployment: regenerate/pin reviewed bundles and requalify exact schema22 privilege/runtime behavior. SQL001–021 stay immutable.

SQL022 adds captured evidence `deletion_epoch` and `custody_revision` changes to the existing workspace revocation epoch. The actual regression mutates only those lifecycle fields during review JSON serialization while availability stays unchanged, observes exactly one workspace epoch increment and verifies that the existing pending delivery checkpoint withholds content. No-op and rollback semantics, workspace-first SHARE/UPDATE contention, and an actual schema21→22 owner-preflight upgrade are separately covered. This closes the reproduced deletion-only200 response gap; legacy receipts and clock-only checks were insufficient.

Recorded bounded evidence at this source checkpoint (overlapping suites, not additive coverage):

- Pure protocol/ASGI plus existing HTTP/native pure regressions:55/55, zero failures/errors/skips; independent55/55 also passed.
- Actual schema22 source-revocation/manual-review/owner-role suite:40/40; independent focused5/5; old review/session/browser/evidence/native/ACK compatibility:111/111 in606.813s, unchanged frozen HTTP/service/test source hashes, zero failures/errors/skips.
- Final source-revocation fixture cleanup rerun:3/3 with clean process completion. The root source-revocation wrapper composes an unrun async fixture by redirecting its `addCleanup` to the running parent **before setup**, so synchronous session/custody cleanup callbacks belong to the active runner. Calling the unrun `IsolatedAsyncioTestCase.doCleanups` directly would silently lose cleanup through its uninitialized runner. The actual parent-owned cleanup probe confirmed the exact new inert temporary root no longer exists.

These are focused component and compatibility results. They do not certify a live IdP, installed private owner, public enterprise UI, provider/IDA/Codex, final output history, full foundation profile or release. Source hashes and machine-local evidence are in ignored `review-http-pure55.json`, `review-http-old-regressions.json`, `custody-revocation22-fixed.json`, `custody-revocation22-independent5.json` and `custody-revocation22-cleanup3.json` under `.verification/malware-analysis/`. The broader W00–W14 scope remains unchanged.
