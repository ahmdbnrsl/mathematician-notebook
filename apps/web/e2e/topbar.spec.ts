import {test, expect} from '@playwright/test';

for (const theme of ['light', 'dark'] as const) {
  for (const [width, height] of [[390,844], [768,900], [1024,800], [1440,900]]) {
    test(`functional topbar ${theme} ${width}x${height}`, async ({page}) => {
      await page.setViewportSize({width, height});
      await page.emulateMedia({colorScheme:theme});
      await page.goto('/');
      const agent = page.getByRole('button', {name:'Local agent · unpaired', exact:true});
      const backup = page.getByRole('button', {name:'Backup and restore', exact:true});
      const toggle = page.getByRole('button', {name:/Switch to .* theme/});
      for (const button of [agent, backup, toggle]) {
        await expect(button).toHaveCount(1);
        await expect(button).toBeVisible();
        expect(await button.evaluate(el => !!el.closest('.appbar-actions'))).toBe(true);
      }
      const bounds = await Promise.all([agent.boundingBox(), backup.boundingBox(), toggle.boundingBox()]);
      for (let i=0; i<bounds.length; i++) {
        const b=bounds[i]!;
        expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x+b.width).toBeLessThanOrEqual(width);
        if(i) expect(bounds[i-1]!.x+bounds[i-1]!.width).toBeLessThanOrEqual(b.x+1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await agent.focus();
      await page.keyboard.press('Tab'); await expect(backup).toBeFocused();
      expect(await backup.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none');
      await page.keyboard.press('Enter');
      const dialog=page.getByRole('dialog', {name:'Backup and restore'});
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate(el => el.matches(':modal'))).toBe(true);
      const box=(await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x+box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y+box.height).toBeLessThanOrEqual(height);
      await page.keyboard.press('Escape'); await expect(backup).toBeFocused();
      await agent.focus(); await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', {name:'Local agent connection'})).toBeVisible();
      await expect(page.getByTestId('agent-state')).toHaveText('Not paired');
      await page.getByRole('button', {name:'Close connection', exact:true}).click();
      await expect(agent).toBeFocused();
      await page.screenshot({path:test.info().outputPath('topbar.png')});
    });
  }
}
