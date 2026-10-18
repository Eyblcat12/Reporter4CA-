# ADR44 Stage A — lossless manual review fixture

This checkpoint saves and independently reviews schema1.1 drafts through the
existing opt-in manual-review HTTP routes. Exact observable strings and JSON
pointers stay in five-field ExactUtf8 capsules through storage and approval.
Base64 is an encoding; source access and retention still apply. Every declared
origin must resolve to a string equal to the indicator original in the actual
retained artifact. Context citations do not satisfy an origin requirement.

This first exact-source profile admits captured manual-import JSON only. Source
acquisition is not authenticated provider retrieval and supplies no malware or
execution verdict. All source scope/provenance, current session, READ/DERIVE,
raw/derived retention and postserialization checks remain enforced. Historical1.0
loaders and signed data are unchanged. SQL023 is a forward-only shape guard, not
proof that a normalization result or human conclusion is true.

## Prerequisites and observable sequence

Use the existing isolated factory and pre-provisioning described in
[MANUAL_REVIEW_FIXTURE.md](MANUAL_REVIEW_FIXTURE.md). A known case/sample/unit,
current rights/retention controls, actual inert JSON capture, browser session and
a different authorized human reviewer are required. Case creation, import UI and
real IdP/deployed Windows service qualification are not supplied by this fixture.
Current owner preflight requires exactly schema23; old host receipts do not prove
qualification for this build. Never migrate a seed/customer database for tests.

1. Construct a valid1.1 draft with schema_version="1.1" and
   canonicalization_profile="analysis-nfc-capsules-v1". Each Indicator11 has
   nonempty original_citation_ids, a unique subset of citation_ids, using exact
   JSON-pointer locators; all other canonical sections stay required.
2. POST the normal SaveDraftCommand to /cases/{case_id}/drafts with existing
   session/Origin/CSRF/idempotency protections and exact base revision.
3. GET the returned draft UUID. Its capsules must equal the submitted valid
   capsules and must resolve to the current retained source under custody checks.
4. POST pinned draft/evidence digests to its /submissions route.
5. An authorized reviewer who is not a contributor POSTs acceptance to /decisions.
   Self-review is denied. The receipt identifies the immutable approved snapshot.
6. Read back that exact snapshot through the trusted repository in qualification;
   verify original decoded UTF-8, exact pointer, reviewer and stored body digest.

No automatic preview-to-draft selection is implemented at this checkpoint.
Do not send1.1 to an old renderer/template pack: binding/render/ACK support remains
closed until the separately versioned standalone and integrated stages qualify.
The approved snapshot alone does not fill the final report yet.

## Reproducible test scope

With a reviewed disposable local PostgreSQL fixture and the existing development
and enterprise dependency locks installed, these modules exercise the checkpoint:

- tests.test_malware_analysis_lossless_successor: strict codec/model/dispatch.
- tests.test_malware_analysis_lossless_boundary_contracts: provenance, exact scalar,
  escaped pointers, UTF-8 byte caps, unavailable evidence and mutation isolation.
- tests.test_malware_analysis_lossless_review: actual browser-session/PG review,
  independent approval, source/CSRF denials and restricted SQL shape denials.
- tests.test_malware_analysis_lossless_independent: independent pure and actual SQL
  NULL/parity/forged-original checks.
- tests.test_malware_analysis_owner_role: actual direct owner LOGIN privilege
  matrix and old schema22 rejection followed by migration23/replay.

Use ANALYSIS_TEST_DSN only for an explicitly owned synthetic analysis_fixture
UUID database, ANALYSIS_TEST_DB_ACK=fixture-only, and the explicit local port.
Each fixture validates these boundaries. Do not publish connection strings.
Run the enterprise/foundation profiles for their full advertised scope; focused
checkpoint receipts and collection counts do not mean those aggregate suites pass.

Validation details, failed-before reproductions and frozen hashes are recorded in
[IMPLEMENTATION_EVIDENCE.md](malware-analysis-plan/IMPLEMENTATION_EVIDENCE.md).
