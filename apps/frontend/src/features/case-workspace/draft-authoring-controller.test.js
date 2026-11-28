import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';
import {
  DRAFT_SAVE_STORAGE_KEY,
  prepareDraftSave,
  draftSaveBody,
} from './draft-authoring-protocol.js';

vi.mock('./draft-authoring-protocol.js', async (load) => ({
  ...(await load()),
  parseCitationSource: (raw) => JSON.parse(raw),
  prepareDraftSave: vi.fn(),
  draftSaveBody: vi.fn(),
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
  contract_version: DRAFT_SAVE_STORAGE_KEY,
  ...scope,
  origin,
  principal_id: id(8),
  analysis_unit_id: unit.analysis_unit_id,
  base: { revision: '0', draft_id: null, draft_digest: null, evidence_set_digest: null },
  initial_language: 'en',
  schema_version: '1.1',
  analysis_revision_decimal: '1',
  draft_digest: sha,
  evidence_set_digest: sha,
  edited_fields: ['summary'],
  source_pins: [],
  body_sha256: sha,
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
const input = {
  confirmed: true,
  initial_language: 'en',
  changes: {
    summary: { text: 'private assessment', claim_ids: ['claim-1'], citation_ids: ['citation-1'] },
  },
};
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
    preview: () => response({ source_pin: { evidence_id: evidence[0].evidence_id } }),
    post: () => response(null, 403),
  };
  const fetcher = vi.fn(async (path, init) => {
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
    if (path.endsWith('/citation-source')) return transport.preview();
    if (path.endsWith('/drafts')) return transport.post(init);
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
    postCount: () => fetcher.mock.calls.filter(([path]) => path.endsWith('/drafts')).length,
    setCookie: () => {
      csrf = 'b'.repeat(43);
    },
    changePerson: () => {
      person = id(10);
    },
  };
}

describe('manual authoring controller boundaries', () => {
  it('accumulates explicitly loaded sources within a unit and clears all on unit refresh', async () => {
    const h = await setup();
    await h.controller.loadAuthoringSource();
    const first = h.controller.getSnapshot().authoringSources[0];
    const epoch = h.controller.getSnapshot().authoringEpoch;
    h.controller.selectEvidence(h.controller.getSnapshot().evidence.items[1]);
    expect(h.controller.getSnapshot().authoringSource.status).toBe('idle');
    expect(h.controller.getSnapshot().authoringSources).toEqual([first]);
    expect(h.controller.getSnapshot().authoringEpoch).toBe(epoch);
    h.transport.preview = () => response({ source_pin: { evidence_id: evidence[1].evidence_id } });
    await h.controller.loadAuthoringSource();
    expect(h.controller.getSnapshot().authoringSources).toHaveLength(2);
    await h.controller.refreshSubjects('analysis-units');
    expect(h.controller.getSnapshot().authoringSources).toEqual([]);
    expect(h.controller.getSnapshot().authoringEpoch).toBeGreaterThan(epoch);
  });

  it('clears source projections and editor state after a known source refusal', async () => {
    const h = await setup();
    await h.controller.loadAuthoringSource();
    const epoch = h.controller.getSnapshot().authoringEpoch;
    h.transport.preview = () => response(null, 403);
    await h.controller.loadAuthoringSource();
    expect(h.controller.getSnapshot()).toMatchObject({
      authoringSources: [],
      authoringSource: { status: 'unavailable', value: null },
    });
    expect(h.controller.getSnapshot().authoringEpoch).toBeGreaterThan(epoch);
  });

  it('preserves the original request after a lost response and clears it only on a verified receipt', async () => {
    const h = await setup();
    await h.controller.loadAuthoringSource();
    prepareDraftSave.mockResolvedValue({ pending, body: '{"private":"original authored body"}' });
    const requests = [];
    const receipt = {
      draft_id: id(23),
      analysis_revision: 1,
      draft_digest: sha,
      evidence_set_digest: sha,
      state: 'proposed',
    };
    h.transport.post = (init) => {
      requests.push({ body: init.body, headers: init.headers });
      if (requests.length === 1) throw new Error('Synthetic response loss');
      return response(receipt);
    };
    const epoch = h.controller.getSnapshot().authoringEpoch;
    await h.controller.createDraftSave(input);
    expect(h.storage.get(DRAFT_SAVE_STORAGE_KEY)).toBe(JSON.stringify(pending));
    expect(h.storage.get(DRAFT_SAVE_STORAGE_KEY)).not.toContain('original authored body');
    expect(h.controller.getSnapshot().authoringEpoch).toBe(epoch);
    draftSaveBody.mockResolvedValue('{"private":"original authored body"}');
    await h.controller.replayDraftSave(input);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(h.storage.has(DRAFT_SAVE_STORAGE_KEY)).toBe(false);
    expect(h.controller.getSnapshot()).toMatchObject({
      authoringPending: null,
      authoringReceipt: { draft_id: id(23), analysis_revision_decimal: '1' },
    });
    expect(h.controller.getSnapshot().authoringEpoch).toBeGreaterThan(epoch);
  });

  it('does not send when the frozen intent cannot be persisted', async () => {
    const h = await setup();
    await h.controller.loadAuthoringSource();
    prepareDraftSave.mockResolvedValue({ pending, body: '{}' });
    const set = h.storage.set.bind(h.storage);
    h.storage.set = (key, value) => {
      if (key === DRAFT_SAVE_STORAGE_KEY) throw new Error('Synthetic storage unavailable');
      return set(key, value);
    };
    await h.controller.createDraftSave(input);
    expect(h.postCount()).toBe(0);
    expect(h.controller.getSnapshot()).toMatchObject({
      authoringPending: pending,
      authoringRecovery: 'unavailable',
    });
  });

  it('does not remove a replaced intent when the server receipt arrives', async () => {
    const h = await setup();
    await h.controller.loadAuthoringSource();
    prepareDraftSave.mockResolvedValue({ pending, body: '{}' });
    const replacement = JSON.stringify({ ...pending, request_id: id(24) });
    h.transport.post = () => {
      h.storage.set(DRAFT_SAVE_STORAGE_KEY, replacement);
      return response({
        draft_id: id(23),
        analysis_revision: 1,
        draft_digest: sha,
        evidence_set_digest: sha,
        state: 'proposed',
      });
    };
    await h.controller.createDraftSave(input);
    expect(h.postCount()).toBe(1);
    expect(h.storage.get(DRAFT_SAVE_STORAGE_KEY)).toBe(replacement);
    expect(h.controller.getSnapshot()).toMatchObject({
      authoringPending: pending,
      authoringReceipt: null,
      authoringRecovery: 'unavailable',
    });
  });

  it('drops a preview response for a different selected evidence row', async () => {
    const { controller, transport } = await setup();
    expect(controller.getSnapshot().authoringSource.status).toBe('idle');
    let finish;
    transport.preview = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const loading = controller.loadAuthoringSource();
    controller.selectEvidence(controller.getSnapshot().evidence.items[1]);
    finish(response('late private literal'));
    await loading;
    expect(controller.getSnapshot().authoringSource).toEqual({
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
      await h.controller.loadAuthoringSource();
      expect(h.controller.getSnapshot().authoringSource.status).toBe('ready');
      prepareDraftSave.mockResolvedValue({ pending, body: '{"private":"assessment"}' });
      await h.controller.createDraftSave(input);
      expect(h.postCount(), h.controller.getSnapshot().error).toBe(1);
      expect(h.controller.getSnapshot()).toMatchObject({
        authoringSource: { status: 'unavailable', value: null },
        authoringPending: pending,
      });
      expect(h.storage.get(DRAFT_SAVE_STORAGE_KEY)).toBe(JSON.stringify(pending));
      draftSaveBody.mockRejectedValueOnce(new Error('Original source data unavailable'));
      await h.controller.replayDraftSave(input);
      expect(h.postCount(), h.controller.getSnapshot().error).toBe(1);
      h.changePerson();
      h.setCookie();
      await h.controller.connect();
      expect(h.controller.getSnapshot().authoringPending).toBeNull();
      expect(h.storage.has(DRAFT_SAVE_STORAGE_KEY)).toBe(false);
    },
  );

  it('does not store or send a command prepared across a cookie rotation', async () => {
    const h = await setup();
    await h.controller.loadAuthoringSource();
    let finish;
    prepareDraftSave.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const sending = h.controller.createDraftSave(input);
    h.setCookie();
    finish({ pending, body: '{}' });
    await sending;
    expect(h.postCount()).toBe(0);
    expect(h.storage.has(DRAFT_SAVE_STORAGE_KEY)).toBe(false);
    expect(h.controller.getSnapshot()).toMatchObject({
      auth: 'expired',
      authoringSource: { status: 'idle', value: null },
    });
  });
});
