import { expect } from '@playwright/test';

export const PASSWORD = 'clave-e2e-segura-1';
export const CANCHA = '/n/la-redonda-futbol-5';

let sequence = 0;

/** Email único por corrida: los tests se pueden repetir contra el mismo servidor. */
export function uniqueEmail(name) {
  sequence += 1;
  const local = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${local}-${Date.now()}-${sequence}@e2e.test`;
}

/** Crea una cuenta desde la interfaz, como lo haría una persona. */
export async function signUp(page, name, { owner = false } = {}) {
  const email = uniqueEmail(name);
  await page.goto('/crear-cuenta');
  if (owner) await page.getByLabel('Tengo un negocio y quiero dar turnos').check();
  await page.getByLabel('Nombre').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
  return email;
}

/** Abre la cancha de muestra en el día número `dayIndex` de la agenda (0 = hoy) y espera el canal en vivo. */
export async function openDay(page, dayIndex) {
  await page.goto(CANCHA);
  await page.getByRole('navigation', { name: 'Elegí el día' }).getByRole('button').nth(dayIndex).click();
  await expect(page).toHaveURL(/dia=\d{4}-\d{2}-\d{2}/);
  await expect(page.getByText('En vivo')).toBeVisible();
  await expect(page.locator('.board[aria-busy="false"]')).toBeVisible();
}

/** Link del último mail enviado a esa dirección cuyo asunto contiene `subject` (bandeja de desarrollo). */
export async function linkFromMail(request, to, subject) {
  let link = null;
  await expect
    .poll(async () => {
      const res = await request.get(`/api/dev/mailbox?to=${encodeURIComponent(to)}`);
      const { messages } = await res.json();
      link = messages.find((message) => message.subject.includes(subject))?.text.match(/https?:\/\/\S+/)?.[0] ?? null;
      return link;
    })
    .not.toBeNull();
  return new URL(link).pathname + new URL(link).search;
}

export const slot = (page, time) => page.getByRole('button', { name: new RegExp(`^${time}`) });

export async function waitForFonts(page) {
  await page.evaluate(() => document.fonts.ready);
}
