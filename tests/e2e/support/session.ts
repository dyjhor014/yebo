import { expect, test } from '@playwright/test';

/**
 * Para los archivos que comparten una sesión guardada: antes de cada prueba la renueva y la vuelve a guardar. El acceso
 * dura 10 minutos, menos que el recorrido completo, y el token de renovación sirve una sola vez.
 */
export function renewSession(origin: string, path: string) {
  test.beforeEach(async ({ context }) => {
    const csrf = (await context.cookies(origin)).find((c) => c.name === '__Host-yebo_csrf')?.value;
    const res = await context.request.post(`${origin}/api/v1/auth/refresh`, {
      headers: { 'X-CSRF-Token': csrf ?? '' },
    });
    expect(res.ok(), `renovar la sesión: ${res.status()}`).toBe(true);
    await context.storageState({ path });
  });
}
