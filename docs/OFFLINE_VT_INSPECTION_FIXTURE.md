# Offline VT custody inspector fixture (ADR43)

This opt-in read-only endpoint uses existing pre-provisioned case/sample/unit,
reviewed rights/retention controls and captured inert JSON. It does not create
cases or ingest browser uploads, call VirusTotal, verify sample bytes, edit a
draft, approve an analysis or produce a final report. Legacy desktop main does
not mount it. Production session/IdP, HTTPS ingress and private storage remain
separate qualification gates.

## Trusted setup and assembly

Use current registered schema22; privileged offline migration belongs to the
operator, never an HTTP request. Historical schema21 receipts do not qualify a
current deployment. Provision an actual sample-subject analysis unit, its immutable
case sample identity, current memberships/grants and current source rights plus
raw/derived retention controls and hold state. Capture permitted UTF8 JSON through
PgEvidenceCustody with source_type manual_import and ManualLocator origin
provider_export, application/json, and subject_sha256 matching that selected sample.
The acquisition remains manually supplied and unverified.

```python
from core.malware_analysis.http_boundary import create_app
from core.malware_analysis.http_boundary.dependencies import OfflineProviderHTTPDependencies

app = create_app(
    config=trusted_http_config,
    connection_provider=exclusive_request_connection_provider,
    identity_adapter_factory=request_local_identity_adapters,
    offline_provider_dependencies=OfflineProviderHTTPDependencies(provisioned_evidence_store),
)
```

Omit offline_provider_dependencies to keep the route absent. No listener or
provisioning occurs at construction. Login uses existing actual browser session
flow. GET the exact path below without body/query, range/cache conditionals,
authority overrides or a browser-supplied expected hash:

```text
/cases/{case_id}/analysis-units/{analysis_unit_id}/evidence/{evidence_id}/offline-vt-preview
```

## Data and recovery

The response contains source_binding and the exact-string ADR42 preview. Server
loads scope/unit/sample SHA256 and identity_origin; it binds source capture/raw
hash/size/envelope/custody/deletion revision, collected_at and rights reference.
It does not expose artifact storage refs, filesystem paths, tokens or policy bodies.
Every original occurrence and source pointer remains intact. Provider timestamps
remain distinct from collection time. Unknown completeness, unconfirmed occurrences,
conflicting engine assessments and manual_unverified acquisition stay explicit.
Embedded provider hash mismatch returns an explicit mismatch preview; a captured
source subject missing/different from the chosen sample is rejected before parsing.
A matching hash is not verified sample bytes or proof of compromise.

Current READ+RETAIN_RAW+DERIVE, source retention and actual serialized output-byte
DERIVE/derived-retention limits apply. All processing uses the original bounded
browser authority. Final bytes are serialized under its read locks, then its
single postcommit checkpoint checks current session/epoch. A finite3MiB JSON
response guard retains the original deadline through worker/connection return and
ASGI handoffs. This changes no native64KiB preview guard and cannot recall bytes
already handed off.

Errors:401 identity/expired/stale response;403 authorized source/rights/retention
denial;404 hidden case/unknown unit or evidence;400 unsupported fixed source/subject
or malformed VT format;503 unavailable/storage/integrity/response bound. No source
or driver exception values are returned. GET has no draft/snapshot side effects;
retry is an ordinary fresh-authorized inspection, not a cached rights decision.
Lifecycle writers must use workspace UPDATE first and bounded deadlock recovery.

## Synthetic reproducible qualification

Use maintained Python3.12 and a newly created dedicated analysis_fixture_UUID
PostgreSQL database on the approved local fixture server. Never use customer data,
the postgres seed or another runner's database. Set ANALYSIS_TEST_DSN to that target
and ANALYSIS_TEST_DB_ACK=fixture-only. Trusted test setup captures synthetic manual
VT JSON and drives synthetic signed identity through actual sessions/HTTPS ASGI:

```powershell
& apps/backend/.venv/Scripts/python.exe -m unittest tests.test_malware_analysis_offline_inspection_protocol tests.test_malware_analysis_offline_inspection tests.test_malware_analysis_offline_inspection_review -v
```

Tests cover byte-limit distinction, exact original Unicode/pointers, sample/source
pins, current rights/lifecycle/session changes, lock barriers, expiry, cancellation,
private helper ownership and no draft/approval mutations. Mocked identity is not a
production IdP, ordinary VT account entitlement or live provider proof. Further
case/import APIs, selected draft application with lossless versioned citations,
enterprise React and final reporting remain required work.
