import { expect, test } from '@playwright/test';
import { PASSWORD, openDay, signUp, slot } from './helpers.js';

async function login(page, email, password = PASSWORD) {
  await page.goto('/ingresar');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
}

test.describe('revocación inmediata de la sesión', () => {
  test('cerrar sesión en un dispositivo no interrumpe al otro: renueva solo y reserva', async ({ browser }) => {
    const [phoneCtx, laptopCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [phone, laptop] = await Promise.all([phoneCtx.newPage(), laptopCtx.newPage()]);

    const email = await signUp(phone, 'Dos Pantallas');
    await login(laptop, email);
    await openDay(laptop, 10);
    await slot(laptop, '12:00').click();
    await expect(laptop.getByRole('button', { name: 'Reservar turno' })).toBeVisible();

    // El celular cierra sesión: el access token que la laptop tiene en memoria deja de servir ya.
    await phone.getByRole('button', { name: 'Salir' }).click();
    await expect(phone.getByRole('link', { name: 'Ingresar' })).toBeVisible();

    // La laptop no recargó. Su pedido recibe 401, renueva con su propia cookie y reserva igual.
    const revoked = laptop.waitForResponse((res) => res.url().endsWith('/api/bookings') && res.status() === 401);
    const renewed = laptop.waitForResponse((res) => res.url().endsWith('/api/auth/refresh') && res.status() === 200);
    await laptop.getByRole('button', { name: 'Reservar turno' }).click();
    expect((await (await revoked).json()).error.code).toBe('SESSION_REVOKED');
    await renewed;
    await expect(laptop.getByText(/^Turno reservado/)).toBeVisible();
    await expect(laptop.getByRole('button', { name: 'Salir' })).toBeVisible();

    await Promise.all([phoneCtx.close(), laptopCtx.close()]);
  });

  test('tras cambiar la contraseña, el otro dispositivo queda afuera en su próximo pedido, sin recargar', async ({
    browser,
  }) => {
    const [phoneCtx, laptopCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [phone, laptop] = await Promise.all([phoneCtx.newPage(), laptopCtx.newPage()]);

    const email = await signUp(phone, 'Clave Nueva');
    await login(laptop, email);
    await openDay(laptop, 10);
    await slot(laptop, '14:00').click();
    await expect(laptop.getByRole('button', { name: 'Reservar turno' })).toBeVisible();

    await phone.getByRole('link', { name: 'Mi cuenta' }).click();
    await phone.getByLabel('Contraseña actual').fill(PASSWORD);
    await phone.getByLabel('Contraseña nueva').fill('clave-e2e-rotada-4');
    await phone.getByRole('button', { name: 'Cambiar contraseña' }).click();
    await expect(phone.getByText(/^Contraseña cambiada/)).toBeVisible();

    // Antes de este cambio, la laptop habría podido reservar hasta 15 minutos más.
    await laptop.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(laptop).toHaveURL(/\/ingresar\?volver=/);
    await expect(laptop.getByRole('link', { name: 'Ingresar', exact: true })).toBeVisible();
    await expect(laptop.getByRole('button', { name: 'Salir' })).toHaveCount(0);

    // El horario quedó libre: nadie lo reservó.
    await openDay(phone, 10);
    await expect(slot(phone, '14:00')).toContainText('Libre');

    await Promise.all([phoneCtx.close(), laptopCtx.close()]);
  });
});
