/**
 * Capturas de las pantallas principales en celular y escritorio.
 * SHOT_LABEL elige la carpeta (por defecto "after"): así se guardan el antes y
 * el después de cada ronda de correcciones en docs/screenshots/.
 */
import { expect, test } from '@playwright/test';
import { openDay, signUp, slot, waitForFonts } from './helpers.js';

const LABEL = process.env.SHOT_LABEL ?? 'after';
const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
};

for (const [device, viewport] of Object.entries(VIEWPORTS)) {
  test(`capturas en ${device}`, async ({ browser }) => {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      isMobile: device === 'mobile',
      hasTouch: device === 'mobile',
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const shot = async (name, options = {}) => {
      await waitForFonts(page);
      await page.screenshot({ path: `docs/screenshots/${LABEL}/${device}-${name}.png`, fullPage: true, ...options });
    };

    await page.goto('/');
    await expect(page.getByRole('link', { name: /La Redonda/ })).toBeVisible();
    await shot('1-portada');

    await page.goto('/crear-cuenta');
    await expect(page.getByRole('heading', { name: 'Crear cuenta' })).toBeVisible();
    await shot('2-crear-cuenta');

    // Un rival ocupa un horario para que la grilla muestre todos los estados.
    const rivalContext = await browser.newContext();
    const rival = await rivalContext.newPage();
    await signUp(rival, 'Rival');
    const dayIndex = device === 'mobile' ? 6 : 7;
    await openDay(rival, dayIndex);
    await slot(rival, '11:00').click();
    await rival.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(rival.getByText(/^Turno reservado/)).toBeVisible();
    await rivalContext.close();

    await signUp(page, 'Ana');
    await openDay(page, dayIndex);
    await slot(page, '18:00').click();
    await expect(page.getByRole('button', { name: 'Reservar turno' })).toBeVisible();
    await shot('3-horario-elegido', { fullPage: false });

    await page.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(page.getByText(/^Turno reservado/)).toBeVisible();
    await shot('4-turno-reservado');

    await page.goto('/mis-turnos');
    await expect(page.getByRole('heading', { name: 'Próximos' })).toBeVisible();
    await shot('5-mis-turnos');

    await context.close();
  });
}
