import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { PASSWORD, openDay, signUp, slot } from './helpers.js';

const NEW_PASSWORD = 'clave-e2e-renovada-2';

test.describe('mi cuenta', () => {
  test('cambiar la contraseña cierra la sesión del otro dispositivo', async ({ browser }) => {
    const [phoneCtx, laptopCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [phone, laptop] = await Promise.all([phoneCtx.newPage(), laptopCtx.newPage()]);

    const email = await signUp(phone, 'Mora');
    await laptop.goto('/ingresar');
    await laptop.getByLabel('Email').fill(email);
    await laptop.getByLabel('Contraseña').fill(PASSWORD);
    await laptop.getByRole('button', { name: 'Ingresar' }).click();
    await expect(laptop.getByRole('button', { name: 'Salir' })).toBeVisible();

    await phone.getByRole('link', { name: 'Mi cuenta' }).click();
    await expect(phone.getByRole('heading', { name: 'Mi cuenta' })).toBeVisible();

    // La contraseña actual incorrecta se explica en el campo, sin cerrar la sesión.
    await phone.getByLabel('Contraseña actual').fill('no-es-la-clave-1');
    await phone.getByLabel('Contraseña nueva').fill(NEW_PASSWORD);
    await phone.getByRole('button', { name: 'Cambiar contraseña' }).click();
    await expect(phone.getByText('La contraseña actual no es correcta')).toBeVisible();
    const scan = await new AxeBuilder({ page: phone }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(scan.violations.map((v) => v.id)).toEqual([]);

    await phone.getByLabel('Contraseña actual').fill(PASSWORD);
    await phone.getByRole('button', { name: 'Cambiar contraseña' }).click();
    await expect(phone.getByText(/^Contraseña cambiada/)).toBeVisible();

    // Este dispositivo sigue adentro después de recargar...
    await phone.reload();
    await expect(phone.getByRole('button', { name: 'Salir' })).toBeVisible();
    // ...y el otro quedó afuera.
    await laptop.reload();
    await expect(laptop.getByRole('link', { name: 'Ingresar' })).toBeVisible();

    await laptop.goto('/ingresar');
    await laptop.getByLabel('Email').fill(email);
    await laptop.getByLabel('Contraseña').fill(PASSWORD);
    await laptop.getByRole('button', { name: 'Ingresar' }).click();
    await expect(laptop.getByRole('alert')).toContainText('Email o contraseña incorrectos');
    await laptop.getByLabel('Contraseña').fill(NEW_PASSWORD);
    await laptop.getByRole('button', { name: 'Ingresar' }).click();
    await expect(laptop.getByRole('button', { name: 'Salir' })).toBeVisible();

    await Promise.all([phoneCtx.close(), laptopCtx.close()]);
  });

  test('borrar la cuenta libera en vivo el turno que tenía reservado', async ({ browser }) => {
    const [userCtx, viewerCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [user, viewer] = await Promise.all([userCtx.newPage(), viewerCtx.newPage()]);

    const email = await signUp(user, 'Fugaz');
    await openDay(user, 8);
    await slot(user, '15:00').click();
    await user.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(user.getByText(/^Turno reservado/)).toBeVisible();

    await openDay(viewer, 8);
    await expect(slot(viewer, '15:00')).toContainText('Ocupado');

    await user.getByRole('link', { name: 'Mi cuenta' }).click();
    await user.getByRole('button', { name: 'Borrar mi cuenta' }).click();
    await expect(user.getByLabel('Escribí tu contraseña para confirmar')).toBeFocused();
    await user.getByLabel('Escribí tu contraseña para confirmar').fill('no-es-la-clave-1');
    await user.getByRole('button', { name: 'Borrar mi cuenta para siempre' }).click();
    await expect(user.getByText('La contraseña no es correcta')).toBeVisible();

    await user.getByLabel('Escribí tu contraseña para confirmar').fill(PASSWORD);
    await user.getByRole('button', { name: 'Borrar mi cuenta para siempre' }).click();
    await expect(user.getByRole('link', { name: 'Ingresar' })).toBeVisible();

    // Quien miraba el negocio ve el horario libre de nuevo, sin recargar.
    await expect(slot(viewer, '15:00')).toContainText('Libre');

    await user.goto('/ingresar');
    await user.getByLabel('Email').fill(email);
    await user.getByLabel('Contraseña').fill(PASSWORD);
    await user.getByRole('button', { name: 'Ingresar' }).click();
    await expect(user.getByRole('alert')).toContainText('Email o contraseña incorrectos');

    await Promise.all([userCtx.close(), viewerCtx.close()]);
  });
});

test.describe('corte de conexión', () => {
  test('tras perder el canal en vivo, al reconectar la pantalla se pone al día sola', async ({ browser }) => {
    const [viewerCtx, rivalCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [viewer, rival] = await Promise.all([viewerCtx.newPage(), rivalCtx.newPage()]);

    // El test se interpone en el WebSocket de la espectadora para poder cortarlo.
    let down = false;
    const open = new Set();
    await viewer.routeWebSocket(/\/ws$/, (ws) => {
      if (down) {
        ws.close();
        return;
      }
      ws.connectToServer();
      open.add(ws);
    });

    await signUp(rival, 'Rival');
    await Promise.all([openDay(viewer, 9), openDay(rival, 9)]);

    down = true;
    for (const ws of open) await ws.close();
    await expect(viewer.getByText('Sin conexión, reintentando')).toBeVisible();

    // Mientras no hay canal, alguien reserva: ese aviso se pierde.
    await slot(rival, '19:00').click();
    await rival.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(rival.getByText(/^Turno reservado/)).toBeVisible();
    await expect(slot(viewer, '19:00')).toContainText('Libre');

    // Vuelve la red: la app reconecta sola y pide la disponibilidad de nuevo.
    down = false;
    await expect(viewer.getByText('En vivo')).toBeVisible({ timeout: 30_000 });
    await expect(slot(viewer, '19:00')).toContainText('Ocupado');

    // Y el canal recuperado sigue entregando avisos nuevos.
    await rival.getByRole('button', { name: 'Cancelar turno' }).click();
    await rival.getByRole('button', { name: 'Sí, cancelar turno' }).click();
    await expect(slot(viewer, '19:00')).toContainText('Libre');

    await Promise.all([viewerCtx.close(), rivalCtx.close()]);
  });
});
