import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';
import { OFFLINE_STORAGE_KEY, prepareOfflineSelection } from './offline-vt-protocol.js';

vi.mock('./offline-vt-protocol.js', async (load) => ({
  ...(await load()),
  parseOfflinePreview: (raw) => ({ preview: raw }),
  prepareOfflineSelection: vi.fn(),
}));

const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const origin = 'https://workspace.test';
const scope = { workspace_id: id(1), customer_id: id(2), case_id: id(3) };
const sha = 'a'.repeat(64);
const sample = {
  sample_id: id(4),
  sha256: sha,
  size_bytes_decimal: null,
  name: null,
  identity_status: 'user_asserted',
};
const unit = {
  analysis_unit_id: id(5),
  primary_sample_id: sample.sample_id,
  primary_sample: sample,
  subject_kind: 'sample',
};
const evidence = [6, 7].map((n) => ({
  evidence_id: id(n),
  capture_id: id(n + 10),
  artifact_sha256: sha,
  envelope_digest: sha,
  artifact_size_bytes_decimal: '100',
  source_name: 'Synthetic VT export',
  source_type: 'manual_import',
  manual_origin: 'provider_export',
  media_type: 'application/json',
  subject_sha256: sha,
  recorded_availability: 'available',
  custody_revision_decimal: '1',
  deletion_epoch_decimal: '0',
  expires_at: null,
}));
const pending = {
  contract_version: OFFLINE_STORAGE_KEY,
  ...scope,
  origin,
  principal_id: id(8),
  analysis_unit_id: unit.analysis_unit_id,
  evidence_id: evidence[0].evidence_id,
  source_pin: {
    inspection_contract_version: 'offline-vt-inspection-v1',
    capture_id: evidence[0].capture_id,
    artifact_sha256: sha,
    artifact_size_bytes: '100',
    envelope_digest: sha,
    custody_revision: '1',
    deletion_epoch: '0',
    primary_sample_id: sample.sample_id,
    parser_version: 'vt-v3-file-offline-v1',
    digest_profile: 'reporter-offline-preview-exact-json-v1',
    preview_digest: sha,
  },
  base: { revision: '0', draft_id: null, draft_digest: null, evidence_set_digest: null },
  initial_language: 'en',
  selected_count: 1,
  body_sha256: sha,
  selection_digest: sha,
  request_id: id(20),
  idempotency_key: id(21),
};
const response = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const scoped = (contract_version, items, extra = {}) => ({
  contract_version,
  scope,
  items,
  next_after: null,
  ...extra,
});
const active = [];
afterEach(() => {
  active.splice(0).forEach((controller) => controller.dispose());
  vi.resetAllMocks();
});

async function setup() {
  const storage = new Map();
  let csrf = 'a'.repeat(43);
  let person = id(8);
  const transport = {
    preview: () => response('private source literal'),
    post: () => response(null, 403),
  };
  const fetcher = vi.fn(async (path) => {
    if (path === '/workspace/context')
      return response({
        contract_version: 'report-workspace-ui-context-v1',
        workspace_id: scope.workspace_id,
      });
    if (path === '/session')
      return response({
        principal_id: person,
        session_id: id(9),
        generation: 1,
        authenticated_until: '2030-01-01T00:00:00Z',
      });
    if (path.startsWith('/workspace/')) {
      const profiles = path.includes('case-start-profiles');
      return response({
        contract_version: 'case-workspace-page-v1',
        kind: profiles ? 'profiles' : 'cases',
        items: profiles
          ? []
          : [
              {
                case_id: scope.case_id,
                customer_id: scope.customer_id,
                customer_name: 'Customer',
                title: 'Case',
                state: 'open',
              },
            ],
        next_after: null,
      });
    }
    if (path.includes('/subjects/')) {
      const kind = path.includes('/samples') ? 'samples' : 'analysis-units';
      return response(
        scoped('case-subject-page-v1', kind === 'samples' ? [sample] : [unit], { kind }),
      );
    }
    if (path.includes('/evidence/custody'))
      return response(scoped('case-evidence-custody-page-v1', evidence));
    if (path.includes('/evidence/manual-bases'))
      return response(scoped('case-manual-bases-page-v1', []));
    if (path.includes('/drafts/index')) return response(scoped('case-draft-index-page-v1', []));
    if (path.endsWith('/offline-vt-preview')) return transport.preview();
    if (path.endsWith('/offline-vt-selections')) return transport.post();
    throw new Error('Unexpected workspace request');
  });
  const controller = createWorkspaceController({
    fetcher,
    origin,
    events: null,
    cookie: () => '__Host-analysis_csrf=' + csrf,
    now: () => Date.parse('2026-11-06T00:00:00Z'),
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  active.push(controller);
  await controller.connect();
  await controller.select(controller.getSnapshot().cases.items[0]);
  controller.selectUnit(controller.getSnapshot().subjects.units.items[0]);
  controller.selectEvidence(controller.getSnapshot().evidence.items[0]);
  return {
    controller,
    transport,
    storage,
    postCount: () =>
      fetcher.mock.calls.filter(([path]) => path.endsWith('/offline-vt-selections')).length,
    setCookie: () => {
      csrf = 'b'.repeat(43);
    },
    changePerson: () => {
      person = id(10);
    },
  };
}

describe('offline workspace integration boundaries', () => {
  it('drops a preview response for a different selected evidence row', async () => {
    const { controller, transport } = await setup();
    expect(controller.getSnapshot().offlinePreview.status).toBe('idle');
    let finish;
    transport.preview = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const loading = controller.loadOfflinePreview();
    controller.selectEvidence(controller.getSnapshot().evidence.items[1]);
    finish(response('late private literal'));
    await loading;
    expect(controller.getSnapshot().offlinePreview).toEqual({
      status: 'idle',
      value: null,
      error: '',
    });
  });

  it.each([403, 404, 409])(
    'keeps only bodyless recovery after server status %s',
    async (status) => {
      const h = await setup();
      h.transport.post = () => response(null, status);
      await h.controller.loadOfflinePreview();
      expect(h.controller.getSnapshot().offlinePreview.status).toBe('ready');
      prepareOfflineSelection.mockResolvedValue({ pending, body: '{"private":"assessment"}' });
      await h.controller.createOfflineSelection({});
      expect(h.postCount()).toBe(1);
      expect(h.controller.getSnapshot()).toMatchObject({
        offlinePreview: { status: 'unavailable', value: null },
        offlinePending: pending,
      });
      expect(h.storage.get(OFFLINE_STORAGE_KEY)).toBe(JSON.stringify(pending));
      await h.controller.replayOfflineSelection({});
      expect(h.postCount()).toBe(1);
      h.changePerson();
      h.setCookie();
      await h.controller.connect();
      expect(h.controller.getSnapshot().offlinePending).toBeNull();
      expect(h.storage.has(OFFLINE_STORAGE_KEY)).toBe(false);
    },
  );

  it('does not store or send a command prepared across a cookie rotation', async () => {
    const h = await setup();
    await h.controller.loadOfflinePreview();
    let finish;
    prepareOfflineSelection.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const sending = h.controller.createOfflineSelection({});
    h.setCookie();
    finish({ pending, body: '{}' });
    await sending;
    expect(h.postCount()).toBe(0);
    expect(h.storage.has(OFFLINE_STORAGE_KEY)).toBe(false);
    expect(h.controller.getSnapshot()).toMatchObject({
      auth: 'expired',
      offlinePreview: { status: 'idle', value: null },
    });
  });
});
