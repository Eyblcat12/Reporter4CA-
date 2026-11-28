# ADR45 — retained offline VT selection fixture

The isolated enterprise factory can now opt into a complete synthetic browser
sequence: inspect retained manual VT export → explicitly choose occurrences →
proposed1.1 draft → submit → independent human approval. This is a backend fixture
checkpoint. The production desktop UI/listener and case/import provisioning remain
separate work; no feature is mounted in the legacy application.

## Trusted setup

Use the session/case/evidence pre-provisioning from MANUAL_REVIEW_FIXTURE.md and
the actual manual provider-export capture from OFFLINE_VT_INSPECTION_FIXTURE.md.
Configure reviewed rights/retention, a sample-subject unit, an analyst and a
separate reviewer. Add OfflineSelectionHTTPDependencies(the_same_store) explicitly
to create_app alongside ReviewHTTPDependencies and OfflineProviderHTTPDependencies.
All three require the exact same provisioned ScopedEvidenceStore object. Enabling
inspection alone never enables writes. The current backend requires schema23.
No API key, live provider, executable sample, IDA/VM or deployed service is involved.

## Observable browser sequence

1. Obtain an actual current browser session with the configured identity flow.
2. GET /cases/{case_id}/analysis-units/{unit_id}/evidence/{evidence_id}/offline-vt-preview.
   The source must be captured manual provider_export JSON bound to the DB sample.
   Acquisition remains unverified and provider identity does not prove execution.
3. Build the strict command in malware-analysis-plan/OFFLINE_VT_SELECTION.md from
   the returned source_binding and preview. Select explicit typed observation
   indices and exact pointer capsules, with human role/disposition. Nonneutral
   judgments require explicit inference/hypothesis rationale. No submitted original,
   canonical, principal, policy, source URL or raw bytes are accepted.
4. POST that command to the corresponding /offline-vt-selections path with current
   session/CSRF/Origin, canonical X-Request-ID and Idempotency-Key. The service
   reparses actual current retained bytes, checks every exact scalar and all source
   rights/retention, then atomically saves a proposed draft and receipt. Base0
   supports English/Vietnamese neutral boilerplate; append requires pinned1.1 and
   preserves old content/language. Other bootstrap languages fail explicitly.
5. GET the returned draft, inspect its exact content and current sources, submit
   its pinned digests to /submissions and obtain a different authorized reviewer's
   /decisions acceptance. Self-review is denied. Snapshot UUID/digest is immutable.

There is no automatic malware verdict or approval. Engine/category/count context
cannot automatically become a C2/malicious role. No1.1 rendering, final report
insertion or old ACK/grant reuse is enabled by a successful selection or approval.

## Retry and limits

Same-key retries recheck current input/base and the exact stored RESULT draft's
full source dependencies and historical retention. Later revisions or changed live
aliases do not replace result truth. Valid URL unit/evidence identity is committed
with the full command digest inside the server request identity. A key moved to a
different valid unit conflicts; a stored receipt is never authorization.

Maximum command and full canonical draft are2MiB, each persisted collection1000,
observable original4096 UTF8 bytes and exact pointer2048 bytes. Generated context
citations/claims count toward those limits; selecting1000 origins can overflow a
collection once context is added. Failure is atomic, with no truncation, implicit
splitting or partial insertion. A preview may contain more rows than one draft.
Current large-source/many-citation latency qualification is pending ADR46 batch
validation; source/parser upper bounds are not a measured throughput guarantee.

A failed postcommit response may leave one safely committed draft; an exact fresh
retry can recover its receipt under current authorization. Revocation during
serialization withholds private bytes. Actual physical storage/integrity failure
returns503, while current custody tombstone/permission denial remains403. No path,
raw report, secret or driver text appears in the public error.

## Evidence

Implementation/test details and initial failed-before reproductions are in
malware-analysis-plan/IMPLEMENTATION_EVIDENCE.md. Tests use new UUID synthetic PG
fixtures only. Run the registered enterprise/foundation profiles for their full
scope; focused checkpoint tests and collection counts do not prove those aggregate
profiles, actual IdP/Windows service/FLAREVM, UI or full W00–W14/MVP readiness.
