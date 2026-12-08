import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openDay, signUp, slot, waitForFonts } from './helpers.js';

// La cuenta la crea el servidor de tests al arrancar (ver playwright.config.js).
const ADMIN = { email: 'admin@e2e.test', password: 'clave-admin-e2e-123' };

async function loginAsAdmin(page) {
  await page.goto('/ingresar');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Contraseña').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
}

async function expectNoViolations(page, label) {
  await waitForFonts(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    `violaciones en ${label}`,
  ).toEqual([]);
}

test.describe('panel de administración', () => {
  test('un admin da de baja un negocio abusivo, lo ve desaparecer del sitio y lo reactiva', async ({ browser }) => {
    const [ownerCtx, adminCtx, visitorCtx] = await Promise.all([
      browser.newContext(),
      browser.newContext(),
      browser.newContext(),
    ]);
    const [owner, admin, visitor] = await Promise.all([ownerCtx.newPage(), adminCtx.newPage(), visitorCtx.newPage()]);

    // Alguien abre un negocio que no debería estar.
    const name = `Negocio Trucho ${Date.now()}`;
    const ownerEmail = await signUp(owner, 'Trucho', { owner: true });
    await owner.getByLabel('Nombre del negocio').fill(name);
    await owner.getByRole('button', { name: 'Abrir agenda' }).click();
    await expect(owner.getByRole('heading', { name: `Agenda de ${name}` })).toBeVisible();

    await visitor.goto('/');
    await expect(visitor.getByRole('link', { name: new RegExp(name) })).toBeVisible();

    await loginAsAdmin(admin);
    await admin.getByRole('link', { name: 'Administración' }).click();
    await expect(admin.getByRole('heading', { name: 'Administración', level: 1 })).toBeVisible();
    await expect(admin.getByRole('heading', { name: 'Negocios', level: 2 })).toBeVisible();

    // Lo busca por el email de la cuenta que lo abrió.
    await admin.getByLabel('Buscar por nombre, rubro o cuenta').fill(ownerEmail);
    await expect(admin.getByRole('status').filter({ hasText: '1 negocio' })).toBeVisible();
    await expect(admin.getByText(ownerEmail)).toBeVisible();
    await expectNoViolations(admin, 'administración, negocios');

    // Dar de baja pide confirmación, y se puede arrepentir.
    await admin.getByRole('button', { name: `Dar de baja ${name}` }).click();
    await expect(admin.getByRole('button', { name: 'Sí, dar de baja' })).toBeFocused();
    await expectNoViolations(admin, 'administración, confirmando la baja');
    await admin.getByRole('button', { name: 'No, dejarlo' }).click();
    await admin.getByRole('button', { name: `Dar de baja ${name}` }).click();
    await admin.getByRole('button', { name: 'Sí, dar de baja' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'quedó dado de baja' })).toBeVisible();
    await expect(admin.getByText('Dado de baja', { exact: true })).toBeVisible();
    await expectNoViolations(admin, 'administración, negocio dado de baja');

    // Para el público dejó de existir.
    await visitor.reload();
    await expect(visitor.getByRole('link', { name: /La Redonda/ })).toBeVisible();
    await expect(visitor.getByRole('link', { name: new RegExp(name) })).toHaveCount(0);

    await admin.getByRole('button', { name: `Reactivar ${name}` }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'volvió a estar a la vista' })).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByRole('link', { name: new RegExp(name) })).toBeVisible();

    await Promise.all([ownerCtx.close(), adminCtx.close(), visitorCtx.close()]);
  });

  test('un admin ve las cuentas y los turnos de todo el sitio', async ({ browser }) => {
    const [customerCtx, adminCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [customer, admin] = await Promise.all([customerCtx.newPage(), adminCtx.newPage()]);

    const email = await signUp(customer, 'Clienta Admin');
    await openDay(customer, 9);
    await slot(customer, '13:00').click();
    await customer.getByRole('button', { name: 'Reservar turno' }).click();
    await expect(customer.getByText(/^Turno reservado/)).toBeVisible();

    await loginAsAdmin(admin);
    await admin.goto('/admin');
    await admin.getByRole('button', { name: 'Usuarios' }).click();
    await expect(admin).toHaveURL(/ver=usuarios/);
    await admin.getByLabel('Buscar por nombre, email o tipo de cuenta').fill(email);
    await expect(admin.getByRole('status').filter({ hasText: '1 cuenta' })).toBeVisible();
    const row = admin.getByRole('listitem').filter({ hasText: email });
    await expect(row).toContainText('Clienta Admin');
    await expect(row).toContainText('Cliente');
    await expect(row).toContainText(/Alta: \d+ de \w+ de \d{4}/);
    await expectNoViolations(admin, 'administración, usuarios');

    await admin.getByRole('button', { name: 'Turnos' }).click();
    await expect(admin.getByRole('heading', { name: 'Turnos', level: 2 })).toBeVisible();
    const booking = admin.getByRole('listitem').filter({ hasText: email });
    await expect(booking).toContainText('13:00');
    await expect(booking).toContainText('La Redonda Fútbol 5');
    await expect(booking).toContainText('Reservado');
    await expectNoViolations(admin, 'administración, turnos');

    // Al cancelarlo la clienta, pasa al filtro de cancelados.
    await customer.getByRole('button', { name: 'Cancelar turno' }).click();
    await customer.getByRole('button', { name: 'Sí, cancelar turno' }).click();
    await expect(customer.getByText(/^Turno cancelado/)).toBeVisible();
    await admin.getByRole('button', { name: 'Cancelados' }).click();
    await expect(admin.getByRole('button', { name: 'Cancelados' })).toHaveAttribute('aria-pressed', 'true');
    await expect(admin.getByRole('listitem').filter({ hasText: email })).toContainText('Cancelado');
    await admin.getByRole('button', { name: 'Reservados' }).click();
    await expect(admin.getByRole('button', { name: 'Reservados' })).toHaveAttribute('aria-pressed', 'true');
    await expect(admin.getByRole('listitem').filter({ hasText: email })).toHaveCount(0);

    // El link directo a una sección sobrevive a recargar.
    await admin.goto('/admin?ver=usuarios');
    await expect(admin.getByRole('heading', { name: 'Usuarios', level: 2 })).toBeVisible();

    await Promise.all([customerCtx.close(), adminCtx.close()]);
  });

  test('quien no es admin no ve el panel ni el link', async ({ page }) => {
    await page.goto('/admin');
    await expect(page).toHaveURL(/ingresar\?volver=%2Fadmin/);

    await signUp(page, 'Curiosa');
    await expect(page.getByRole('link', { name: 'Administración' })).toHaveCount(0);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Esta sección es para administración' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Negocios' })).toHaveCount(0);

    // Quien tiene un negocio tampoco entra.
    await page.getByRole('button', { name: 'Salir' }).click();
    await signUp(page, 'Dueño', { owner: true });
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Esta sección es para administración' })).toBeVisible();
  });

  test('el panel no desborda ni tiene violaciones en 320, 768 y 1440 px', async ({ page }) => {
    await loginAsAdmin(page);
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      for (const section of ['negocios', 'usuarios', 'turnos']) {
        await page.goto(`/admin?ver=${section}`);
        await expect(page.locator('ul.rows')).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${section} a ${width}px`).toBeLessThanOrEqual(0);
        await expectNoViolations(page, `${section} a ${width}px`);
      }
    }
  });
});
