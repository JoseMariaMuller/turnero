import { MongoMemoryServer } from 'mongodb-memory-server';

/** Un único mongod real para toda la corrida; cada archivo de test usa su propia base. */
export default async function setup({ provide }) {
  const mongo = await MongoMemoryServer.create();
  provide('mongoUri', mongo.getUri());
  return async () => {
    await mongo.stop();
  };
}
