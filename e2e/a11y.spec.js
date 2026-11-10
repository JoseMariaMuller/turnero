import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { CANCHA, PASSWORD, openDay, signUp, slot, uniqueEmail, waitForFonts } from './helpers.js';

/** Avanza con Tab hasta que el foco quede en el elemento indicado (por texto o por locator). */
async function tabTo(page, target, max = 80) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    if (!(target instanceof RegExp)) {
      if (await target.evaluate((el) => el === document.activeElement)) return null;
      continue;
    }
    const pattern = target;
    const name = await page.evaluate(() => {
      const el = document.activeElement;
      return (el?.getAttribute('aria-label') ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
    if (pattern.test(name)) return name;
  }
  throw new Error(`No se llegó con Tab a ${target}`);
}

const focusedText = (page) =>
  page.evaluate(() => (document.activeElement?.textContent ?? '').replace(/\s+/g, ' ').trim());

test.describe('accesibilidad', () => {
  test('se puede reservar un turno usando solo el teclado', async ({ page, request }) => {
    const email = uniqueEmail('teclado');
    const created = await request.post('/api/auth/register', {
      data: { name: 'Teclado', email, password: PASSWORD },
    });
    expect(created.status()).toBe(201);
    await page.context().clearCookies();

    await page.goto('/');
    // El primer Tab muestra el enlace para saltar al contenido.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Saltar al contenido' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Saltar al contenido' })).toBeInViewport();

    await tabTo(page, /^La Redonda Fútbol 5/);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(CANCHA));
    await expect(page.getByText('En vivo')).toBeVisible();

    // Al cambiar de pantalla el foco pasa al contenido nuevo, no queda en la lista anterior.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('contenido');

    // Dos días adelante, para no depender de la hora en que corre el test.
    const days = page.getByRole('navigation', { name: 'Elegí el día' }).getByRole('button');
    await tabTo(page, days.nth(2));
    await page.keyboard.press('Enter');
    await expect(days.nth(2)).toHaveAttribute('aria-current', 'date');

    await tabTo(page, /^21:00/);
    await page.keyboard.press('Space');
    await expect(slot(page, '21:00')).toHaveAttribute('aria-pressed', 'true');

    await tabTo(page, /^Ingresar para reservar$/);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/ingresar/);

    await tabTo(page, page.getByLabel('Email'));
    await expect(page.getByLabel('Email')).toBeFocused();
    await page.keyboard.type(email);
    await page.keyboard.press('Tab');
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');

    // Vuelve al negocio con el horario que había elegido.
    await expect(page).toHaveURL(/hora=21/);
    await expect(slot(page, '21:00')).toHaveAttribute('aria-pressed', 'true');
    await tabTo(page, /^Reservar turno$/);
    await page.keyboard.press('Enter');

    await expect(page.getByText(/^Turno reservado/)).toBeVisible();
    // El foco queda en el resultado, no perdido en el botón que desapareció.
    await expect.poll(() => focusedText(page)).toMatch(/^Turno reservado/);

    // Cancelar también: el foco entra directo al botón de confirmar.
    await tabTo(page, /^Cancelar turno$/);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Sí, cancelar turno' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/^Turno cancelado/)).toBeVisible();
  });

  test('axe no encuentra violaciones WCAG A/AA en las pantallas principales', async ({ page }) => {
    const scan = async (label) => {
      await waitForFonts(page);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      const summary = results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
      expect(summary, `violaciones en ${label}`).toEqual([]);
    };

    await page.goto('/');
    await expect(page.getByRole('link', { name: /La Redonda/ })).toBeVisible();
    await scan('portada');

    await page.goto('/ingresar');
    await page.getByRole('button', { name: 'Ingresar' }).click();
    await expect(page.getByText('Email inválido')).toBeVisible();
    await scan('ingresar con errores');

    await page.goto('/crear-cuenta');
    await expect(page.getByRole('heading', { name: 'Crear cuenta' })).toBeVisible();
    await scan('crear cuenta');

    await page.goto('/no-existe');
    await expect(page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible();
    await scan('404');

    // Con sesión, un horario propio, uno elegido y la barra de reserva a la vista.
    await signUp(page, 'Axe');
    await openDay(page, 4);
    await slot(page, '17:00').click();
    await page.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(page.getByText(/^Turno reservado/)).toBeVisible();
    await scan('negocio con turno propio');

    await openDay(page, 5);
    await slot(page, '17:00').click();
    await expect(page.getByRole('button', { name: 'Reservar turno' })).toBeVisible();
    await scan('negocio con horario elegido');

    await page.goto('/mis-turnos');
    await expect(page.getByRole('heading', { name: 'Próximos' })).toBeVisible();
    await scan('mis turnos');
  });

  test('el panel del negocio no tiene violaciones', async ({ page }) => {
    await signUp(page, 'Dueña', { owner: true });
    await expect(page.getByLabel('Nombre del negocio')).toBeVisible();
    await page.getByLabel('Horario cortado: cierro al mediodía y vuelvo a abrir').check();
    await waitForFonts(page);
    const form = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(form.violations.map((v) => v.id)).toEqual([]);

    await page.getByLabel('Nombre del negocio').fill(`Taller Axe ${Date.now()}`);

    // Un horario cortado mal cargado se explica antes de enviarse.
    await page.getByRole('button', { name: 'Abrir agenda' }).click();
    await expect(page.getByRole('alert')).toContainText('la primera franja tiene que cerrar antes');
    await page.getByLabel('Cierra', { exact: true }).fill('13:00');
    await page.getByRole('button', { name: 'Abrir agenda' }).click();
    await expect(page.getByRole('heading', { name: /^Agenda de/ })).toBeVisible();
    const agenda = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(agenda.violations.map((v) => v.id)).toEqual([]);
  });

  test('no hay scroll horizontal ni contenido cortado entre 320 y 1440 px', async ({ page }) => {
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      for (const path of ['/', CANCHA, '/crear-cuenta']) {
        await page.goto(path);
        await expect(page.locator('h1')).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${path} a ${width}px`).toBeLessThanOrEqual(0);
      }
    }
  });

  test('con "reducir movimiento" la escena queda quieta en su estado final', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto('/');
    const running = await page.evaluate(
      () => document.getAnimations().filter((animation) => animation.playState === 'running').length,
    );
    expect(running).toBe(0);
    await context.close();
  });

  test('la animación de la portada se puede pausar', async ({ page }) => {
    await page.goto('/');
    const running = () =>
      page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length);
    expect(await running()).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Pausar animación' }).click();
    await expect(page.getByRole('button', { name: 'Pausar animación' })).toHaveAttribute('aria-pressed', 'true');
    expect(await running()).toBe(0);
  });
});
