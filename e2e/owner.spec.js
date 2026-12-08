import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signUp, slot, waitForFonts } from './helpers.js';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];

/** Crea un negocio abierto todos los días y devuelve su nombre. */
async function openBusiness(page) {
  const name = `Taller Panel ${Date.now()}`;
  await page.getByLabel('Nombre del negocio').fill(name);
  for (const day of ['Sábado', 'Domingo']) await page.getByLabel(day).check();
  await page.getByRole('button', { name: 'Abrir agenda' }).click();
  await expect(page.getByRole('heading', { name: `Agenda de ${name}` })).toBeVisible();
  return name;
}

test.describe('panel del dueño', () => {
  test('bloquea y desbloquea un horario, y el cliente lo ve en vivo', async ({ browser }) => {
    const [ownerCtx, customerCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [owner, customer] = await Promise.all([ownerCtx.newPage(), customerCtx.newPage()]);

    await signUp(owner, 'Dueño', { owner: true });
    const name = await openBusiness(owner);
    await owner.getByRole('navigation', { name: 'Día de la agenda' }).getByRole('button').nth(1).click();

    await customer.goto('/');
    await customer.getByRole('link', { name: new RegExp(name) }).click();
    await customer.getByRole('navigation', { name: 'Elegí el día' }).getByRole('button').nth(1).click();
    await expect(customer.getByText('En vivo')).toBeVisible();
    await expect(slot(customer, '11:00')).toContainText('Libre');

    const horarios = owner.getByRole('region', { name: 'Horarios del día' });
    await slot(horarios, '11:00').click();
    await expect(owner.getByRole('status')).toContainText('Bloqueaste las 11:00');
    await expect(slot(horarios, '11:00')).toHaveAttribute('aria-pressed', 'true');
    await expect(slot(customer, '11:00')).toContainText('Ocupado');

    await slot(horarios, '11:00').click();
    await expect(owner.getByRole('status')).toContainText('Las 11:00 vuelven a estar disponibles');
    await expect(slot(customer, '11:00')).toContainText('Libre');

    await Promise.all([ownerCtx.close(), customerCtx.close()]);
  });

  test('la semana muestra los turnos de cada día y abre el día elegido', async ({ browser }) => {
    const [ownerCtx, customerCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [owner, customer] = await Promise.all([ownerCtx.newPage(), customerCtx.newPage()]);

    await signUp(owner, 'Dueña', { owner: true });
    const name = await openBusiness(owner);

    await signUp(customer, 'Lucía');
    await customer.goto('/');
    await customer.getByRole('link', { name: new RegExp(name) }).click();
    await customer.getByRole('navigation', { name: 'Elegí el día' }).getByRole('button').nth(2).click();
    await slot(customer, '10:00').click();
    await customer.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(customer.getByText(/^Turno reservado/)).toBeVisible();

    await owner.getByRole('button', { name: 'Semana' }).click();
    await expect(owner.getByText('Próximos 7 días: 1 turno reservado')).toBeVisible();
    await expect(owner.locator('.week__bookings')).toContainText('10:00 Lucía');
    await waitForFonts(owner);
    const week = await new AxeBuilder({ page: owner }).withTags(WCAG).analyze();
    expect(week.violations.map((v) => v.id)).toEqual([]);

    const dayWithBooking = owner.locator('.week > li').filter({ hasText: 'Lucía' });
    await dayWithBooking.getByRole('button', { name: 'Ver el día' }).click();
    await expect(owner.getByText('1 turno reservado')).toBeVisible();
    await expect(slot(owner.getByRole('region', { name: 'Horarios del día' }), '10:00')).toContainText('Reservado');

    await expect(owner.getByRole('region', { name: 'Conversaciones con el asistente' })).toContainText('Hoy');
    await Promise.all([ownerCtx.close(), customerCtx.close()]);
  });
});
