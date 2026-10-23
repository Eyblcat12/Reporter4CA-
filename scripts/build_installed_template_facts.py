"""Build static-facts release artifact; never invoked from a report request.

Run under the explicitly qualified all-off settings and matching locked runtime.
The printed digest is an observation to review/pin in deployment configuration,
not automatic approval to enable exact admission or export.
"""

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps/backend"))

from core.report_installed_template_facts import package_template_facts
from core.report_template_facts import SETTINGS_PROFILE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="New bundle file; existing files are never overwritten",
    )
    args = parser.parse_args()
    from core.malware_analysis.reporting.integrated_source_catalog_v2 import SOURCE_CATALOG
    from core.report_generator import bundled_template_sources
    from core.report_template_facts_compiler import compile_template_facts

    facts = {}
    for view, path in bundled_template_sources(ROOT / "apps/backend/templates"):
        if view.value in SOURCE_CATALOG:
            facts[view.value] = compile_template_facts(
                path.read_bytes(), view=view.value, settings_profile=SETTINGS_PROFILE
            ).facts
    data = package_template_facts(facts)
    # Complete validation precedes output creation. Never amend existing release bundles.
    with args.output.open("xb") as stream:
        stream.write(data)
    print(
        json.dumps(
            {
                "schema": "installed-report-static-facts-v1",
                "views": sorted(facts),
                "size_bytes": len(data),
                "release_sha256": hashlib.sha256(data).hexdigest(),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
