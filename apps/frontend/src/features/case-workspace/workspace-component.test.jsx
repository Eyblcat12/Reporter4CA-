import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { Workspace } from './Workspace.jsx';
afterEach(cleanup);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const malicious = '<img src=x onerror=alert(1)>';
const profile = {
  grant_id: id(1),
  customer_id: id(2),
  customer_name: 'Customer',
  profile_id: 'profile',
  profile_version: 1,
  profile_digest: 'a'.repeat(64),
};
const row = {
  case_id: id(4),
  customer_id: id(2),
  customer_name: 'Customer',
  title: malicious,
  state: 'open',
};
function setup(selected = null, overrides = {}) {
  const state = {
    auth: 'ready',
    recovery: 'ready',
    sending: false,
    message: '',
    error: '',
    pending: null,
    selected,
    cases: { items: [row], status: 'ready', next_after: null, history: [] },
    profiles: { items: [profile], status: 'ready', next_after: id(1), history: [] },
    ...overrides,
  };
  const controller = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    connect: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
    previous: vi.fn(),
    next: vi.fn(),
    select: vi.fn(),
    create: vi.fn(),
    replay: vi.fn(),
  };
  const view = render(React.createElement(Workspace, { controller }));
  return { controller, ...view };
}
describe('workspace rendering', () => {
  it('renders untrusted case titles as text, without creating markup', () => {
    const { container } = setup();
    expect(screen.getByRole('button', { name: malicious })).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });
  it('profile pagination inside a completed creation form does not submit a case', () => {
    const { controller } = setup();
    fireEvent.change(screen.getByLabelText('Granted customer / profile'), {
      target: { value: profile.grant_id },
    });
    fireEvent.change(screen.getByLabelText('Tên case'), { target: { value: 'Title' } });
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Profile pages' })).getByRole('button', {
        name: 'Next',
      }),
    );
    expect(controller.next).toHaveBeenCalledWith('profiles');
    expect(controller.create).not.toHaveBeenCalled();
  });
  it('shows selected receipt details without invented counts', () => {
    setup({
      case_id: id(8),
      customer_id: id(2),
      customer_name: 'Customer',
      title: 'Created title',
      created: true,
      profile_id: 'profile',
      profile_version: 1,
      profile_digest: 'a'.repeat(64),
    });
    const details = screen.getByRole('region', { name: 'Case đã chọn' });
    expect(within(details).getByText('Created title')).toBeTruthy();
    expect(within(details).getByText('Confirmed by server receipt')).toBeTruthy();
    expect(details.textContent).not.toMatch(/\b\d+\s+(sources|reports|files|artifacts)\b/i);
  });
});

it('offers a storage recheck that preserves the pending command and performs no mutation', () => {
  const pending = {
    body: JSON.stringify({ title: 'Saved title', profile_id: 'profile', profile_version: 1 }),
    customer_name: 'Customer',
  };
  const { controller } = setup(null, { recovery: 'unavailable', pending });
  controller.connect.mockClear();
  expect(screen.getByText('Saved title')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Recheck recovery storage' }));
  expect(controller.connect).toHaveBeenCalledOnce();
  expect(controller.create).not.toHaveBeenCalled();
  expect(controller.replay).not.toHaveBeenCalled();
  expect(screen.getByText('Saved title')).toBeTruthy();
});
