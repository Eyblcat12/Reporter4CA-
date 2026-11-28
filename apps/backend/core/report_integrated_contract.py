"""Dependency-neutral inert inputs for the explicitly opted-in FULL renderer.

No DTO field grants authority. Every use reconstructs original canonical sources.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class IntegratedFullRenderPlan:
    context_json: str
    binding_json: str
    snapshot_json: str
    association_records_json: str
    template_bytes: bytes
    template_sha256: str
    title: str
    organization: str
    assessment_date: str
    metadata_json: str = "{}"
    contract_version: str = "integrated-full-v1"
