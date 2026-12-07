import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';

const VIEWPORTS = [
  { name: 'mobile-360x800', width: 360, height: 800 },
  { name: 'mobile-390x844', width: 390, height: 844 },
  { name: 'tablet-768x1024', width: 768, height: 1024 },
  { name: 'laptop-1366x768', width: 1366, height: 768 },
  { name: 'desktop-1440x900', width: 1440, height: 900 },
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
      seriousOrCritical.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => ({ html: n.html, summary: n.failureSummary })),
      })),
      null,
      2
    )}`
  ).toEqual([]);
}

test.describe('MediMate Complete Multi-Device UI & Accessibility Suite', () => {
  test.beforeAll(async () => {
    await ensureDir(SCREENSHOT_DIR);
  });

  for (const vp of VIEWPORTS) {
    test(`Landing page (/welcome) on ${vp.name}`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/welcome');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await assertNoHorizontalOverflow(page);
      await assertNoSeriousAxeViolations(page, `landing-${vp.name}`);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `landing-${vp.name}.png`),
        fullPage: true,
      });
      expect(pageErrors).toEqual([]);
    });

    test(`Login screen (/login) on ${vp.name}`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');
      await expect(page.getByRole('button', { name: /Try Older Adult Demo/i })).toBeVisible();

      await assertNoHorizontalOverflow(page);
      await assertMinTouchTargets(page, [
        'button:has-text("Try Older Adult Demo")',
        'button:has-text("Try Caregiver Demo")',
      ]);
      await assertNoSeriousAxeViolations(page, `login-${vp.name}`);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `login-${vp.name}.png`),
        fullPage: true,
      });
      expect(pageErrors).toEqual([]);
    });

    test(`Patient Today view (/app/today) on ${vp.name}`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');
      await page.getByRole('button', { name: /Try Older Adult Demo/i }).click();
      await page.waitForURL('**/app/today');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await assertNoHorizontalOverflow(page);
      await assertMinTouchTargets(page, [
        'button:has-text("Voice Assist")',
        'button:has-text("Read Next")',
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

    test(`Caregiver Dashboard (/app/caregiver) on ${vp.name}`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');
      await page.getByRole('button', { name: /Try Caregiver Demo/i }).click();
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

  for (const vp of [VIEWPORTS[0], VIEWPORTS[3]]) {
    test(`All Patient & Caregiver modals fit viewport and pass axe on ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');
      await page.getByRole('button', { name: /Try Older Adult Demo/i }).click();
      await page.waitForURL('**/app/today');

      // 1. Need Help? modal + Escape focus return
      const helpBtn = page.getByRole('button', { name: /^Help$/i });
      await helpBtn.click();
      const helpDialog = page.getByRole('dialog', { name: /Need Help/i });
      await expect(helpDialog).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await assertNoSeriousAxeViolations(page, `modal-help-${vp.name}`);
      await page.keyboard.press('Escape');
      await expect(helpDialog).toBeHidden();
      await expect(helpBtn).toBeFocused();

      // 2. Family & Care Circle modal
      const familyBtn = page.getByRole('button', { name: /Family Circle/i });
      await familyBtn.click();
      const familyDialog = page.getByRole('dialog', { name: /Family & Care Circle/i });
      await expect(familyDialog).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await assertNoSeriousAxeViolations(page, `modal-family-${vp.name}`);
      await page.keyboard.press('Escape');
      await expect(familyDialog).toBeHidden();

      // 3. Add Medication modal
      await page.getByRole('button', { name: 'Add Med', exact: true }).click();
      const addMedDialog = page.getByRole('dialog', { name: /Add Medication/i });
      await expect(addMedDialog).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await assertNoSeriousAxeViolations(page, `modal-add-med-${vp.name}`);
      await page.keyboard.press('Escape');
      await expect(addMedDialog).toBeHidden();

      // 4. Settings modal
      await page.locator('button[aria-label*="Settings"]').first().click();
      const settingsDialog = page.getByRole('dialog', { name: /Settings/i });
      await expect(settingsDialog).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await assertNoSeriousAxeViolations(page, `modal-settings-${vp.name}`);
      await page.keyboard.press('Escape');
      await expect(settingsDialog).toBeHidden();
    });

    test(`Dark mode theme toggle & full dark-mode axe check on ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login');
      await page.getByRole('button', { name: /Try Older Adult Demo/i }).click();
      await page.waitForURL('**/app/today');

      // Open Settings and select Dark theme
      await page.locator('button[aria-label*="Settings"]').first().click();
      const settingsDialog = page.getByRole('dialog', { name: /Settings/i });
      await expect(settingsDialog).toBeVisible();
      await settingsDialog.getByRole('button', { name: 'Dark', exact: true }).click();
      await expect(page.locator('html')).toHaveClass(/dark/);
      await page.keyboard.press('Escape');
      await expect(settingsDialog).toBeHidden();

      // Trigger Voice Assist feedback banner in Dark mode and verify contrast
      await page.getByRole('button', { name: /Read Next/i }).click();
      await expect(page.getByTestId('voice-feedback-banner')).toBeVisible();
      await assertNoHorizontalOverflow(page);
      await assertNoSeriousAxeViolations(page, `dark-patient-${vp.name}`);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `dark-patient-${vp.name}.png`),
        fullPage: true,
      });
    });
  }
});
