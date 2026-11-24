import { randomBytes } from 'node:crypto';
import { hashPassword } from './lib/password.js';
import { Business } from './models/Business.js';
import { User } from './models/User.js';

const range = (weekdays, open, close) => weekdays.map((weekday) => ({ weekday, open, close }));
const hours = (h, m = 0) => h * 60 + m;

export const DEMO_BUSINESSES = Object.freeze([
  {
    name: 'Barbería El Gallo',
    slug: 'barberia-el-gallo',
    category: 'Barbería',
    description: 'Corte, barba y afeitada a navaja en Villa Crespo.',
    slotMinutes: 30,
    schedule: [...range([2, 3, 4, 5, 6], hours(10), hours(13)), ...range([2, 3, 4, 5, 6], hours(16), hours(20))],
  },
  {
    name: 'Kinesiología Paz',
    slug: 'kinesiologia-paz',
    category: 'Consultorio',
    description: 'Rehabilitación deportiva y postural. Sesiones individuales.',
    slotMinutes: 40,
    schedule: [...range([1, 2, 3, 4, 5], hours(8), hours(12)), ...range([1, 2, 3, 4, 5], hours(14), hours(18))],
  },
  {
    name: 'La Redonda Fútbol 5',
    slug: 'la-redonda-futbol-5',
    category: 'Cancha',
    description: 'Cancha techada de césped sintético. El turno es la hora completa.',
    slotMinutes: 60,
    schedule: range([0, 1, 2, 3, 4, 5, 6], hours(9), hours(24)),
  },
]);

/** Crea la cuenta admin definida por ADMIN_EMAIL y ADMIN_PASSWORD si todavía no existe. */
export async function ensureAdmin(config) {
  if (!config.admin) return null;
  const existing = await User.findOne({ email: config.admin.email });
  if (existing) return existing;
  const passwordHash = await hashPassword(config.admin.password, config.passwordCost);
  // El email lo cargó quien opera el sitio: no hace falta verificarlo por correo.
  return User.create({
    name: 'Administración',
    email: config.admin.email,
    passwordHash,
    role: 'admin',
    emailVerified: true,
  });
}

/**
 * Carga negocios de muestra si la base está vacía. La cuenta dueña recibe una
 * contraseña aleatoria que no se guarda en ningún lado: en producción nadie
 * puede entrar con una credencial de demo conocida.
 */
export async function seedDemo(config, { ownerPassword } = {}) {
  if ((await Business.estimatedDocumentCount()) > 0) return { created: 0 };

  const email = 'demo-negocios@turnero.invalid';
  let owner = await User.findOne({ email });
  if (!owner) {
    const password = ownerPassword ?? randomBytes(32).toString('base64url');
    owner = await User.create({
      name: 'Negocios de muestra',
      email,
      passwordHash: await hashPassword(password, config.passwordCost),
      role: 'owner',
    });
  }
  await Business.insertMany(DEMO_BUSINESSES.map((business) => ({ ...business, owner: owner._id })));
  return { created: DEMO_BUSINESSES.length };
}

export async function bootstrap(config, logger) {
  const admin = await ensureAdmin(config);
  if (admin) logger.info('admin_ready', { email: admin.email });
  if (config.seedDemo) {
    const { created } = await seedDemo(config);
    if (created > 0) logger.info('demo_seeded', { businesses: created });
  }
}
