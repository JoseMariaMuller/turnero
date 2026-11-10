import mongoose from 'mongoose';

export const DEFAULT_TIMEZONE = 'America/Argentina/Buenos_Aires';

const rangeSchema = new mongoose.Schema(
  {
    weekday: { type: Number, required: true, min: 0, max: 6 },
    open: { type: Number, required: true, min: 0, max: 1440 },
    close: { type: Number, required: true, min: 0, max: 1440 },
  },
  { _id: false },
);

const businessSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
    slug: { type: String, required: true, unique: true, maxlength: 60 },
    category: { type: String, required: true, trim: true, maxlength: 40 },
    description: { type: String, default: '', trim: true, maxlength: 280 },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    timezone: { type: String, required: true, default: DEFAULT_TIMEZONE },
    slotMinutes: { type: Number, required: true, min: 10, max: 240 },
    // Varias franjas por día permiten horario cortado (mañana y tarde).
    schedule: { type: [rangeSchema], required: true },
    maxAdvanceDays: { type: Number, required: true, default: 30, min: 1, max: 90 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export function toPublicBusiness(b) {
  return {
    id: b._id.toString(),
    name: b.name,
    slug: b.slug,
    category: b.category,
    description: b.description,
    timezone: b.timezone,
    slotMinutes: b.slotMinutes,
    schedule: b.schedule.map(({ weekday, open, close }) => ({ weekday, open, close })),
    maxAdvanceDays: b.maxAdvanceDays,
    active: b.active,
  };
}

export const Business = mongoose.model('Business', businessSchema);
