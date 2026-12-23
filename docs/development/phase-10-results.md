# Fase 10 · Resultados (carga y transporte especial)

- **Fecha:** 2026-12-23.
- **Rama:** `fase-10/plan`, desde el cierre de la Fase 9 (`5ad9195`, PR #15). Local, sin push.
- **Plan y decisiones:** [phase-10-plan.md](phase-10-plan.md): F10-Q1 a F10-Q15, aprobadas el 2026-12-02; P121 a P142, de las revisiones de cada etapa.
- **Criterio de aceptación** ([roadmap](roadmap.md)): «Vehículo y maquinaria pesada con cotización y validación de capacidad».
- **Estado:** ✅ **cumplido y aprobado** (2026-12-23). Lo demuestran:
  - una prueba de integración (`pnpm test:integration`, la que corre la CI), por la API de una empresa creada solo con `CARGO` y `VEHICLE_TRANSPORT`;
  - una prueba E2E en el navegador, con las pantallas de una empresa igual.

## 1. Qué se construyó

| Etapa | Commit | Contenido |
|---|---|---|
| Plan | `c9bdd3b` | Decisiones F10-Q1 a F10-Q15 y normativa revisada |
| 10.1 · Pedidos y cotización | `ff53ffb` | Pedidos con renglones, cotizaciones con versiones y vigencia, tarifario por metro lineal y tarifas de vehículos |
| 10.2a · Contratación | `41a5d17` | Venta con el pago completo en origen, o en destino si la empresa lo permite |
| 10.2b · Asignación | `43b18b2` | Compatibilidad física, espacios y cupos por tramo, aprobación con cuatro ojos y venta rápida de un vehículo |
| 10.3a · Carga y descarga | `8a9b691` | Cargar y descargar en cada parada; el estado del pedido sale de sus renglones |
| 10.3b · Entrega | `d5d1254` | Con documento y placa, autorizados, cobro en destino, fotos y seguimiento público |
| 10.3c · Anulación y manifiesto | `1cf646a` | Anular con devolución antes de cargar; manifiesto de carga cifrado y versionado |
| 10.4 · Tolva compartida | `ee251b7` | Personas y carga comparten los kilos de la tolva |
| 10.5 · Pantallas | `83239d0`, `dd651d1`, `8a18645`, `7f32512`, `c951116`, `696512e` | Maqueta aprobada. Pedidos y venta rápida (a), asignar y aprobar (b), muelle y manifiesto (c), entrega y seguimiento (d), precios de carga y cubierta de vehículos en el editor (e, sin maqueta) |
| 10.6 · Cierre | este documento | Prueba del criterio por la API y con las pantallas. **Solo pruebas y documentación** |

**Migraciones:** las siete de la fase están aplicadas a `yebo_dev`, cada una con su copia previa en `~/yebo-backups/` y su reversión en la cabecera. Las etapas 10.5 y 10.6 no tienen.

| Migración | Copia previa |
|---|---|
| `20261209010000_fase10_1_cargo_quotes` | `yebo_dev-antes-10.1-20261211161637.dump` |
| `20261211010000_fase10_2a_cargo_contracts` | `yebo_dev-antes-10.2a-20261211180002.dump` |
| `20261212010000_fase10_2b_cargo_assignments` | `yebo_dev-antes-10.2b-20261211230043.dump` |
| `20261213010000_fase10_3a_cargo_loading` | `yebo_dev-antes-10.3a-20261211234430.dump` |
| `20261214010000_fase10_3b_cargo_delivery` | `yebo_dev-antes-10.3b-20261212080217.dump` |
| `20261215010000_fase10_3c_cargo_cancel_manifest` | `yebo_dev-antes-10.3c-20261212134604.dump` |
| `20261216010000_fase10_4_shared_truck_bed` | `yebo_dev-antes-10.4-20261216020947.dump` |

## 2. El criterio de aceptación

### 2.1 API

Prueba: [`phase10-criterion.int-spec.ts`](../../apps/api/test/integration/phase10-criterion.int-spec.ts) (6 pruebas). La empresa se configura desde cero por la API: ubicaciones, dos sucursales, ruta con escala, tarifas, tarifario, plano de la motonave y viajes. Cinco personas (mostrador, despacho, supervisión, muelle y entrega) tienen cada una solo sus permisos.

| Prueba | Qué demuestra |
|---|---|
| Configuración | La sesión solo trae `CARGO` y `VEHICLE_TRANSPORT`; reservas, boletos, encomiendas y traslados responden `MODULE_NOT_ENABLED` |
| De la cotización a la entrega | Camión de 18 t y excavadora de 22 t: S/ 1500 + 9,80 m × S/ 120 = **S/ 2676.00**. Sin contratar no se asigna. Ocupan 18 000 kg y 9,5 m, y 22 000 kg y 9,8 m, en los dos tramos. La excavadora queda pendiente: no se carga, y quien la pidió no la aprueba aunque tenga el permiso. No se entrega a medias ni sin la placa; **6 entregas a la vez entregan una**. El seguimiento público no muestra personas, placa ni precio |
| Lo que no cabe | Largo, ancho y peso por unidad por encima del máximo; espacio ocupado; el cuarto camión de 18 t (72 de 60 t) con un espacio libre; la tercera pieza de 10,5 m (31,5 de 30 m). **Todo o nada:** la excavadora del mismo pedido, que sí cabía, tampoco ocupa |
| A la vez | 8 camiones por el mismo espacio y 8 excavadoras por el último cupo de peso: gana una de cada |
| Sin aprobar | Al salir el viaje, la excavadora sin aprobar pierde su lugar y su pedido vuelve a esperar viaje |
| Otra empresa | Con el mismo plan, no ve, no asigna, no entrega ni encuentra en su seguimiento los pedidos ajenos |

**Mutaciones: 11 de 11 detectadas** (la prueba pasa sin cambios antes y después):

| Se rompió | Fallan |
|---|---|
| Aprueba quien pidió la asignación | 1 |
| La maquinaria no pide aprobación | 1 |
| Se asigna sin contratar | 1 |
| Se carga sin aprobar | 1 |
| La salida no libera lo que sigue sin aprobar | 1 |
| No se comparan las medidas con el máximo de la zona | 1 |
| No se revisa el peso por unidad | 1 |
| Los metros lineales no ocupan | 4 |
| No se revisa el cupo del tramo | 1 |
| Se entrega sin verificar la placa | 1 |
| Se entrega sin descargar todo | 1 |

### 2.2 Navegador (E2E)

Prueba: [`31-criterio-fase10.spec.ts`](../../tests/e2e/specs/31-criterio-fase10.spec.ts) (proyecto `criterio10`, 5 pruebas), con la empresa solo de carga de las pruebas 26 a 30. Por la API solo se preparan el viaje y la carga de otros clientes, y se libera uno de ellos; lo demás, con las pantallas:

- **El panel es de carga:** no ofrece Vender, Reservas, Embarque, Recibir, Encomiendas ni Traslados.
- **Pedir, cotizar, aceptar y contratar** el camión y la excavadora por S/ 2 676.00.
- **Lo que no cabe se dice:** quedan 12 000 kg y el camión pesa 18 000; V1 ocupado; V4 corto; la excavadora, más ancha que el máximo de la cubierta de vehículos. Cuando otro cliente deja su lugar, se asigna.
- **Aprobar** en la sesión de otra persona. **Cargar y descargar** en el celular (390 px).
- **Entregar:** con otra placa no se entrega; con la correcta, sí. El seguimiento público dice «Entregada», sin datos personales.

## 3. Totales

Entorno: 2026-12-23, Node 24, PostgreSQL 17 y Redis 7.

| Batería | Resultado |
|---|---|
| Integración completa, sobre la 10.5e | 61 archivos y **728 pruebas** ✅ (12 min). Incluye los criterios de las fases 4 a 9 |
| Criterio de la Fase 10, aparte | 1 archivo y **6 pruebas** ✅. En total, 62 archivos y 734 pruebas |
| Unitarias | Contratos 134, API 168, web 165, plataforma 18 ✅ |
| E2E (Playwright y axe) | **196 ✅ y 3 opcionales omitidas** (12 min). En local: necesita Chromium |
| Tipos, lint y formato | ✅ (salvo `identidad/`, fuera de git) |

**Hallazgos del cierre:** ningún defecto de la aplicación.

## 4. Alcance: qué no prueba este cierre

- **La CI** corre por primera vez con el PR de la fase; estos totales son de ejecuciones en local.
- **Una sola instancia de la API,** y no es una prueba de carga (Fase 15).
- **Equipo real:** la cámara, el celular y las impresoras no se probaron (P40).
- El criterio usa pago en origen. El pago en destino, la anulación y las fotos tienen sus propias pruebas.

## 5. Pendientes al cerrar la Fase 10

Ninguno impide cumplir el criterio.

| Pendiente | Origen |
|---|---|
| Anular un pedido **ya cargado**, solo por incidencia: faltan las incidencias de carga. Diferido a una fase posterior | F10-Q14, P142 |
| Si un vehículo llega sin placa legible, no hay entrega excepcional | 10.5d |
| Las fotos no se pueden borrar ni dicen qué lado muestran | 10.5c, 10.5d |
| «Tarifas» cuenta como «sin precio» la clase VEHICULO de los espacios, que el pedido no usa | 10.5e |
| El probador del tarifario admite hasta 10 m de largo; el pedido, 40 m | 10.5e |
| Formato del manifiesto de carga, por confirmar con la autoridad | 10.5c |
| **Textos legales:** términos de la cotización y declaración del remitente | P5 |
| **Equipo real:** cámara, celular e impresoras | P40 |
| Recorridos de recojo sin viaje | P109 |
| Guía de remisión, comprobantes, caja y crédito | Fase 11 |
| Avisos al cliente | Fase 12 |
| Solicitar una cotización desde el portal | Fase 13 |
| E2E en la CI | 4.7c |

## 6. Siguiente paso

| Id | Pregunta | Recomendación |
|---|---|---|
| P143 | Aprobar el cierre de la Fase 10 y el commit local de la 10.6 | Sí |
| P144 | Push de `fase-10/plan` y su PR, apilado sobre #15, sin merge | Sí, después de P143: la CI correría la fase por primera vez |
| P145 | Autorizar el plan de la Fase 11 (solo el documento) | Después de P144 |

P143 a P145 aprobadas el 2026-12-23.
