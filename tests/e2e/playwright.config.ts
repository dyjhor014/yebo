import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'node:path';
import { ADMIN_URL, API_ENV, E2E, ROOT } from './support/env';

/**
 * Recorridos E2E del panel del staff (Fase 4.7c). Requieren `pnpm infra:up` y las apps compiladas
 * (`pnpm test:e2e` desde la raíz compila antes). Un solo worker: el recorrido comparte datos y va en orden.
 *  - acceso: login y activación de la MFA (guarda la sesión para los demás);
 *  - recorrido: la maqueta 4.7 v2 de punta a punta, con axe en cada pantalla y diálogo;
 *  - accesibilidad en modo oscuro y en móvil (390 px): axe y sin desplazamiento horizontal;
 *  - flota: Ubicaciones, Flota, Planos y el editor del plano (Fase 6.4d).
 *  - agencias: Agencias externas detrás del módulo AGENCIES y su canal de venta (Fase 6.5b).
 *  - criterio: el criterio de la Fase 6 con el editor: lancha y bus en blanco, publicados y asignados (6.6).
 *  - equipamiento: equipamiento de la unidad en Flota e inspección en el celular (7.5c).
 *  - mapa: el mapa propio en Ubicaciones y Rutas, sin peticiones a otros dominios (7.6).
 *  - embarque: embarque en el escritorio y en el celular, y manifiesto (8.6c).
 *  - venta: Vender pasaje y Ajustes de venta en el panel (8.6a).
 *  - encomiendas: tarifario, almacenes y ajustes de una empresa solo de encomiendas (9.6a).
 *  - carga: pedidos, cotización, venta rápida, asignar, aprobar, cargar en el muelle y manifiesto de una empresa solo de carga (10.5a–c).
 *  - tolva: la tolva compartida en el editor, los ajustes, la venta y la carga (10.5b).
 *  - criterio8: el criterio de la Fase 8: mostrador, agencia y en línea compiten por el mismo lugar (8.7).
 *  - criterio7: el criterio de la Fase 7 con la ficha del viaje: capacidad por tramo de la lancha y el bus (7.7).
 */
export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'results',
  globalSetup: './support/global-setup.ts',
  use: {
    baseURL: ADMIN_URL,
    locale: 'es-PE',
    timezoneId: 'America/Lima',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'acceso',
      testMatch: /01-.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'recorrido',
      testMatch: /02-.*\.spec\.ts/,
      dependencies: ['acceso'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        storageState: '.auth/staff.json',
      },
    },
    {
      name: 'oscuro',
      testMatch: /03-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], colorScheme: 'dark', storageState: '.auth/staff.json' },
    },
    {
      name: 'movil',
      testMatch: /03-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, storageState: '.auth/staff.json' },
    },
    {
      name: 'portal',
      testMatch: /06-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'editor',
      testMatch: /07-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'flota',
      testMatch: /08-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'agencias',
      testMatch: /09-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'criterio',
      testMatch: /10-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'rutas',
      testMatch: /11-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'viajes',
      testMatch: /12-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'equipamiento',
      testMatch: /13-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mapa',
      testMatch: /14-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'criterio7',
      testMatch: /15-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'venta',
      testMatch: /16-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // Usa la empresa, el viaje y las ventas de 16-venta.
      name: 'reservas',
      testMatch: /17-.*\.spec\.ts/,
      dependencies: ['venta'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // Usa la empresa de 16-venta; después de 17, que cuenta con sus viajes.
      name: 'embarque',
      testMatch: /18-.*\.spec\.ts/,
      dependencies: ['reservas'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'criterio8',
      testMatch: /19-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'encomiendas',
      testMatch: /20-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'recibir',
      testMatch: /21-.*\.spec\.ts/,
      dependencies: ['encomiendas'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'traslados',
      testMatch: /22-.*\.spec\.ts/,
      dependencies: ['recibir'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'entregar',
      testMatch: /23-.*\.spec\.ts/,
      dependencies: ['traslados'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // Criterio de la Fase 9, con la empresa solo de encomiendas, después de todo lo suyo.
      name: 'criterio9',
      testMatch: /24-.*\.spec\.ts/,
      dependencies: ['entregar'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // 9.8: salidas sin pasajeros, con la empresa solo de encomiendas (viajes simulados por red).
      name: 'salidas',
      testMatch: /25-.*\.spec\.ts/,
      dependencies: ['criterio9'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // 10.5a–e: pedidos, venta rápida, asignar, aprobar, cargar en el muelle, manifiesto, entregar, seguimiento y precios, con una empresa solo de carga.
      name: 'carga',
      testMatch: /(2[689]|30)-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // Criterio de la Fase 10, con la empresa solo de carga, después de todo lo suyo.
      name: 'criterio10',
      testMatch: /31-.*\.spec\.ts/,
      dependencies: ['carga'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // 10.5b: la tolva compartida, con una empresa terrestre de pasajeros y carga.
      name: 'tolva',
      testMatch: /27-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'capturas',
      testMatch: /0[45]-.*\.spec\.ts/,
      dependencies: ['recorrido'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        storageState: '.auth/staff.json',
      },
    },
  ],
  webServer: [
    {
      command: 'node dist/main.js',
      cwd: resolve(ROOT, 'apps/api'),
      env: { ...(process.env as Record<string, string>), ...API_ENV },
      url: `http://127.0.0.1:${E2E.apiPort}/api/v1/health/ready`,
      // Con LOG_LEVEL=warn solo salen avisos y errores: visibles al depurar un fallo del recorrido.
      stdout: 'pipe',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `./node_modules/.bin/next start --hostname 127.0.0.1 --port ${E2E.nextPort}`,
      cwd: resolve(ROOT, 'apps/platform'),
      env: { ...(process.env as Record<string, string>), NODE_ENV: 'production' },
      url: `http://127.0.0.1:${E2E.nextPort}/login`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `./node_modules/.bin/next start --hostname 127.0.0.1 --port ${E2E.webPort}`,
      cwd: resolve(ROOT, 'apps/web'),
      env: {
        ...(process.env as Record<string, string>),
        API_INTERNAL_URL: `http://127.0.0.1:${E2E.apiPort}`,
        // Mapa propio (7.6, M-Q3): el extracto pequeño de Pucallpa, versionado para no depender de la red.
        YEBO_MAP_DIR: resolve(ROOT, 'tests/e2e/fixtures/mapa'),
        NODE_ENV: 'production',
      },
      url: `http://127.0.0.1:${E2E.webPort}/estado`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Mismo origen por host, como Nginx: /api → API; admin.* → panel; el resto (hub y empresas) → web.
      command: `node support/proxy.mjs ${E2E.platformPort} ${E2E.apiPort} ${E2E.nextPort} ${E2E.webPort}`,
      url: `http://127.0.0.1:${E2E.platformPort}/login`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
