# Fase 9 · Resultados (encomiendas y logística)

- **Fecha:** 2026-12-02.
- **Rama:** `fase-9/plan`, desde el cierre de la Fase 8 (`18de058`, PR #14). Local, sin push.
- **Plan y decisiones:** [phase-9-plan.md](phase-9-plan.md): F9-Q1 a F9-Q15, aprobadas el 2026-11-30; P42 a P99, de las revisiones de cada etapa.
- **Criterio de aceptación** ([roadmap](roadmap.md)): «Tenant solo de encomiendas operativo; PIN de 4 dígitos según la regla de negocio».
- **Estado:** ✅ **cumplido y aprobado** (2026-12-02). Lo demuestran:
  - una prueba de integración en la CI (`pnpm test:integration`), por la API de una empresa creada solo con `PARCELS`;
  - una prueba E2E en el navegador, con las pantallas de la empresa solo de encomiendas.

## 1. Qué se construyó

| Etapa | Commit | Contenido |
|---|---|---|
| Plan | `50a080a` | Decisiones F9-Q1 a F9-Q15 y normativa revisada |
| 9.1 · Tarifario | `6649ba6` | Tarifarios con versiones; por peso, volumen, el mayor, la suma, por bulto o fijo; categorías y cotización congelada |
| 9.2 · Recepción | `962555a` | Encomiendas con bultos y etiquetas, remitente y destinatario cifrados, cobro, idempotencia y **clave de 4 dígitos** (argon2id con *pepper*) |
| 9.3 · Almacenes y traslados | `ed9652f` | Traslados por bulto, con o sin viaje; bodega por tramo; la salida del viaje despacha (F9-Q12); faltantes, dañados y de más |
| 9.4a · Entrega | `5a82e45` | Con clave o documento; intentos y bloqueo; freno por persona; reemplazo por el remitente con cuatro ojos; cobro en destino |
| 9.4b · Excepciones | `b7a4bf1` | Entrega excepcional con aprobaciones y evidencia; devolución; anulación; no recogidas |
| 9.5 · Seguimiento | `06a5f11` | Historial que solo se agrega y consulta pública por código, sin datos personales |
| 9.6 · Pantallas | `52df0e0`, `a6f6f3c`, `8430ed0`, `a1f508e`, `513aa97` | Maqueta aprobada. Tarifario, almacenes y ajustes (9.6a); recibir, encomiendas, etiquetas y constancia (9.6b); traslados en escritorio y celular (9.6c); entregar, excepciones y seguimiento público (9.6d) |
| 9.4c · Cambiar la sucursal de recojo | `750be19` | A otra sucursal del mismo distrito o ubicación, antes de entregar |
| 9.7 · Cierre | este documento | Prueba del criterio por la API y con las pantallas. **Solo pruebas y documentación**: sin cambios de código de la aplicación ni de base |

**Migraciones:** las ocho de la fase están aplicadas a `yebo_dev`, cada una con su copia previa en `~/yebo-backups/` y su reversión en la cabecera. Las etapas 9.6a, 9.6b, 9.6d y 9.7 no tienen.

| Migración | Copia previa |
|---|---|
| `20261201010000_fase9_1_rates` | `yebo_dev-antes-9.1-tarifario-20261130163656.dump` |
| `20261202010000_fase9_2_shipments` | `yebo_dev-antes-9.2-recepcion-20261130172843.dump` |
| `20261203010000_fase9_3_transfers` y `20261204010000_fase9_4a_delivery` | `yebo_dev-antes-9.3-9.4a-20261130221311.dump` |
| `20261205010000_fase9_4b_exceptions` | `yebo_dev-antes-9.4b-20261130234442.dump` |
| `20261206010000_fase9_5_tracking` | `yebo_dev-antes-9.5-20261201075542.dump` |
| `20261207010000_fase9_6c_damaged_after_receipt` | `yebo_dev-antes-9.6c-20261201225346.dump` |
| `20261208010000_fase9_4c_pickup_branch` | `yebo_dev-antes-9.4c-20261202000345.dump` |

## 2. El criterio de aceptación

### 2.1 API (CI)

Prueba: [`apps/api/test/integration/phase9-criterion.int-spec.ts`](../../apps/api/test/integration/phase9-criterion.int-spec.ts) (5 pruebas).

- **Una empresa nueva con un plan que solo trae `PARCELS`**, configurada desde cero por la API: ubicaciones, dos sucursales (con su mostrador y su almacén), tarifario publicado, ruta fluvial con escala, lancha con bodega de 100 kg y 10 m³, viajes, la regla de la clave y su gente: mostrador de origen, muelle y mostrador de destino (cada uno limitado a su sucursal) y una supervisora.
- **Los pasajes no existen para ella:** reservas, boletos, manifiestos y la búsqueda de pasajeros del embarque responden `MODULE_NOT_ENABLED`, aunque sea su administrador. La salida y la llegada de los viajes sí (F9-Q12).

| Prueba | Qué demuestra |
|---|---|
| Configuración | La sesión dice `modules: ['PARCELS']`; todo lo de encomiendas se arma sin el módulo de pasajeros |
| La clave al recibir | Obligatoria según la regla; 4 dígitos con ceros (`'42'`, `'00421'`, `42`, `'abcd'` y `' 0042'` se rechazan); la respuesta solo dice `requiresPin`; en la base, un hash `argon2id`. No se entrega lo que no llegó |
| De la recepción a la entrega | Dos encomiendas de 2 bultos cargadas en el viaje (10 kg en la bodega, en los dos tramos); **registrar la salida las despacha**; el destino recibe bulto por bulto y quedan listas; el seguimiento público lo muestra sin nombres ni contenido. Sin clave no se entrega; la incorrecta dice cuántos intentos quedan; la correcta entrega a la destinataria. **10 entregas correctas a la vez entregan una** |
| La regla de la clave | **12 intentos incorrectos a la vez:** 2 avisan los que quedan y 10 encuentran la clave bloqueada (3 intentos). Bloqueada, ni la correcta entrega. El reemplazo lo pide el mostrador y lo aprueba **otra persona**, en su sesión; solo con el documento del remitente; la nueva no sale en la respuesta; la anterior ya no vale y la nueva entrega |
| Nada fuera de la API | Con los registros **encendidos y capturados** (hay peticiones de entrega), ninguna línea tiene la clave, su hash ni un campo `pin`. **Ninguna columna de texto de la base** guarda la clave. Otra empresa con el mismo plan no ve, no entrega y no encuentra en su seguimiento las encomiendas ajenas |

**Mutaciones: 10 de 10 detectadas** (con la línea base comprobada antes y después):

| Se rompió | Fallan |
|---|---|
| Cualquier clave vale | 2 |
| Bloqueada, entrega igual | 1 |
| Nunca se bloquea | 1 |
| Sin el candado de la encomienda (intentos y entregas a la vez) | 1 |
| La salida del viaje, solo con pasajes | 2 |
| El módulo no se revisa | 5 |
| Aprueba quien pidió el reemplazo | 1 |
| La clave se guarda en claro | 4 |
| La clave no se consume al entregar | 2 |
| La clave se escribe en el registro | 1 |

**Estabilidad:** 10 ejecuciones seguidas en verde.

### 2.2 Navegador (E2E)

Prueba: [`tests/e2e/specs/24-criterio-fase9.spec.ts`](../../tests/e2e/specs/24-criterio-fase9.spec.ts) (proyecto `criterio9`, 5 pruebas), con la empresa solo de encomiendas de las pruebas 20 a 23 y **solo con las pantallas**:
- **El panel es de encomiendas:** el carril ofrece Recibir, Encomiendas, Entregar, Excepciones, Traslados, Tarifario y Almacenes, y no Vender, Reservas, Embarque ni Ajustes de venta. Abrir «Vender» por la dirección lo explica.
- **Recibir en Pucallpa** dos bultos con la clave `0730` (empieza en cero): el precio lo da el servidor y sin él no se sigue. La clave no queda en la página ni en el almacenamiento del navegador.
- **Trasladar a Iquitos:** cargar con el código del envío, cerrar la carga y despachar en el escritorio; recibir bulto por bulto en el celular (390 px) y cerrar la recepción.
- **Entregar en Iquitos:** `730` no se envía («La clave son 4 dígitos»); `0731` cuenta y dice cuántos intentos quedan; `0730` entrega a Luis Vela. axe sin hallazgos.
- **La página pública** de la empresa, sin sesión, la muestra entregada con su historial y sin nombres, contenido ni clave.

## 3. Totales

Entorno: 2026-12-02, Node 24, PostgreSQL 17 y Redis 7.

| Batería | Resultado |
|---|---|
| Integración (`pnpm test:integration`, CI) | 53 archivos y **653 pruebas** ✅ (las 648 de la 9.6d y las 5 del criterio). Incluye los criterios de las fases 3 a 9 |
| Unitarias de la API | 168 ✅ |
| Contratos | 106 ✅ |
| Unitarias de `apps/web` | 103 ✅ |
| Unitarias del panel (`apps/platform`) | 18 ✅ |
| E2E (Playwright y axe) | **152 ✅ y 3 opcionales** (capturas y una prueba solo de pantallas estrechas). En local: necesita Chromium |
| Tipos, lint y formato | ✅. El formato solo avisa de `identidad/tokens/yebo-tokens.css`, que no está versionado |

## 4. Hallazgos del cierre

- **Ningún defecto de la aplicación.** Los fallos de las primeras ejecuciones fueron de las pruebas nuevas: una ruta que sí es de encomiendas (la vista del viaje del embarque, por F9-Q12), las medidas que pide una bodega que cuenta el volumen, dos viajes en la misma lancha y hora, y avanzar antes de que llegara el precio (la pantalla lo avisó bien).
- **Una prueba que fallaba por azar · corregida:** buscar la clave como texto la encontraba, 1 de cada 5 veces, dentro de ids, horas o hashes. Ahora se busca como valor suelto; los mutantes «la clave en claro» y «la clave en el registro» se siguen detectando.
- **Hueco en las pantallas (para decidir, P100):** una empresa solo de encomiendas **puede cargar un traslado en un viaje desde el panel, pero no registrar la salida que lo despacha**: esa acción está en «Embarque», que el panel solo muestra con `PASSENGERS`. La API ya lo permite (F9-Q12) y el criterio lo prueba por la API; en pantalla, el criterio usa un traslado «en otro vehículo», que sí se despacha desde el escritorio.
- **El carril** de una empresa solo de encomiendas sigue mostrando «Tarifas» (de pasajes) y «Programaciones», como se observó en la 9.6a (P101).

## 5. Alcance: qué no prueba este cierre

- **Una sola instancia de la API.** Las carreras de la clave y de la entrega se resuelven en PostgreSQL (candado de la encomienda y contador en la misma transacción), probado con decenas de intentos a la vez; dos instancias ya se probaron en el criterio de la Fase 8.
- **Los registros** se capturan en el proceso de pruebas con el nivel `info`; no se revisa un agregador de registros real (Fase 15).
- **No es una prueba de carga** (Fase 15).

## 6. Pendientes al cerrar la Fase 9

Ninguno impide cumplir el criterio.

| Pendiente | Origen |
|---|---|
| Registrar la salida y la llegada de los viajes desde el panel sin `PASSENGERS` | P100 (cierre) |
| «Tarifas» y «Programaciones» en el carril de una empresa solo de encomiendas | P101 (9.6a) |
| **Textos legales** (consentimientos y declaración del remitente) | P5 |
| **Equipo real:** cámara del celular por `pnpm https:up`, impresora térmica (80 y 58 mm) y A4 | P40 |
| Guía de remisión y comprobante de una encomienda, con el contador | Fase 11 |
| Avisos al destinatario por correo o WhatsApp | Fase 12 |
| Carga y maquinaria | Fase 10 |
| Operación sin conexión | Fase 14 |
| E2E en la CI (requiere Chromium en el runner) | 4.7c |

## 7. Siguiente paso

1. Aprobación del cierre y commit de la 9.7 (P102).
2. Push y PR de la Fase 9, apilado sobre #14, sin merge: solo con autorización (P103).
3. El guion y las capturas del video para empresarios fluviales (P91–P96), con una empresa demo ficticia.
