import mongoose from 'mongoose';
import { Booking } from './models/Booking.js';
import { Business } from './models/Business.js';
import { RefreshToken } from './models/RefreshToken.js';
import { User } from './models/User.js';

mongoose.set('strictQuery', true);
// Los índices se crean explícitamente en ensureIndexes(), antes de aceptar tráfico.
mongoose.set('autoIndex', false);

export async function connectDb(uri, options = {}) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000, ...options });
  return mongoose.connection;
}

/**
 * Crea los índices y espera a que existan. La garantía de "un solo ganador"
 * depende del índice único: sin él el servidor no debe arrancar.
 */
export async function ensureIndexes() {
  await Promise.all([User, Business, Booking, RefreshToken].map((model) => model.createIndexes()));
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

export const dbIsReady = () => mongoose.connection.readyState === 1;
