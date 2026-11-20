import { expect, test } from '@playwright/test';

const CLOUD_ORIGIN = 'http://127.0.0.1:8080';

test('offline guest mode fires zero cloud requests and stays functional when cloud API is unavailable', async ({
  page,
}) => {
  const cloudRequests: string[] = [];
  await page.route(`${CLOUD_ORIGIN}/**`, (route) => {
    cloudRequests.push(route.request().url());
    return route.abort('connectionrefused');
  });

  await page.goto('/');
  // Pure offline guest usage fires zero cloud requests automatically.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  expect(cloudRequests).toEqual([]);

  // Opening Cloud account checks status explicitly and reports unavailable without breaking local work.
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('cloud-api-status')).toHaveText('Unavailable');
  await expect(dialog.getByTestId('cloud-account-alert')).toContainText('offline');
  await expect(dialog.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close account', exact: true }).click();
  await expect(dialog).not.toBeVisible();
});

test('verified authenticated state renders only after /api/v1/me succeeds, never uploads notebooks, and supports explicit sign-out', async ({
  page,
}) => {
  let signedIn = false;
  const cloudCalls: Array<{ method: string; path: string; body: string | null }> = [];

  await page.route(`${CLOUD_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    cloudCalls.push({ method: req.method(), path: url.pathname, body: req.postData() });
    const corsHeaders = {
      'Access-Control-Allow-Origin': 'http://127.0.0.1:5173',
      'Access-Control-Allow-Credentials': 'true',
      'Content-Type': 'application/json',
    };

    if (url.pathname === '/api/v1/health') {
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          ok: true,
          status: 'healthy',
          apiVersion: 'v1',
          protocolVersion: 1,
          capabilities: {
            googleAuth: 'configured',
            neonPostgres: 'configured',
            cloudAccounts: 'configured',
            cloudSync: 'not_implemented',
          },
        }),
      });
    }

    if (url.pathname === '/api/v1/me') {
      if (!signedIn) {
        return route.fulfill({
          status: 401,
          headers: corsHeaders,
          body: JSON.stringify({ ok: false, error: 'UNAUTHENTICATED' }),
        });
      }
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          ok: true,
          user: {
            id: 'user-verified-001',
            displayName: 'Ada Researcher',
            email: 'ada@example.edu',
            avatarUrl: null,
            provider: 'google',
          },
          session: { expiresAt: '2026-11-27T00:00:00.000Z' },
        }),
      });
    }

    if (url.pathname === '/api/v1/auth/logout' && req.method() === 'POST') {
      signedIn = false;
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        body: JSON.stringify({ ok: true, signedOut: true, revoked: true }),
      });
    }

    return route.abort();
  });

  await page.goto('/');
  // Create a local notebook to prove signing in never uploads notebook content.
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Private local note');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');

  // Open Cloud Account while signed out -> Sign in with Google is enabled, workspace stays Local guest.
  await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cloud account' });
  await expect(dialog.getByTestId('cloud-workspace-mode')).toHaveText('Local guest (offline-first)');
  await expect(dialog.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeEnabled();

  // Simulate server-verified session becoming active and checking status -> verified profile renders.
  signedIn = true;
  await dialog.getByRole('button', { name: 'Check status', exact: true }).click();
  await expect(dialog.getByTestId('cloud-workspace-mode')).toHaveText('Signed in (Google)');
  await expect(dialog.getByRole('region', { name: 'Verified cloud profile' })).toContainText(
    'Ada Researcher',
  );
  await expect(dialog.getByTestId('cloud-sync-status')).toContainText('Unavailable');

  // Explicit Sign out calls POST /api/v1/auth/logout and returns to local guest mode.
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(dialog.getByTestId('cloud-workspace-mode')).toHaveText('Local guest (offline-first)');
  await expect(dialog.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeEnabled();

  // Zero notebook content was ever sent to the Cloud API.
  for (const call of cloudCalls) {
    expect(call.body).toBeNull();
    expect(['/api/v1/health', '/api/v1/me', '/api/v1/auth/logout']).toContain(call.path);
  }
});

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ] as const) {
    test(`cloud account dialog responsive bounds (${theme} ${width}x${height})`, async ({
      page,
    }) => {
      await page.route(`${CLOUD_ORIGIN}/**`, (route) => route.abort('connectionrefused'));
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');

      await page.getByRole('button', { name: 'Cloud account · local guest', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Cloud account' });
      await expect(dialog).toBeVisible();
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
    });
  }
}
