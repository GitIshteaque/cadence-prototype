import { createCadenceApp } from '../server.ts';

let appPromise: ReturnType<typeof createCadenceApp> | null = null;

export default async function handler(req: any, res: any) {
  if (!appPromise) {
    appPromise = createCadenceApp();
  }
  const app = await appPromise;
  return app(req, res);
}
