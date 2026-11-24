import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { PASSWORD, linkFromMail, signUp, uniqueEmail, waitForFonts } from './helpers.js';

const NEW_PASSWORD = 'clave-e2e-recuperada-3';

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

async function login(page, email, password) {
  await page.goto('/ingresar');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
}

test.describe('recuperar la contraseña', () => {
  test('pedir el link, elegir una contraseña nueva y entrar con ella', async ({ browser, request }) => {
    const [phoneCtx, laptopCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
    const [phone, laptop] = await Promise.all([phoneCtx.newPage(), laptopCtx.newPage()]);

    // Una sesión queda abierta en el celular; la contraseña se recupera desde otra computadora.
    const email = await signUp(phone, 'Olvidadiza');

    await laptop.goto('/ingresar');
    await laptop.getByRole('link', { name: 'Olvidé mi contraseña' }).click();
    await expect(laptop.getByRole('heading', { name: 'Recuperar contraseña' })).toBeVisible();
    await expectNoViolations(laptop, 'recuperar contraseña');

    // Un email mal escrito se explica en el campo.
    await laptop.getByRole('button', { name: 'Mandarme el link' }).click();
    await expect(laptop.getByText('Email inválido')).toBeVisible();
    await expectNoViolations(laptop, 'recuperar contraseña con error');

    await laptop.getByLabel('Email de tu cuenta').fill(email);
    await laptop.getByRole('button', { name: 'Mandarme el link' }).click();
    await expect(laptop.getByRole('heading', { name: 'Revisá tu email' })).toBeVisible();
    const sent = laptop.getByRole('status');
    await expect(sent).toContainText('Si hay una cuenta con ese email');
    await expect(sent).toBeFocused();
    await expectNoViolations(laptop, 'link enviado');

    const link = await linkFromMail(request, email, 'contraseña nueva');
    expect(link).toMatch(/^\/restablecer\?token=[\w-]{43}$/);
    await laptop.goto(link);
    await expect(laptop.getByRole('heading', { name: 'Elegir contraseña nueva' })).toBeVisible();
    // El token no queda en la barra de direcciones.
    await expect(laptop).toHaveURL(/\/restablecer$/);
    await expectNoViolations(laptop, 'elegir contraseña nueva');

    // Una contraseña corta no gasta el link.
    await laptop.getByLabel('Contraseña nueva').fill('corta');
    await laptop.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(laptop.getByText('La contraseña necesita al menos 10 caracteres')).toBeVisible();
    await laptop.getByLabel('Contraseña nueva').fill(NEW_PASSWORD);
    await laptop.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(laptop.getByRole('heading', { name: 'Contraseña cambiada' })).toBeVisible();
    await expectNoViolations(laptop, 'contraseña cambiada');

    // La sesión del celular quedó cerrada.
    await phone.reload();
    await expect(phone.getByRole('link', { name: 'Ingresar' })).toBeVisible();

    await laptop.getByRole('link', { name: 'Ingresar con la contraseña nueva' }).click();
    await laptop.getByLabel('Email').fill(email);
    await laptop.getByLabel('Contraseña').fill(PASSWORD);
    await laptop.getByRole('button', { name: 'Ingresar' }).click();
    await expect(laptop.getByRole('alert')).toContainText('Email o contraseña incorrectos');
    await laptop.getByLabel('Contraseña').fill(NEW_PASSWORD);
    await laptop.getByRole('button', { name: 'Ingresar' }).click();
    await expect(laptop.getByRole('button', { name: 'Salir' })).toBeVisible();

    // El mismo link, por segunda vez, ya no sirve.
    await phone.goto(link);
    await phone.getByLabel('Contraseña nueva').fill('otra-clave-e2e-999');
    await phone.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(phone.getByRole('alert')).toContainText('Este link no sirve o ya venció');
    await expect(phone.getByRole('link', { name: 'Pedir otro link' })).toBeVisible();
    await expectNoViolations(phone, 'link ya usado');

    await Promise.all([phoneCtx.close(), laptopCtx.close()]);
  });

  test('con un email que no es de nadie la pantalla dice lo mismo y no llega nada', async ({ page, request }) => {
    const nobody = uniqueEmail('nadie');
    await page.goto('/olvide-mi-clave');
    await page.getByLabel('Email de tu cuenta').fill(nobody);
    await page.getByRole('button', { name: 'Mandarme el link' }).click();
    await expect(page.getByRole('heading', { name: 'Revisá tu email' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Si hay una cuenta con ese email');

    const mailbox = await request.get(`/api/dev/mailbox?to=${encodeURIComponent(nobody)}`);
    expect((await mailbox.json()).messages).toEqual([]);
  });

  test('un link inventado o sin token lleva a pedir otro', async ({ page }) => {
    await page.goto('/restablecer');
    await expect(page.getByRole('alert')).toContainText('Este link no sirve o ya venció');

    await page.goto(`/restablecer?token=${'x'.repeat(43)}`);
    await page.getByLabel('Contraseña nueva').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(page.getByRole('alert')).toContainText('Este link no sirve o ya venció');
    await page.getByRole('link', { name: 'Pedir otro link' }).click();
    await expect(page.getByRole('heading', { name: 'Recuperar contraseña' })).toBeVisible();
  });
});

test.describe('verificar el email', () => {
  test('la cuenta nace sin confirmar; el link del mail la confirma', async ({ page, request }) => {
    const email = await signUp(page, 'Verificada');
    await page.getByRole('link', { name: 'Mi cuenta' }).click();
    const section = page.getByRole('region', { name: 'Email' });
    await expect(section).toContainText('Sin confirmar');
    await expect(section).toContainText(email);
    await expectNoViolations(page, 'mi cuenta con email sin confirmar');

    // Pide otro link: el del registro deja de servir.
    const first = await linkFromMail(request, email, 'Confirmá tu email');
    await section.getByRole('button', { name: 'Mandarme otro link' }).click();
    await expect(section.getByRole('status')).toContainText('Te mandamos otro link');
    await expect.poll(() => linkFromMail(request, email, 'Confirmá tu email')).not.toBe(first);
    const second = await linkFromMail(request, email, 'Confirmá tu email');

    await page.goto(first);
    await expect(page).toHaveURL(/\/verificar-email$/);
    await page.getByRole('button', { name: 'Confirmar mi email' }).click();
    await expect(page.getByRole('alert')).toContainText('Este link no sirve o ya venció');
    await expectNoViolations(page, 'link de verificación vencido');

    await page.goto(second);
    await expect(page.getByRole('heading', { name: 'Confirmar email' })).toBeVisible();
    await expectNoViolations(page, 'confirmar email');
    await page.getByRole('button', { name: 'Confirmar mi email' }).click();
    await expect(page.getByRole('heading', { name: 'Email confirmado' })).toBeVisible();
    await expect(page.getByRole('status')).toBeFocused();
    await expectNoViolations(page, 'email confirmado');

    // Sin recargar ni volver a ingresar, la cuenta ya figura confirmada.
    await page.getByRole('link', { name: 'Mi cuenta' }).click();
    await expect(page.getByRole('region', { name: 'Email' })).toContainText('Confirmado');
    await expect(page.getByRole('button', { name: 'Mandarme otro link' })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Email' })).toContainText('Confirmado');
  });

  test('las pantallas de los links no desbordan en 320, 768 y 1440 px', async ({ page }) => {
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      for (const path of ['/olvide-mi-clave', `/restablecer?token=${'y'.repeat(43)}`, `/verificar-email?token=${'y'.repeat(43)}`]) {
        await page.goto(path);
        await expect(page.locator('h1')).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${path} a ${width}px`).toBeLessThanOrEqual(0);
        await expect(page.locator('.auth-panel')).toHaveAttribute('aria-hidden', 'true');
      }
    }
  });

  test('recuperar la contraseña con el link también confirma el email', async ({ page, request }) => {
    const email = await signUp(page, 'Doble');
    await page.getByRole('button', { name: 'Salir' }).click();
    await page.goto('/olvide-mi-clave');
    await page.getByLabel('Email de tu cuenta').fill(email);
    await page.getByRole('button', { name: 'Mandarme el link' }).click();
    await expect(page.getByRole('heading', { name: 'Revisá tu email' })).toBeVisible();
    await page.goto(await linkFromMail(request, email, 'contraseña nueva'));
    await page.getByLabel('Contraseña nueva').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Guardar contraseña' }).click();
    await expect(page.getByRole('heading', { name: 'Contraseña cambiada' })).toBeVisible();

    await login(page, email, NEW_PASSWORD);
    await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
    await page.getByRole('link', { name: 'Mi cuenta' }).click();
    await expect(page.getByRole('region', { name: 'Email' })).toContainText('Confirmado');
  });
});
