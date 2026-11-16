import { parseApprovedSnapshotContent, parseApprovedSnapshotPage } from './draft-protocol.js';

export function parseApprovedAnalysisPage(value, scope) {
  return parseApprovedSnapshotPage(value, scope);
}

export async function parseApprovedAnalysisView(raw, scope, selectedRow) {
  const page = parseApprovedSnapshotPage(
    {
      contract_version: 'case-approved-analysis-index-page-v1',
      scope: {
        workspace_id: scope.workspace_id,
        customer_id: scope.customer_id,
        case_id: scope.case_id,
      },
      items: [selectedRow],
      next_after: null,
    },
    scope,
  );
  if (page.items[0].recorded_status !== 'active') throw new Error('Invalid report response.');
  return parseApprovedSnapshotContent(raw, scope, page.items[0]);
}
