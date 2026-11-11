import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { waitForFonts } from './helpers.js';

const PAGES = [
  ['/ingresar', 'Ingresar'],
  ['/crear-cuenta', 'Crear cuenta'],
];
const WIDTHS = [320, 768, 1440];

const runningAnimations = (page) =>
  page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length);

test.describe('ingresar y crear cuenta: formulario y panel de agenda', () => {
  test('en 320, 768 y 1440 px no hay desborde, axe da 0 violaciones y el panel es decorativo', async ({ page }) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      for (const [path, heading] of PAGES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
        await waitForFonts(page);
        const where = `${path} a ${width}px`;

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `desborde en ${where}`).toBeLessThanOrEqual(0);

        // El panel se ve, pero no existe para lectores de pantalla ni para el teclado.
        const panel = page.locator('.auth-panel');
        await expect(panel).toBeVisible();
        await expect(panel).toHaveAttribute('aria-hidden', 'true');
        expect(await panel.locator('a, button, input, [tabindex]').count(), `foco en el panel, ${where}`).toBe(0);

        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
          .analyze();
        expect(
          results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
          `violaciones en ${where}`,
        ).toEqual([]);
      }
    }
  });

  test('en celular y tablet el formulario va primero y el panel es una franja baja', async ({ page }) => {
    for (const width of [320, 768]) {
      await page.setViewportSize({ width, height: 800 });
      for (const [path] of PAGES) {
        await page.goto(path);
        const form = await page.locator('form').boundingBox();
        const panel = await page.locator('.auth-panel').boundingBox();
        expect(panel.y, `${path} a ${width}px`).toBeGreaterThanOrEqual(form.y + form.height);
        expect(panel.height, `${path} a ${width}px`).toBeLessThan(200);
        expect(Math.round(panel.width)).toBe(width);
      }
    }
  });

  test('en escritorio el formulario y el panel van lado a lado', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [path] of PAGES) {
      await page.goto(path);
      const form = await page.locator('form').boundingBox();
      const panel = await page.locator('.auth-panel').boundingBox();
      expect(panel.x, path).toBeGreaterThanOrEqual(form.x + form.width);
      expect(panel.height, path).toBeGreaterThanOrEqual(900);
      // El formulario arranca en la misma vertical que la marca del encabezado.
      const brand = await page.locator('.brand').boundingBox();
      expect(Math.abs(form.x - brand.x), path).toBeLessThanOrEqual(1);
    }
  });

  test('la agenda se anima en escritorio, termina sola y queda quieta', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/ingresar');
    await expect(page.locator('.auth-panel')).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
    // Dura menos de cinco segundos: no necesita control de pausa (WCAG 2.2.2).
    await expect.poll(() => runningAnimations(page), { timeout: 5_000 }).toBe(0);
    await expect(page.locator('.agenda__taken').first()).toHaveCSS('opacity', '1');
  });

  test('con "reducir movimiento" o en celular la agenda no se anima', async ({ browser }) => {
    const reduced = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
    const mobile = await browser.newContext({ viewport: { width: 320, height: 800 } });
    for (const context of [reduced, mobile]) {
      const page = await context.newPage();
      for (const [path] of PAGES) {
        await page.goto(path);
        await expect(page.locator('.auth-panel')).toBeVisible();
        expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
        await expect(page.locator('.agenda__taken').first()).toHaveCSS('opacity', '1');
      }
      await context.close();
    }
  });
});
