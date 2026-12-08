import { expect, test } from '@playwright/test';
import { CANCHA, signUp } from './helpers.js';

// El servidor de los e2e habla con server/scripts/fake-gemini.js: respuestas deterministas.

const BARBERIA = '/n/barberia-el-gallo';

async function openAssistant(page, path) {
  await page.goto(path);
  await page.getByRole('button', { name: 'Preguntale al asistente' }).click();
  const panel = page.getByRole('region', { name: 'Asistente' });
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel('Tu mensaje')).toBeFocused();
  return panel;
}

async function ask(panel, text) {
  await panel.getByLabel('Tu mensaje').fill(text);
  await panel.getByLabel('Tu mensaje').press('Enter');
}

test.describe('asistente del negocio', () => {
  test('responde precios y dirección con la FAQ del negocio', async ({ page }) => {
    const panel = await openAssistant(page, BARBERIA);

    await ask(panel, '¿Cuánto sale el corte?');
    await expect(panel.getByRole('log')).toContainText('Corte de pelo: $15.000');

    await ask(panel, '¿Dónde quedan?');
    await expect(panel.getByRole('log')).toContainText('Av. Corrientes 5378');
  });

  test('con sesión, confirma el turno propuesto y la agenda lo muestra como propio', async ({ page, browserName }) => {
    await signUp(page, 'Chat');
    const panel = await openAssistant(page, CANCHA);

    await ask(panel, 'Quiero un turno para mañana');
    const confirm = panel.getByRole('button', { name: 'Confirmar turno' });
    await expect(confirm).toBeVisible();
    const when = await panel.locator('.proposal__when').innerText();
    const time = when.split(', ').at(-1);
    if (browserName === 'chromium') await page.screenshot({ path: 'docs/screenshots/flow/04-asistente.png' });

    await confirm.click();
    await expect(panel.getByText('Turno reservado.')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: `Turno reservado` })).toContainText(time);
    await expect(page.getByRole('region', { name: 'Tu turno' })).toContainText(time);
  });

  test('sin sesión, la tarjeta lleva a ingresar y vuelve con el horario elegido', async ({ page }) => {
    const panel = await openAssistant(page, CANCHA);

    await ask(panel, 'Quiero un turno');
    const link = panel.getByRole('link', { name: 'Ingresar para confirmar' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', /\/ingresar\?volver=.*dia%3D\d{4}-\d{2}-\d{2}%26hora%3D\d{2}%3A\d{2}/);
  });

  /** Reserva desde el chat el primer horario libre desde mañana y devuelve su hora. */
  async function bookTomorrow(panel) {
    await ask(panel, 'Quiero un turno para mañana');
    await expect(panel.getByRole('button', { name: 'Confirmar turno' })).toBeVisible();
    const when = await panel.locator('.proposal__when').last().innerText();
    await panel.getByRole('button', { name: 'Confirmar turno' }).click();
    await expect(panel.getByText('Turno reservado.')).toBeVisible();
    return when.split(', ').at(-1);
  }

  test('con sesión, cancela un turno propio desde el chat y la agenda lo libera', async ({ page }) => {
    await signUp(page, 'Cancela');
    const panel = await openAssistant(page, CANCHA);
    const time = await bookTomorrow(panel);
    await expect(page.getByRole('region', { name: 'Tu turno' })).toContainText(time);

    await ask(panel, 'Quiero cancelar mi turno');
    await expect(panel.getByText('Turno para cancelar')).toBeVisible();
    await panel.getByRole('button', { name: 'Cancelar turno' }).click();

    await expect(panel.getByText('Turno cancelado.')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Turno cancelado' })).toContainText(time);
    await expect(page.getByRole('region', { name: 'Tu turno' })).toBeHidden();
  });

  test('con sesión, cambia un turno propio a otro horario', async ({ page }) => {
    await signUp(page, 'Cambia');
    const panel = await openAssistant(page, CANCHA);
    const time = await bookTomorrow(panel);

    await ask(panel, 'Quiero cambiar mi turno');
    await expect(panel.getByText('Cambio de turno')).toBeVisible();
    await expect(panel.locator('.proposal__before').last()).toContainText(time);
    const next = (await panel.locator('.proposal__when').last().innerText()).split(', ').at(-1);
    expect(next).not.toBe(time);
    await panel.getByRole('button', { name: 'Confirmar cambio' }).click();

    await expect(panel.getByText('Turno cambiado.')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Turno cambiado' })).toContainText(next);
    await expect(page.getByRole('region', { name: 'Tu turno' })).toContainText(next);
  });

  test('si el horario pedido está ocupado, ofrece los que quedan libres', async ({ page }) => {
    await signUp(page, 'Ocupado');
    const panel = await openAssistant(page, CANCHA);
    const time = await bookTomorrow(panel);

    await ask(panel, `Quiero un turno mañana a las ${time}`);

    await expect(panel.getByRole('log')).toContainText(/te quedan estos horarios libres/i);
    await expect(panel.getByRole('button', { name: 'Confirmar turno' })).toHaveCount(0);
  });

  test('sin sesión, para cancelar pide ingresar', async ({ page }) => {
    const panel = await openAssistant(page, CANCHA);
    await ask(panel, 'Quiero cancelar mi turno');
    await expect(panel.getByRole('log')).toContainText('tenés que ingresar con tu cuenta');
  });

  test('Escape cierra el panel y devuelve el foco al botón', async ({ page }) => {
    const panel = await openAssistant(page, BARBERIA);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page.getByRole('button', { name: 'Preguntale al asistente' })).toBeFocused();
  });
});
