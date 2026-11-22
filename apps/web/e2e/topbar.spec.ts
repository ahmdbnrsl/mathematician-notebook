import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [390, 844],
    [768, 900],
    [1024, 800],
    [1440, 900],
  ]) {
    test(`functional shell navigation, tools, and dialogs (${theme} ${width}x${height})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');

      // Navbar toggle, Sigmath brand home button, and Theme toggle fit cleanly inside viewport bounds.
      const sidebarToggle = page.getByRole('button', {
        name: width > 960 ? 'Hide navigation sidebar' : 'Show navigation sidebar',
        exact: true,
      });
      const brandHome = page.getByRole('button', {
        name: 'Sigmath Notebook — Research Home',
        exact: true,
      });
      const themeToggle = page.getByRole('button', { name: /Switch to .* theme/ });

      for (const btn of [sidebarToggle, brandHome, themeToggle]) {
        await expect(btn).toHaveCount(1);
        await expect(btn).toBeVisible();
        const b = (await btn.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(width + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      // On mobile viewports (<= 960px), open the accessible navigation drawer to access sidebar tools.
      if (width <= 960) {
        await sidebarToggle.click();
        await expect(page.getByRole('dialog', { name: 'Application navigation' })).toBeVisible();
      }

      const agent = page.getByRole('button', { name: 'Local agent · unpaired', exact: true });
      const backup = page.getByRole('button', { name: 'Backup and import', exact: true });
      await expect(agent).toBeVisible();
      await expect(backup).toBeVisible();

      // Keyboard Tab from Local Agent to Backup & Import shows visible focus ring.
      await agent.focus();
      await page.keyboard.press('Tab');
      await expect(backup).toBeFocused();
      expect(
        await backup.evaluate((el) => {
          const cs = getComputedStyle(el);
          return cs.outlineStyle !== 'none' || cs.boxShadow !== 'none';
        }),
      ).toBe(true);

      // Open Backup & Import dialog via keyboard Enter, verify modal bounds, Escape closes & restores focus.
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Backup and import' });
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((el) => el.matches(':modal'))).toBe(true);
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      if (width > 960) {
        await expect(backup).toBeFocused();
      }

      // Reopen drawer on mobile if closed, then open Local Agent dialog via keyboard Enter.
      if (width <= 960) {
        await sidebarToggle.click();
      }
      await agent.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Local agent connection' })).toBeVisible();
      await expect(page.getByTestId('agent-state')).toHaveText('Not paired');
      await page.getByRole('button', { name: 'Close connection', exact: true }).click();
      if (width > 960) {
        await expect(agent).toBeFocused();
      }

      await page.screenshot({ path: test.info().outputPath('shell.png') });
    });
  }
}
