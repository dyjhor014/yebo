# Fase 10 · Carga y transporte especial (plan)

- **Estado:** ✅ Decisiones F10-Q1 a F10-Q15 **aprobadas** por el responsable el 2026-12-02, tal como se recomendaron («aprobado todo, continua»: P121 a P123). Etapa 10.1 autorizada el mismo día. Ninguna otra etapa empieza sin autorización.
- **Rama:** `fase-10/plan`, desde el cierre de la Fase 9 (`5ad9195`, PR #15). Local, sin push.
- **Criterio de aceptación** ([roadmap](roadmap.md)): «Vehículo y maquinaria pesada con cotización y validación de capacidad».
- **Indicación del responsable (2026-11-19):** encomiendas y carga se cobran por peso, por volumen o por ambos; lo decide cada empresa.

## Lo que ya está decidido en la arquitectura

| Fuente | Decisión |
|---|---|
| main-flows F6 | Estados de la carga: `REQUESTED → QUOTED (versiones) → APPROVED → CONTRACTED → SCHEDULED → LOADED → IN_TRANSIT → UNLOADED → DELIVERED`, con `CANCELLED` hasta `CONTRACTED` (con reembolso según política) |
| capacity-and-inventory, ejemplo G | Vehículo en cubierta: **compatibilidad física** (largo, ancho, alto, kg por unidad, rampa) guardada como *snapshot*; en **una** transacción, el espacio (`V3`, exclusión por tramo) y los cupos de peso y metros lineales; con aprobación manual queda `PLANNED` hasta que la apruebe un rol autorizado |
| data-dictionary §10 | `cargo_orders`, `cargo_items` (tipo: general, moto, auto, camioneta, camión, tractor, maquinaria pesada, sobredimensionada), `cargo_quotes` versionadas, `cargo_quote_lines`, `cargo_assignments`, `loading_operations` |
| system-overview §5 | La carga conserva sus entidades y reglas; comparte `sales`, `rate_tables` («también sirven para la carga»), `tracking_events` y `manifests` (tipos `CARGO` y `VEHICLE`) |
| multitenancy §5 | Solicitar, cotizar y contratar: `NEW_COMMERCIAL`. Cargar, descargar y entregar lo contratado: `FULFILL` (también con la empresa suspendida). Devoluciones y saldos: `AFTER_SALES` |
| Fase 6 | Los planos ya tienen `CARGO_DECK`, `VEHICLE_DECK`, espacios `VEHICLE_SLOT` y medidas máximas por zona (`ZoneConstraintsSchema`: largo, ancho, alto, kg por unidad y `manualApproval`). Dimensiones `WEIGHT_KG`, `VOLUME_M3`, `LINEAR_M` y `UNITS` |
| Fase 7 | El motor ya ocupa cupos y recursos por tramo; `allocation_holder` ya tiene `CARGO_ASSIGNMENT` |

**Fuera por el roadmap:** caja, crédito, guía de remisión y comprobantes (11), avisos (12), solicitud de cotización desde el portal (13) y operación sin conexión (14).

## Qué encontré en el código

| Hallazgo | Efecto |
|---|---|
| Las tarifas `fares` ya admiten `VEHICLE_TRANSPORT` (precio por unidad y clase: MOTO, AUTO, CAMIONETA…), pero **nada las vende**: la reserva rechaza las zonas que no son de pasajeros | El transporte de vehículos se vende en esta fase (F10-Q2) |
| `rate_tables.service` ya admite `CARGO`; el cálculo (`computeRateQuote`) cubre peso, volumen, el mayor, la suma, por bulto y fijo | Se reutiliza; falta cobrar por **metro lineal** (F10-Q3) |
| `ChargeBasis` y las categorías de mercancía (`goods_categories`) son de la Fase 9 | Las categorías no aceptadas sirven también para la carga |
| Archivos privados (`FileAsset`, almacenamiento de objetos) ya se usan en la evidencia de entrega y las inspecciones | Fotos y documentos del vehículo sin infraestructura nueva |
| «Salidas» (9.8) se muestra con `PASSENGERS` o `PARCELS` | Hay que sumar `CARGO` y `VEHICLE_TRANSPORT` |
| La plantilla de motonave trae «Cubierta de carga» (12 000 kg y 20 m lineales) sin espacios de vehículo | La prueba del criterio necesita un plano con `VEHICLE_DECK` y espacios `V1…V6` |
| La tolva de la pickup vende pasajeros, sin cupo compartido con la carga (P6, Fase 8) | F10-Q12 |

## Etapas propuestas

| Etapa | Contenido | Verificación |
|---|---|---|
| **10.1 · Pedidos y cotización** | `cargo_orders`, `cargo_items` (medidas, peso, vehículo con placa), cotizaciones versionadas con su desglose congelado, vigencia y aceptación; precio del tarifario o de la tarifa de vehículos, con ajuste autorizado | Unitarias del cálculo (incluido metro lineal) con cifras a mano; integración: versiones, vigencia, una sola aceptada, aislamiento |
| **10.2 · Contratación y asignación** | Venta con el pago (como la Fase 8), asignación a un viaje y tramo con **compatibilidad física** y **capacidad** (espacio + cupos, todo o nada), aprobación manual de la maquinaria | Integración: el ejemplo G completo, 20 asignaciones a la vez por el último espacio y por el último cupo, aprobación con cuatro ojos |
| **10.3 · Carga, descarga y entrega** | `loading_operations` (cargar y descargar en cada parada, con estado y fotos), entrega al consignatario, anulación y devolución, seguimiento (`tracking_events`) y manifiesto de carga y de vehículos | Integración: transiciones, entrega con documento, una sola entrega bajo concurrencia, manifiesto cifrado, seguimiento sin datos personales |
| **10.4 · Tolva compartida** (si F10-Q12 se aprueba) | Zona con personas y peso a la vez; el pasaje suma una persona y el peso por persona que fija la empresa | Integración: el último kilo lo gana uno, pasaje o carga |
| **10.5 · Pantallas** | **Maqueta y revisión con Impeccable antes del código.** Cotizar, contratar, asignar a viaje (con el plano de la cubierta), aprobar, cargar y descargar en el celular, entregar, imprimir cotización y manifiesto, seguimiento | E2E con axe, teclado, modo oscuro y celular |
| **10.6 · Cierre** | Criterio: una empresa **solo con `CARGO` y `VEHICLE_TRANSPORT`** cotiza, contrata, asigna y entrega un camión de 18 t y una excavadora (con aprobación manual) en una motonave, y el sistema rechaza lo que no cabe; `phase-10-results.md` | Criterio en la CI y en el E2E |

Cada etapa con migración documenta su reversión y se aplica a `yebo_dev` solo con aprobación y copia previa. Las etapas pueden partirse (a, b, c) como en las fases 8 y 9.

## Decisiones (aprobadas el 2026-12-02)

| Id | Pregunta | Recomendación | Alternativas |
|---|---|---|---|
| **F10-Q1** | Un flujo o dos | **Un solo pedido de carga** (`cargo_orders`) para la carga general y los vehículos. El módulo decide qué tipos admite: `CARGO` (general, sobredimensionada, maquinaria) y `VEHICLE_TRANSPORT` (moto, auto, camioneta, camión, tractor) | Vender los vehículos como un pasaje (reserva) y la carga aparte |
| **F10-Q2** | Venta rápida de un vehículo | **Cotizar y contratar en un paso** en el mostrador cuando el precio sale de la tarifa (`fares`, `VEHICLE_TRANSPORT`, por clase) y el espacio cabe sin aprobación: la cotización se crea y se acepta en la misma operación, y queda registrada | Siempre con cotización enviada y aceptada después |
| **F10-Q3** | Cómo se cobra la carga general | El tarifario de la Fase 9 con `service = CARGO`: peso, volumen, el mayor, la suma, por bulto o fijo, **más metro lineal** (lo usan las cubiertas). Cada empresa elige; sin factores impuestos | Solo precio manual en cada cotización |
| **F10-Q4** | Maquinaria y sobredimensionada | El tarifario o la tarifa proponen un precio y la persona con el permiso nuevo **`cargo.quote.override`** puede cambiarlo, con motivo; queda el precio calculado y el final | Prohibir el ajuste |
| **F10-Q5** | Cotización | Versiones (`DRAFT → SENT → ACCEPTED`, o `EXPIRED`, `SUPERSEDED`, `REJECTED`). Una nueva versión reemplaza a la anterior. **Vigencia en días que fija la empresa**, sin valor impuesto. La acepta el cliente en el mostrador o por teléfono: se registra quién la aceptó (nombre y documento) y quién lo anotó. Impresión A4 con los términos de la empresa | Aceptación solo presencial con firma |
| **F10-Q6** | ¿La cotización aparta espacio? | **No.** La cotización solo consulta la disponibilidad del viaje propuesto y la muestra («hoy cabe»). El espacio se ocupa al asignar, después de contratar. Si al asignar ya no cabe, se ofrece otro viaje | Apartarlo mientras la cotización está vigente (retención que vence) |
| **F10-Q7** | Pago | **Completo al contratar**, en origen; o en destino si la empresa lo permite (apagado por defecto, como F9-Q4): no se entrega sin cobrar. Sin crédito ni adelantos hasta la caja (Fase 11) | Adelanto y saldo |
| **F10-Q8** | Datos del cliente | **Como la 9.2 (P52):** remitente y consignatario con documento (DNI, CE, pasaporte o RUC), nombres o razón social y teléfono, cifrados con índice ciego, copiados en el pedido sin crear clientes | Usar `customers` (exige sexo y nacionalidad) |
| **F10-Q9** | Datos del vehículo | **Placa, tipo, marca, modelo y color** obligatorios; VIN y número de tarjeta de propiedad opcionales. Fotos del estado (4 lados) al cargar, opcionales por empresa. Dimensiones y peso **declarados**; la empresa puede pedir que se midan al recibir | Exigir VIN y fotos siempre |
| **F10-Q10** | Compatibilidad | Medidas y peso **por unidad** contra los máximos de la zona; con espacio asignado (`VEHICLE_SLOT`), contra el del espacio. Sin medida máxima configurada, no se comprueba esa medida. El resultado se guarda. Ocupa: el espacio (si la zona los tiene), `WEIGHT_KG` y, si la zona los mide, `LINEAR_M` (el largo) y `VOLUME_M3`, **todo o nada** por tramo | Exigir todas las medidas en todas las zonas |
| **F10-Q11** | Aprobación manual | Si la zona la exige (`manualApproval`) la asignación queda `PLANNED` y ocupa el espacio. La aprueba alguien con **`cargo.assignment.approve`** que **no** la pidió (cuatro ojos). Rechazada o sin aprobar al cerrar la venta del viaje, se libera | Sin cuatro ojos |
| **F10-Q12** | Tolva con cupo compartido (P6) | **Incluirla (10.4):** la zona tiene `PERSONS` y `WEIGHT_KG`; cada pasajero suma una persona y el **peso por persona** que fija la empresa | Dejarla fuera hasta que una empresa la pida |
| **F10-Q13** | Entrega | Al consignatario con su documento (comparado con el registrado) o a un tercero autorizado por el remitente antes, como F9-Q11. Vehículos: además la **placa**. Con evidencia (fotos, opcional). Sin PIN | Con PIN como las encomiendas |
| **F10-Q14** | Anulación y devolución | Antes de cargar. Devuelve lo que decida quien tenga `cargo.refund`, con motivo, **sin calcular penalidades** (la política la escribe la empresa en sus términos) y libera el espacio. Cargada, solo por incidencia | Penalidad automática por días de anticipación |
| **F10-Q15** | Seguimiento y manifiesto | Seguimiento público con el código del pedido (`YC-XXXXX-XXXXX`), en la misma página `/seguimiento`, sin datos personales ni placa. Manifiesto de carga y de vehículos por viaje o parada, cifrado y versionado como el de pasajeros (8.5) | Sin seguimiento público |

### Pendientes que llegan a esta fase

- **Recorridos de recojo sin viaje (P109):** quedan fuera salvo que una empresa los pida.
- **Textos legales (P5):** los términos de la cotización y la declaración del remitente se dejan como texto de cada empresa, marcado provisional.
- **Equipo real (P40):** la cámara del celular para las fotos al cargar y descargar.

## Normativa: lo revisado y lo que falta confirmar

> **No es asesoría legal.** Búsqueda del 2026-12-02. No se leyó el texto completo de las normas: no se usan como reglas del sistema hasta que un asesor las confirme.

| Tema | Lo encontrado | Falta |
|---|---|---|
| **Transporte fluvial** | El [Reglamento de Transporte Fluvial (DS 014-2006-MTC)](https://cdn.www.gob.pe/uploads/document/file/1867643/Decreto%20Supremo%20N%C2%B0%20014-2006-MTC%2C%20Reglamento%20de%20transporte%20fluvial..pdf) define el transporte fluvial de carga; [modificado por el DS 014-2011-MTC](https://cdn.www.gob.pe/uploads/document/file/5373174/9997-decreto-supremo-n-014-2011-mtc.pdf). El MTC [publicó un proyecto de reglamento fluvial y lacustre](https://andina.pe/agencia/noticia-proyecto-reglamento-transporte-fluvial-y-lacustre-busca-impulsar-formalidad-874124.aspx) | Si el manifiesto de carga tiene un formato exigido; límites de carga en cubierta con pasajeros; estado del proyecto nuevo |
| **Embarcaciones** | El MTC [exige permiso de operación y matrícula de DICAPI](https://andina.pe/agencia/noticia-viaje-seguro-estas-medidas-deben-cumplir-las-embarcaciones-fluviales-la-amazonia-860996.aspx) | El sistema no valida certificados: la capacidad la escribe la empresa en el plano (como en la Fase 6) |
| **Mercancías peligrosas** | Existe un reglamento terrestre ([DS 021-2008-MTC](https://vlex.com.pe/vid/38708889)) | Qué se exige en el río. Mientras tanto, la empresa las marca como **no aceptadas** (categorías de la Fase 9) |
| **Guía de remisión** | SUNAT cambió en 2026 las reglas de la guía del remitente y del transportista ([RS 108-2026](https://www.sunat.gob.pe/legislacion/superin/2026/000108-2026.pdf), [RS 124-2026](https://www.sunat.gob.pe/legislacion/superin/2026/000124-2026.pdf)) y fijó un periodo sin sanción para la del transportista hasta el 28/02/2027 ([RS 031-2026](https://www.sunat.gob.pe/legislacion/superAdjunta/rsnati/2026/rsnati-000031-2026.pdf)). Nada específico del río | Con el contador, en la Fase 11 |

## Pruebas previstas

- **Capacidad (criterio):** el ejemplo G completo; 20 asignaciones a la vez por el último espacio y por el último cupo de peso; un camión que cabe en metros pero no en peso se rechaza entero; tramos que no se tocan no compiten.
- **Compatibilidad:** cada medida por encima, en el límite y sin máximo configurado; el *snapshot* no cambia si después cambia el plano.
- **Aprobación:** quien pide no aprueba; la rechazada libera; dos aprobaciones a la vez.
- **Cotización:** una sola aceptada bajo concurrencia, vencida no se acepta, el precio congelado no cambia con el tarifario.
- **Privacidad:** documentos y teléfonos cifrados; seguimiento sin datos personales ni placa; aislamiento entre empresas.
- **Criterio:** una empresa sin `PASSENGERS` ni `PARCELS`; pasajes y encomiendas en verde sin cambios.
- **Regresión completa y mutaciones** en cada etapa.

## Preguntas abiertas

| Id | Pregunta | Recomendación |
|---|---|---|
| P121 | Aprobar F10-Q1 a F10-Q15 | Como se recomiendan |
| P122 | Commit de este plan (y del roadmap con la Fase 9 cerrada) | Sí, en `fase-10/plan`, sin push |
| P123 | Autorizar la 10.1 (pedidos y cotización, solo API) | Después de P121 |

- P121 a P123 resueltas el 2026-12-02 («aprobado todo, continua»): decisiones aprobadas como se recomendaron, plan en commit y 10.1 autorizada.

## Etapa 10.1 · Pedidos y cotización: aprobada

Autorizada el 2026-12-02 (P123) y aprobada el 2026-12-11 (commit `ff53ffb`; migración aplicada a `yebo_dev` con copia previa). Solo API: las pantallas llegan en la 10.5.

| Tema | Decisión |
|---|---|
| Módulo | `cargo` (`CargoOrdersService`), con `@RequiresModule('CARGO', 'VEHICLE_TRANSPORT')`: basta uno. Cada renglón exige el suyo (F10-Q1): carga general, sobredimensionada y maquinaria, `CARGO`; moto, auto, camioneta, camión y tractor, `VEHICLE_TRANSPORT` (403 `MODULE_NOT_ENABLED` con el nombre del tipo). Contrato `cargo.ts` en `@yebo/contracts` |
| Permisos nuevos (plantilla Administrador) | `cargo.read`, `cargo.quote` (registrar, cotizar, anotar la aceptación, rechazar y anular), **`cargo.quote.override`** (sensible, F10-Q4) y **`cargo.configure`** (sensible: vigencia y términos) |
| Pedido | En un mostrador (de la sucursal de origen) o una agencia; origen que recibe y destino que entrega, en lugares distintos. Remitente y consignatario como en la 9.2 (F10-Q8): documento y teléfono cifrados, enmascarados al leer. Hasta 50 renglones; cada vehículo en el suyo, con placa, marca, modelo y color (VIN y tarjeta de propiedad opcionales, F10-Q9) y la clase de su tarifa. Peso por unidad; medidas obligatorias salvo en la carga general. Lo registrado no cambia. Código `YC-XXXXX-XXXXX`; búsqueda por código, documento y estado. **Idempotente** (`Idempotency-Key`, como la 8.2) |
| Precio (F10-Q3) | Dos fuentes, sumadas en céntimos: la carga con el **tarifario de la Fase 9 con `service = CARGO`** (sus formas de cobro más el **metro lineal**: el largo de cada unidad por la cantidad, al paso de 1 cm, 10 cm, 50 cm o 1 m), y cada vehículo con la **tarifa por unidad de la ruta** (`fares`, `VEHICLE_TRANSPORT`, su clase, de la ubicación de origen a la de destino, vigente hoy). Sin tarifa para un vehículo: 409 con la clase, el tramo y la placa. El renglón lleva su **cantidad**: N unidades valen lo mismo que N bultos iguales |
| Tarifarios | `rate_tables.service` PARCEL o CARGO; el metro lineal solo en los de carga (también en la base). Cada servicio con su módulo: sin `PARCELS` no se crean tarifarios de encomiendas, y los de un módulo apagado no se ven. Las encomiendas siguen idénticas: lo congelado no gana campos |
| Cotización (F10-Q5) | `POST …/quotes/preview` calcula sin guardar. Emitir exige que la empresa haya fijado la vigencia (1 a 90 días, sin valor por defecto) y el total calculado que vio quien cotiza (si cambió, 409). Cada emisión es una **versión** nueva que reemplaza a la enviada; guarda el desglose congelado, la vigencia (hoy + días, en el calendario de la empresa) y una copia de los términos. `EXPIRED` se calcula: vencida no se acepta |
| Ajuste (F10-Q4) | Otro total, solo con `cargo.quote.override` y su motivo; quedan el calculado y el final. Igual al calculado: 400 |
| Aceptación | De la versión enviada y vigente, con el total que vio el cliente, por mostrador, teléfono o mensaje; con el documento (cifrado) y los nombres de quien acepta y quién lo anotó. El pedido pasa a `APPROVED`: ya no se cotiza. **Una sola aceptada** bajo concurrencia (bloqueo del pedido e índice único) |
| Rechazo y anulación | Rechazar la enviada devuelve el pedido a `REQUESTED`. Anular (con motivo) vale en `REQUESTED`, `QUOTED` o `APPROVED` (aún sin venta) y anula la enviada |
| F10-Q2 (cotizar y contratar en un paso) | Llega con la venta, en la 10.2 |
| Base de datos | Migración `20261209010000_fase10_1_cargo_quotes` (reversión en su cabecera): 4 tablas con RLS forzado; CHECK por tipo de renglón; triggers (partes y renglones no cambian; transiciones del pedido y de la cotización; solo cambian el estado y sus datos; nada se borra); comprobación **diferida** al confirmar (dos partes, renglones completos, estado coherente con las cotizaciones); índices únicos de una enviada y una aceptada; privilegios por columna; el panel de YEBO no lee pedidos ni personas. Aplicada solo a `yebo_test` |
| Diferencias con el diccionario | Ver la nota «Fase 10.1» en `data-dictionary.md` §10: sin `customer_id` ni `sale_id` (llega en la 10.2), vehículo en columnas, desglose en `pricing` en vez de `cargo_quote_lines`, sin `DRAFT` (la vista previa) y `EXPIRED` calculado |

**Pruebas:**
- **Unitarias:** `rates.spec` (15: metro lineal con cifras a mano, pasos, rangos en el borde y cantidad igual a N bultos en cuatro formas de cobro) y `cargo.spec` (9: código, renglones, montos, ajuste, aceptación y ajustes). Web: el editor de encomiendas no ofrece el metro lineal y lista solo los tarifarios de encomiendas.
- **Integración `cargo-quotes.int-spec` (11), con empresas solo de carga y vehículos** (sin `PASSENGERS` ni `PARCELS`): preparación (tarifario de carga por metro lineal, tarifas de vehículos, y la base que rechaza el metro lineal en uno de encomiendas); pedido con camión, excavadora y 40 sacos (cifrado, enmascarado, idempotencia y búsquedas); validaciones; precio a mano (excavadora 9,80 m y sacos 32,00 m a S/ 120 = 5016; camión 1500; total **6516**); ajuste con y sin permiso; aceptación; **12 aceptaciones y 10 emisiones a la vez**; vencida, rechazada y anulada; reglas de la base (también con el dueño de las tablas); aislamiento; permisos, módulos por renglón y empresa suspendida.
- **Mutaciones detectadas: 30 de 30** (12 del cálculo y del contrato, 13 de la API y 5 de la base). Dos sobrevivieron al principio (origen que no recibe y destino que no entrega): se agregaron sus casos y después se detectaron.
- **Matrices actualizadas:** privilegios por tabla y columna, siembra de permisos y modelos de empresa.
- **Regresión completa:** integración 667 (55 suites), E2E 155 (+3 opcionales), unitarias API 168, contratos 118, web 109 y plataforma 18; lint, tipos y formato en verde (el aviso de formato es de `identidad/`, fuera de git).


## Etapa 10.2 · Contratación y asignación: partida en dos

Autorizada el 2026-12-11. Como en las fases 8 y 9, se parte para revisarla por piezas; cada parte se reporta y la siguiente espera su autorización:

| Parte | Contenido |
|---|---|
| **10.2a · Contratación** | La venta con el pago completo (o en destino, si la empresa lo permite) de la cotización aceptada: el pedido pasa a `CONTRACTED`. Solo API |
| **10.2b · Asignación** | `cargo_assignments`: viaje y tramo con compatibilidad física y capacidad (espacio + cupos, todo o nada), aprobación con cuatro ojos, liberación, `SCHEDULED`, y F10-Q2 (cotizar, contratar y asignar en un paso). Solo API |

## Etapa 10.2a · Contratación: aprobada

Aprobada el 2026-12-11 (commit `41a5d17`; migración aplicada a `yebo_dev` con copia previa). La 10.2b se autorizó el mismo día.

| Tema | Decisión |
|---|---|
| Operación | `POST /cargo-orders/:id/contract`, **idempotente** (`Idempotency-Key`, como la recepción de encomiendas), `NEW_COMMERCIAL` (no con la empresa suspendida). Permiso nuevo **`cargo.contract`** (plantilla Administrador): quien cobra no tiene por qué ser quien cotiza |
| Qué se contrata | El pedido `APPROVED` con su cotización aceptada, por **su total** (el que vio el cliente: si no coincide, 409). El precio aceptado se mantiene aunque la cotización ya no esté vigente: la vigencia limita la aceptación, no el cobro. Cada renglón sigue exigiendo su módulo |
| Dónde | En un mostrador de la sucursal de origen o en una agencia, como el registro (F10-Q7: el pago es en origen) |
| Pago (F10-Q7) | **Completo**: los pagos suman exactamente el total (sin pasarela, que es de la venta en línea). O **en destino**, solo si la empresa lo permite (ajuste nuevo de la carga, apagado por defecto, como F9-Q4): no se cobra al contratar; se cobra al entregar (10.3) |
| Venta | La de la Fase 8: concepto nuevo `CARGO_FREIGHT` con el pedido (`sale_lines.cargo_order_id`), una línea por el total, sin descuento. Una sola línea activa por pedido |
| Pedido | `APPROVED → CONTRACTED`, con el modo de pago, quién y cuándo. Anular un pedido contratado llega con la devolución (10.3) |
| Lectura | El pedido muestra la contratación (modo de pago, cuándo) y la venta con sus pagos |
| Base de datos | Migración `20261211010000_fase10_2a_cargo_contracts` (reversión en su cabecera): columnas de la contratación con CHECK; transición nueva en el guardián; la comprobación diferida exige la cotización aceptada en todo pedido contratado y, con pago en origen, exactamente una línea activa (también al anular la línea); la línea de una carga es por el total aceptado, sin descuento, solo de un pedido contratado con pago en origen |

## Etapa 10.2b · Asignación: aprobada

Autorizada el 2026-12-11. Solo API: las pantallas llegan en la 10.5. Aprobada el mismo día (commit `43b18b2`; migración aplicada a `yebo_dev` con copia previa). La 10.3 se autorizó a continuación.

| Tema | Decisión |
|---|---|
| Qué se asigna | **Un renglón** del pedido contratado (todas sus unidades) a un viaje, en una zona del plano del viaje y, si la zona tiene espacios (`VEHICLE_SLOT`), en **uno por unidad** (como `cargo_assignments` del diccionario: por `cargo_item`). Una llamada asigna varios renglones a un mismo viaje: **todos o ninguno** |
| Tramo | Sale del pedido: la primera parada del viaje en el lugar de origen que admite embarque y la siguiente en el lugar de destino que admite desembarque. Si el viaje no hace ese trayecto, 409. No se asigna si el viaje ya salió de la parada de origen |
| Qué zona recibe qué (decisión de implementación) | Carga general: bodega **de carga** (no la de encomiendas) o cubierta de carga. Sobredimensionada y maquinaria: cubierta de carga o de vehículos. Vehículos: cubierta de vehículos o de carga |
| Compatibilidad (F10-Q10) | Largo, ancho y alto de **una unidad** contra los máximos de la zona, y su peso contra el máximo por unidad; con espacio, el largo y el ancho contra los del espacio (su lado mayor y su lado menor en el plano: sirve con cualquier giro). Sin máximo configurado, esa medida no se comprueba; si la zona limita una medida o cuenta metros lineales o volumen y el renglón no trae medidas, 409. El cálculo es puro (`fitCargo` en `@yebo/contracts`) y su resultado se guarda en la asignación (`fit`): no cambia si después cambia el plano |
| Capacidad | En **una** transacción del motor de inventario (titular `CARGO_ASSIGNMENT`): los espacios (exclusión por tramo) y, de la zona, el peso (kg × cantidad), los metros lineales (largo × cantidad), el volumen (al litro, hacia arriba) y las unidades que la zona mida. Una zona sin espacios ni cupos de carga no recibe |
| Aprobación (F10-Q11) | Si la zona exige aprobación manual, la asignación queda **`PLANNED` y ocupa**. La aprueba o la rechaza (con motivo) alguien con el permiso nuevo **`cargo.assignment.approve`** (sensible) que **no** la pidió (cuatro ojos, también en la base). Rechazada, deja de ocupar. Solo antes de que el viaje salga de la parada de origen |
| Liberar | Con el permiso nuevo **`cargo.assign`** y motivo, una asignación pendiente o confirmada, antes de que el viaje salga de la parada de origen: deja de ocupar y se puede volver a asignar. La historia queda |
| Salida del viaje | Al registrar la salida de una parada, las asignaciones que suben ahí y **siguen sin aprobar se liberan** («sin aprobar al cerrar la venta del viaje»). Revertir la salida no las restituye. Para eso, **las horas reales del viaje (viajes del día, llegada, salida y revertir) valen también con solo `CARGO` o `VEHICLE_TRANSPORT`**, como ya valían con solo `PARCELS` (F9-Q12) |
| Pedido | `CONTRACTED → SCHEDULED` cuando **todos** sus renglones tienen una asignación activa (pendiente o confirmada), y vuelve a `CONTRACTED` si se libera o se rechaza una. La carga (10.3) exigirá la confirmada |
| Venta rápida (F10-Q2) | `POST /cargo-orders/:id/quick-sale`, idempotente: para un pedido **recién registrado que trae solo vehículos**, en una transacción se cotiza con la tarifa de la ruta (sin ajuste), se anota la aceptación de quien está presente, se contrata con el pago completo y se asigna al viaje. Exige además `cargo.contract` y `cargo.assign`. Si el precio cambió, no cabe o la zona exige aprobación, 409 y **no queda nada**. Si la empresa no fijó la vigencia, la cotización vale solo ese día |
| Categorías | Asignar, aprobar, rechazar y liberar cumplen lo ya contratado: `FULFILL` (también con la empresa suspendida). La venta rápida, `NEW_COMMERCIAL`. Cada renglón sigue exigiendo su módulo |
| Candados | En todas las operaciones: el viaje (compartido; la salida lo toma exclusivo), el pedido, la asignación y, al final, el motor de inventario. Una salida y una aprobación del mismo viaje no se interbloquean |
| Lectura | El pedido muestra sus asignaciones (viaje, tramo, zona, espacios, estado, compatibilidad y ocupación, decisión y liberación), de la más reciente a la más antigua |
| Base de datos | Migración `20261212010000_fase10_2b_cargo_assignments` (reversión en su cabecera): tabla `cargo_assignments` con RLS forzado y clave compuesta al renglón de su pedido; CHECK de estado, decisión, liberación y cuatro ojos; una sola activa por renglón (índice único); guardián (nace `PLANNED` o `CONFIRMED` según la zona, solo cambian su estado, su decisión y su liberación, una vez cada una; no se borra); comprobación **diferida**: una activa es de un pedido contratado y ocupa exactamente sus espacios y los cupos de su zona en su viaje y tramo, y una rechazada o liberada no ocupa nada; el pedido está programado si y solo si todos sus renglones tienen viaje. Privilegios por columna. Aplicada solo a `yebo_test` |
| Diferencias con el diccionario | Ver la nota «Fase 10.2b» en `data-dictionary.md` §10: con `order_id`, `slot_codes`, `needs_approval` y quién decidió y liberó; estados `PLANNED`, `CONFIRMED`, `REJECTED` y `RELEASED` (los de la carga y la descarga, en la 10.3) |

## Etapa 10.3 · Carga, descarga y entrega: partida en tres

Autorizada el 2026-12-11. Como la 10.2, se parte para revisarla por partes; cada parte espera su propia autorización.

| Parte | Contenido |
|---|---|
| **10.3a · Carga y descarga** | Cargar en la parada de origen, deshacer la carga y descargar en la de destino; el estado del pedido según sus renglones (`LOADED`, `IN_TRANSIT`, `UNLOADED`); la salida libera lo no cargado; el seguimiento interno y la carga del viaje parada por parada. Solo API |
| **10.3b · Entrega** | Al consignatario con su documento o a un tercero autorizado, la placa en los vehículos, evidencia (fotos, también las de la carga), cobro en destino si se contrató así, una sola entrega bajo concurrencia (`DELIVERED`) y el seguimiento público con el código `YC-…` (F10-Q13 y F10-Q15) |
| **10.3c · Anulación y manifiesto** | Anulación y devolución con `cargo.refund` antes de cargar (F10-Q14) y el manifiesto de carga y de vehículos cifrado y versionado (F10-Q15) |

## Etapa 10.3a · Carga y descarga: aprobada

| Tema | Decisión |
|---|---|
| Operaciones | `POST /cargo-orders/:id/assignments/:assignmentId/load`, `…/revert-load` (con motivo) y `…/unload`, con notas opcionales del estado en que llega (de 3 a 500 caracteres). Permiso nuevo **`cargo.load`** (plantilla Administrador): quien estiba no tiene por qué asignar. `FULFILL`, como la asignación |
| Cuándo | **Cargar**: una asignación **confirmada** (la pendiente de aprobación no se carga), en su parada de origen, con el viaje ahí (ya llegó, salvo en la primera parada) y antes de que salga. **Deshacer la carga**: antes de que salga; la asignación sigue y ocupa. **Descargar**: en su parada de destino, con el viaje ya llegado. Todas las unidades del renglón a la vez (la asignación es por renglón) |
| Liberar | Una asignación cargada no se libera: primero se deshace la carga. Descargada, tampoco |
| Estado del pedido | De `CONTRACTED` a `UNLOADED` sale de sus renglones y **manda el más atrasado**: sin viaje → `CONTRACTED`; alguno sin cargar → `SCHEDULED`; alguno cargado y su viaje sin salir → `LOADED`; alguno sin descargar → `IN_TRANSIT`; todos descargados → `UNLOADED`. Una sola función en la base (`cargo_order_progress`) lo calcula para el servicio y para la comprobación diferida. `DELIVERED` llega con la 10.3b |
| Salida del viaje | Además de lo pendiente de aprobación (10.2b), **se libera lo confirmado que no se cargó** («El viaje salió de X sin cargarlo»): no viajó y el pedido vuelve a esperar viaje. Lo cargado pasa a en viaje. Revertir la salida devuelve lo cargado a «cargado» y no restituye lo liberado. Una llegada no se revierte si ya se cargó o se descargó carga en esa parada |
| Seguimiento (F10-Q15) | Tabla `cargo_tracking_events`, propia de la carga (la de las encomiendas es por envío y bulto): cada cambio de estado del pedido y cada carga, carga deshecha o descarga de un renglón, con el viaje y el lugar. La escriben los triggers; solo se agrega. Los pedidos ya registrados empiezan con su registro y su estado de hoy. `GET /cargo-orders/:id/tracking` (`cargo.read`) da los eventos y las cargas con sus notas. El **público** (sin datos personales ni placa) llega con la 10.3b |
| Carga del viaje | `GET /cargo-trips/:tripId` (`cargo.read`): cada parada con lo que sube y lo que baja (pedido, renglón, tipo, placa, zona, espacios, estado, cargado y descargado), para la pantalla del celular (10.5) |
| Fotos (F10-Q9) | Las del estado al cargar pasan a la 10.3b, junto con la evidencia de la entrega (mismo manejo de archivos) |
| Candados | Los de la 10.2b: el viaje (compartido; la salida y la llegada lo toman exclusivo), el pedido, la asignación. Ocho cargas a la vez de la misma asignación: una sola queda anotada |
| Base de datos | Migración `20261213010000_fase10_3a_cargo_loading` (reversión en su cabecera): `cargo_loadings` (solo se agrega; su trigger valida la parada, la hora real del viaje y el estado de la asignación, numera y fija `loaded_at` / `unloaded_at`, que nadie más cambia), `cargo_tracking_events` (solo la escriben los triggers) y las columnas de carga de `cargo_assignments` (CHECK: cargada, sigue confirmada). Los guardianes y la comprobación diferida del pedido se amplían a los estados nuevos. Única función con `EXECUTE` explícito para `yebo_app`: `cargo_order_progress` (SECURITY INVOKER, respeta el RLS; una prueba de privilegios lo fija). Aplicada solo a `yebo_test` |
| Diferencias con el diccionario | Ver las notas «Fase 10.3a» en `data-dictionary.md` §9 y §10: `cargo_loadings` en lugar de `loading_operations` / `loading_operation_items` (es por asignación, y el embarque de pasajeros ya tiene `boarding_records`); `cargo_tracking_events` en lugar de ampliar `tracking_events` |

Aprobada el 2026-12-11 (commit `8a9b691`; migración aplicada a `yebo_dev` con copia previa). La 10.3b se autorizó el mismo día.

## Etapa 10.3b · Entrega: aprobada

| Tema | Decisión |
|---|---|
| Entregar (F10-Q13) | `POST /cargo-orders/:id/deliver`, permiso nuevo **`cargo.deliver`** (plantilla Administrador), `FULFILL`. Un pedido **descargado** (`UNLOADED`), en su sucursal de destino, al **consignatario** con su documento (se compara con el registrado por el índice ciego) o a alguien **autorizado** por el remitente y vigente; sin RUC y sin PIN. Si lleva vehículos, la **placa de cada uno**, verificada a la vista (ni una de menos ni una de más; sin distinguir mayúsculas). Notas opcionales (3 a 500). El pedido pasa a `DELIVERED`, que ya no cambia |
| Una sola entrega | El pedido se bloquea y la base admite **una entrega por pedido** (índice único); seis entregas a la vez: una sola queda |
| Cobro en destino (F10-Q7) | `POST /cargo-orders/:id/collect`, idempotente (`Idempotency-Key`), `AFTER_SALES` como en las encomiendas: en el **mostrador de la sucursal de destino**, por el total aceptado, sin pasarela. Se puede cobrar desde que se contrata hasta antes de entregar; sin el cobro no se entrega («Falta cobrar S/ …»). Seis cobros a la vez con claves distintas: uno solo queda |
| Autorizados (como F9-Q11) | `POST /cargo-orders/:id/pickup-authorizations` y `…/:authorizationId/revoke`: lo decide el **remitente con su documento** (403 si no coincide). Hasta 5 vigentes; se revocan, no se borran; no después de entregar o anular |
| Fotos (F10-Q9 y F10-Q13) | `POST /cargo-orders/:id/assignments/:assignmentId/photos` (`cargo.load`: el estado de un renglón al cargarlo, con la asignación activa y antes de que el viaje salga de su origen) y `…/delivery/photos` (`cargo.deliver`, ya entregado). La imagen en el cuerpo (JPEG, PNG o WebP; hasta 5 MB), se guarda como JPEG **sin metadatos**, privada; hasta 8 por asignación o entrega. `GET /cargo-orders/:id/photos/:evidenceId` (`cargo.read`), nunca pública. Ajuste nuevo de la empresa **`vehiclePhotosOnLoad`** (falso por defecto): un vehículo se carga después de sus **4 fotos** |
| Seguimiento público (F10-Q15) | `POST /public/cargo-tracking` con el código `YC-…` (acepta minúsculas y espacios), en el dominio de la empresa y sin sesión: estado (registrado, contratado, programado, cargado, en viaje, **llegó**, entregado, anulado), ciudades, tipo y cantidad de cada renglón, los cambios de estado con su ciudad y, solo cuando llegó, la sucursal donde recoger. **Sin personas, descripción, valor ni placas.** Mismos límites que el de encomiendas, sumados (60 por minuto y 60 códigos inexistentes por hora por dirección); un código mal escrito y uno que no existe responden igual; con la empresa cerrada, no. La página `/seguimiento`, con la 10.5 |
| Lectura | El pedido muestra a quién autorizó el remitente (documento enmascarado), la entrega (quién recogió, enmascarado) y sus fotos |
| Base de datos | Migración `20261214010000_fase10_3b_cargo_delivery` (reversión en su cabecera): `cargo_pickup_authorizations`, `cargo_deliveries` y `cargo_evidence`, con RLS forzado, guardianes (solo se agregan; las autorizaciones solo se revocan) y privilegios por columna; `file_assets` gana `CARGO_EVIDENCE`; el guardián del pedido admite `UNLOADED → DELIVERED`; comprobación diferida: entregado si y solo si tiene su entrega, y con pago en destino una línea de venta antes de entregar; `tenant_settings.cargo_vehicle_photos_on_load`. Aplicada solo a `yebo_test` |
| Diferencias con el diccionario | Ver la nota «Fase 10.3b» en `data-dictionary.md` §10: tablas propias en vez de `document_asset_ids` / `photo_asset_ids` y de las de las encomiendas (por envío y bulto, con PIN) |

Aprobada el 2026-12-12 (commit `d5d1254`; migración aplicada a `yebo_dev` con copia previa). La 10.3c se autorizó el mismo día.

## Etapa 10.3c · Anulación con devolución y manifiesto: aprobada

| Tema | Decisión |
|---|---|
| Anular con devolución (F10-Q14) | `POST /cargo-orders/:id/refund` con el motivo (3 a 300) y **lo que se devuelve**, de 0 a lo cobrado: lo decide quien tiene el permiso nuevo **`cargo.refund`** (sensible, plantilla Administrador), **sin penalidades calculadas** (la política está en los términos de la empresa). `AFTER_SALES`, como anular boletos. El dinero sale con la caja (Fase 11): aquí queda registrado cuánto |
| Cuándo | Un pedido **contratado o programado** y **sin ningún renglón cargado** (si se cargó, primero se deshace la carga). Sin contratar, sigue la anulación sin devolución de la 10.1; entregado, anulado o ya cargado, no. Cargado, «solo por incidencia»: queda para cuando existan las incidencias de la carga |
| Efecto | En una transacción: se anota la anulación (lo cobrado y lo devuelto), se **liberan los espacios** de sus asignaciones activas («Pedido anulado con devolución»), se anula la línea de venta (y la venta si se queda sin líneas) y el pedido pasa a `CANCELLED`. El seguimiento público lo muestra anulado. Con pago en destino sin cobrar, lo cobrado es 0 |
| Candados | Los viajes de sus asignaciones (compartidos, como liberar), el pedido y las asignaciones. Seis anulaciones a la vez: una sola queda; cargar y anular a la vez: gana uno y el otro recibe 409 |
| Manifiesto (F10-Q15) | `POST /trips/:tripId/cargo-manifests` (`stopSeq` o todo el viaje), `GET /trips/:tripId/cargo-manifests` y `GET /cargo-manifests/:id`, con el permiso nuevo **`cargo.manifest`** (sensible: documentos completos). Emitir, `FULFILL`; ver, `READ`. Como el de pasajeros (8.5): **versiones consecutivas** por viaje o parada, la última es la vigente, el contenido **cifrado** y ligado a su fila. Lista lo confirmado del viaje (lo que no se cargó a tiempo ya se liberó al salir), por parada de subida y por pedido: pedido y renglón, tipo, descripción, cantidad, pesos, medidas, el vehículo (placa, marca, modelo, color, VIN y tarjeta), remitente y consignatario con su documento completo, origen y destino, zona y espacios, y si ya se cargó o descargó; con los totales (renglones, unidades, vehículos y peso). Un solo manifiesto para la carga y los vehículos |
| Registro de accesos | Emitir o ver un manifiesto deja una fila por remitente y consignatario listado (`DOC_NUMBER`, `MANIFEST`) |
| Pasajeros | El manifiesto de pasajeros solo lista y lee los suyos: los de carga no se mezclan |
| Base de datos | Migración `20261215010000_fase10_3c_cargo_cancel_manifest` (reversión en su cabecera): `cargo_cancellations` (una por pedido, solo se agrega; su guardián exige un pedido contratado o programado sin nada cargado y que lo cobrado sea lo de su venta; lo devuelto, de 0 a lo cobrado) con RLS forzado; el guardián del pedido admite `CONTRACTED` o `SCHEDULED` → `CANCELLED`; comprobación diferida: un pedido contratado y anulado tiene su anulación y ninguna venta activa; `manifests` gana el tipo `CARGO` y `cargo_line_count` (el de pasajeros, con pasajeros y sin renglones; el de carga, al revés); `personal_data_access_logs.cargo_order_party_id`. Aplicada solo a `yebo_test` |
| Diferencias con el diccionario | Ver la nota «Fase 10.3c» en `data-dictionary.md` §10 y §11: un tipo `CARGO` para la carga y los vehículos (no `CARGO` y `VEHICLE`), sin `status` ni plantilla, como el de pasajeros |

Aprobada el 2026-12-12 (commit `1cf646a`; migración aplicada a `yebo_dev` con copia previa).

## Etapa 10.4 · Tolva compartida: aprobada

Solo API y base de datos; las pantallas van en la 10.5.

| Tema | Decisión |
|---|---|
| Zona (F10-Q12) | Tipo nuevo **`TRUCK_BED`** («Tolva»): se vende por cantidad y mide **personas y kilos, los dos obligatorios** (sin los kilos, pasajes y carga no compartirían cupo). Es una zona de pasajeros: la publica también una empresa sin carga. Clase de precio por defecto, `TOLVA`. Admite medidas máximas y aprobación manual, como las cubiertas. Los planos con la tolva partida en dos (6.6) siguen igual |
| Pasaje | Ocupa una persona de la zona, el **peso por persona** de la empresa y el aforo de la unidad, todo o nada y por tramo. Un infante en brazos cuenta en el aforo (ejemplo H), pero no suma otra persona ni otro peso en la tolva |
| Peso por persona | `passengerWeightKg` en `GET` y `PUT /booking-settings`: de 1 a 300 kg, con hasta 3 decimales. **Sin valor impuesto:** hasta que la empresa lo fija no se venden pasajes en la tolva (409 con el motivo), pero sí carga. Si el campo no viene al guardar, se queda como estaba |
| Cambio del ajuste | Vale para las ventas nuevas. Lo vendido conserva los kilos que ocupó, y al anularlo o cambiarlo se sueltan esos mismos. Un cambio de boleto ocupa con el peso de hoy |
| Carga | La **carga general** y las **motos**, con `POST /cargo-orders/:id/assignments` como en las demás zonas: ocupa su peso. Lo sobredimensionado, la maquinaria y los demás vehículos, no |
| Mostrador | Las plazas libres de la tolva son las que admiten a la vez su cupo de personas y los kilos que deja la carga, en el peor tramo. Sin el peso por persona, 0 |
| Retenciones vencidas | La carga libera las reservas sin pagar ya vencidas que ocupan la tolva, y el pasaje, los bloqueos vencidos de sus kilos |
| Base de datos | Migración `20261216010000_fase10_4_shared_truck_bed` (reversión en su cabecera): valor `TRUCK_BED` en `zone_kind` y `tenant_settings.passenger_weight_kg` (CHECK de 1 a 300; `UPDATE` para `yebo_app`). Aplicada solo a las bases de prueba |
| Pantallas (10.5) | El editor de planos aún no ofrece «Tolva» ni los ajustes de venta muestran el peso por persona: hoy solo por la API |
| Motor de inventario (corrección) | Los cupos se sumaban en coma flotante y un grupo que cabía justo podía rechazarse (3 × 82,4 kg daba 247,20000000000002). Ahora se suman en milésimas enteras, la precisión de la base. Vale para todos los cupos |
| Verificación | `truck-bed.int-spec.ts` (12), con 10 pasajes y 10 cargas a la vez por el último lugar. Integración 724/724 (61 suites); unitarias: API 168, contratos 134, web 109; E2E de venta 14/14. Mutaciones: 13 de 14 detectadas; la otra es equivalente (la cantidad se redondea de nuevo al escribirla). Se arregló una prueba intermitente de facturación (empate de fechas) |

Aprobada el 2026-12-16 (commit `ee251b7`; migración aplicada a `yebo_dev` con copia previa), con sus tres reglas confirmadas: el infante en brazos no suma persona ni peso en la tolva; entran la carga general y las motos; sin el peso por persona no se venden pasajes en ella, pero sí se lleva carga.

## Etapa 10.5 · Pantallas: maqueta aprobada

Autorizada el 2026-12-16: solo la maqueta, sin código. Lienzo privado nuevo, [Carga y vehículos · maqueta 10.5](https://claude.ai/artifact/BzvTsY4oqdbQmbGXF2BdmF) (el de las etapas 7.5 a 9.8 no se abre desde la cuenta actual). Catorce piezas, de una empresa solo de carga y vehículos, salvo la tolva, de una con pasajes:

1. **Nuevo pedido:** trayecto y personas, renglones (vehículos y carga), revisar y listo.
2. **Venta rápida de vehículo** (F10-Q2) en una pantalla: cambió el precio, espacio ocupado y vendido.
3. **Pedidos:** búsqueda y ficha; cotizar, otro total con motivo, aceptación, contratar, autorizar, anular con devolución y anulado.
4. **Asignar a un viaje:** viaje, zona, plano de la cubierta, compatibilidad por medida y ocupación; no cabe, se ocupó, asignado y liberar.
5. **Por aprobar:** aprobar, rechazar y lo que pidió uno mismo (cuatro ojos).
6. **Carga del viaje**, dentro de «Salidas»: lo que sube y baja, la salida que deja algo sin cargar y el manifiesto con sus versiones.
7. **Celular** (390 × 844): cargar con 4 fotos, deshacer, esperar aprobación y descargar.
8. **Entregar carga:** cobro en destino, placa distinta, documento distinto y entregada.
9. **Ajustes de carga.** 10. **Tolva:** zona en el editor de planos, peso por persona, venta y sin peso fijado.
11. **Seguimiento público** en PC y 12. en el celular: la misma página para `YE-…` y `YC-…`.
13. **Cotización A4** y 14. **manifiesto A4 horizontal**. Los términos y el formato del manifiesto son provisionales (P5 y normativa fluvial).

**Revisión con Impeccable** (solo `detect`, telemetría apagada) y propia, sobre 66 estados y 114 capturas (escritorio y 390 px): el detector solo da el aviso conocido de la fuente de marca; contraste mínimo 5,00:1; controles de 44 px; sin desbordes. Corregidos a la vista: un pedido pagado que aparecía por cobrar, la pestaña activa y el conteo del celular, los desplegables sin indicador y los códigos partidos en el manifiesto.

**Lo que las pantallas necesitan de la API y hoy no existe (P125):**

- **Mostrador de carga:** canales, sucursales, tarifarios de carga, rutas y clases de tarifa de vehículos, sin exigir permisos de configuración.
- **Viajes para asignar:** los que hacen el trayecto del pedido, con sus zonas, espacios libres y ocupados y lo que queda de cada cupo por tramo.
- **Por aprobar:** la lista de asignaciones pendientes y quién pidió cada una (hoy la respuesta no lo dice).
- **Entregar:** buscar por sucursal de destino; hoy solo por código, documento y estado.
- **Carga del viaje:** peso de cada renglón, vehículo y fotos ya tomadas, para no abrir cada pedido.
- **Impresos:** razón social y RUC.

Son lecturas con los permisos que ya existen; no se esperan migraciones (se confirma al implementarlas).

| Id | Pregunta | Recomendación |
|---|---|---|
| P124 | Aprobar la maqueta 10.5 | Sí, con los cambios que se pidan |
| P125 | Agregar esas lecturas a la API, con cada parte | Sí |
| P126 | Partir el código | **10.5a** pedidos, cotización, contratación, venta rápida, ajustes y cotización impresa; **10.5b** asignar, aprobar y tolva; **10.5c** carga del viaje, celular y manifiesto; **10.5d** entrega y seguimiento público. Cada una con sus E2E y su revisión |
| P127 | Autorizar la 10.5a | Después de P124 a P126 |

- P124 a P127 resueltas el 2026-12-16 («aprobado»): maqueta aprobada, lecturas nuevas de la API con cada parte, código en 10.5a–10.5d y 10.5a autorizada.

## Etapa 10.5a · Pedidos, cotización, contratación y venta rápida: aprobada

Autorizada el 2026-12-16 (P127). Sin migración ni permisos nuevos.

**API (solo lecturas, con `cargo.read`):**

| Ruta | Qué devuelve |
|---|---|
| `GET /cargo-desk` | Ajustes, canales por los que atiende la persona, sucursales de origen y destino, tarifarios de carga y tarifas de vehículos vigentes hoy, categorías, y razón social y RUC para los impresos |
| `GET /cargo-desk/trips?originBranchId&destinationBranchId` | Hasta 30 viajes a la venta que hacen el trayecto y no han salido del origen |
| `GET /cargo-desk/trips/:tripId?…` | Las zonas de carga y de vehículos, con sus límites, sus espacios y cupos libres en todo el tramo |

No deciden nada: cotizar, contratar y asignar vuelven a comprobarlo todo. La pantalla usa la misma función de compatibilidad que el servidor (`fitCargo`).

**Panel:** grupo «Carga» en el carril (Nuevo pedido, Pedidos) y «Ajustes de carga» en Configuración; aparecen con el módulo de carga o con el de transporte de vehículos.

- **Nuevo pedido:** cuatro pasos, hasta 50 renglones, medidas en metros. Propone un mostrador que sí reciba carga y la clase de tarifa del tipo de vehículo; avisa si el trayecto no tiene tarifa.
- **Pedidos:** búsqueda por código, documento y estado; la ficha muestra el paso que sigue (cotizar, anotar la aceptación, contratar) y permite emitir otra versión, anotar que no se aceptó, autorizar a quien recoge, anular antes de contratar y anular con devolución.
- **Venta rápida:** precio, espacio y cobro en una pantalla. No ofrece zonas que exigen aprobación. Si otra persona ocupa el espacio o cambia el precio, no se cobra ni se reserva nada, se dice qué cambió y se sigue con el mismo pedido, que ya quedó registrado.
- **Cotización A4:** solo el total final; nunca documentos ni teléfonos. Una versión reemplazada, vencida o rechazada dice «Sin valor».
- **Ajustes de carga:** vigencia, términos, pago en destino y fotos al cargar.

**Cambios en lo que ya existía:** los montos del panel separan los miles («S/ 2 676.00») también en ventas y encomiendas; los pasos, el resumen y los campos de personas y pagos de encomiendas pasaron a piezas compartidas.

**Diferencias con la maqueta:** la ficha de un pedido anulado no dice quién lo anuló (la API no lo devuelve); «Asignar» no tiene botón hasta la 10.5b.

**Hueco encontrado:** una empresa solo de carga no puede configurar sus precios en el panel. «Tarifario» exige el módulo de encomiendas y no maneja el cobro por metro lineal; «Tarifas» exige el de pasajeros. Por la API sí se puede. No estaba en la maqueta, así que no se implementó.

**Verificación:**

- E2E nuevo `26-carga` (empresa solo de carga): pedido con camión y excavadora de principio a fin, venta rápida con el espacio que otra persona ocupa, búsqueda, ajustes e impresión en una hoja A4; axe, teclado, modo oscuro y 390 px. Regresión completa: 163 pasan y 3 opcionales omitidas.
- Integración de carga, encomiendas, reservas y accesos: 117/117; las lecturas nuevas, repetidas tras el último cambio.
- Unitarias, tipos, lint y formato en verde. `importTrace` (Fase 7.1) mide tiempo y puede fallar con todas las suites en paralelo; sola pasa.
- Impeccable (solo `detect`) sobre 25 capturas: sin defectos nuevos; los avisos de contraste son falsos (axe mide el fondo real).

| Id | Pregunta | Recomendación |
|---|---|---|
| P128 | Aprobar la 10.5a y su commit local | Sí |
| P129 | Precios de carga en el panel: abrir «Tarifario» y «Tarifas» a las empresas de carga, con el metro lineal | Sí, como parte propia (10.5e) antes del cierre 10.6: sin ella, una empresa solo de carga depende de la API |
| P130 | Autorizar la 10.5b (asignar, aprobar y tolva) | Sí, después de P128 |

- P128 a P130 resueltas el 2026-12-16 («aprobado, continua»): 10.5a aprobada y en commit, los precios de carga en el panel van como 10.5e antes del cierre 10.6, y 10.5b autorizada.

## Etapa 10.5b · Asignar, aprobar y tolva: aprobada

Autorizada el 2026-12-16 (P130). Sin migración ni permisos nuevos.

**API (solo lecturas):**

| Ruta | Qué cambia |
|---|---|
| `GET /cargo-desk/trips` | Cada viaje trae el espacio libre de sus zonas en todo el tramo: espacios y kilos |
| `GET /cargo-desk/trips/:tripId?…` | Cada cupo dice entre qué paradas está más lleno |
| `GET /cargo-desk/approvals` (nueva, con `cargo.assignment.approve`) | Hasta 50 asignaciones por aprobar, primero lo que sale antes, con quién la pidió, medidas y ocupación |
| Plano del mostrador de pasajes | La tolva dice cuántos kilos ocupan las personas, la carga y los bloqueos, y el peso por persona |

Asignar, aprobar, rechazar y liberar usan las rutas de la 10.2b, que vuelven a comprobarlo todo.

**Panel:**

- **Asignar a un viaje** (desde la ficha del pedido): viajes con su espacio libre; por renglón, zona, espacio en el plano, medidas contra los máximos y barras de ocupación. Si no cabe, dice por qué y propone la zona donde sí. Si otra persona ocupa el espacio, no se asigna ningún renglón y el plano se actualiza.
- **Por aprobar** (grupo «Carga»): aprobar o rechazar con motivo. Quien pidió el lugar lo ve, pero no lo decide.
- **Ficha del pedido:** «Liberar», con motivo, por renglón.
- **Editor de planos:** zona «Tolva (personas y carga)», y límites por unidad y aprobación para la tolva y la cubierta de carga.
- **Ajustes de venta:** peso por persona, sin valor propuesto por YEBO.
- **Vender:** la tolva muestra personas y kilos, qué los ocupa y cuántas personas más caben. Sin el peso por persona, explica por qué no se vende.

**Diferencias con la maqueta:** «Liberar» está en la ficha, no en la pantalla de asignar; con varios renglones, cada uno tiene la casilla «Va en este viaje»; lo aprobado sale de la lista con un aviso; la ocupación de la tolva va dentro de su zona, y en kg, no en toneladas.

**Hueco encontrado:** el editor de planos no permite crear una cubierta de vehículos ni dibujar sus espacios (V1, V2…). Por la API sí se puede. Sin eso, una empresa no puede preparar por su cuenta una motonave que lleve camiones. No estaba en la maqueta, así que no se implementó.

**Verificación:**

- E2E: `26-carga` ampliado (asignar, espacio ganado por otra persona, aprobar y rechazar con una segunda persona, liberar) y `27-tolva` nuevo (editor, peso por persona, venta con carga a bordo); axe, teclado, modo oscuro y 390 px. Regresión completa: 171 pasan y 3 opcionales omitidas. Con las capturas activadas, el recorrido es más lento y un caso de `23-entregar` puede fallar con 401, porque reutiliza una sesión guardada cuyo acceso dura 10 minutos; sin capturas pasa.
- Integración de carga, tolva, mostrador, inventario y criterio de la fase 8: 134/134.
- Unitarias (contratos 134, API 168, web 144, plataforma 18), tipos, lint y formato en verde.
- Impeccable (solo `detect`) sobre 21 capturas: sin defectos nuevos; los avisos de contraste son falsos (axe mide el fondo real). Corregidos a la vista: la tabla de medidas cortada en el celular y el error de Ajustes de venta que seguía visible después de corregirlo.

| Id | Pregunta | Recomendación |
|---|---|---|
| P131 | Aprobar la 10.5b y su commit local | Sí |
| P132 | Cubierta de vehículos y sus espacios en el editor de planos | Sí, como parte de la 10.5e, antes del cierre 10.6 |
| P133 | Autorizar la 10.5c (carga del viaje, celular y manifiesto) | Sí, después de P131 |

- P131 a P133 resueltas el 2026-12-16 («aprobado, continua»): 10.5b aprobada y en commit, la cubierta de vehículos del editor de planos se suma a la 10.5e, y 10.5c autorizada.

## Etapa 10.5c · Carga del viaje, celular y manifiesto: aprobada

Autorizada el 2026-12-16 (P133). Sin migración ni permisos nuevos.

**API:**

| Ruta | Qué cambia |
|---|---|
| `GET /trips/:id/cargo` | Trae el estado del viaje, la unidad y la hora; por renglón, vehículo, peso total, zona y fotos; cuántas fotos se exigen y la ocupación de cada zona |
| Manifiesto de carga | «Lugar» lleva el nombre de la zona, no su código. Los ya emitidos no cambian |

Cargar, deshacer, descargar, subir fotos y emitir usan las rutas de la 10.3.

**Panel:**

- **Salidas** (ahora también para empresas de carga): lo que sube y lo que baja, con peso, lugar y estado, y la ocupación de cada zona. Antes de registrar la salida dice cuánto sale y qué renglones pierden su lugar por no estar cargados o aprobados.
- **Cargar y descargar con el celular** (`/panel/salidas/cargar`): fotos del vehículo cuando la empresa las exige, nota de cómo llega, deshacer con motivo, y bajar al registrarse la llegada. La lista se actualiza cada 30 segundos.
- **Manifiesto de carga y vehículos:** por parada o de todo el viaje, con versiones; se imprime en A4 horizontal. Emitirlo y abrirlo queda registrado.

**Límites conocidos:**

- Las fotos no se pueden borrar ni repetir, y no guardan qué lado muestran: la pantalla solo guía el orden.
- Las fotos todavía no se ven en la ficha del pedido.
- Quien tiene permiso para cargar, pero no para registrar salidas, necesita que le pasen el enlace del viaje.
- En «Embarque», registrar la salida también quita el lugar a la carga sin cargar, pero esa pantalla no lo avisa.
- La lista de manifiestos muestra los renglones, no los vehículos ni los kilos.
- El formato del manifiesto es provisional, por confirmar con la autoridad.

**Verificación:**

- E2E: `28-muelle` nuevo, 6 pruebas (fotos, cargar, deshacer, espera de aprobación, salida que deja carga, llegada, descarga, manifiesto e impresión en A4); axe, foco, modo oscuro y 390 px. Regresión completa: 177 pasan y 3 opcionales omitidas.
- La regresión completa ya pasaba de los 10 minutos que dura el acceso de una sesión guardada, y `23-entregar` daba 401. Las pruebas que comparten sesión ahora la renuevan antes de empezar (`tests/e2e/support/session.ts`).
- Integración de carga afectada: 31/31 (carga, entrega, mostrador y asignaciones) y 6/6 (anulación y manifiesto). No se corrió la integración completa.
- Unitarias (contratos 134, API 168, web 151, plataforma 18), tipos, lint y formato en verde.
- Impeccable (solo `detect`) sobre 16 capturas: dos avisos nuevos de recuadro dentro de recuadro, intencionales (mismo patrón que las confirmaciones).

| Id | Pregunta | Recomendación |
|---|---|---|
| P134 | Aprobar la 10.5c y su commit local | Sí |
| P135 | Avisar en «Embarque» de la carga que pierde su lugar, y mostrar las fotos en la ficha del pedido | Sí, como parte de la 10.5d |
| P136 | Autorizar la 10.5d (entrega y seguimiento público) | Sí, después de P134 |

- P134 a P136 resueltas el 2026-12-16 («aprobado todo, continua»): 10.5c aprobada y en commit, el aviso en «Embarque» y las fotos en la ficha se suman a la 10.5d, y 10.5d autorizada.

## Etapa 10.5d · Entrega y seguimiento público: aprobada

Autorizada el 2026-12-16 (P136). Sin migración ni permisos nuevos.

**API (solo lecturas):**

| Ruta | Qué cambia |
|---|---|
| `GET /cargo-orders` | Filtro `destinationBranchId`, del más antiguo al más nuevo. Cada pedido trae lo que falta cobrar y cuándo se descargó |
| `GET /cargo-orders/:id` | La entrega dice quién la hizo y en qué sucursal |

Cobrar, entregar, autorizar y subir o ver fotos usan las rutas de la 10.3b.

**Panel:**

- **Entregar carga** (`/panel/entregar-carga`): lo descargado en la sucursal con sus días de espera, o búsqueda por código o documento. Cobra primero el pago en destino; luego pide quién recoge y la placa que se ve en cada vehículo. Esa pantalla no muestra la placa registrada hasta que se entrega. Si el documento no está autorizado, el remitente puede autorizar a esa persona ahí mismo.
- **Ficha del pedido:** fotos de la carga y de la entrega, quién entregó y el botón «Entregar».
- **Embarque:** la confirmación de salida dice cuánta carga sale y cuál pierde su lugar (P135).

**Seguimiento público** (`/seguimiento`): una sola página para encomiendas (`YE-`) y carga (`YC-`). Sin las letras del inicio busca en las dos. Muestra las etapas en una ruta, la agencia, la dirección y el teléfono cuando ya se puede recoger, y nunca nombres, valor ni placas. El código no va en la dirección. Un código mal escrito se detecta sin consultar al servidor.

**Límites conocidos:**

- Las fotos de la entrega se toman después de entregar, son opcionales y no se pueden borrar.
- Quien entrega puede elegir cualquier sucursal de recojo: la API no limita la entrega a la sucursal de la persona. El cobro sí exige atender un mostrador de la sucursal de destino.
- Si un vehículo llega sin placa legible, no hay entrega excepcional como en las encomiendas.
- La tabla de «Entregar carga» muestra hasta 50 pedidos, como la de pedidos.
- El aviso de «Embarque» solo lo ve quien puede leer la carga.
- Ajeno a esta etapa (7.3b): «Generar viajes» crea hasta 60 días en una sola transacción. En una corrida con el equipo cargado respondió 503 a los 5 s, el límite por defecto de Prisma; no se repitió en las dos siguientes (P139).

**Verificación:**

- E2E: `29-entregar-carga` nuevo, 7 pruebas (cada etapa del seguimiento en computadora y 390 px, cobro en destino, placa y documento que no son, autorizar, entregar, fotos, dos vehículos, anulada e inexistente); `27-tolva` prueba el aviso de «Embarque». axe, foco, modo oscuro y 390 px. Regresión completa: 185 pasan y 3 opcionales omitidas. `23-entregar` pone a cero el contador de invitaciones por IP: si el recorrido es rápido, todas caben en la misma ventana de 15 minutos y superan el límite.
- Integración de carga afectada: 29/29 (entrega, pedidos, cotizaciones y contratos). No se corrió la integración completa.
- Unitarias (contratos 134, API 168, web 162, plataforma 18), tipos, lint y formato en verde (salvo `identidad/`, fuera de git).
- Impeccable (solo `detect`): en las pantallas nuevas, avisos de recuadro dentro de recuadro, intencionales (mismo patrón que «Entregar» y las confirmaciones).

| Id | Pregunta | Recomendación |
|---|---|---|
| P137 | Aprobar la 10.5d y su commit local | Sí |
| P138 | Autorizar la 10.5e (precios de carga en el panel, con metro lineal, y cubierta de vehículos con sus espacios en el editor de planos) | Sí, después de P137 |
| P139 | Dar más tiempo a la transacción de «Generar viajes», con su prueba, al empezar la 10.5e | Sí |

- P137 a P139 resueltas el 2026-12-23 («si»): 10.5d aprobada y en commit, 10.5e autorizada, y el tiempo de «Generar viajes» se amplía al empezarla.

## Etapa 10.5e · Precios de carga y cubierta de vehículos en el panel: aprobada

Autorizada el 2026-12-23 (P138). Sin migración, rutas ni permisos nuevos. No tenía maqueta: amplía pantallas aprobadas con sus mismos patrones.

**Panel:**

- **Tarifario:** se abre con el módulo de encomiendas o el de carga, y muestra los tarifarios de los que tenga la empresa. Los de carga suman «Por metro lineal», con su paso (exacto, 10 cm, 50 cm o 1 m). Con los dos módulos, cada tarifario dice para qué es y se elige al crearlo; no cambia después.
- **Tarifas:** aparece también con el módulo de transporte de vehículos. Una empresa solo de vehículos ve solo ese servicio y agrega sus clases (CAMION, AUTO…).
- **Editor de planos:** «Cubierta de vehículos» como tipo de zona, y sus espacios V1, V2… por ancho, largo y cantidad. Solo se añaden los que caben y se dice cuántos. Cada espacio se mueve, cambia de tamaño y se quita. La zona nace sin peso ni metros lineales: son topes que pone la empresa. La vista del plano publicado cuenta los espacios.

**API (P139):** «Generar viajes» tiene 60 s para su transacción, en lugar de los 5 s de Prisma; las demás no cambian.

**Límites conocidos:**

- El probador del tarifario calcula una sola unidad, de hasta 10 m de largo. Un pedido admite hasta 40 m.
- El precio de un vehículo sale de la clase que se elige en el pedido, no de la del espacio. Aun así, «Tarifas» pide precio para la clase de los espacios (VEHICULO) y la cuenta como «sin precio».
- Una empresa con transporte de vehículos, pero sin el módulo de carga, no ve «Tarifario»: sus precios están en «Tarifas».

**Verificación:**

- E2E: `30-precios-carga` nuevo, 6 pruebas (tarifario por metro lineal con una cifra a mano, los dos servicios, tarifas de vehículos, cubierta hasta publicarla); axe, teclado, modo oscuro y 390 px. Regresión completa: 191 pasan y 3 opcionales omitidas.
- Integración `schedules`: 8/8. La prueba nueva retrasa cada viaje hasta pasar de los 5 s y, sin el cambio, falla con el mismo 503. No se corrió la integración completa.
- Unitarias (contratos 134, API 168, web 165, plataforma 18), tipos y lint en verde.
- Impeccable (solo `detect`): sin avisos propios de esta etapa; los que salen son de patrones que el panel ya usa.

| Id | Pregunta | Recomendación |
|---|---|---|
| P140 | Aprobar la 10.5e y su commit local | Sí |
| P141 | Autorizar la 10.6 (cierre: el criterio de la fase con una empresa solo de carga y vehículos, y sus resultados) | Sí, después de P140 |
| P142 | Anular un pedido ya cargado «solo por incidencia» (F10-Q14): no existen incidencias de carga | Dejarlo para una fase posterior y anotarlo en los resultados |

P140 a P142 resueltas el 2026-12-23: 10.5e aprobada con su commit local, 10.6 autorizada, y anular un pedido ya cargado queda para una fase posterior.

## Etapa 10.6 · Cierre: aprobada

Autorizada el 2026-12-23 (P141). Solo pruebas y documentación. El criterio, los totales, los pendientes y las preguntas P143 a P145 están en [phase-10-results.md](phase-10-results.md).
