"""Dependency-neutral inert exact-plan observation; never render/export authority."""

from dataclasses import dataclass


@dataclass(frozen=True)
class IntegratedExactRenderPlan:
    content_json: str
    template_bytes: bytes
    template_sha256: str
    report_type: str
    contract_version: str = "integrated-exact-render-plan-v2"
