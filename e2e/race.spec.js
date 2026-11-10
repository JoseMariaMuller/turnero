import { expect, test } from '@playwright/test';
import { openDay, signUp, slot } from './helpers.js';

test.describe('dos personas, un horario', () => {
  test('Ana y Leo reservan el mismo horario a la vez: gana una sola y la otra lo ve sin recargar', async ({ browser, browserName }) => {
    const shot = (page, name) =>
      browserName === 'chromium' ? page.screenshot({ path: `docs/screenshots/flow/${name}.png` }) : null;
    // Tres navegadores independientes: dos rivales con sesión y una espectadora anónima.
    const [anaCtx, leoCtx, viewerCtx] = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [ana, leo, viewer] = await Promise.all([anaCtx.newPage(), leoCtx.newPage(), viewerCtx.newPage()]);

    await Promise.all([signUp(ana, 'Ana'), signUp(leo, 'Leo')]);
    await Promise.all([openDay(ana, 1), openDay(leo, 1), openDay(viewer, 1)]);

    // Ninguna página se vuelve a cargar de acá en adelante: todo cambio llega en vivo.
    const reloads = [];
    for (const page of [ana, leo, viewer]) {
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame() && !frame.url().includes('dia=')) reloads.push(frame.url());
      });
    }

    await slot(ana, '18:00').click();
    await slot(leo, '18:00').click();
    await expect(slot(ana, '18:00')).toHaveAttribute('aria-pressed', 'true');
    await expect(slot(leo, '18:00')).toHaveAttribute('aria-pressed', 'true');

    // Los dos clics salen juntos. Se disparan dentro de cada página, sin las esperas
    // previas de Playwright: con ellas, el aviso de una reserva puede llegar antes
    // del segundo clic y la app (bien) le retira el botón a quien llegó tarde.
    const anaButton = ana.getByRole('button', { name: 'Reservar turno' });
    const leoButton = leo.getByRole('button', { name: 'Reservar turno' });
    await expect(anaButton).toBeVisible();
    await expect(leoButton).toBeVisible();
    await Promise.all([anaButton.evaluate((el) => el.click()), leoButton.evaluate((el) => el.click())]);

    const won = (page) => page.getByText(/^Turno reservado/);
    const lost = (page) => page.getByText(/un instante antes que vos|que habías elegido se acaba de ocupar/);
    await expect(won(ana).or(lost(ana))).toBeVisible();
    await expect(won(leo).or(lost(leo))).toBeVisible();

    const anaWon = await won(ana).isVisible();
    const leoWon = await won(leo).isVisible();
    expect([anaWon, leoWon].filter(Boolean), 'tiene que haber exactamente una ganadora').toHaveLength(1);

    const [winner, loser] = anaWon ? [ana, leo] : [leo, ana];
    await expect(lost(loser)).toBeVisible();
    await expect(slot(winner, '18:00')).toContainText('Tu turno');
    await expect(slot(loser, '18:00')).toContainText('Ocupado');
    await expect(slot(loser, '18:00')).toHaveAttribute('aria-disabled', 'true');
    await expect(loser.getByRole('button', { name: 'Reservar turno' })).toHaveCount(0);

    // La espectadora, sin sesión, también lo vio cambiar.
    await expect(slot(viewer, '18:00')).toContainText('Ocupado');
    await expect(viewer.getByText('Se acaba de ocupar el horario de las 18:00.')).toBeVisible();

    await shot(winner, '01-ganadora');
    await shot(loser, '02-perdedor');

    // La ganadora cancela: el horario se libera en vivo para los demás.
    await winner.getByRole('button', { name: 'Cancelar turno' }).click();
    await winner.getByRole('button', { name: 'Sí, cancelar turno' }).click();
    await expect(winner.getByText(/^Turno cancelado/)).toBeVisible();
    await expect(slot(loser, '18:00')).toContainText('Libre');
    await expect(slot(viewer, '18:00')).toContainText('Libre');
    await expect(loser.getByText('Se liberó el horario de las 18:00.')).toBeVisible();

    // Quien había perdido ahora lo toma, y la otra persona lo ve ocupado.
    await slot(loser, '18:00').click();
    await loser.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(won(loser)).toBeVisible();
    await expect(slot(winner, '18:00')).toContainText('Ocupado');
    await expect(slot(viewer, '18:00')).toContainText('Ocupado');

    await shot(loser, '03-revancha');
    expect(reloads, 'ninguna página recargó').toEqual([]);

    await Promise.all([anaCtx.close(), leoCtx.close(), viewerCtx.close()]);
  });

  test('el negocio ve la reserva aparecer en su agenda y al cancelarla el cliente se entera', async ({ browser }) => {
    const [ownerCtx, customerCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [owner, customer] = await Promise.all([ownerCtx.newPage(), customerCtx.newPage()]);

    await signUp(owner, 'Marta', { owner: true });
    await expect(owner).toHaveURL(/mi-negocio/);
    const name = `Peluquería Marta ${Date.now()}`;
    await owner.getByLabel('Nombre del negocio').fill(name);
    await owner.getByLabel('Rubro').selectOption('Peluquería');
    for (const day of ['Sábado', 'Domingo']) await owner.getByLabel(day).check();
    await owner.getByRole('button', { name: 'Abrir agenda' }).click();
    await expect(owner.getByRole('heading', { name: `Agenda de ${name}` })).toBeVisible();
    await owner.getByRole('navigation', { name: 'Día de la agenda' }).getByRole('button').nth(1).click();
    await expect(owner.getByText('Nadie reservó este día todavía.')).toBeVisible();

    const email = await signUp(customer, 'Caro');
    await customer.goto('/');
    await customer.getByRole('link', { name: new RegExp(name) }).click();
    await customer.getByRole('navigation', { name: 'Elegí el día' }).getByRole('button').nth(1).click();
    await expect(customer.getByText('En vivo')).toBeVisible();
    await slot(customer, '10:00').click();
    await customer.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(customer.getByText(/^Turno reservado/)).toBeVisible();

    // La agenda del negocio se actualiza sola, con los datos de la clienta.
    await expect(owner.getByText('1 turno reservado')).toBeVisible();
    await expect(owner.getByText('Caro', { exact: true })).toBeVisible();
    await expect(owner.getByText(email)).toBeVisible();

    await owner.getByRole('button', { name: 'Cancelar turno' }).click();
    await owner.getByRole('button', { name: 'Sí, cancelar turno' }).click();
    await expect(owner.getByText('Nadie reservó este día todavía.')).toBeVisible();

    await expect(customer.getByText('Tu turno de las 10:00 fue cancelado.')).toBeVisible();
    await expect(slot(customer, '10:00')).toContainText('Libre');

    await Promise.all([ownerCtx.close(), customerCtx.close()]);
  });

  test('la sesión sobrevive a recargar la página y "Mis turnos" refleja lo reservado', async ({ page }) => {
    await signUp(page, 'Sol');
    await openDay(page, 3);
    await slot(page, '20:00').click();
    await page.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(page.getByText(/^Turno reservado/)).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
    await expect(slot(page, '20:00')).toContainText('Tu turno');

    await page.getByRole('link', { name: 'Mis turnos' }).click();
    await expect(page.getByRole('heading', { name: 'Mis turnos' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'La Redonda Fútbol 5' })).toBeVisible();

    await page.getByRole('button', { name: 'Salir' }).click();
    await expect(page.getByRole('link', { name: 'Ingresar' })).toBeVisible();
    await page.goto('/mis-turnos');
    await expect(page).toHaveURL(/ingresar\?volver=%2Fmis-turnos/);
  });
});
