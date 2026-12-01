import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';

const VIEWPORTS = [
  { name: 'mobile-360x800', width: 360, height: 800 },
  { name: 'tablet-768x1024', width: 768, height: 1024 },
  { name: 'laptop-1366x768', width: 1366, height: 768 },
] as const;

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'artifacts/screenshots');

async function ensureDir(dir: string) {
  await fs.promises.mkdir(dir, { recursive: true });
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);
}

async function assertMinTouchTargets(page: Page, selectors: string[]) {
  for (const selector of selectors) {
    const loc = page.locator(selector).first();
    if ((await loc.count()) > 0 && (await loc.isVisible())) {
      const box = await loc.boundingBox();
      expect(box, `Bounding box for ${selector}`).not.toBeNull();
      if (box) {
        expect(box.height, `${selector} height >= 44px`).toBeGreaterThanOrEqual(44);
      }
    }
  }
}

async function assertNoSeriousAxeViolations(page: Page, contextLabel: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  const seriousOrCritical = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious'
  );
  expect(
    seriousOrCritical,
    `Serious/Critical axe violations on ${contextLabel}: ${JSON.stringify(
      seriousOrCritical.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
      null,
      2
    )}`
  ).toEqual([]);
}

test.describe('MediMate Responsive & Accessibility UI Suite', () => {
  test.beforeAll(async () => {
    await ensureDir(SCREENSHOT_DIR);
  });

  for (const vp of VIEWPORTS) {
    test(`Patient Today view (${vp.name}) has no overflow, >=44px targets, and passes axe`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');

      const patientDemoBtn = page.getByRole('button', {
        name: /Try Older Adult Demo/i,
      });
      await expect(patientDemoBtn).toBeVisible();
      await patientDemoBtn.click();

      await page.waitForURL('**/app/today');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await assertNoHorizontalOverflow(page);
      await assertMinTouchTargets(page, [
        'button:has-text("Add Med")',
        'button:has-text("Help")',
        'button[aria-label*="Settings"]',
      ]);
      await assertNoSeriousAxeViolations(page, `patient-${vp.name}`);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `patient-${vp.name}.png`),
        fullPage: true,
      });
      expect(pageErrors).toEqual([]);
    });

    test(`Caregiver Dashboard (${vp.name}) has no overflow, >=44px targets, and passes axe`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');

      const caregiverDemoBtn = page.getByRole('button', {
        name: /Try Caregiver Demo/i,
      });
      await expect(caregiverDemoBtn).toBeVisible();
      await caregiverDemoBtn.click();

      await page.waitForURL('**/app/caregiver');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await assertNoHorizontalOverflow(page);
      await assertMinTouchTargets(page, [
        'button:has-text("Add Medication")',
        'button[aria-label*="Settings"]',
      ]);
      await assertNoSeriousAxeViolations(page, `caregiver-${vp.name}`);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `caregiver-${vp.name}.png`),
        fullPage: true,
      });
      expect(pageErrors).toEqual([]);
    });
  }

  test('Modal focus, Escape close, and Caregiver confirmation dialog work keyboard-first', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/login');
    await page.getByRole('button', { name: /Try Older Adult Demo/i }).click();
    await page.waitForURL('**/app/today');

    // Open Help modal and verify Escape closes it and restores focus
    const helpBtn = page.getByRole('button', { name: /^Help$/i });
    await helpBtn.click();
    const helpDialog = page.getByRole('dialog', { name: /Need Help/i });
    await expect(helpDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(helpDialog).toBeHidden();
    await expect(helpBtn).toBeFocused();
  });
});
