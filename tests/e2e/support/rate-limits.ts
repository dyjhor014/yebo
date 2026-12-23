import { execFileSync } from 'node:child_process';

/**
 * Pone a cero contadores de intentos en el Redis de desarrollo (`rl:<pattern>`). Todo el recorrido sale de una sola IP:
 * si es rápido, sus invitaciones caben en una misma ventana de 15 minutos y superan el límite por IP.
 */
export function clearRateLimits(pattern = '*') {
  try {
    const redis = [
      'exec',
      'yebo-dev-redis-1',
      'redis-cli',
      '--no-auth-warning',
      '-a',
      process.env.REDIS_PASSWORD ?? '',
    ];
    const keys = execFileSync('docker', [...redis, '--scan', '--pattern', `rl:${pattern}`], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    if (keys.length) execFileSync('docker', [...redis, 'del', ...keys]);
  } catch {
    console.warn('E2E: no se pudieron limpiar los límites de intentos de Redis (continúa).');
  }
}
