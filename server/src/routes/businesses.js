import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AppError, duplicateKeyOn, forbidden, notFound } from '../lib/errors.js';
import { isValidTimeZone } from '../lib/time.js';
import { dayString, idParams, slugString, validate } from '../middleware/validate.js';
import { Booking } from '../models/Booking.js';
import { Business, DEFAULT_TIMEZONE, toPublicBusiness } from '../models/Business.js';
import { gridProblem } from '../services/slots.js';

const MAX_BUSINESSES_PER_OWNER = 5;
const RESERVED_SLUGS = new Set(['mine', 'nuevo', 'api']);

const minutes = z.number().int().min(0).max(1440).multipleOf(5);
const range = z.strictObject({ weekday: z.number().int().min(0).max(6), open: minutes, close: minutes });

const fields = {
  name: z.string().trim().min(2, 'El nombre es muy corto').max(60),
  category: z.string().trim().min(2, 'Indicá el rubro').max(40),
  description: z.string().trim().max(280),
  timezone: z.string().refine(isValidTimeZone, 'Zona horaria desconocida'),
  slotMinutes: z.number().int().min(10).max(240).multipleOf(5),
  schedule: z.array(range).min(1, 'Cargá al menos una franja horaria').max(21),
  maxAdvanceDays: z.number().int().min(1).max(90),
};

const checkGrid = (value, ctx) => {
  const problem = gridProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', path: ['schedule'], message: problem });
};

const createBody = z
  .strictObject({
    ...fields,
    description: fields.description.default(''),
    timezone: fields.timezone.default(DEFAULT_TIMEZONE),
    maxAdvanceDays: fields.maxAdvanceDays.default(30),
  })
  .superRefine(checkGrid);

const patchBody = z
  .strictObject(fields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'No hay cambios para guardar');

const GRID_FIELDS = ['slotMinutes', 'schedule', 'timezone'];

const slugParams = z.strictObject({ slug: slugString });
const dayQuery = z.strictObject({ date: dayString.optional() });

export function slugify(name) {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return base.length >= 2 && !RESERVED_SLUGS.has(base) ? base : `negocio-${base}`.replace(/-$/, '');
}

/** El negocio, si es de esta persona (o es admin); si no, 404 o 403. */
export async function findOwned(id, user) {
  const business = await Business.findById(id);
  if (!business) throw notFound('Ese negocio no existe');
  if (user.role !== 'admin' && business.owner.toString() !== user.id) throw forbidden();
  return business;
}

export function businessRoutes({ authenticate, optionalAuth, requireRole, bookingService }) {
  const router = Router();
  const ownerOnly = [authenticate, requireRole('owner', 'admin')];

  router.get('/', async (_req, res) => {
    const businesses = await Business.find({ active: true }).sort({ name: 1 }).limit(100).lean();
    res.json({ businesses: businesses.map(toPublicBusiness) });
  });

  router.get('/mine', ...ownerOnly, async (req, res) => {
    const businesses = await Business.find({ owner: req.user.id }).sort({ name: 1 }).lean();
    res.json({ businesses: businesses.map(toPublicBusiness) });
  });

  router.post('/', ...ownerOnly, validate({ body: createBody }), async (req, res) => {
    const owned = await Business.countDocuments({ owner: req.user.id });
    if (owned >= MAX_BUSINESSES_PER_OWNER) {
      throw new AppError(409, 'BUSINESS_LIMIT', `Podés tener hasta ${MAX_BUSINESSES_PER_OWNER} negocios`);
    }

    const base = slugify(req.valid.body.name);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString('hex')}`;
      try {
        const business = await Business.create({ ...req.valid.body, slug, owner: req.user.id });
        return res.status(201).json({ business: toPublicBusiness(business) });
      } catch (err) {
        if (!duplicateKeyOn(err, 'slug')) throw err;
      }
    }
    throw new AppError(409, 'SLUG_TAKEN', 'Probá con otro nombre para el negocio');
  });

  router.patch('/:id', ...ownerOnly, validate({ params: idParams, body: patchBody }), async (req, res) => {
    const business = await findOwned(req.valid.params.id, req.user);
    const changes = req.valid.body;

    if (GRID_FIELDS.some((field) => field in changes)) {
      const problem = gridProblem({
        slotMinutes: changes.slotMinutes ?? business.slotMinutes,
        schedule: changes.schedule ?? business.schedule,
      });
      if (problem) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Revisá los datos enviados', [
          { field: 'body.schedule', message: problem },
        ]);
      }
      // Mover la grilla con turnos ya dados dejaría reservas superpuestas o huérfanas.
      const pending = await Booking.exists({
        business: business._id,
        status: 'confirmed',
        startsAt: mongoose.trusted({ $gt: new Date() }),
      });
      if (pending) {
        throw new AppError(
          409,
          'HAS_FUTURE_BOOKINGS',
          'Hay turnos reservados. Cancelalos antes de cambiar horarios o duración',
        );
      }
    }

    business.set(changes);
    await business.save();
    res.json({ business: toPublicBusiness(business) });
  });

  router.get(
    '/:id/bookings',
    ...ownerOnly,
    validate({ params: idParams, query: dayQuery }),
    async (req, res) => {
      const business = await findOwned(req.valid.params.id, req.user);
      res.json(await bookingService.agenda({ business, day: req.valid.query.date }));
    },
  );

  router.get('/:slug', validate({ params: slugParams }), async (req, res) => {
    const business = await Business.findOne({ slug: req.valid.params.slug, active: true }).lean();
    if (!business) throw notFound('Ese negocio no existe');
    res.json({ business: toPublicBusiness(business) });
  });

  router.get(
    '/:slug/availability',
    optionalAuth,
    validate({ params: slugParams, query: dayQuery }),
    async (req, res) => {
      const business = await Business.findOne({ slug: req.valid.params.slug, active: true }).lean();
      if (!business) throw notFound('Ese negocio no existe');
      const availability = await bookingService.availability({
        business,
        day: req.valid.query.date,
        userId: req.user?.id ?? null,
      });
      res.json({ business: toPublicBusiness(business), ...availability });
    },
  );

  return router;
}
