import { expect, test } from '@playwright/test';

/**
 * CLOUD-00D + WEB-014 Private Sharing & Membership E2E tests.
 *
 * NOTE: These Playwright tests run against mocked Cloud API responses via `page.route`
 * to deterministically verify multi-user UI flows, fragment token hygiene, confirmations,
 * keyboard focus, error handling, and responsive light/dark layouts. They do NOT touch
 * live Neon PostgreSQL or execute database migrations.
 */

const CLOUD_ORIGIN = 'http://127.0.0.1:8080';
const MOCK_INVITE_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const MOCK_EXPIRED_TOKEN = 'ZzYyXxWwVvUuTtSsRrQqPpOoNnMmLlKkJjIiHhGgFf';

function corsHeaders(origin: string) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

test('owner private sharing workflow (mocked API): My cloud notebooks vs Shared with me, invite creation, copy, revoke, member role update, and member removal', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

  const ownedId = '11111111-1111-4111-8111-111111111111';
  const sharedId = '22222222-2222-4222-8222-222222222222';
  const bobMembershipId = '33333333-3333-4333-8333-333333333333';
  const inviteId = '44444444-4444-4444-8444-444444444444';

  let members = [
    {
      membershipId: '00000000-0000-4000-8000-000000000001',
      userId: 'user-alice',
      displayName: 'Alice Noether',
      role: 'owner',
      isOwner: true,
      isCurrentUser: true,
      createdAt: '2026-11-20T10:00:00.000Z',
    },
    {
      membershipId: bobMembershipId,
      userId: 'user-bob',
      displayName: 'Bob Galois',
      role: 'editor',
      isOwner: false,
      isCurrentUser: false,
      createdAt: '2026-11-21T09:00:00.000Z',
    },
  ];

  let invitations: Array<{
    id: string;
    notebookId: string;
    targetRole: 'editor' | 'viewer';
    status: 'pending' | 'accepted' | 'expired' | 'revoked';
    createdAt: string;
    expiresAt: string;
    acceptedAt: string | null;
    revokedAt: string | null;
    acceptedByDisplayName: string | null;
  }> = [];

  await page.route(`${CLOUD_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const origin = req.headers()['origin'] ?? 'http://127.0.0.1:3007';
    const headers = corsHeaders(origin);

    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers });
    }
    if (url.pathname === '/api/v1/health') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          service: 'mathematical-research-notebook-cloud-api',
          status: 'healthy',
          apiVersion: 'v1',
          protocolVersion: 1,
          notebookSchemaVersion: 2,
          backupSchemaVersion: 2,
          capabilities: {
            googleAuth: 'configured',
            neonPostgres: 'configured',
            cloudAccounts: 'configured',
            cloudNotebooks: 'configured',
            cloudSharing: 'configured',
            cloudSync: 'not_implemented',
            neonObjectStorage: 'not_connected',
            realtimeCollaboration: 'deferred',
            remoteExecution: 'forbidden_local_only',
          },
          timestamp: '2026-11-21T12:00:00.000Z',
        }),
      });
    }
    if (url.pathname === '/api/v1/me') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          user: {
            id: 'user-alice',
            displayName: 'Alice Noether',
            email: 'alice@example.edu',
            avatarUrl: null,
            provider: 'google',
          },
          session: { expiresAt: '2026-11-28T12:00:00.000Z' },
        }),
      });
    }
    if (url.pathname === '/api/v1/notebooks' && req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          notebooks: [
            {
              id: ownedId,
              ownerUserId: 'user-alice',
              title: 'Galois Cohomology Notes',
              schemaVersion: 2,
              metadataRevision: 2,
              documentHeadRevision: 0,
              createdAt: '2026-11-20T10:00:00.000Z',
              updatedAt: '2026-11-21T10:00:00.000Z',
              accessRole: 'owner',
              isOwner: true,
              contentSynced: false,
            },
            {
              id: sharedId,
              ownerUserId: 'user-carol',
              title: 'Category Theory Seminar',
              schemaVersion: 2,
              metadataRevision: 1,
              documentHeadRevision: 0,
              createdAt: '2026-11-20T09:00:00.000Z',
              updatedAt: '2026-11-21T08:00:00.000Z',
              accessRole: 'viewer',
              isOwner: false,
              contentSynced: false,
            },
          ],
          nextCursor: null,
          hasMore: false,
        }),
      });
    }
    if (url.pathname === `/api/v1/notebooks/${ownedId}/members` && req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          notebookId: ownedId,
          currentUserRole: 'owner',
          members,
        }),
      });
    }
    if (url.pathname === `/api/v1/notebooks/${ownedId}/invitations` && req.method() === 'GET') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, notebookId: ownedId, invitations }),
      });
    }
    if (url.pathname === `/api/v1/notebooks/${ownedId}/invitations` && req.method() === 'POST') {
      const payload = JSON.parse(req.postData() ?? '{}') as {
        targetRole: 'editor' | 'viewer';
        expiresInHours: number;
      };
      const inv = {
        id: inviteId,
        notebookId: ownedId,
        targetRole: payload.targetRole,
        status: 'pending' as const,
        createdAt: '2026-11-21T12:00:00.000Z',
        expiresAt: '2026-11-28T12:00:00.000Z',
        acceptedAt: null,
        revokedAt: null,
        acceptedByDisplayName: null,
      };
      invitations = [inv, ...invitations];
      return route.fulfill({
        status: 201,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, invitation: inv, inviteToken: MOCK_INVITE_TOKEN }),
      });
    }
    if (
      url.pathname === `/api/v1/notebooks/${ownedId}/invitations/${inviteId}` &&
      req.method() === 'DELETE'
    ) {
      invitations = invitations.map((i) =>
        i.id === inviteId
          ? { ...i, status: 'revoked' as const, revokedAt: '2026-11-21T12:05:00.000Z' }
          : i,
      );
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, invitation: invitations[0] }),
      });
    }
    if (
      url.pathname === `/api/v1/notebooks/${ownedId}/members/${bobMembershipId}` &&
      req.method() === 'PATCH'
    ) {
      const payload = JSON.parse(req.postData() ?? '{}') as { role: 'editor' | 'viewer' };
      members = members.map((m) =>
        m.membershipId === bobMembershipId ? { ...m, role: payload.role } : m,
      );
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          member: members.find((m) => m.membershipId === bobMembershipId),
        }),
      });
    }
    if (
      url.pathname === `/api/v1/notebooks/${ownedId}/members/${bobMembershipId}` &&
      req.method() === 'DELETE'
    ) {
      members = members.filter((m) => m.membershipId !== bobMembershipId);
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          revokedMembershipId: bobMembershipId,
          revokedAt: '2026-11-21T12:10:00.000Z',
        }),
      });
    }
    return route.fulfill({ status: 404, headers, contentType: 'application/json', body: '{}' });
  });

  await page.goto('/');

  // Local notebook on this device must never show a Share button
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);

  // Open Cloud Account -> Cloud notebooks -> Load cloud notebooks
  await page.getByRole('button', { name: /Cloud account/i }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: /Cloud notebooks/i }).click();
  await dialog.getByRole('button', { name: 'Load cloud notebooks', exact: true }).click();

  // Separate sections: My cloud notebooks vs Shared with me
  const mySection = dialog.getByRole('region', { name: 'My cloud notebooks' });
  const sharedSection = dialog.getByRole('region', { name: 'Shared with me' });
  await expect(mySection).toContainText('Galois Cohomology Notes');
  await expect(sharedSection).toContainText('Category Theory Seminar');

  // Open Share panel for owned notebook
  await mySection.getByRole('button', { name: 'Share', exact: true }).click();
  const sharePanel = dialog.getByTestId('cloud-share-panel');
  await expect(sharePanel).toBeVisible();
  await expect(sharePanel).toContainText('Alice Noether (You)');
  await expect(sharePanel).toContainText('Bob Galois');

  // Create Editor invite expiring in 7 days
  await sharePanel.getByLabel('Role', { exact: true }).selectOption('editor');
  await sharePanel.getByLabel('Expires in', { exact: true }).selectOption('168');
  await sharePanel.getByRole('button', { name: 'Create invite', exact: true }).click();

  const freshInvite = sharePanel.getByTestId('cloud-fresh-invite');
  await expect(freshInvite).toBeVisible();
  const linkVal = await freshInvite.getByLabel('Copyable invitation link').inputValue();
  expect(linkVal).toContain(`/#invite=${MOCK_INVITE_TOKEN}`);
  expect(linkVal).not.toContain('?invite=');

  await freshInvite.getByRole('button', { name: 'Copy invite link', exact: true }).click();
  await expect(freshInvite.getByRole('button', { name: 'Copied link', exact: true })).toBeVisible();

  // Revoke unused pending invitation
  await sharePanel.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(sharePanel.getByTestId('cloud-share-notice')).toContainText(
    'Revoked unused invitation',
  );

  // Change Bob's role from Editor -> Viewer
  await sharePanel.getByLabel('Role for Bob Galois').selectOption('viewer');
  await expect(sharePanel.getByTestId('cloud-share-notice')).toContainText(
    'Updated Bob Galois to Viewer',
  );

  // Remove Bob with deliberate confirmation (Cancel focused first)
  await sharePanel.getByRole('button', { name: 'Remove Bob Galois' }).click();
  const confirmRegion = sharePanel.getByRole('region', { name: 'Confirm removing Bob Galois' });
  await expect(confirmRegion.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await confirmRegion.getByRole('button', { name: 'Remove access', exact: true }).click();
  await expect(sharePanel.getByTestId('cloud-share-notice')).toContainText(
    "Removed Bob Galois's cloud access",
  );
  await expect(
    sharePanel.getByRole('list', { name: 'Active notebook members' }),
  ).not.toContainText('Bob Galois');
});

test('fragment #invite=<token> acceptance, invalid invite rejection, and voluntary Leave flow (mocked API)', async ({
  page,
}) => {
  const sharedNotebookId = '55555555-5555-4555-8555-555555555555';
  let acceptCalls = 0;

  await page.route(`${CLOUD_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const origin = req.headers()['origin'] ?? 'http://127.0.0.1:3007';
    const headers = corsHeaders(origin);

    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/api/v1/health') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          service: 'mathematical-research-notebook-cloud-api',
          status: 'healthy',
          apiVersion: 'v1',
          protocolVersion: 1,
          notebookSchemaVersion: 2,
          backupSchemaVersion: 2,
          capabilities: {
            googleAuth: 'configured',
            neonPostgres: 'configured',
            cloudAccounts: 'configured',
            cloudNotebooks: 'configured',
            cloudSharing: 'configured',
            cloudSync: 'not_implemented',
            neonObjectStorage: 'not_connected',
            realtimeCollaboration: 'deferred',
            remoteExecution: 'forbidden_local_only',
          },
          timestamp: '2026-11-21T12:00:00.000Z',
        }),
      });
    }
    if (url.pathname === '/api/v1/me') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          user: {
            id: 'user-bob',
            displayName: 'Bob Galois',
            email: 'bob@example.edu',
            avatarUrl: null,
            provider: 'google',
          },
          session: { expiresAt: '2026-11-28T12:00:00.000Z' },
        }),
      });
    }
    if (url.pathname === '/api/v1/invitations/accept' && req.method() === 'POST') {
      acceptCalls += 1;
      const body = JSON.parse(req.postData() ?? '{}') as { token?: string };
      if (body.token === MOCK_INVITE_TOKEN) {
        return route.fulfill({
          status: 200,
          headers,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            membershipId: '66666666-6666-4666-8666-666666666666',
            role: 'editor',
            notebook: {
              id: sharedNotebookId,
              ownerUserId: 'user-alice',
              title: 'Topology Research Group',
              schemaVersion: 2,
              metadataRevision: 1,
              documentHeadRevision: 0,
              createdAt: '2026-11-20T10:00:00.000Z',
              updatedAt: '2026-11-21T10:00:00.000Z',
              accessRole: 'editor',
              isOwner: false,
              contentSynced: false,
            },
          }),
        });
      }
      return route.fulfill({
        status: 400,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          error: 'INVITATION_INVALID_OR_EXPIRED',
          message: 'This invitation link or code is invalid or has expired.',
        }),
      });
    }
    if (url.pathname === `/api/v1/notebooks/${sharedNotebookId}/members`) {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          notebookId: sharedNotebookId,
          currentUserRole: 'editor',
          members: [
            {
              membershipId: '00000000-0000-4000-8000-000000000001',
              userId: 'user-alice',
              displayName: 'Alice Noether',
              role: 'owner',
              isOwner: true,
              isCurrentUser: false,
              createdAt: '2026-11-20T10:00:00.000Z',
            },
            {
              membershipId: '66666666-6666-4666-8666-666666666666',
              userId: 'user-bob',
              displayName: 'Bob Galois',
              role: 'editor',
              isOwner: false,
              isCurrentUser: true,
              createdAt: '2026-11-21T12:00:00.000Z',
            },
          ],
        }),
      });
    }
    if (url.pathname === `/api/v1/notebooks/${sharedNotebookId}/leave` && req.method() === 'POST') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          leftNotebookId: sharedNotebookId,
          leftAt: '2026-11-21T12:15:00.000Z',
        }),
      });
    }
    return route.fulfill({ status: 404, headers, contentType: 'application/json', body: '{}' });
  });

  await page.goto(`/#invite=${MOCK_INVITE_TOKEN}`);

  // Token immediately stripped from URL bar; never auto-accepted without deliberate click
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  const acceptCard = dialog.getByTestId('cloud-invite-accept-card');
  await expect(acceptCard).toBeVisible();
  await expect(page).not.toHaveURL(/#invite=/);
  expect(page.url()).not.toContain(MOCK_INVITE_TOKEN);
  expect(acceptCalls).toBe(0);
  await acceptCard.getByRole('button', { name: 'Accept invitation', exact: true }).click();

  await expect(dialog.getByTestId('cloud-nb-notice')).toContainText(
    'Joined "Topology Research Group" as editor',
  );
  const sharedSection = dialog.getByRole('region', { name: 'Shared with me' });
  await expect(sharedSection).toContainText('Topology Research Group');

  // Test manual expired invite code rejection
  await dialog.getByRole('button', { name: 'Accept invite', exact: true }).click();
  await dialog.getByLabel('Paste invite link or code').fill(MOCK_EXPIRED_TOKEN);
  await dialog.getByRole('button', { name: 'Review invite', exact: true }).click();
  await dialog
    .getByTestId('cloud-invite-accept-card')
    .getByRole('button', { name: 'Accept invitation', exact: true })
    .click();
  await expect(dialog.getByTestId('cloud-invite-accept-error')).toContainText(
    'invalid or has expired',
  );
  await dialog
    .getByTestId('cloud-invite-accept-card')
    .getByRole('button', { name: 'Dismiss', exact: true })
    .click();

  // Leave shared notebook with deliberate confirmation
  await sharedSection.getByRole('button', { name: /Access & leave/i }).click();
  const sharePanel = dialog.getByTestId('cloud-share-panel');
  await expect(sharePanel).toContainText('Alice Noether');
  await sharePanel.getByRole('button', { name: 'Leave notebook', exact: true }).click();
  const leaveConfirm = sharePanel.getByRole('region', {
    name: 'Confirm leaving Topology Research Group',
  });
  await expect(leaveConfirm.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await leaveConfirm.getByRole('button', { name: 'Leave notebook', exact: true }).click();

  await expect(dialog.getByTestId('cloud-nb-notice')).toContainText(
    'Left "Topology Research Group"',
  );
  await expect(dialog.getByRole('region', { name: 'Shared with me' })).toHaveCount(0);
});

test('signed-out #invite=<token> strips URL immediately, never persists token to storage, and stays responsive on 360px dark viewport (mocked API)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.route(`${CLOUD_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const origin = req.headers()['origin'] ?? 'http://127.0.0.1:3007';
    const headers = corsHeaders(origin);
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/api/v1/health') {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          service: 'mathematical-research-notebook-cloud-api',
          status: 'healthy',
          apiVersion: 'v1',
          protocolVersion: 1,
          notebookSchemaVersion: 2,
          backupSchemaVersion: 2,
          capabilities: {
            googleAuth: 'configured',
            neonPostgres: 'configured',
            cloudAccounts: 'configured',
            cloudNotebooks: 'configured',
            cloudSharing: 'configured',
            cloudSync: 'not_implemented',
            neonObjectStorage: 'not_connected',
            realtimeCollaboration: 'deferred',
            remoteExecution: 'forbidden_local_only',
          },
          timestamp: '2026-11-21T12:00:00.000Z',
        }),
      });
    }
    return route.fulfill({
      status: 401,
      headers,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: 'UNAUTHENTICATED', message: 'Sign in.' }),
    });
  });

  await page.addInitScript(() => {
    localStorage.setItem('mrn-theme', 'dark');
  });

  await page.goto(`/#invite=${MOCK_INVITE_TOKEN}`);

  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  const acceptCard = dialog.getByTestId('cloud-invite-accept-card');
  await expect(acceptCard).toBeVisible();

  // Fragment cleared immediately; never stored in localStorage or sessionStorage
  await expect(page).not.toHaveURL(/#invite=/);
  expect(page.url()).not.toContain(MOCK_INVITE_TOKEN);
  const leakedToStorage = await page.evaluate((token) => {
    const ls = Object.values(localStorage).join(' ');
    const ss = Object.values(sessionStorage).join(' ');
    return ls.includes(token) || ss.includes(token);
  }, MOCK_INVITE_TOKEN);
  expect(leakedToStorage).toBe(false);

  await expect(acceptCard).toContainText('Sign in with Google');
  await expect(acceptCard).toContainText('never sent to Google');

  // Verify zero horizontal overflow at 360px
  const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);

  // SEC-005: Even malformed/truncated #invite= fragments are stripped promptly from URL history
  await page.goto('/#invite=short-broken');
  await expect(page).not.toHaveURL(/#invite=/);
  expect(page.url()).not.toContain('short-broken');
});
