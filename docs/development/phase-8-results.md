# Fase 8 · Resultados (pasajeros y boletos)

- **Fecha:** 2026-11-30.
- **Rama:** `fase-8/plan`, desde el cierre de la Fase 7 (`9c6b370`). Push y PR autorizados al cerrar, sin merge.
- **Plan y decisiones:** [phase-8-plan.md](phase-8-plan.md): F8-Q1 a F8-Q13, aprobadas el 2026-11-25; P1 a P41, de las revisiones de cada etapa.
- **Criterio de aceptación** ([roadmap](roadmap.md)): «Venta multicanal sin doble venta bajo concurrencia».
- **Estado:** ✅ **cumplido**. El responsable aprobó el cierre (8.7) el 2026-11-30. Lo demuestran:
  - una prueba de integración en la CI (`pnpm test:integration`), por la API de la empresa;
  - una prueba E2E en el navegador, con dos ventanas del panel y el canal en línea a la vez.

## 1. Qué se construyó

| Etapa | Commit | Contenido |
|---|---|---|
| Plan | `a2e2e62` | Decisiones F8-Q1 a F8-Q13 y normativa revisada |
| 8.1 · Clientes y datos personales | `0fb2fc2`, `1210c24` | Clientes por empresa con documento y contactos cifrados e índice ciego; enmascarado, revelación registrada y consentimientos |
| 8.2 · Reservas y retenciones | `69a47b9`, `bff5488` | Reserva por mostrador, agencia y en línea; datos del pasajero, menores, infantes y gestantes; retención con vencimiento e idempotencia |
| 8.3 · Confirmación y boletos | `82e303f` | Pago completo registrado, venta, boleto con QR firmado (Ed25519) y cierre a la hora de salida |
| 8.4 · Anulación y cambio | `35683df` | Anular y cambiar sin aumento de precio, con historial y reemplazos |
| 8.5 · Embarque y manifiesto | `e0af062` | Embarque en línea, horas reales, no presentados y manifiesto por versiones |
| 8.6 · Pantallas | `fefc4d4`, `ba31b1b`, `389ff79`, `4c9d88f` | Maqueta aprobada. Vender y ajustes (8.6a); reservas, boletos y enlace del pasajero (8.6b); embarque en escritorio y celular, y manifiesto (8.6c) |
| 8.7 · Cierre | este documento | Prueba del criterio por la API y con las pantallas. **Solo pruebas y documentación**: sin cambios de código de la aplicación ni de base |

**Migraciones:** las ocho de la fase están aplicadas a `yebo_dev`, cada una con su copia previa en `~/yebo-backups/` y su reversión en la cabecera. Las etapas 8.6a, 8.6c y 8.7 no tienen.

| Migración | Aplicada | Copia previa |
|---|---|---|
| `20261124010000_fase8_1_customers` | 2026-11-25 | `yebo_dev-antes-8.1-clientes-20261125212136.dump` |
| `20261125010000_fase8_2_bookings` | 2026-11-27 | `yebo_dev-antes-8.2-reservas-20261127113044.dump` |
| `20261127010000_fase8_3_tickets` y `20261128010000_fase8_3_departure_cutoff` | 2026-11-28 | `yebo_dev-antes-8.3-boletos-20261128232431.dump` |
| `20261128020000_fase8_4_changes` | 2026-11-28 | `yebo_dev-antes-8.4-cambios-20261128235715.dump` |
| `20261129010000_fase8_5_boarding` y `20261129020000_fase8_5_revert_times` | 2026-11-29 | `yebo_dev-antes-8.5-embarque-20261129003522.dump` |
| `20261129030000_fase8_6_ticket_links` | 2026-11-30 | `yebo_dev-antes-8.6b-enlaces-20261130112123.dump` |

## 2. El criterio de aceptación

### 2.1 API (CI)

Prueba: [`apps/api/test/integration/phase8-criterion.int-spec.ts`](../../apps/api/test/integration/phase8-criterion.int-spec.ts) (11 pruebas).

- **Dos instancias de la API** sobre el mismo PostgreSQL y el mismo Redis, cada una con su grupo de conexiones: las peticiones se reparten entre ambas, así que nada depende de la memoria de un proceso.
- **Cuatro vendedores**, cada uno con su usuario y solo con permisos de venta: dos mostradores de sucursales distintas (cada uno limitado a la suya), una agencia y el canal en línea. Cada canal paga con lo suyo: efectivo, tarjeta y pasarela.
- **La lancha y el bus de dos pisos de la 6.6**, en las rutas de la Fase 7. Las cifras esperadas están escritas a mano.

| Carrera | Resultado |
|---|---|
| El mismo asiento, 40 ventas a la vez | 1 vendida y 39 con «Ocupado entre Terminal Pucallpa y Tingo María: 1A» |
| 6 asientos, 9 ventas por asiento en los tramos 1, 2 y completo | En cada asiento, los dos contiguos **o** el completo. Ningún tramo se pierde |
| Camarote completo frente a sus 2 camas, 16 ventas por camarote | El camarote **o** sus dos camas, nunca ambos |
| 45 ventas en la zona libre de 30 | 30 vendidas y 15 «sin capacidad» |
| Aforo de 36 con 30 vendidos: 6 adultos con infante en brazos, cada uno en una cama distinta | Caben 3 familias (6 personas) y 3 se rechazan, aunque sus camas estén libres |
| Grupos con los mismos asientos en otro orden, 36 a la vez | Todo o nada, sin interbloqueos |
| La misma venta enviada 6 veces a las dos instancias, por cada canal | 1 reserva, 1 cobro y 1 boleto. La misma clave con otra venta: 422. Un mismo pago de la pasarela no confirma dos reservas |
| Retención vencida: su dueño paga a la vez que 24 reventas y el job que la vence | El pago tardío nunca entra; 4 asientos, 4 reventas |
| Posventa: anular 3 veces a la vez que 12 ventas del mismo asiento; y un cambio contra 6 ventas | 1 anulación y, como máximo, 1 reventa; el cambio **o** una venta |
| **Bus agotado** por 12 vendedores (3 por canal), con retenciones soltadas y boletos anulados | **56 asientos × 2 tramos = 112**, ni uno más ni uno menos. Entre 98 y 123 choques por ejecución (3 ejecuciones) y los cuatro canales venden |
| **Lancha agotada** por 12 vendedores (camas, camarotes, zona libre e infantes, 3 tramos) | Nunca más de 30 en la zona libre ni de 36 a bordo; en cada tramo se agota el aforo o los lugares. Entre 17 y 24 choques |

Toda respuesta que no es una venta trae su motivo (`RESOURCE_UNAVAILABLE` o `CAPACITY_EXCEEDED`); cualquier otro error hace fallar la prueba.

**Auditoría después de cada prueba**, con el rol que salta RLS y **sin usar los contadores del motor**: cuenta en la base a los pasajeros vivos.
1. Nadie comparte un lugar en tramos que se cruzan, tampoco un camarote y una de sus camas.
2. Las personas por tramo (con sus infantes, en el aforo) no superan el plano.
3. Los contadores del motor son la suma de lo asignado y, en el aforo, también las personas contadas. Exige haber revisado los contadores de todos los viajes.
4. Un boleto vigente por pasajero confirmado y ninguno para los demás.
5. Cada confirmado tiene lo suyo asignado; ningún anulado o vencido conserva nada.
6. Cada venta tiene el canal de su reserva, y está pagada exactamente una vez.

**Mutaciones: 12 de 12 detectadas** (con la línea base comprobada antes y después):

| Se rompió | Fallan |
|---|---|
| El candado por recurso y la exclusión de la base | 10 de 11 |
| El aviso de ocupado y la exclusión de la base | 10 |
| El bloqueo de los cupos y su CHECK | 4 |
| El camarote no ocupa sus camas | 1 |
| Tramos en rango cerrado | 10 |
| El infante no cuenta en el aforo | 4 |
| Candados en orden al azar (interbloqueo) | 3 |
| La clave de idempotencia | 1 |
| Se confirma una retención vencida | 1 |
| Soltar una retención no libera los cupos | 4 |
| Un pago de la pasarela vale dos veces | 1 |
| Un mostrador vende por otra sucursal | 1 |

Como la auditoría revisa todos los viajes, una doble venta hace fallar también las pruebas siguientes.

### 2.2 Navegador (E2E)

Prueba: [`tests/e2e/specs/19-criterio-fase8.spec.ts`](../../tests/e2e/specs/19-criterio-fase8.spec.ts) (proyecto `criterio8`, 4 pruebas). Dos ventanas del panel, una en el mostrador y otra en la agencia, y el canal en línea por la API (su pantalla es de la Fase 13):
- **El mismo asiento a la vez:** gana uno de los tres. Quien lo perdió en pantalla lee «Ocupado entre Terminal Pucallpa y Tingo María: 1A», vuelve al plano con el 1A ocupado, elige otro y **conserva los datos ya escritos**. Los tres terminan vendiendo.
- **Tramos contiguos del mismo asiento** a la vez: se venden los dos.
- **El último cupo de la zona libre:** se vende uno; el otro lee «La zona LIBRE (personas) sin capacidad…» y ya no puede agregarlo.
- **Al final:** la lista de embarque de cada parada tiene a cada quien una vez, y las reservas, su lugar y el canal que lo vendió.
- **Accesibilidad:** axe (WCAG 2.1 AA) en los rechazos, en modo oscuro y a 390 px.

## 3. Totales

Entorno: 2026-11-30, Node 24, PostgreSQL 17 y Redis 7.

| Batería | Resultado |
|---|---|
| Integración (`pnpm test:integration`, CI) | 45 suites y **580 pruebas** ✅. Incluye los criterios de las fases 3 a 8 |
| Unitarias de la API | 26 suites y 163 pruebas ✅ |
| Contratos | 78 ✅ |
| Unitarias de `apps/web` | 60 ✅ |
| Unitarias del panel (`apps/platform`) | 18 ✅ |
| E2E (Playwright y axe) | **108 ✅ y 3 opcionales** (capturas y una prueba solo de pantallas estrechas). En local: necesita Chromium |
| Tipos, lint y formato | ✅. El formato solo avisa de `identidad/tokens/yebo-tokens.css`, que no está versionado |

## 4. Hallazgos del cierre

- **Ningún defecto de la aplicación.** Los fallos de las primeras ejecuciones fueron de las pruebas nuevas: un nombre de campo, el tramo que nombra el aviso de un cupo y la lista de embarque, que es por parada. El lint también pidió un cambio de formato en la prueba nueva; el criterio se repitió después, en verde.
- **Una prueba que pasaba por suerte · corregida:** al permitir (a propósito) confirmar una retención vencida, el criterio seguía en verde, porque en la carrera siempre ganaba la reventa. Ahora incluye un pago tardío sin rivales y cuatro carreras.
- **El aviso de un cupo** nombra el primer tramo sin capacidad, no todos. Ya era así desde la 7.4.
- **Orden de los candados:** quitar el `sort` no cambia nada hoy, porque la base devuelve los lugares en el mismo orden; con el orden al azar el interbloqueo aparece y se detecta. El `sort` es la garantía y se queda.

## 5. Alcance: qué no prueba este cierre

- **Agencia y en línea entran con usuarios de la empresa.** Las agencias no tienen todavía un acceso propio y el portal público es de la Fase 13; el criterio prueba sus canales, no sus pantallas.
- **Dos instancias en un mismo equipo y proceso de pruebas**, no en servidores distintos. La garantía está en PostgreSQL (candados, exclusión y CHECK), que es una sola.
- **No es una prueba de carga:** mide corrección con decenas de ventas a la vez, no tiempos ni volumen (Fase 15).

## 6. Pendientes al cerrar la Fase 8

Ninguno impide cumplir el criterio.

| Pendiente | Origen |
|---|---|
| **Textos legales** (consentimientos): el responsable los entregará en un documento | P5 |
| **Equipo real:** cámara de un celular por `pnpm https:up`, impresora térmica (80 y 58 mm) y A4. Lo prueba el responsable | P40 |
| Formato oficial del manifiesto (MTC o DICAPI) y Hoja de Ruta Electrónica, cuando se tengan | F8-Q9 |
| Reembolsos, penalidades, cambios con aumento de precio, cobro del equipaje e impuestos, con la caja | Fase 11 |
| Boleto por correo o WhatsApp | Fase 12 |
| Pantalla pública de reserva; acceso propio de las agencias | Fase 13 |
| Embarque sin conexión | Fase 14 |
| Tolva con cupo compartido de personas y carga | Fase 10 (P6) |
| Solicitudes ARCO, conservación y anonimización | 8.1 |
| E2E en la CI (requiere Chromium en el runner) | 4.7c |

## 7. Siguiente paso

1. ~~Aprobación del cierre y commit de la 8.7~~: hechos el 2026-11-30.
2. Push y PR de la Fase 8, apilado sobre #13: autorizados, sin merge.
3. El plan de la Fase 9 está autorizado; su código no empieza sin aprobación expresa.
