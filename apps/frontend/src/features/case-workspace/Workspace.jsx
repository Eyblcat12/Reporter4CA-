import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { reportWorkspaceRecoveryBlocks, strictJSON } from './protocol.js';
import { SubjectPanel } from './SubjectPanel.jsx';
import { EvidencePanel } from './EvidencePanel.jsx';
import { ManualEvidencePanel } from './ManualEvidencePanel.jsx';
import { DraftPanel } from './DraftPanel.jsx';
import { ReviewActions } from './ReviewActions.jsx';
import { OfflineVtPanel } from './OfflineVtPanel.jsx';
import { ManualDraftPanel } from './ManualDraftPanel.jsx';
import { ApprovedAnalysisPanel } from './ApprovedAnalysisPanel.jsx';
import { ReportContextPanel } from './ReportContextPanel.jsx';
import { ReportAssociationPanel } from './ReportAssociationPanel.jsx';
import { ReportBindingPanel } from './ReportBindingPanel.jsx';
import { ReportCandidatePanel } from './ReportCandidatePanel.jsx';
import { ReportExportPanel } from './ReportExportPanel.jsx';

function Pagination({ kind, value, controller }) {
  return (
    <nav className="pagination" aria-label={kind === 'cases' ? 'Case pages' : 'Profile pages'}>
      <span>Page {value.history.length + 1} · up to 25 rows</span>
      <button
        type="button"
        disabled={value.status !== 'ready' || !value.history.length}
        onClick={() => controller.previous(kind)}
      >
        Previous
      </button>
      <button
        type="button"
        disabled={value.status !== 'ready' || !value.next_after}
        onClick={() => controller.next(kind)}
      >
        Next
      </button>
    </nav>
  );
}
function ListState({ kind, value, controller }) {
  if (value.status === 'loading') return <p role="status">Loading {kind}…</p>;
  if (value.status === 'error')
    return (
      <div role="alert">
        <p>{value.error}</p>
        <button type="button" onClick={() => controller.refresh(kind)}>
          Retry {kind}
        </button>
      </div>
    );
  if (value.status === 'ready' && !value.items.length)
    return (
      <p>
        {kind === 'cases'
          ? 'No readable cases on this page.'
          : 'No granted creation profiles on this page. You can still select readable cases.'}
      </p>
    );
  return null;
}
export function Workspace({ controller }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const identity = useRef({ principal: null, auth: null, epoch: 0 });
  if (
    (state.auth === 'signing-out' && identity.current.auth !== 'signing-out') ||
    (state.auth === 'ready' && state.session?.principal_id !== identity.current.principal)
  ) {
    identity.current.epoch++;
  }
  if (state.auth === 'ready') identity.current.principal = state.session?.principal_id;
  identity.current.auth = state.auth;
  useEffect(() => {
    controller.connect();
  }, [controller]);
  return React.createElement(WorkspaceView, { key: identity.current.epoch, controller, state });
}
function WorkspaceView({ controller, state }) {
  const [theme, setTheme] = useState('light'),
    [filter, setFilter] = useState(''),
    [grant, setGrant] = useState(''),
    [title, setTitle] = useState(''),
    [confirmSubjectDiscard, setConfirmSubjectDiscard] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const ready = state.auth === 'ready';
  const authoringBlocked =
    reportWorkspaceRecoveryBlocks(state) ||
    !!state.authoringPending ||
    (state.authoringRecovery != null && state.authoringRecovery !== 'ready');
  const offlineBlocked =
    authoringBlocked ||
    !!state.offlinePending ||
    (state.offlineRecovery != null && state.offlineRecovery !== 'ready');
  const newCommandBlocked =
    offlineBlocked ||
    !!state.pending ||
    !!state.subjectPending ||
    !!state.manualPending ||
    !!state.reviewPending ||
    (state.reviewRecovery != null && state.reviewRecovery !== 'ready') ||
    (state.manualRecovery != null && state.manualRecovery !== 'ready') ||
    state.sending ||
    state.recovery !== 'ready' ||
    state.subjectRecovery !== 'ready';
  const profile = state.profiles.items.find((item) => item.grant_id === grant);
  const rows = state.cases.items.filter((row) =>
    `${row.title} ${row.customer_name}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  const pendingCommand = state.pending ? strictJSON(state.pending.body, 16384) : null;
  return (
    <>
      <a className="skip" href="#main">
        Skip to workspace
      </a>
      <header className="top">
        <a className="brand" href="/workspace">
          Reporter <span>Case workspace</span>
        </a>
        <div className="actions">
          <button type="button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
            {theme === 'light' ? 'Dark theme' : 'Light theme'}
          </button>
          <button
            type="button"
            disabled={state.sending || state.auth === 'signing-out'}
            onClick={() => controller.logout()}
          >
            Sign out
          </button>
        </div>
      </header>
      <main id="main">
        <div className="heading">
          <div>
            <p className="eyebrow">Investigation workspace</p>
            <h1>Không gian case</h1>
            <p>Chọn case được cấp quyền, hoặc tạo case từ profile hiện hành.</p>
          </div>
          <span className="session">
            {ready
              ? 'Signed in'
              : state.auth === 'loading'
                ? 'Checking session…'
                : 'Sign-in required'}
          </span>
        </div>
        <ol className="steps" aria-label="Workflow">
          <li aria-current="step">1 · Chọn case</li>
          <li>2 · Phân tích</li>
          <li>3 · Báo cáo</li>
        </ol>
        <div className="feedback" aria-live="polite" role="status">
          {state.message}
        </div>
        {state.error && (
          <p className="error" role="alert">
            {state.error}
          </p>
        )}
        {!ready && (
          <section className="panel auth" aria-labelledby="session-heading">
            <h2 id="session-heading">Workspace session</h2>
            <p>
              {state.auth === 'loading'
                ? 'Verifying workspace and current session…'
                : 'Sign in through your organization to view cases and creation profiles.'}
            </p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={['loading', 'signing-in', 'signing-out'].includes(state.auth)}
                onClick={() => controller.login()}
              >
                {state.auth === 'signing-in' ? 'Opening sign-in…' : 'Sign in'}
              </button>
              <button
                type="button"
                disabled={['loading', 'signing-in', 'signing-out'].includes(state.auth)}
                onClick={() => controller.connect()}
              >
                Reconnect session
              </button>
            </div>
          </section>
        )}
        {ready &&
          (state.recovery === 'unavailable' ||
            (!state.selected && state.subjectRecovery === 'unavailable')) && (
            <section className="recovery" aria-labelledby="storage-heading">
              <h2 id="storage-heading">Recovery storage is unavailable</h2>
              <p>
                The original command remains unchanged. Recheck storage before creation or replay.
              </p>
              <button type="button" disabled={state.sending} onClick={() => controller.connect()}>
                Recheck recovery storage
              </button>
            </section>
          )}
        {ready && !state.selected && state.subjectPending && (
          <section className="recovery" aria-labelledby="unselected-subject-recovery">
            <h2 id="unselected-subject-recovery">Subject command awaiting confirmation</h2>
            <p>
              Saved command for original case{' '}
              <span className="id">{state.subjectPending.case_id}</span>. Replay uses its original
              body and keys.
            </p>
            <button
              type="button"
              disabled={
                state.sending ||
                state.subjectRecovery !== 'ready' ||
                offlineBlocked ||
                !!state.reviewPending ||
                (state.reviewRecovery != null && state.reviewRecovery !== 'ready')
              }
              onClick={() => controller.replaySubject()}
            >
              Replay saved subject command
            </button>
            <button
              type="button"
              disabled={state.sending}
              onClick={() => setConfirmSubjectDiscard(true)}
            >
              Discard saved subject command
            </button>
            {confirmSubjectDiscard && (
              <div>
                <p>Removing local recovery cannot undo a possibly committed server operation.</p>
                <button
                  type="button"
                  disabled={state.sending}
                  onClick={() => {
                    setConfirmSubjectDiscard(false);
                    controller.discardSubject();
                  }}
                >
                  Confirm discard subject recovery
                </button>
                <button type="button" onClick={() => setConfirmSubjectDiscard(false)}>
                  Keep saved subject command
                </button>
              </div>
            )}
          </section>
        )}
        {ready && (
          <div className="layout">
            <div>
              <section className="panel" aria-labelledby="cases-heading">
                <div className="panel-heading">
                  <h2 id="cases-heading">Case có quyền xem</h2>
                  <button
                    type="button"
                    disabled={state.cases.status === 'loading'}
                    onClick={() => controller.refresh('cases')}
                  >
                    Refresh cases
                  </button>
                </div>
                <label htmlFor="case-filter">Filter current page</label>
                <input
                  id="case-filter"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="Case title or customer"
                />
                <ListState kind="cases" value={state.cases} controller={controller} />
                {state.cases.status === 'ready' &&
                  !!state.cases.items.length &&
                  (rows.length ? (
                    <div className="table-scroll">
                      <table>
                        <caption className="sr-only">
                          Readable cases on the current authorized page
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">Case</th>
                            <th scope="col">Khách hàng</th>
                            <th scope="col">Trạng thái</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => (
                            <tr
                              key={row.case_id}
                              aria-selected={state.selected?.case_id === row.case_id}
                            >
                              <td>
                                <button
                                  type="button"
                                  className="case-open"
                                  disabled={state.sending}
                                  onClick={() => controller.select(row)}
                                >
                                  {row.title}
                                </button>
                                <span className="id">{row.case_id}</span>
                              </td>
                              <td>{row.customer_name}</td>
                              <td>{row.state === 'open' ? 'Open' : 'Archived'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p>No matches on this page. Change the filter or page.</p>
                  ))}
                <Pagination kind="cases" value={state.cases} controller={controller} />
              </section>
              <section className="panel details" aria-labelledby="detail-heading">
                <h2 id="detail-heading">Case đã chọn</h2>
                {state.selected ? (
                  <>
                    <h3>{state.selected.title}</h3>
                    <dl>
                      <dt>Khách hàng</dt>
                      <dd>{state.selected.customer_name}</dd>
                      <dt>Case ID</dt>
                      <dd>{state.selected.case_id}</dd>
                      {state.selected.created ? (
                        <>
                          <dt>Creation</dt>
                          <dd>Confirmed by server receipt</dd>
                          <dt>Profile</dt>
                          <dd>
                            {state.selected.profile_id} · v{state.selected.profile_version}
                          </dd>
                        </>
                      ) : (
                        <>
                          <dt>Trạng thái</dt>
                          <dd>{state.selected.state === 'open' ? 'Open' : 'Archived'}</dd>
                        </>
                      )}
                    </dl>
                    <p>
                      Select a subject and evidence, or open a recorded draft for review. Use the
                      VirusTotal panel to choose observations from a retained provider export.
                    </p>
                  </>
                ) : (
                  <p>Chọn một case để xem thông tin.</p>
                )}
              </section>
              <ManualEvidencePanel controller={controller} state={state} />
              {state.selected && (
                <SubjectPanel
                  key={`${state.session?.principal_id}:${state.selected.case_id}`}
                  controller={controller}
                  state={state}
                />
              )}
              {state.selected && (
                <EvidencePanel
                  key={`evidence:${state.session?.principal_id}:${state.selected.case_id}`}
                  controller={controller}
                  state={state}
                />
              )}
              {state.selected && (
                <DraftPanel
                  key={`drafts:${state.session?.principal_id}:${state.selected.case_id}`}
                  controller={controller}
                  state={state}
                />
              )}
              <ManualDraftPanel controller={controller} state={state} />
              <OfflineVtPanel controller={controller} state={state} />
              <ReviewActions
                key={`review:${state.session?.principal_id}:${state.selected?.case_id}:${state.drafts?.selected?.draft_id}:${state.draftDetail?.status}:${state.draftDetail?.mode}:${state.draftDetail?.value?.state}`}
                controller={controller}
                state={state}
              />
              {state.selected && (
                <ApprovedAnalysisPanel
                  key={`approved:${state.session?.principal_id}:${state.selected.case_id}`}
                  controller={controller}
                  state={state}
                />
              )}
              <ReportContextPanel controller={controller} state={state} />
              <ReportAssociationPanel controller={controller} state={state} />
              <ReportBindingPanel controller={controller} state={state} />
              <ReportCandidatePanel controller={controller} state={state} />
              <ReportExportPanel controller={controller} state={state} />
            </div>
            <aside className="panel" aria-labelledby="create-heading">
              <h2 id="create-heading">Tạo case mới</h2>
              <ListState kind="profiles" value={state.profiles} controller={controller} />
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!newCommandBlocked && profile && title.trim())
                    controller.create(profile, title);
                }}
              >
                <label htmlFor="profile">Granted customer / profile</label>
                <select
                  id="profile"
                  value={grant}
                  disabled={newCommandBlocked || state.profiles.status !== 'ready'}
                  onChange={(event) => setGrant(event.target.value)}
                  required
                >
                  <option value="">Choose a granted profile</option>
                  {state.profiles.items.map((item) => (
                    <option key={item.grant_id} value={item.grant_id}>
                      {item.customer_name} · {item.profile_id} · v{item.profile_version}
                    </option>
                  ))}
                </select>
                {profile && (
                  <dl className="pins">
                    <dt>Profile pin</dt>
                    <dd>
                      {profile.profile_id} · v{profile.profile_version}
                    </dd>
                    <dt>SHA-256</dt>
                    <dd>{profile.profile_digest}</dd>
                  </dl>
                )}
                <Pagination kind="profiles" value={state.profiles} controller={controller} />
                <label htmlFor="case-title">Tên case</label>
                <input
                  id="case-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={2048}
                  required
                  disabled={newCommandBlocked}
                />
                <p className="muted">
                  The server checks the current profile and your authority when creating the case.
                </p>
                <button
                  className="primary"
                  type="submit"
                  disabled={!profile || !title.trim() || newCommandBlocked}
                >
                  Tạo case
                </button>
              </form>
              {state.pending && (
                <section className="recovery" aria-labelledby="recovery-heading">
                  <h3 id="recovery-heading">Creation awaiting confirmation</h3>
                  <p>{pendingCommand.title}</p>
                  <p>
                    {state.pending.customer_name} · {pendingCommand.profile_id} · v
                    {pendingCommand.profile_version}
                  </p>
                  <p>
                    The saved command is frozen. Replay sends the same body, request ID and
                    idempotency key.
                  </p>
                  <button
                    type="button"
                    className="primary"
                    disabled={state.sending || offlineBlocked || state.recovery !== 'ready'}
                    onClick={() => controller.replay()}
                  >
                    {state.sending ? 'Waiting for confirmation…' : 'Replay saved command'}
                  </button>
                </section>
              )}
            </aside>
          </div>
        )}
      </main>
      <footer>Reporter · Case access and creation are checked by the server.</footer>
    </>
  );
}
