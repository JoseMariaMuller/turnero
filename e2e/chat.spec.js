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

  test('Escape cierra el panel y devuelve el foco al botón', async ({ page }) => {
    const panel = await openAssistant(page, BARBERIA);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page.getByRole('button', { name: 'Preguntale al asistente' })).toBeFocused();
  });
});
