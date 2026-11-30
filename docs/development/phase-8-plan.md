# Fase 8 · Pasajeros y boletos (plan)

- **Estado:** ✅ Decisiones F8-Q1 a F8-Q13 **aprobadas** por el responsable el 2026-11-25, tal como se recomendaron (Q3 con sexo y edad obligatorios; Q11 a Q13 a partir de la normativa revisada). Etapa 8.1 autorizada y aprobada el 2026-11-25; 8.2 autorizada el mismo día y aprobada el 2026-11-27; 8.3 autorizada el 2026-11-27 y aprobada el 2026-11-28; 8.4 autorizada y aprobada el 2026-11-28; 8.5 autorizada el 2026-11-28 y aprobada el 2026-11-29; 8.6 autorizada el 2026-11-29 (maqueta primero): maqueta y 8.6a aprobadas, 8.6b autorizada el mismo día; 8.6b aprobada y 8.6c autorizada el 2026-11-30; 8.6c aprobada, y 8.7 autorizada y aprobada, el mismo día: **fase cerrada**. Ninguna etapa empieza sin autorización.
- **Rama:** `fase-8/plan`, desde el cierre de la Fase 7 (`9c6b370`).
- **Criterio de aceptación** ([roadmap](roadmap.md)): «Venta multicanal sin doble venta bajo concurrencia».
- **Indicación del responsable (2026-11-19):** cada venta registra los datos del pasajero, para la venta y para el manifiesto. No es opcional.

## Lo que ya está decidido en la arquitectura

| Fuente | Decisión |
|---|---|
| main-flows F2 | Venta por tramo: `POST /bookings` con `Idempotency-Key` → retención (`HOLD`, con vencimiento) de los lugares o cupos, con el precio copiado (*snapshot*) → pago → reserva `CONFIRMED`, asignaciones `CONFIRMED` y **boletos `ISSUED`**. Si la retención vence sin pago, un job la pasa a `EXPIRED` y libera el inventario |
| data-dictionary §6 y §8 | `customers` por empresa (documento, correo, teléfono y dirección **cifrados**, con índice ciego para buscar), `bookings`, `booking_items` (tramo, `passenger_snapshot`, clase y tarifa copiadas), `tickets` (código, QR firmado, un boleto vigente por ítem), `luggage_charges`, `boarding_records` y `manifests` (versionados, con *snapshot*) |
| capacity-and-inventory §5–6 | El mismo motor de la 7.4: las ventas ocupan con `holder_type = BOOKING_ITEM`. Doble clic o reintento: `Idempotency-Key` obligatoria. Doble emisión: índice único parcial, un boleto vigente por ítem. Suite §6 completa contra PostgreSQL real |
| security §4–5 | DNI, teléfono y dirección cifrados (AES-256-GCM, ADR-019) con índice ciego (HMAC); se muestran enmascarados (`****5678`). Ver el dato completo exige `customers.pii.read` y queda en `personal_data_access_logs`. La empresa es la titular del banco de datos (Ley N.º 29733); YEBO es el encargado. Datos personales opcionales por defecto, salvo los que exija la operación |
| multitenancy §5 | Nuevas reservas y ventas: `NEW_COMMERCIAL` (no con la empresa suspendida). Embarque, manifiestos y confirmar o cerrar viajes con ventas: `FULFILL`. Anulaciones y cambios sin aumento de precio: `AFTER_SALES` |
| system-overview §4–5 | `bookings · tickets · boarding · manifests` en la capa **L3**; `sales · payments · cash · einvoicing · customers` en la **L2**, sin conocer boletos (líneas genéricas con referencia tipada) |
| Fase 7 | Viajes abiertos a la venta, inventario por tramo, tarifas por par, servicio y clase (con `channel_kind` previsto para la Fase 8, F7-Q1), canales de venta (mostrador, en línea y agencias) y la ficha del viaje en el panel |

**Fuera de esta fase por el roadmap:** caja, arqueos, conciliación y reportes (Fase 11); facturación electrónica (módulo `EINVOICING`, Fase 11); correos y notificaciones (Fase 12); reserva pública desde el portal y desde el celular (Fase 13); embarque sin conexión (Fase 14); encomiendas (Fase 9) y carga (Fase 10).

## Etapas propuestas

| Etapa | Contenido | Verificación |
|---|---|---|
| **8.1 · Clientes y datos personales** | `customers` por empresa con documento, correo y teléfono **cifrados** e índice ciego; búsqueda exacta por documento; vista enmascarada y revelación con `customers.pii.read` y registro de acceso. Finalidades (`data_processing_purposes`) con la base legal «ejecución del contrato de transporte» y «obligación legal (manifiesto)» | Integración: RLS y aislamiento, cifrado en la base (nunca en claro), búsqueda por índice ciego, enmascarado, registro de cada revelación, permisos |
| **8.2 · Reservas y retenciones** | `bookings` y `booking_items` con los **datos del pasajero obligatorios** (F8-Q3) por cada asiento, cama o cupo. Precio desde la tarifa vigente del par y la clase (copiado). Retención con vencimiento por empresa (F8-Q5) en el motor de la 7.4 (`BOOKING_ITEM`). Job que vence las retenciones. `Idempotency-Key` obligatoria | Integración: suite §6 con ventas (no solo bloqueos), idempotencia, vencimiento y reventa, precio copiado aunque cambie la tarifa, aislamiento y permisos |
| **8.3 · Confirmación y boletos** | Confirmar con un **pago registrado** (F8-Q1), sin caja. Boletos `ISSUED` con código y **QR firmado** (F8-Q6), uno vigente por ítem. Boleto imprimible desde el panel | Integración: confirmar solo con el pago completo, un boleto por ítem aunque se reintente, firma del QR verificable y no falsificable |
| **8.4 · Anulación y cambio** | Anular antes de la salida (libera el inventario); cambio de fecha, tramo o lugar como **boleto nuevo** que reemplaza al anterior (`replaced_by`), sin aumento de precio en esta fase (F8-Q7). Sin reembolsos de dinero (Fase 11): la anulación queda registrada | Integración: liberar y revender, cambio atómico (lo nuevo se ocupa antes de soltar lo viejo), historial |
| **8.5 · Embarque y manifiesto** | Embarque **en línea** desde el celular (F8-Q8): leer el QR con la cámara o buscar por documento, con los estados `BOARDED`, `NO_SHOW` y `DENIED` por parada. Manifiesto de pasajeros del viaje, versionado e imprimible, con los datos que exige el documento | Integración: QR válido, vencido y ajeno; un embarque por boleto y parada; manifiesto con sus versiones |
| **8.6 · Pantallas** | **Maqueta y revisión con Impeccable antes del código.** Venta en mostrador (viaje → tramo → lugares en el plano → pasajeros → pago → boleto), reservas y boletos, embarque en el celular y manifiesto | E2E con axe, teclado, modo oscuro y celular |
| **8.7 · Cierre** | Prueba del criterio: **ventas simultáneas desde varios canales** (mostrador, agencia y en línea por la API) sobre los mismos lugares y cupos, sin doble venta; resultados en `phase-8-results.md` | Criterio en la CI (integración) y en el E2E |

## Decisiones (aprobadas el 2026-11-25)

| Id | Pregunta | Recomendación | Alternativas |
|---|---|---|---|
| **F8-Q1** | ¿Cómo se confirma una venta si la caja es de la Fase 11? | **Pago registrado:** la venta se confirma con uno o varios pagos (efectivo, tarjeta, transferencia, Yape o Plin) con monto y referencia, usando ya `sales`, `sale_lines`, `payments` y `payment_allocations`. La caja (apertura, arqueo y cierre) y la conciliación llegan en la Fase 11 y se enganchan a estos pagos sin cambiarlos | Confirmar sin pago (la Fase 11 agrega el cobro): más rápido, pero los boletos de esta fase no tendrían respaldo de cobro |
| **F8-Q2** | ¿Qué canales en esta fase? | **Mostrador** (sucursal, en el panel) y **agencias externas** (con el módulo `AGENCIES`, cada una vende por su canal), más la **API de reservas en línea** que usará el portal. La pantalla pública de reserva es de la Fase 13. El criterio prueba los tres canales a la vez | Solo mostrador; la agencia y lo en línea en la Fase 13 |
| **F8-Q3** | Datos del pasajero (ver «Normativa») | **Obligatorios** en cada lugar o cupo vendido: nombres y apellidos, tipo de documento (DNI, carné de extranjería, pasaporte; para menores, también partida de nacimiento), número, nacionalidad, **edad** (la pide el manifiesto terrestre; se calcula a la fecha del viaje si se registra la fecha de nacimiento) y **sexo**. **Opcionales, que cada empresa puede volver obligatorios:** fecha de nacimiento, teléfono, teléfono de emergencia y correo | Un único formulario fijo para todas las empresas |
| **F8-Q4** | ¿Un mismo pasajero se reutiliza entre ventas? | **Sí, como cliente de la empresa** (no de YEBO): al escribir un documento ya registrado se proponen sus datos, y la venta guarda además una **copia** (*snapshot*) de lo declarado. Nunca hay un directorio global entre empresas | Solo la copia en cada venta, sin clientes |
| **F8-Q5** | Retención antes del pago | **15 minutos por defecto**, configurable por empresa (de 5 a 60) y fija en esta fase para todos los canales. Al vencer, se libera sola (job y comprobación al vender) | Un tiempo distinto por canal |
| **F8-Q6** | Boleto y QR | Código legible del boleto y **QR firmado** (Ed25519, con la clave de la empresa guardada cifrada) con el boleto, el viaje, el tramo y la versión. El embarque verifica la firma; un QR alterado o de otro viaje se rechaza. Boleto **imprimible** (HTML para impresora térmica de 80 mm y A4); el PDF por correo, en la Fase 12 | QR sin firma, solo con el código (más simple; depende siempre de consultar el servidor) |
| **F8-Q7** | Anulación, cambio y reembolso | **Anular** antes de la salida libera el lugar y deja la venta anulada. **Cambiar** fecha, tramo o lugar emite un boleto nuevo enlazado al anterior, sin aumento de precio en esta fase. **Reembolsos de dinero y penalidades por política:** Fase 11, con la caja | Incluir ya reembolsos y penalidades (adelanta parte de la Fase 11) |
| **F8-Q8** | Embarque | **En línea**, desde el navegador del celular con la cámara (lectura del QR) o buscando por documento, sin app nativa. Sin conexión, en la Fase 14 | App nativa; o solo búsqueda manual sin cámara |
| **F8-Q9** | Manifiesto | Manifiesto de pasajeros por viaje (y por parada de subida), **versionado**: cada emisión es una versión nueva que reemplaza a la anterior, con su *snapshot*. Imprimible. Los campos los define la plantilla; el formato oficial de la autoridad (MTC o DICAPI) se ajusta cuando lo tengas | Un listado sin versiones |
| **F8-Q10** | Precio por canal y descuentos | **Sin precio por canal todavía:** un precio por par y clase, como hoy. Descuento manual en el mostrador solo con el permiso `sales.discount` y un motivo, que queda registrado. El precio por canal (previsto en F7-Q1) se agrega cuando lo pidas | Precio por canal ya en esta fase |
| **F8-Q11** | Recién nacidos e infantes en brazos | Un **infante en brazos** (menor de 5 años sin asiento) se registra **dentro del boleto de un adulto**, con sus datos (nombres, documento o partida de nacimiento, edad y sexo) y su parentesco. No ocupa asiento ni cama, **sí cuenta en el aforo de la unidad** (seguridad: chalecos, manifiesto) y sale en el manifiesto. Un adulto lleva como máximo un infante en brazos. Cobro: cero por defecto; la empresa puede fijar un monto («boleto de registro de infante»). Desde los 5 años, asiento propio y pasaje (RNAT) | Venderle al infante su propio boleto sin asiento |
| **F8-Q12** | Gestantes | Es un **dato de salud: dato sensible** (Ley 29733 y su reglamento, DS 016-2024-JUS), que exige **consentimiento por escrito** y trato restringido. Propuesta: una marca **opcional «gestante»**, solo si la pasajera la declara y **consiente por escrito** en la venta (casilla con el texto y su versión, `consent_records`), con la finalidad «atención y seguridad durante el viaje». **Sin semanas de gestación ni diagnóstico.** Si la empresa pide certificado médico desde cierto mes (política de cada empresa, no de la norma), se registra solo «presentó certificado: sí/no». Cifrada, visible con `customers.pii.read` y en la lista de atención del embarque, **no en el manifiesto** para la autoridad salvo que la empresa lo exija | No registrarlo en el sistema (solo verbal en el embarque); o registrarlo sin consentimiento (no cumple la norma) |
| **F8-Q13** | Menores de edad | Al vender a un menor se pide **con quién viaja y su parentesco**. Si viaja **sin su padre ni su madre**, la venta exige la **referencia de la autorización de viaje** (notarial o judicial: número, notaría y fecha), que sale en el manifiesto, como pide el RNAT. El sistema lo **pide y lo registra**; validar el documento físico es tarea del personal | Solo marcar «menor de edad» |


### Pendientes que llegan a esta fase

- **Tolva con cupo compartido** de personas y carga (6.6): las pickups venden pasajeros por la tolva de pasajeros; si personas y carga deben compartir el mismo cupo, hará falta un tipo de zona «Tolva» con las dos medidas. **Propuesta:** dejarlo para la Fase 10 (carga), salvo que lo necesites ya.
- **Equipaje:** se registra en el boleto (piezas y kg) sin cobro; el cobro del exceso (`luggage_charges`) se agrega con la caja (Fase 11).

## Pruebas previstas

- **Suite §6 con ventas:** 50 ventas simultáneas por el mismo asiento y tramo (una gana), tramos contiguos y superpuestos, camarote frente a camas, 25 ventas simultáneas en un cupo, varios cupos en orden inverso, vencimiento y reventa, y reconciliación tras cada prueba.
- **Criterio (8.7):** mostrador, agencia y en línea compitiendo por los mismos lugares y cupos: cero dobles ventas, todas las respuestas con su motivo, idempotencia ante reintentos y reconciliación en la base.
- **Privacidad:** documento y teléfono nunca en claro en la base ni en los registros; revelación registrada; aislamiento entre empresas.
- **Pantallas:** E2E con axe, teclado, modo oscuro y celular, y maqueta aprobada antes del código.

## Normativa revisada (2026-11-25)

> Investigación de fuentes públicas para orientar el diseño. **No es asesoría legal:** los textos vigentes y su aplicación a cada empresa deben confirmarse con un asesor (y, para el manifiesto, con el MTC o la DICAPI).

| Tema | Lo encontrado | Cómo se usa en el plan |
|---|---|---|
| **Manifiesto terrestre** (RNAT, DS 017-2009-MTC, art. 82) | El texto original pedía número de manifiesto, placa, conductores y su licencia, y nombres, apellidos y DNI de los usuarios. La versión modificada añade **edad**, documento (DNI, pasaporte o carné de extranjería), **origen y destino**; para **menores**, el nombre de **con quién viajan y su parentesco**, y si viajan solos, la **referencia del documento que autoriza su viaje**. Debe portarse durante el viaje. Hay una resolución que aprueba un **formato de Manifiesto de Usuarios**, y fuentes recientes mencionan la **Hoja de Ruta Electrónica**: falta confirmar si cambian los campos | F8-Q3 (edad), F8-Q9 (cabecera con placa y conductores; columnas por pasajero), F8-Q13 |
| **Niños en buses** (RNAT) | Los mayores de **5 años** viajan en **asiento propio y pagan pasaje**; está prohibido que un adulto comparta asiento con un mayor de 5 años. No se venden boletos a menores sin **DNI o partida de nacimiento**, ni sin **autorización de viaje** cuando corresponda. Las empresas usan un «boleto de registro de infante» para los menores de 5 años sin asiento (con o sin cobro, según la empresa) | F8-Q11 y F8-Q13 |
| **Viaje de menores dentro del país** (Código de los Niños y Adolescentes, art. 111, modificado por la Ley 32191) | Con uno de sus padres no necesita permiso. Si no viaja con su padre o su madre, la empresa debe exigir **autorización notarial** (para viajes dentro del país basta la de uno de los padres) antes de emitir el boleto. Las fuentes no son del todo claras para el caso del menor que viaja solo | F8-Q13 |
| **Transporte fluvial** (Reglamento de Transporte Fluvial y Lacustre) | Los operadores registran la **lista de pasajeros** (nombres completos) en el sistema de la autoridad y comunican itinerarios y zarpes. Un **proyecto** de reglamento nuevo pide, antes del zarpe, nombres completos y **DNI** de pasajeros y tripulantes. Hay que confirmar si el DS 014-2006-MTC sigue vigente o fue reemplazado | F8-Q9: el manifiesto fluvial con nombres y documento como mínimo; tripulación en la cabecera cuando llegue (Fase 8 o posterior) |
| **Gestantes** | **Ninguna norma** de transporte terrestre encontrada; son **políticas de cada empresa** (p. ej., certificado médico desde el 6.º o 7.º mes). El Minsa solo da recomendaciones. Un dato de embarazo es **dato de salud = sensible** (Ley 29733; DS 016-2024-JUS, vigente desde el 30 de marzo de 2025): exige **consentimiento por escrito** | F8-Q12 |
| **Sexo** | No aparece como obligatorio en las fuentes del manifiesto. Es un dato personal común (no sensible) | F8-Q3, a pedido del responsable |

**Fuentes:**
- [DS 017-2009-MTC, RNAT (SUTRAN)](http://www.sutran.gob.pe/wp-content/uploads/2015/08/ds_017-2009-mtc.pdf) · [RNAT modificado (SUTRAN)](https://www.sutran.gob.pe/wp-content/uploads/2020/08/Reglamento-Nacional-de-Administraci%C3%B3n-de-Transporte-%E2%80%93-DS-N%C2%BA-017-2009-MTC_modificado.pdf) · [RNAT actualizado al 16/05/2025 (SAT)](https://www.sat.gob.pe/TransparenciaV3/Portals/0/Docs/NormasOtrasEntidades/DS_017-2009-MTC_v6.pdf) · [Formato de Manifiesto de Usuarios (gob.pe)](https://cdn.www.gob.pe/uploads/document/file/337853/1_0_1834_.pdf)
- [Reglamento de Transporte Fluvial y Lacustre (gob.pe)](https://cdn.www.gob.pe/uploads/document/file/2511207/Reglamento%20de%20Transporte%20Fluvial%20y%20Lacustre.pdf?v=1637878654) · [Proyecto de reglamento fluvial (gob.pe)](https://cdn.www.gob.pe/uploads/document/file/9111687/7467309-proyecto-reglamento-tfl-1.pdf?v=1764955779)
- [Ley 32191: autorización de viaje de menor (LP Derecho)](https://lpderecho.pe/ley-32191-autorizacion-notarial-viaje-menor-padres/) · [Viajes con menores (El Peruano)](https://www.elperuano.pe/noticia/272123-viajas-con-menores-verifica-los-documentos-que-exige-la-ley-para-evitar-sanciones) · [Autorización de viaje de menores (gob.pe)](https://www.gob.pe/148-autorizacion-de-viaje-para-menores-de-edad-autorizacion-notarial)
- [Cruz del Sur, preguntas frecuentes (infantes)](https://www.cruzdelsur.com.pe/preguntas-frecuentes/) · [Gestantes en bus (El Comercio)](https://elcomercio.pe/vamos/consejos-de-viajes/guia-util-viajar-embarazo-193279-noticia/) · [Recomendaciones del Minsa (Andina)](https://andina.pe/agencia/noticia-minsa-embarazadas-deben-tomar-precauciones-antes-viajar-feriado-1085348.aspx)
- [DS 016-2024-JUS, reglamento de la Ley 29733 (gob.pe)](https://cdn.www.gob.pe/uploads/document/file/7568330/6426760-decreto-supremo-n-016-2024-jus-reglamento-de-la-ley-n-29733-ley-de-proteccion-de-datos-personales-publicado-nov-2024.pdf?v=1738386453) · [Ley 29733 vigente (SMV)](https://www.smv.gob.pe/Uploads/Ley_29733_vigente_2025.pdf)

## Etapa 8.1 · Clientes y datos personales (aprobada el 2026-11-25)

Autorizada el 2026-11-25 («empieza la 8.1») y aprobada el mismo día (commit `0fb2fc2`). Migración aplicada a `yebo_dev` el mismo día.

| Tema | Decisión |
|---|---|
| Módulo | `customers` (capa L2): `CustomersService` (lo usarán la venta, el embarque y el manifiesto) y su controlador. Contrato `customers.ts` en `@yebo/contracts` (tipos de documento con su formato, normalización, enmascarado, revelación y consentimientos) |
| Datos del cliente | Nombres y apellidos por separado, tipo de documento (DNI, carné de extranjería, pasaporte, CPP y partida de nacimiento), número, nacionalidad (ISO 3166, 2 letras), sexo y fecha de nacimiento opcional, **en claro** (los pide el manifiesto); documento, teléfono, teléfono de emergencia y correo **cifrados** (AES-256-GCM, ADR-019; el AAD liga cada texto cifrado a su columna y su fila). La edad del pasajero se guarda con la venta (8.2), a la fecha del viaje |
| Índice ciego | HMAC-SHA256 con una clave **propia** (`BLIND_INDEX_KEY`, distinta de la de cifrado: rotar una no rompe la otra) sobre `empresa ‖ campo ‖ dato normalizado`: el mismo DNI da índices distintos en dos empresas y en dos campos. Busca por documento (exacto, escrito de cualquier forma) y por teléfono o correo más adelante. `init-env.sh` genera la clave (también en la CI) |
| Unicidad | Un cliente por empresa, tipo y número de documento (índice único sobre el índice ciego). El mismo documento en otra empresa es otro cliente (otro banco de datos, F8-Q4) |
| Enmascarado y revelación | Las respuestas van enmascaradas (`****5678`, `r***@correo.pe`). `POST /customers/{id}/reveal` (permiso **sensible** `customers.pii.read`) devuelve los campos pedidos y deja **una fila por campo** en `personal_data_access_logs` (quién, qué, para qué y cuándo), en la misma transacción. `GET /customers/{id}/access-log` lo muestra, con el nombre de quien accedió |
| Finalidades y consentimientos | Catálogo global `data_processing_purposes`: contrato de transporte (CONTRACT), manifiesto (LEGAL_OBLIGATION), atención durante el viaje (CONSENT, **sensible**: la marca de gestante, F8-Q12) y promociones (CONSENT), con el texto y su versión. Un consentimiento solo para finalidades de consentimiento, con la versión vigente del texto y, si es sensible, **aceptación por escrito**; uno vigente por cliente y finalidad; **solo se revoca**, una vez (y se puede volver a dar: otro registro). **Los textos son una propuesta: validarlos con un asesor legal** |
| Base de datos | Migración `20261124010000_fase8_1_customers` (reversión en su cabecera): RLS forzado en las tres tablas de empresa; CHECK de nombres, nacionalidad, longitudes del texto cifrado (≥ 29 bytes) y del índice (32 bytes); triggers `consent_records_guard` (reglas del consentimiento) y `personal_data_access_logs_append_only` (también contra el dueño). `yebo_app`: sin DELETE; UPDATE por columnas (los datos del cliente; del consentimiento, solo la revocación); el registro de accesos, solo INSERT y SELECT. **`yebo_backoffice` no ve clientes ni su registro** (YEBO es el encargado: minimización) |
| Permisos y estados | `customers.manage` (buscar, registrar, corregir y consentir) y `customers.pii.read` (sensible), en la plantilla Administrador. Buscar y ver: READ; registrar y consentir: NEW_COMMERCIAL (con la venta); corregir: AFTER_SALES; **revocar: CONFIGURE_COMPLIANCE** (un derecho del titular: también con la empresa suspendida) |
| Fuera de esta etapa | Políticas de conservación y anonimización, solicitudes ARCO (`data_subject_requests`) y la partición del registro de accesos (cuando el volumen lo pida); las pantallas de clientes llegan con la venta (8.6) |

**Pruebas:**
- **Integración `customers.int-spec` (9):** registrar y buscar (enmascarado, documento escrito de otra forma, por nombre, único por empresa, otra empresa lo registra aparte y no lo ve); en la base nada en claro e índices distintos entre empresas, y el AAD impide descifrar en otra fila o columna; revelar con permiso y su registro (una fila por campo, con el nombre), 403 sin `customers.pii.read` sin registrar nada, 404 desde otra empresa; el registro solo se agrega (privilegios y trigger, también para el dueño); corregir; consentimientos (base legal, por escrito, versión del texto, uno vigente, revocar una vez y volver a consentir); reglas de la base; RLS y el panel de YEBO sin acceso; permisos y estados (suspendida: no registra, pero busca, corrige y revoca).
- **Unitarias:** contrato `customers.spec` (5) e índice ciego `blind-index.spec` (3).
- **Mutaciones detectadas:** revelar sin registrar el acceso (fallan 2); índice ciego sin la empresa (falla 1).
- **Pruebas del esquema actualizadas:** tablas de empresa con RLS, matriz de privilegios (tabla y columna), siembra de permisos y rutas de migración.

## Etapa 8.2 · Reservas y retenciones: aprobada

Autorizada el 2026-11-25 («sí, arranca con la 8.2») y aprobada el 2026-11-27 (commit `69a47b9`).

| Tema | Decisión |
|---|---|
| Módulo | `bookings` (capa L3): `BookingsService` (crear, ver, listar por viaje, anular la retención y ajustes), `BookingExpiryService` (vencer) y su controlador, con el módulo `PASSENGERS`. Contrato `bookings.ts` en `@yebo/contracts` |
| Reserva | Un viaje, un tramo `[fromSeq, toSeq)` (la parada de origen permite subir y la de destino, bajar), un canal y de 1 a 20 pasajeros. Cada pasajero ocupa **un lugar** (asiento, cama o camarote completo, de una zona de pasajeros) o **un cupo** de una zona por personas (zona libre, hamacas), y siempre **una persona del aforo** de la unidad (ejemplo H). Código de 8 caracteres sin 0, O, 1 ni I |
| Precio | La tarifa vigente del par, del servicio de pasajeros y de la clase del lugar (la del recurso o la de la zona) **en la fecha del viaje**: la salida de la parada de origen en el calendario de la empresa. Se copia (`fare_id`, `fare_amount`): una tarifa nueva no cambia las reservas hechas. Sin tarifa, 409 con el par y la fecha. Confirmado el 2026-11-27 (P2): la fecha del viaje, no la de la venta |
| Datos del pasajero (F8-Q3) | Los del cliente de la 8.1 más la edad, que se calcula a la fecha del viaje si se da la fecha de nacimiento (y debe coincidir con la declarada). El documento se copia **cifrado** en la reserva (AAD de su fila). Cada empresa puede exigir la fecha de nacimiento, el teléfono, el teléfono de emergencia y el correo (`passenger_required_fields`). El cliente se reutiliza por documento sin cambiar sus datos (F8-Q4); si no existe, se registra en la misma transacción (dos ventas simultáneas del mismo documento nuevo no chocan) |
| Menores (F8-Q13) | Menor de 18 años a la fecha del viaje: con quién viaja y su nombre (o «viaja solo»); sin su padre ni su madre, la autorización de viaje (notarial o judicial: número, notaría o juzgado y fecha). Lo comprueban el contrato, el servicio y un CHECK |
| Infante en brazos (F8-Q11) | Menor de 5 años en el boleto de un adulto (uno por adulto), con sus datos (documento cifrado) y parentesco. Sin lugar; **cuenta en el aforo**. Cobro de la empresa (`infant_fare_amount`, cero por defecto), sumado al del adulto |
| Gestante (F8-Q12) | Solo una pasajera, con el **consentimiento escrito** de la versión vigente del texto «Atención durante el viaje» (se registra en la venta o se reutiliza el vigente). Se guarda **cifrado** (gestante y si presentó certificado) con el consentimiento que lo permite (trigger); la API de reservas no lo muestra (llegará a la lista de atención del embarque, 8.5) |
| Retención (F8-Q5) | HOLD con vencimiento: 15 minutos por defecto, de 5 a 60 por empresa (`GET/PUT /booking-settings`, CHECK en la base). Todos los lugares se ocupan en **una sola asignación por lotes** del motor (`allocateBatchIn`): candados de todos los recursos en orden de id y luego los contadores en el orden global; titular por pasajero (`BOOKING_ITEM`) |
| Vencimiento | Cada venta de un viaje primero cierra sus retenciones vencidas (EXPIRED, con sus pasajeros, y libera su inventario en la misma transacción); un **job cada minuto** en el worker hace lo mismo en todas las empresas (también suspendidas: liberar no es vender). Una vencida que el job aún no cerró ya se muestra EXPIRED |
| Idempotencia | `Idempotency-Key` obligatoria en `POST /bookings`. La clave se guarda en `idempotency_keys` **en la misma transacción** que la reserva: el reintento simultáneo espera; si la primera falla, no queda clave. Mismos datos: la misma reserva (200 e `Idempotent-Replayed: true`); otros datos: 422 `IDEMPOTENCY_KEY_REUSED`. Sin purga todavía |
| Canales (F8-Q2) | Mostrador (solo si la persona trabaja en su sucursal, F6-Q4), agencia (con el módulo `AGENCIES` y la agencia sin archivar) y en línea; el canal debe estar activo |
| Anular | `POST /bookings/{id}/cancel` con motivo: solo una retención vigente; libera sus lugares y guarda quién y por qué. Una confirmada se anula en la 8.4 |
| Base de datos | Migración `20261125010000_fase8_2_bookings` (reversión en su cabecera): RLS forzado en las cuatro tablas; CHECK de tramo, nombres, cifrado, edad, lugar, montos, menor, gestante, código y ajustes; triggers `bookings_guard` (transiciones; lo demás fijo; no se borra), `booking_items_guard` (nace retenido, consentimiento de la gestante, solo cambia su estado) y `booking_item_infants_guard` (con un adulto; no cambia). `yebo_app`: sin DELETE; UPDATE solo del estado y la anulación. **`yebo_backoffice` no ve reservas** |
| Permisos y estados | `bookings.manage` (reservar, ver y anular retenciones) y `bookings.configure` (ajustes), en la plantilla Administrador. Reservar: NEW_COMMERCIAL; ver y ajustes (leer): READ; anular la retención: AFTER_SALES (también con la empresa suspendida); cambiar ajustes: CONFIGURE |
| Fuera de esta etapa | Confirmar con el pago y emitir boletos (8.3); anular o cambiar una confirmada (8.4); descuentos con `sales.discount` (con la venta, 8.3); varias reservas de una misma persona en un viaje (se permite, confirmado el 2026-11-27, P7; el manifiesto las mostrará); purga de las claves de idempotencia; viajes privados y mínimo de pasajeros (F7-Q6) |

**Pruebas:**
- **Integración `bookings.int-spec` (11):** reservar por mostrador, agencia y en línea (retención de 15 minutos, precio, total, documentos enmascarados, edad, menor con su madre, ocupación del tramo y del aforo, cliente reutilizado); idempotencia (repetir, otra petición con la clave, sin clave, un fallo no deja la clave); suite §6 con ventas (30 reservas del mismo asiento a la vez: 1; 25 en la zona libre de 10 con tramos alternos; la misma clave a la vez); lugares (camarote completo, camas ocupadas con su tramo, lugar inexistente, zona de carga, tramo fuera del viaje, sin tarifa, infante en el aforo y con su cobro, aforo lleno sin ocupar nada); precio copiado; datos del pasajero (edad, menores, autorización, infantes, persona repetida, datos exigidos, gestante cifrada con su consentimiento); vencimiento en la venta y con el job, reventa y anulación; reglas de la base (transiciones, columnas fijas, también con el dueño; CHECK del menor; gestante sin consentimiento; infante con un menor; ajustes; nada en claro; el panel de YEBO sin acceso); aislamiento; permisos y estados. Reconciliación del inventario tras cada prueba.
- **Unitarias:** contrato `bookings.spec` (5).
- **Mutaciones detectadas:** sin el aforo de la unidad (fallan 3), sin vencer las retenciones del viaje al vender (falla 1) y sin respetar la clave ya tomada (falla 1).
- **Pruebas del esquema actualizadas:** matriz de privilegios (tabla y columna), siembra de permisos y tablas de empresa. Suite completa de integración en verde.

## Etapa 8.3 · Confirmación y boletos: aprobada

Autorizada el 2026-11-27 (P4) y aprobada el 2026-11-28 (P11).

| Tema | Decisión |
|---|---|
| Módulos | `sales` (capa L2): `SalesService` registra la venta, sus líneas (con su origen tipado, hoy el pasajero) y sus pagos; no conoce boletos ni reservas. `tickets` (capa L3): `TicketsService` (emitir, ver, verificar) y `TicketSigningService` (claves y firma), con su controlador. `BookingsService.confirm` los une. Contratos `sales.ts` y `tickets.ts` en `@yebo/contracts` |
| Confirmar | `POST /bookings/{id}/confirm` con `Idempotency-Key` obligatoria y `{ payments, discounts }`. Solo una retención vigente (HOLD sin vencer; si venció, 409 y sus lugares ya están libres). En **una transacción**: la clave, el candado de la reserva (el mismo orden que el vencimiento y la anulación), la venta CONFIRMED, la reserva y sus pasajeros CONFIRMED (con la venta y quién confirmó), sus lugares **HELD → CONFIRMED** en el motor (`confirmIn`: bloquea las asignaciones y falla si alguna venció; el vencimiento ya no las toca) y un boleto por pasajero |
| Pago completo (F8-Q1) | De 1 a 5 pagos que suman **exactamente** el total menos los descuentos (sin pagos solo si no hay nada que cobrar). Medios: efectivo, tarjeta, transferencia, billetera (Yape o Plin, con su marca) y pasarela (con su proveedor). Referencia obligatoria salvo en efectivo. En línea no hay efectivo; la pasarela es solo en línea; un pago de la pasarela (proveedor y referencia) no se registra dos veces. Sin caja (Fase 11): el vuelto del efectivo no se registra. |
| Descuento (F8-Q10) | Por pasajero, con monto (no mayor que su precio) y motivo; solo en el **mostrador** y con el permiso **`sales.discount`** (sensible, en la plantilla Administrador). Queda en su línea de venta (`discount`, `discount_reason`) |
| Hora de salida (P12) | Reservar y confirmar cierran a la **salida programada de la parada de subida** (409). En el mostrador, con el margen de la empresa (`counterGraceMinutes`, de 0 a 720 minutos, **0 por defecto**: la empresa lo activa). Migración `20261128010000_fase8_3_departure_cutoff` |
| Idempotencia | Operación `bookings.confirm` en `idempotency_keys`, en la misma transacción. Misma clave y datos: la misma reserva confirmada (200 e `Idempotent-Replayed: true`); otros datos: 422; otra clave sobre una confirmada: 409. Un fallo no deja la clave |
| Boleto (F8-Q6) | ISSUED, código de 10 caracteres sin 0, O, 1 ni I; **uno vigente por pasajero** (índice único parcial). `GET /tickets/{id}` devuelve lo que se imprime: empresa, reserva, viaje, tramo, salida, pasajero con el documento **enmascarado**, infante, lugar, monto pagado, canal y el texto del QR |
| QR firmado (ADR-011) | `YB1.<carga>.<firma>` en base64url: la carga (empresa, clave, boleto, código, viaje y tramo) firmada con **Ed25519** (`node:crypto`, sin librerías nuevas). Una clave por empresa, creada al emitir su primer boleto; la privada **cifrada** (AES-256-GCM, AAD de fila y columna). `GET /ticket-signing-keys` publica las públicas (verificación sin conexión, Fase 14). `POST /tickets/verify` responde `valid` o el motivo: sin formato, de otra empresa, clave desconocida, firma inválida o boleto inexistente o distinto |
| Base de datos | Migración `20261127010000_fase8_3_tickets` (reversión en su cabecera): `sales`, `sale_lines`, `payments`, `payment_allocations`, `tickets` y `ticket_signing_keys` con RLS forzado; CHECK de montos (total = subtotal − descuentos; confirmada = pagada), descuento con motivo, origen de la línea, medios del pago, código, firma (64 bytes) y claves; triggers `sales_guard`, `sale_lines_guard`, `payments_guard`, `payment_allocations_guard`, `tickets_guard` (nace ISSUED, de un pasajero confirmado, con la clave vigente) y `ticket_signing_keys_guard` (también contra el dueño); `bookings_guard` deja poner la venta solo al confirmar. `yebo_app`: SELECT e INSERT, sin UPDATE ni DELETE en las tablas nuevas. **`yebo_backoffice` no ve ventas, pagos ni boletos** |
| Permisos y estados | Confirmar: `bookings.manage`, NEW_COMMERCIAL (no con la empresa suspendida); descuento: además `sales.discount`. Ver un boleto, verificar un QR y las claves públicas: `bookings.manage`, READ (también suspendida). El embarque tendrá su propio permiso (8.5) |
| Fuera de esta etapa | **El boleto impreso** (80 mm y A4, con la imagen del QR): pasa a las pantallas (8.6), con su maqueta y una librería de QR que hay que elegir e instalar (ver P8); impuestos (S5, con el contador); comprobante electrónico (Fase 11); caja, vuelto y reembolsos (Fase 11); anular o cambiar una confirmada (8.4); equipaje (ver P10) |

**Pruebas:**
- **Integración `booking-confirmation.int-spec` (12):** confirmar con efectivo y Yape (venta, pagos, pasajeros y lugares confirmados; el job y la venta ya no los liberan; dos boletos con código y QR; la firma se verifica con la clave pública publicada y la carga es la del boleto; el boleto para imprimir; verificar; la misma clave para la siguiente venta); pago de menos, de más o sin pagos (400 sin dejar nada; la clave del intento fallido se reusa); medios por canal y pasarela no repetida; idempotencia (reintento, otros datos, otra clave sobre una confirmada, otra operación con la misma clave), **10 confirmaciones simultáneas con claves distintas** (1 gana: una línea y un boleto por pasajero) y la misma clave a la vez; vencida o anulada no se confirma; descuento (motivo, tope, todo con descuento sin pagos, no en la agencia, sin `sales.discount` → 403); QR alterado, con un bit distinto, de otra empresa, con otra clave, de un boleto inexistente o con otros datos (firmado con la clave real) y sin formato; reglas de la base (doble emisión, boleto de un retenido, línea repetida, venta sin pagar, CHECK de pagos, privilegios, triggers también con el dueño, una clave vigente, clave privada cifrada y ligada a su fila, el panel de YEBO sin acceso); aislamiento; permisos y estados. Cierre a la hora de salida por canal, con y sin margen, al reservar y al confirmar (P12). Reconciliación del inventario tras cada prueba.
- **Unitarias:** contrato `tickets.spec` (4) y `ticket-signing.service.spec` (3: firma y rearmado del QR, alteraciones, formatos inválidos).
- **Mutaciones detectadas:** sin exigir el pago completo, sin confirmar el inventario, sin verificar la firma y sin el candado de la reserva (falla 1 prueba en cada caso).
- **Pruebas del esquema actualizadas:** matriz de privilegios (tabla y columna), siembra de permisos y tablas de empresa. Suite completa de integración en verde (40 archivos, 526 pruebas).

## Etapa 8.4 · Anulación y cambio: aprobada

Autorizada (P13) y aprobada (P16) el 2026-11-28.

| Tema | Decisión |
|---|---|
| Módulos | `BookingChangesService` (anular y cambiar) y `BookingPlanner` (lo común con la reserva: ajustes, viaje, lugares, tarifa y hora de salida), en `bookings`. `SalesService.cancelLinesIn` y `moveLinesIn`; `TicketsService.cancelIn` y `replaceIn`; motor: `relocateIn` |
| Anular | `POST /tickets/{id}/cancel` (un boleto) y `POST /bookings/{id}/cancel` (una retención, como en la 8.2, o la reserva confirmada entera), con motivo. Libera sus lugares, cierra el boleto (CANCELLED, cuándo, quién y por qué) y su línea de venta. Con el último pasajero se anula la reserva; con la última línea, la venta |
| Dinero | Sin reembolsos (Fase 11): los pagos no cambian. `sale.cancelledTotal` muestra el importe anulado |
| Cambiar | `POST /bookings/{id}/exchange` con `Idempotency-Key`: los pasajeros indicados pasan juntos a otro viaje, tramo o lugar, en una **reserva nueva** de la misma venta y canal (`replaces` / `replacedBy`), con un boleto nuevo cada uno; el anterior queda EXCHANGED con el que lo reemplaza. Los demás siguen en su reserva |
| Precio (F8-Q7) | Sin aumento: si el pasaje nuevo cuesta más que el pagado (antes del descuento), 409. Si cuesta menos, se conserva el importe pagado, sin devolución, y ese importe vale para el siguiente cambio. La línea nueva repite el importe y el descuento de la anterior (trigger): la venta no cambia |
| Hora de salida | Anular y cambiar cierran a la salida programada de la parada de subida (el mostrador, con su margen: P12). El viaje nuevo tampoco puede haber salido |
| Datos del pasajero | Se copian a la fila nueva (documento y marca de gestante, recifrados con su AAD). La marca de gestante solo sigue con su consentimiento vigente. Las edades se recalculan a la fecha nueva: quien ya es adulto deja de llevar acompañante; un adulto que sería menor, o un infante que cumple 5 años, 409 |
| Inventario | **Precisión sobre «lo nuevo se ocupa antes de soltar lo viejo»:** en una sola transacción se suelta lo anterior y se ocupa lo nuevo, todo o nada; si lo nuevo no cabe, se revierte y el pasajero conserva su lugar. Ocupar primero impediría cambiar de asiento o de tramo en un viaje lleno. Los contadores de ambos viajes se bloquean juntos en el orden global: dos cambios cruzados no se interbloquean |
| Rendimiento del motor | La liberación de cupos (7.4) podía tardar más de 1 s con las estadísticas de la tabla desactualizadas, con los contadores bloqueados; las pruebas de cambios simultáneos lo detectaron (503 por el límite de 5 s). Ahora entra por la clave primaria. También beneficia a la anulación y al vencimiento |
| Verificar un QR | Además: anulado (`CANCELLED`) o cambiado (`EXCHANGED`, con el código del que lo reemplaza) |
| Base de datos | Migración `20261128020000_fase8_4_changes` (reversión en su cabecera): columnas de cierre y reemplazo, triggers de transición y de reemplazo, y un trigger diferido: un pasajero anulado no conserva boleto, línea ni lugar. `yebo_app`: UPDATE solo del estado de ventas y líneas, y del cierre del boleto |
| Permisos y estados | `tickets.cancel` (sensible) y `tickets.exchange`, en la plantilla Administrador; anular una retención sigue con `bookings.manage`. AFTER_SALES: también con la empresa suspendida (multitenancy §5) |
| Fuera de esta etapa | Reembolsos, penalidades y cambios con aumento de precio (Fase 11); cambiar quién viaja; no presentados (8.5); cancelar un viaje con ventas |

**Pruebas:**
- **Integración `booking-changes.int-spec` (12):** anular un boleto y la reserva (reventa, venta, pagos, infante); hora de salida y margen; cambio de viaje con historial y cambios encadenados; precio y descuento; viaje lleno, intercambio de asientos y fallo sin efectos; idempotencia y concurrencia (misma clave, claves distintas, cambio contra anulación, el mismo asiento, cambios cruzados entre viajes); copia de datos y edades; validaciones; reglas de la base; aislamiento, permisos y empresa suspendida. Reconciliación del inventario tras cada prueba.
- **Unitarias:** contrato del cambio.
- **Mutaciones detectadas (7):** sin el tope de precio, sin soltar antes de ocupar, sin el candado de la reserva, QR cambiado que vale, sin la hora de salida, gestante sin consentimiento vigente y sin liberar al anular.

## Etapa 8.5 · Embarque y manifiesto: aprobada

Autorizada el 2026-11-28 (P17) y aprobada el 2026-11-29 (P21).

| Tema | Decisión |
|---|---|
| Módulos | `boarding` (embarque y horas reales) y `manifests`, capa L3. Contratos `boarding.ts` y `manifests.ts` |
| Embarcar (F8-Q8) | `POST /trips/{id}/boarding` con el QR (firma, empresa, vigencia, viaje y parada) o con el boleto elegido en la lista. `POST …/boarding/search`: por documento exacto (índice ciego), también el del infante. `GET …/boarding`: paradas con sus horas y conteos, y pasajeros con el documento **enmascarado**. Desde 24 horas antes de la salida programada |
| Denegar y deshacer | `…/boarding/deny` (con motivo; el boleto sigue emitido y puede embarcar después) y `…/boarding/undo` (con motivo), antes de salir. Todo queda en el historial, que solo se agrega |
| Equipaje (P10) | Piezas y peso al embarcar, sin cobro |
| Horas reales (F7-Q4) | `POST /trips/{id}/stops/{seq}/depart` y `/arrive`, en orden, una vez, con la hora del servidor. La salida real cierra la venta, el cambio, la anulación y el embarque de **esa** parada para todos (también el mostrador con margen) y marca **no presentado** (NO_SHOW) a quien no embarcó; a quien se denegó, no |
| Revertir (P19) | `POST /trips/{id}/stops/revert-last` con motivo y **`boarding.correct`** (sensible): la última hora registrada, de una en una. Una salida reabre la parada y devuelve a los no presentados por ella (los embarcados y denegados siguen igual); la primera, el viaje a la venta; la llegada final, a en viaje. Historial de horas en `trip_stop_events`, que solo se agrega. Migración `20261129020000_fase8_5_revert_times` |
| Estados del viaje | OPEN_FOR_SALE → **DEPARTED** al salir de la primera parada (las siguientes siguen vendiendo) → **ARRIVED** al llegar a la última. CONFIRMED, BOARDING y CLOSED no se usan todavía |
| Lista de atención (F8-Q12) | `GET …/boarding/care`: gestantes con consentimiento vigente; cada consulta, en el registro de accesos (`CARE`) |
| Manifiesto (F8-Q9) | `POST /trips/{id}/manifests` (todo el viaje o una parada), `GET` del viaje y de cada uno. Versiones consecutivas que no cambian; la última es la vigente. Cabecera con razón social y RUC, unidad y matrícula, y la **tripulación escrita al emitir** (no hay registro de tripulantes). Documentos completos, nacionalidad, sexo, edad, origen y destino, lugar, menores con su acompañante y autorización, e infantes. **Sin la marca de gestante.** Tras salir de una parada, de ella solo los embarcados. Contenido **cifrado**; emitir o ver deja una fila por persona en el registro de accesos. El formato oficial (MTC o DICAPI) se ajusta cuando lo tengas |
| Candados | El viaje primero (compartido al embarcar, confirmar, cambiar o anular; exclusivo al salir, llegar o emitir) y después los boletos: ningún boleto queda emitido sin resolver al salir |
| Base de datos | Migración `20261129010000_fase8_5_boarding` (reversión en su cabecera): `boarding_records`, `manifests`, horas reales, y los triggers de viajes, paradas, asignaciones y boletos |
| Permisos y estados | `boarding.manage`, `boarding.correct` (sensible) y `manifests.issue` (sensible), en la plantilla Administrador. FULFILL: también con la empresa suspendida |
| Fuera de esta etapa | Desembarque (ALIGHTED) y boleto COMPLETED; embarque sin conexión (Fase 14); liberar el lugar de un no presentado; incidencias del viaje; pantallas, cámara e impresión (8.6) |

**Pruebas:**
- **Integración `boarding.int-spec` (10):** embarque por QR y lista, doble lectura simultánea, rechazos (otro viaje, otra parada, antes de tiempo, anulado, falso), equipaje; búsqueda, denegar y deshacer; horas reales, no presentados, cierre por parada y fin del viaje; revertir horas; embarques, anulaciones, confirmaciones y salida a la vez; lista de atención; manifiesto; reglas de la base; aislamiento, permisos y empresa suspendida. Reconciliación tras cada prueba.
- **Mutaciones detectadas (12; además, al revertir: no presentados sin devolver, sin permiso propio y la primera en vez de la última):** sin candado del boleto, boleto de otro viaje, denegado como no presentado, salida real que no cierra la venta, sin bloquear el viaje al confirmar, sin la ventana de 24 horas, atención con consentimiento revocado, manifiesto con quien no embarcó y sin registro de accesos. (La del manifiesto sobrevivía al principio: se añadió el caso del pasajero denegado.)
- **Ajustadas:** dos aserciones de `trips.int-spec` (mensaje del viaje terminado y un cambio real de hora), y las matrices de privilegios y permisos. Suite completa: 42 archivos, 548 pruebas.

## Etapa 8.6 · Pantallas: maqueta aprobada

Autorizada el 2026-11-29 (P22): primero la maqueta y la inspección de librerías. En el lienzo de la [maqueta 7.5](https://claude.ai/artifact/M9KUCDqKirchiFHpUs13C5) (privada), una fila nueva «8.6 · Venta, boletos, embarque y manifiesto» con ocho piezas:

1. **Vender pasaje** (interactiva): viaje y tramo, lugares en el plano (asientos, camas y cupos), pasajeros (cliente ya registrado, infante, gestante con consentimiento, menor con acompañante y autorización), pago con varios medios y el tiempo de la retención, y boletos. El resumen acompaña todo el proceso.
2. **Reservas y boletos** (interactiva): reservas del viaje y detalle con reimprimir, cambiar y anular (confirmación con lo que pasa con el dinero).
3. **Embarque del viaje** (interactiva): paradas con horas y conteos, **confirmación de la salida** con los nombres de quienes quedarán no presentados, revertir la última hora, pasajeros, lista de atención y manifiesto por versiones.
4. **Embarque en el celular** (interactiva, 390 × 844): cámara, boleto válido con equipaje, rechazo con su motivo y búsqueda por documento.
5. **Ajustes de venta:** retención, margen del mostrador, datos exigidos e infante.
6. **Boleto de 80 mm**, 7. **boleto A4** y 8. **manifiesto A4 horizontal**. El QR de la maqueta es una muestra sin valor.

**Revisión con Impeccable** (solo `detect`, telemetría apagada) y propia:
- **Detector:** 8 avisos de «fuente demasiado usada» por Inter (falso positivo: es la tipografía de la marca). 3 de interlineado en el manifiesto, **corregidos**.
- **Contraste:** 18 pares; texto entre 5,00:1 y 16,24:1 y borde de los campos en 3,09:1 (mínimo 3:1).
- **Revisión visual sobre capturas** (17 estados, y las cinco de escritorio a 390 px sin desbordar): **corregidos** el infante que faltaba en la venta, la confirmación de la salida lejos de su botón, botones sin separación y un título ambiguo.

**Librerías inspeccionadas (nada instalado):** paquetes descargados a una carpeta temporal, sin ejecutar scripts.

| Paquete | Para qué | Resultado |
|---|---|---|
| **`qr` 0.7.2** (MIT o Apache-2.0) | Dibujar **y** leer | **Recomendada.** Sin dependencias ni scripts de instalación; publicada con atestación de procedencia (SLSA); sin avisos en OSV; sin red, `eval` ni almacenamiento en el código. 5,4 KB para dibujar y 7,3 KB para leer (dato de su documentación, comprimido). Leyó 10 de 10 un QR del tamaño real, también con ruido fuerte (1 a 3 ms) |
| `uqr` 0.1.3 (MIT) | Solo dibujar | Correcta y pequeña, sin atestación; haría falta otra para leer |
| `jsqr` 1.4.0 (Apache-2.0) | Solo leer | 56 KB, 6 de 10 con ruido fuerte y 15 a 28 ms |
| `lean-qr` 2.7.4 (MIT) | Solo dibujar | 3,5 KB; haría falta otra para leer |
| `zxing-wasm`, `@zxing/library` | Leer | De 3,5 a 11,9 MB sin empaquetar: desproporcionadas |

- **Tamaño del QR:** la carga real tiene 369 caracteres: 77 × 77 módulos con corrección media. A 4 puntos por módulo en una térmica de 203 ppp son unos 42 mm: cabe en el rollo de 80 mm (72 mm útiles).
- **Cámara:** exige HTTPS (en local, `pnpm https:up`) y el permiso del navegador; sin él, se busca por documento. La imagen se procesa en el celular y no se envía.

**Boleto con la identidad YEBO (2026-11-29, a pedido del responsable):** el diseño de `identidad/YEBO — Boleto de transporte.pdf` (horizontal con talón de QR y celular) reemplaza las piezas 6 y 7. Con el **isotipo oficial** (`identidad/brand/yebo-isotipo.svg`, idéntico al de la aplicación), porque el PDF traía otro símbolo. Cinco piezas: **digital** (PC: boleto horizontal; con menos de 900 px cambia al modo celular), **celular**, **PDF A4** (boleto recortable e itinerario), **térmica 80 mm** (176 × 80, girada) y **térmica 58 mm**. Las térmicas van en blanco y negro sin manchas grandes: el azul sólido se imprime mal en papel térmico. Corregidos del PDF: textos encimados y que rozaban el talón, y letra menor de 12 px. El logo de la empresa es un espacio reservado. El isotipo se agregó también al carril del panel y al manifiesto. Detector: 3 avisos que se aceptan en las térmicas (espaciado uniforme, talón e interlineado de 1,25 por el alto del rollo) y la fuente de marca. Contraste nuevo: de 6,38:1 a 13,31:1.

**Para el código (8.6b):** la vista del boleto suma modalidad, embarcación y matrícula, llegada y duración, razón social y RUC, y el logo de la empresa (ya existe en su sitio).

**División propuesta del código:** 8.6a venta y ajustes; 8.6b reservas, cambio, anulación y boletos impresos; 8.6c embarque (escritorio y celular) y manifiesto. Cada una con sus E2E (axe, teclado, modo oscuro y celular) y su revisión.

### Etapa 8.6a · Vender pasaje y Ajustes de venta: aprobada

Autorizada el 2026-11-29 (P26).

| Tema | Decisión |
|---|---|
| Hallazgo previo | Quien vende (`bookings.manage`) no podía leer viajes, disponibilidad, precios, canales ni el texto del consentimiento: cada uno exige su permiso de gestión. Darlos a un cajero sería excesivo |
| API del mostrador | `booking-desk` (solo lectura, `bookings.manage`, READ): `channels` (mostrador y agencias en los que la venta lo aceptaría), `trips` (viajes con una parada de subida ese día y cuáles están cerradas para ese canal), `trips/{id}` (lugares y cupos libres en **todo** el tramo, con su posición y precio; sin tarifa, precio nulo), `customer` (por documento exacto: nombres, nacionalidad, sexo y nacimiento; sin contactos) y `care-consent`. Reutiliza las reglas de la venta (`BookingPlanner`, `loadChannel`): lo que se muestra es lo que se cobra. Sin migración |
| Vender | `/panel/vender`: viaje y tramo, lugares (asientos en su posición, camarotes con sus camas y cupos), pasajeros (cliente registrado, menor, infante, gestante), pago (hasta 5 medios, descuento con permiso) y boletos (`YB-XXXXX-XXXXX`). El resumen acompaña todo |
| **Diferencia con la maqueta** | Los lugares se retienen al **terminar los pasajeros**, no al elegirlos: la reserva exige sus datos (F8-Q3). El tiempo corre desde ahí. Con la retención hecha no se vuelve atrás: se libera y se elige de nuevo |
| Idempotencia | La clave se conserva mientras la petición sea la misma: reintentar no reserva ni cobra dos veces |
| Ajustes | `/panel/ajustes-venta`: retención, margen del mostrador, datos exigidos y cobro del infante |
| Carril | Grupo «Venta»; el logo de YEBO al pie (antes, «· YEBO» en texto) |
| Fuera de esta parte | Ver, imprimir y enviar los boletos (8.6b); reservas (8.6b) |

**Pruebas:**
- **Integración `booking-desk.int-spec` (6):** canales por sucursal y estado, viajes del día y paradas cerradas, lugares y precios (lo mostrado es lo cobrado), cliente y consentimiento, y que basta `bookings.manage` (sin abrir los de gestión).
- **Unitarias `sale-draft.spec` (5).**
- **E2E `16-venta` (6):** ajustes; venta completa con adulto, infante, gestante y menor con autorización y dos medios; cliente registrado, descuento, liberar, y el asiento que otro tomó; modo oscuro y 390 px. axe en cada paso.
- **Errores que encontraron las pruebas, corregidos:** avanzar a pasajeros con los datos ya escritos **retenía solo** (React reutilizaba el botón y el clic enviaba el formulario siguiente); el nombre accesible de las camas no contenía su texto; el resumen no mostraba el descuento.
- **Regresión:** integración 43 archivos y 554 pruebas; E2E completo en verde. Corregida una prueba antigua (`13-equipamiento`) que fallaba los domingos: buscaba el viaje de mañana en la semana actual.
- **Impeccable (`detect`) sobre 15 capturas:** corregida «tarjeta dentro de tarjeta» en los pasajeros. Lo demás son los avisos ya conocidos de las pantallas aprobadas (fuente de marca, rellenos que la captura estática no lee, animaciones del acceso y del mapa).

### Etapa 8.6b · Reservas y boletos: aprobada

Autorizada el 2026-11-29 (P32).

| Tema | Decisión |
|---|---|
| Librería | `qr` 0.7.2, versión fija, en `apps/web`. El paquete instalado es idéntico al inspeccionado; sin scripts de instalación. QR con corrección media y margen de 4 módulos |
| Vista del boleto | `GET tickets/{id}` suma `face`: razón social y RUC, modalidad, unidad y matrícula, horas locales de las paradas del tramo, llegada, duración, lugar con su nombre («Asiento 2C», «Cama C1-B1», la zona), infante y lo pagado. Sin el documento completo. El QR va nulo si ya no sirve (anulado, cambiado, no presentado o viaje cancelado) |
| Enlace del pasajero (P27) | Tabla nueva `ticket_links`: token de 256 bits al azar, sin relación con el código ni con el QR, creado **al pedirlo** (no para todos los boletos), uno vigente por boleto. Se busca por su SHA-256 y se guarda cifrado para volver a compartirlo. `POST tickets/{id}/link` y `…/link/revoke` (`bookings.manage`, AFTER_SALES). Vence 30 días después de la llegada programada |
| Página pública | `/boleto#<token>` en el dominio de la empresa, sin sesión ni cookies. El token va en el **fragmento**: no llega a los registros, al Referer ni a las vistas previas de los chats. `POST public/tickets` (única ruta pública nueva; 120 por minuto y dirección). Revocado, vencido, de otra empresa o falso responden lo mismo. Anulado o cambiado: avisa, sin datos del pasajero ni QR. Sin caché, sin indexar. Con la empresa suspendida, el pasajero sigue viendo su boleto |
| Búsqueda (P25) | `POST booking-desk/search` (`bookings.manage`, READ): código del boleto (con o sin `YB` y guiones) o de la reserva, o documento exacto de un pasajero o infante; hasta 50, las más recientes primero. El documento va en el cuerpo |
| Reservas y boletos | `/panel/reservas`: por viaje, código o documento; detalle con ver boleto, cambiar (`tickets.exchange`), anular boleto o reserva (`tickets.cancel`) y liberar una retención |
| Boletos | `/panel/boletos`: digital (horizontal; con menos de 900 px, modo celular), PDF A4 y térmicas de 80 y 58 mm. El rollo usado se recuerda en el equipo. La venta terminada enlaza a sus boletos |
| **Diferencias con la maqueta** | «Imprimir» y «Descargar PDF» son un solo botón: el PDF lo guarda el navegador desde la ventana de impresión (un PDF descargable directo exige otra librería, P36). Las térmicas llevan razón social y RUC. Las horas del A4 van en una tabla más compacta. El detalle no muestra quién vendió (la API no lo da) |
| Migración | `20261129030000_fase8_6_ticket_links` (tabla con RLS forzado, guarda de solo revocar y privilegios por columna) |
| Fuera de esta parte | Embarque y manifiesto (8.6c); envío por correo o WhatsApp; pagar una retención desde Reservas |

**Pruebas:**
- **Integración `ticket-links.int-spec` (12):** vista del boleto; enlace único y simultáneo; cifrado ligado a su fila; revocar; anulado y cambiado; vencimiento; no presentado; aislamiento, formato y límite; permisos y empresa suspendida; búsqueda; reglas de la base. Además, matrices de privilegios, rutas públicas y fronteras de ESLint.
- **Mutaciones detectadas (14 de 14):** abre revocados, abre vencidos, comparte vencidos, comparte anulados, datos de anulados, token nuevo cada vez, token derivado del boleto, cifrado sin fila, vence desde la salida, QR de no presentado, documento completo, búsqueda sin infantes, búsqueda recortada y sin límite.
- **Unitarias web:** el QR dibujado se **lee** y devuelve la carga exacta; tamaño en la térmica; textos, códigos y lugares del cambio.
- **E2E `17-reservas` (10):** buscar, imprimir (tamaño real de la hoja y una por boleto), enlace en PC y celular (el secreto no aparece en ninguna petición), revocar, datos muy largos, cambiar con el lugar tomado por otro, liberar, anular, ventana baja, modo oscuro y 390 px. axe en cada pantalla.
- **Lectura del QR impreso:** los PDF de A4, 80 y 58 mm convertidos a 203 ppp (blanco y negro puro en las térmicas) se leen. Falta probarlo en una impresora térmica real.
- **Corregidos por las pruebas:** el aviso tras un cambio se perdía al mostrar la reserva nueva; el foco llegaba antes que el detalle (intermitente); el rollo de 58 mm y la hoja A4 se cortaban con textos muy largos.
- **Corregidos en el cierre (regresión completa):** `TicketLink` faltaba en el registro de modelos de tenant (la tabla tenía RLS, pero no el filtro de la aplicación); con la sección nueva el carril no cabía en 900 px y «Cerrar sesión» quedaba fuera de la ventana: ahora se desplazan las secciones y el pie, en una fila, queda siempre a la vista.
- **Regresión completa:** integración 568, E2E 94 (+3 opcionales), unitarias API 163, contratos 78, web 48 y plataforma 18.
- **Detector de Impeccable:** falsos positivos (márgenes y fuente de marca ya aceptados; contraste 1,1:1 por leer las reglas de impresión como activas; axe lo verifica en verde).

### Etapa 8.6c · Embarque y manifiesto en pantalla: aprobada

Autorizada el 2026-11-30 (P37). Sin migración.

| Tema | Decisión |
|---|---|
| Hallazgo previo | Quien embarca (`boarding.manage`) no podía ver qué viajes hay (exige `trips.manage`) ni leer un QR sin embarcar (`tickets/verify` exige `bookings.manage`) |
| API (solo lectura, `boarding.manage`) | `GET boarding/trips?date=`: viajes a la venta, en viaje o que ya llegaron, con alguna parada ese día. `POST trips/{id}/boarding/scan`: lee un QR y devuelve al pasajero con las **mismas comprobaciones y motivos** que embarcar, sin dejar registro. La vista suma ruta, modalidad y unidad, el lugar con su nombre y quién registró cada hora; el manifiesto, quién lo emitió. Listas por apellidos **en español** (la base ponía «Prado» antes que «Pérez») |
| Embarque | `/panel/embarque`: viajes del día. `/panel/embarque/{id}`: paradas con horas y conteos, pasajeros (embarcar con equipaje, denegar, deshacer), lista de atención y manifiesto. Se pone al día sola cada 30 s |
| Salida | Antes de confirmar se vuelve a pedir la lista: los nombres de los no presentados son los del momento. Si otro equipo la registró antes, lo dice y muestra lo que hay |
| Revertir | Solo con `boarding.correct`, plegado tras «Se registró por error» |
| Celular | `/panel/embarque/{id}/escanear`, a pantalla completa. Lectura en el equipo con `qr`: la imagen no se envía. Leer no embarca: primero muestra a la persona y pide su equipaje. Un **rechazo** (lo decide la API) se distingue de **no haber podido comprobar** (sin conexión), que se reintenta. El mismo QR delante de la cámara no se relee solo. Sin permiso o sin cámara: documento y lista |
| Manifiesto | Tripulación escrita, versiones y `/panel/manifiestos/{id}` en A4 horizontal, con cabecera de tabla, viaje, versión y «Página n de m» en cada hoja. Cada apertura es una sola consulta (queda registrada) |
| **Diferencias con la maqueta** | «Lista de atención» sin número: contarla ya es consultarla, y cada consulta se registra; se pide al abrirla. Las versiones muestran pasajeros, no personas (ese total va cifrado). «Se registró por error» antes del motivo. Se agregó el selector de parada. La búsqueda por documento también acepta el del infante |
| Limitación | «Página n de m» la pone el navegador al imprimir: Chrome y Edge actuales; Firefox y Safari pueden omitirla |
| Fuera de esta parte | Embarque sin conexión (Fase 14); desembarque; registro de tripulantes; formato oficial del manifiesto |

**Pruebas:**
- **Integración `boarding.int-spec` (11, una nueva):** con un miembro que solo tiene `boarding.manage` y `manifests.issue`: viajes del día y de la llegada, leer sin registro, los mismos rechazos, otra empresa, sin permiso y nombres de quien registró.
- **Mutaciones detectadas (8 de 8):** leer sin comprobar, leer que embarca, viajes sin fecha, sin la llegada, dos permisos cambiados, sin nombre y lugar sin tipo.
- **Unitarias `boarding-draft.spec` (12):** qué toca registrar en cada parada, equipaje, tripulación, filas del manifiesto y lectura de un QR del tamaño real.
- **E2E `18-embarque` (10):** la cámara simulada lee el **QR que dibuja el boleto**, algo girado; rechazos, sin conexión, sin cámara, documento e infante, lista, salida con no presentados, llegada en orden, revertir, otro equipo que se adelanta, manifiesto por versiones y uno de 240 personas. axe en cada pantalla, modo oscuro y 390 px.
- **Corregidos por las pruebas:** el foco no volvía al botón al cancelar la salida; columnas del manifiesto que partían palabras; el orden de los apellidos.
- **Regresión completa:** integración 569, E2E 104 (+3 opcionales), unitarias API 163, contratos 78, web 60 y plataforma 18.
- **Detector de Impeccable (14 capturas):** «tarjeta dentro de tarjeta» en la confirmación de la salida, que se acepta (así está en la maqueta, junto a su botón). Lo demás, los falsos positivos ya conocidos (reglas de impresión leídas como activas, márgenes y fuente de marca).
- **Falta en equipo real:** la cámara de un celular (por HTTPS) y la impresora.

### Etapa 8.7 · Cierre: aprobada

Autorizada el 2026-11-30 (P41). Solo pruebas y documentación, sin migración. Resultados en [phase-8-results.md](phase-8-results.md).

- **Integración `phase8-criterion.int-spec` (11):** dos instancias de la API y cuatro vendedores (dos mostradores, agencia y en línea) sobre la lancha y el bus de la 6.6, con una auditoría de la base después de cada prueba. 12 mutaciones detectadas de 12.
- **E2E `19-criterio-fase8` (4):** mostrador y agencia en dos ventanas, y en línea por la API, por el mismo asiento y el último cupo.
- **Regresión completa:** integración 580, E2E 108 (+3 opcionales), unitarias API 163, contratos 78, web 60 y plataforma 18.

## Estado y decisiones (2026-11-29)

**Estado:**
- 8.1 aprobada: commits `0fb2fc2` y `1210c24`; migración aplicada a `yebo_dev`.
- 8.2 aprobada: commits `69a47b9` y `bff5488`; migración aplicada a `yebo_dev` el 2026-11-27 (copia previa `~/yebo-backups/yebo_dev-antes-8.2-reservas-20261127113044.dump`).
- 8.3 aprobada: commit `82e303f`; migraciones `20261127010000_fase8_3_tickets` y `20261128010000_fase8_3_departure_cutoff` aplicadas a `yebo_dev` el 2026-11-28 (copia previa `~/yebo-backups/yebo_dev-antes-8.3-boletos-20261128232431.dump`).
- 8.4 aprobada: commit `35683df`; migración aplicada a `yebo_dev` el 2026-11-28 (copia previa `~/yebo-backups/yebo_dev-antes-8.4-cambios-20261128235715.dump`).
- 8.5 aprobada: commit `e0af062`; migraciones `20261129010000_fase8_5_boarding` y `20261129020000_fase8_5_revert_times` aplicadas a `yebo_dev` el 2026-11-29 (copia previa `~/yebo-backups/yebo_dev-antes-8.5-embarque-20261129003522.dump`).
- 8.6: maqueta publicada y librerías inspeccionadas, aprobadas el 2026-11-29; 8.6a (venta y ajustes) aprobada el 2026-11-29 (sin migración); 8.6b aprobada el 2026-11-30 (migración `20261129030000_fase8_6_ticket_links` aplicada a `yebo_dev`; copia previa `~/yebo-backups/yebo_dev-antes-8.6b-enlaces-20261130112123.dump`); 8.6c aprobada el 2026-11-30 (commit `4c9d88f`, sin migración). 8.7 autorizada y aprobada el mismo día (sin migración): Fase 8 cerrada.
- Rama `fase-8/plan`: push y PR apilado sobre #13 autorizados el 2026-11-30, sin merge.

**Decisiones del responsable (2026-11-27):**

| # | Tema | Decisión |
|---|---|---|
| P1 | Aprobar la 8.2 | Aprobada tal como estaba (commit `69a47b9`) |
| P2 | Fecha de la tarifa y de la edad | La **fecha del viaje** (salida de la parada de origen, calendario de la empresa) |
| P3 | Migración 8.2 en `yebo_dev` | Aplicada tras el commit, con copia previa |
| P4 | Empezar la 8.3 (confirmación con pago y boletos) | Autorizada |
| P5 | Textos de consentimiento (8.1) | **Pendiente:** validarlos con un asesor legal |
| P6 | Tolva con cupo compartido de personas y carga | Se deja para la Fase 10 |
| P7 | Una misma persona en varias reservas del mismo viaje | Se permite (el manifiesto lo mostrará) |

**Decisiones de la 8.3 (responsable, 2026-11-28, «P8 a P12 como recomiendas, y arranca la 8.4»):**

| # | Tema | Decisión |
|---|---|---|
| P8 | Boleto impreso (80 mm y A4) con la imagen del QR | Con las pantallas (8.6): maqueta con Impeccable y una librería de QR que se inspecciona y se aprueba antes de instalarla |
| P9 | Efectivo: lo recibido y el vuelto | Con la caja (Fase 11) |
| P10 | Equipaje (piezas y kg, sin cobro) | En el embarque (8.5) |
| P11 | Aprobar la 8.3 | Aprobada con la corrección de P12; migraciones a `yebo_dev` con copia previa |
| P12 | Vender después de la salida | En línea y agencia cierran a la hora programada de la parada de subida; el mostrador, con un margen por empresa. Corregido antes del commit |
| P13 | Empezar la 8.4 (anulación y cambio) | Autorizada |

**Decisiones de la 8.4 (responsable, 2026-11-28):**

| # | Tema | Decisión |
|---|---|---|
| P14 | Quién cambia o anula | Cualquiera con el permiso, desde cualquier sucursal; la venta conserva su canal |
| P15 | Cambio a un pasaje más barato | Se conserva el importe pagado, sin devolución |
| P16 | Aprobar la 8.4 y aplicar su migración a `yebo_dev` | Aprobada; commit y migración con copia previa |
| P17 | Empezar la 8.5 (embarque y manifiesto) | Autorizada |
| P5 | Textos de consentimiento | Se ve después (sigue pendiente el asesor legal) |

**Decisiones de la 8.5 (responsable, 2026-11-29, «la P19 que se pueda revertir con quien tenga el permiso, lo demás aprobado, prosigue»):**

| # | Tema | Decisión |
|---|---|---|
| P18 | Lugar de un no presentado en los tramos siguientes | Sigue ocupado |
| P19 | Hora de salida o llegada registrada por error | **Se puede revertir** con el permiso `boarding.correct` y un motivo. Hecho antes del commit |
| P20 | Tripulación en el manifiesto | Se escribe al emitir |
| P21 | Aprobar la 8.5 y aplicar sus migraciones a `yebo_dev` | Aprobada; copia previa |
| P22 | Empezar la 8.6 (pantallas) | Autorizada: primero la maqueta con Impeccable y la inspección de librerías |

**Decisiones de la 8.6 (responsable, 2026-11-29, «aprobado todo»):**

| # | Tema | Decisión |
|---|---|---|
| P23 | Maqueta de la 8.6 | Aprobada (con el boleto rehecho y el isotipo oficial) |
| P24 | Librería de QR | `qr` 0.7.2, versión fija (se instala en la 8.6b, donde se usa) |
| P25 | Buscar una reserva o boleto por código o documento, sin saber el viaje | Se agrega a la API en la 8.6b |
| P26 | Empezar el código por la 8.6a | Autorizada |
| P27 | Cómo llega el boleto digital al pasajero | Página pública en el dominio de la empresa, con un enlace largo imposible de adivinar (no el código impreso), en la 8.6b |
| P28 | Qué lleva el QR | La carga firmada para el embarque; «Código para el embarque» |
| P29 | Códigos visibles | Boleto `YB-H4T9K-X2MPA` (agrupado); reserva corta al azar |

**Decisiones de la 8.6a (responsable, 2026-11-29, tal como se recomendaron):**

| # | Tema | Decisión |
|---|---|---|
| P30 | Cuándo se retienen los lugares | Al terminar los pasajeros (la reserva exige sus datos) |
| P31 | 8.6a | Aprobada (commit, sin migración) |
| P32 | 8.6b | Autorizada: reservas, cambio y anulación; boleto digital, PDF y térmicas (instala `qr` 0.7.2); página pública del boleto; búsqueda por código o documento |

**Decisiones de la 8.6b (responsable, 2026-11-30, tal como se recomendaron, «aprobado todo»):**

| # | Tema | Decisión |
|---|---|---|
| P33 | 8.6b | Aprobada: commit y migración a `yebo_dev`, con respaldo previo |
| P34 | Hasta cuándo funciona el enlace | 30 días después de la llegada |
| P35 | Cuándo se crea el enlace | Al pedirlo en el panel |
| P36 | PDF | Se guarda con el navegador |
| P37 | 8.6c | Autorizada: embarque (escritorio y celular con cámara) y manifiesto |

**Decisiones de la 8.6c (responsable, 2026-11-30, «aprobado todo, los textos legales lo haré luego con un documento»):**

| # | Tema | Decisión |
|---|---|---|
| P38 | 8.6c | Aprobada (commit, sin migración) |
| P39 | Lista de atención | Sin número en el botón |
| P40 | Probar en equipo real | Aprobada: cámara de un celular por `pnpm https:up`, e impresoras térmica y A4. La hace el responsable con sus equipos; sin resultado todavía |
| P41 | 8.7 | Autorizada: cierre de la Fase 8 |
| P5 | Textos legales | El responsable los entregará más adelante en un documento |

**Decisiones de la 8.7 (responsable, 2026-11-30, «aprobado todo, levanta el modo https y continua»):**

| # | Tema | Decisión |
|---|---|---|
| P42 | 8.7 | Aprobada (commit, sin migración). **Fase 8 cerrada** |
| P43 | Push de `fase-8/plan` y PR apilado sobre #13 | Autorizado, sin merge |
| P44 | Fase 9 (encomiendas) | Autorizado su plan con las decisiones por aprobar; sin código |
