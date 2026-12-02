# Fase 9 · Encomiendas y logística (plan)

- **Estado:** ✅ Decisiones F9-Q1 a F9-Q15 **aprobadas** por el responsable el 2026-11-30, tal como se recomendaron («aprobado, continua»). Etapa 9.1 autorizada el mismo día. 9.2 (P49) y 9.3 (P54) autorizadas. Ninguna otra etapa empieza sin autorización.
- **Rama:** `fase-9/plan`, desde el cierre de la Fase 8 (`18de058`, PR #14). Local, sin push.
- **Criterio de aceptación** ([roadmap](roadmap.md)): «Tenant solo de encomiendas operativo; PIN de 4 dígitos según la regla de negocio».
- **Indicación del responsable (2026-11-19):** encomiendas y carga se cobran por peso, por volumen o por ambos; lo decide cada empresa.

## Lo que ya está decidido en la arquitectura

| Fuente | Decisión |
|---|---|
| [shipments.md](../modules/shipments.md) §1, ADR-017, D10 y D11 | **PIN de entrega:** la empresa decide si lo exige en todas; 4 dígitos (texto, con ceros iniciales) elegidos por el remitente, nunca generados; regla fijada al recibir; Argon2id sobre HMAC con *pepper* fuera de la base; 5 intentos (de 3 a 10) y bloqueo; reemplazo solo por el remitente, con `shipments.pin.reset`; **entrega excepcional** apagada por defecto, con doble autorización; requiere conexión; el PIN no sale en respuestas, registros, avisos ni impresos |
| main-flows F3 y F4 | Recepción y entrega. Traslados entre almacenes por **paquete**, con conciliación (recibido, dañado, faltante o sobrante). Si van en un viaje, ocupan peso y volumen de la bodega por tramo |
| data-dictionary §9 | `rate_tables` versionadas (`charge_basis`, factor volumétrico configurable), `shipments`, `shipment_parties`, `shipment_packages`, `shipment_quotes`, secretos, intentos, reemplazos, autorizaciones, confirmaciones, traslados y `tracking_events` |
| multitenancy §5 | Registrar: `NEW_COMMERCIAL`. Trasladar, recibir y **entregar**: `FULFILL` (también con la empresa suspendida). Cobrar un saldo: `AFTER_SALES` |
| capacity-and-inventory, ejemplo F | Traslado en viaje: todas las dimensiones a la vez, todo o nada |
| Fase 6 (F6-Q7) | Los almacenes se pospusieron a esta fase. Las sucursales ya dicen si son punto de recojo o de recepción |

**Fuera por el roadmap:** carga y maquinaria (10), caja y comprobantes electrónicos (11), avisos por correo o WhatsApp (12), portal del cliente (13) y operación sin conexión (14).

## Qué encontré en el código

| Hallazgo | Efecto |
|---|---|
| Registrar la **salida y la llegada** de un viaje está en el embarque, que exige el módulo `PASSENGERS` | **Bloquea el criterio:** una empresa solo de encomiendas no puede despachar sus viajes. F9-Q12 |
| `sale_lines` solo admite pasajes (CHECK) y `SalesService` solo confirma con el **pago completo** | Hace falta el origen `shipment_id`. El pago en destino es una decisión: F9-Q4 |
| El catálogo de tarifas (`fares`) es precio por unidad | Las encomiendas usan su propio tarifario (`rate_tables`) |
| El catálogo del plan ya tiene `PARCELS`, los planos ya tienen bodega con kg y m³, y el motor ya ocupa cupos por tramo | Se reutilizan sin cambios |
| Rutas, flota, sucursales, viajes y clientes no exigen `PASSENGERS` | Disponibles para la empresa solo de encomiendas; se comprueba en el criterio |

## Etapas propuestas

| Etapa | Contenido | Verificación |
|---|---|---|
| **9.1 · Tarifario** | `rate_tables` con versiones, categorías de mercancía, cálculo (peso, volumen, el mayor, la suma, por bulto, fijo) y cotización con su desglose congelado | Unitarias del cálculo con cifras a mano; integración: versiones inmutables, vigencia, aislamiento |
| **9.2 · Recepción** | `shipments`, remitente y destinatario (clientes cifrados), bultos con su etiqueta, valor declarado, cobro y **PIN**. `Idempotency-Key` | Integración: PIN exigido, rechazado cuando no se exige, hash con *pepper*, nada en claro; cobro y cotización congelada |
| **9.3 · Almacenes y traslados** | `warehouses`, traslados por bulto, con o sin viaje; capacidad de la bodega por tramo; conciliación e incidencias | Integración: un bulto en un solo traslado abierto, 50 a la vez por la última capacidad, faltantes y dañados |
| **9.4 · Entrega** | Con PIN o documento, bloqueo, reemplazo, entrega excepcional con sus aprobaciones, evidencia, devolución y saldo en destino | Integración: intentos en paralelo que no se escapan, bloqueo, cuatro ojos, una sola entrega bajo concurrencia |
| **9.5 · Seguimiento** | `tracking_events` (solo se agregan) y consulta pública con el código, sin datos personales | Integración: proyección sin datos internos, límite por dirección, códigos no adivinables |
| **9.6 · Pantallas** | **Maqueta y revisión con Impeccable antes del código.** Tarifario, recepción en mostrador, traslados con escaneo en el celular, entrega, excepciones, etiqueta y comprobante, y seguimiento público | E2E con axe, teclado, modo oscuro y celular |
| **9.7 · Cierre** | Criterio: una empresa **solo con `PARCELS`**, de la recepción a la entrega con PIN, por la API y con las pantallas; `phase-9-results.md` | Criterio en la CI y en el E2E |

Cada etapa con migración documenta su reversión y se aplica a `yebo_dev` solo con aprobación y copia previa.

## Decisiones (aprobadas el 2026-11-30)

| Id | Pregunta | Recomendación | Alternativas |
|---|---|---|---|
| **F9-Q1** | Cómo se cobra | La empresa elige en cada tarifario: **peso, volumen, el mayor de los dos (peso volumétrico), la suma, por bulto o monto fijo**, con cargo mínimo y redondeo. Por par origen–destino y, si quiere, por categoría y rangos | Un solo criterio por empresa |
| **F9-Q2** | Factor volumétrico | **Sin valor por defecto impuesto:** la empresa lo escribe (cm³ por kg) al elegir ese criterio; queda en la versión del tarifario | Proponer 5000 o 6000 |
| **F9-Q3** | Fórmulas libres (`formula_ast`) | **No en esta fase:** los seis criterios cubren lo pedido y se prueban mejor. El campo queda previsto | Incluirlas ya |
| **F9-Q4** | Quién paga | **En origen o en destino**, si la empresa permite lo segundo. En destino, la encomienda no se entrega sin cobrar. Pago completo en un solo momento, sin parcialidades. Registrado como en la Fase 8, sin caja | Solo en origen, y el pago en destino con la caja (Fase 11) |
| **F9-Q5** | Datos de remitente y destinatario | **Remitente:** nombres, documento y teléfono. **Destinatario:** nombres y documento (lo exige la entrega), teléfono. También **RUC** para empresas (tipo de documento nuevo). Cifrados y con índice ciego, como en la Fase 8; *snapshot* en el envío | Documento del destinatario opcional si hay PIN |
| **F9-Q6** | Sucursal o puerta | **Entrega en sucursal** en esta fase. El reparto a domicilio (`OUT_FOR_DELIVERY`) queda previsto en los estados, sin pantallas | Incluir el reparto |
| **F9-Q7** | Almacenes | **Uno por sucursal, creado solo**, más los que la empresa agregue. Sin ubicaciones internas (estantes) | Con estantes (`warehouse_bins`) |
| **F9-Q8** | Traslado sin viaje | **Permitido** (camión propio o tercero, con su descripción), y con viaje ocupa la bodega. Un traslado que no cabe se rechaza entero | Solo en viajes |
| **F9-Q9** | Código del envío y de los bultos | Seguimiento al azar con dígito verificador (`YE-XXXXX-XXXXX`); bulto `…-01`. Etiqueta con **QR** (la librería ya instalada), térmica y A4. El QR lleva solo el código | Código de barras, que exige otra librería |
| **F9-Q10** | Qué muestra el seguimiento público | Solo con el código: **estado, ciudades, fechas y si requiere clave**. Sin nombres, documentos, contenido, valor ni sucursal exacta hasta que esté lista para recoger | Pedir además el documento |
| **F9-Q11** | Entrega sin PIN obligatorio | Documento del destinatario comparado con el registrado; si recoge **otra persona**, solo con autorización del remitente registrada antes | Cualquiera con el código |
| **F9-Q12** | Salida y llegada de los viajes | Permitirlas con `PASSENGERS` **o** `PARCELS`, sin cambiar sus reglas ni permisos. Registrar la salida del viaje despacha sus traslados | Un registro aparte para las encomiendas |
| **F9-Q13** | Valor declarado, pérdida y daño | Se registra el valor declarado y la **incidencia** (faltante, dañado o perdido) con evidencia. **El sistema no calcula ni promete indemnizaciones**; la segunda autorización de la entrega excepcional usa el valor declarado, con un monto que fija la empresa | Calcular la indemnización |
| **F9-Q14** | Encomiendas no recogidas | Aviso en el panel a los días que fije la empresa (sin valor impuesto) y devolución al remitente registrada a mano. Sin remates, destrucción ni cargos automáticos | Cargo de almacenaje (con la caja) |
| **F9-Q15** | Mercancía prohibida | Lista de **categorías no aceptadas** de cada empresa y declaración del remitente al recibir. Los artículos concretos los define la empresa con su asesor | Lista fija de YEBO |

### Pendientes que llegan a esta fase

- **Textos legales (P5):** el documento del responsable. La recepción necesitará además el texto de la **declaración del remitente** (F9-Q15).
- **Equipo real (P40):** la cámara del celular, que también usará el escaneo de bultos.
- **Agencias externas:** reciben encomiendas por su canal, como los pasajes; su acceso propio llega en la Fase 13.

## Normativa: lo revisado y lo que falta confirmar

> **No es asesoría legal.** Búsqueda del 2026-11-30 en fuentes públicas. A diferencia de la Fase 8, **no se pudo leer el texto** de las normas principales: no se usan como reglas del sistema hasta que un asesor las confirme.

| Tema | Lo encontrado | Falta |
|---|---|---|
| **Servicio postal** | Existe el [Reglamento de Servicios y Concesiones Postales (DS 032-1993-TCC)](https://www.gob.pe/institucion/mtc/normas-legales/10004-032-1993-tcc) y un [compendio del MTC](https://www.gob.pe/institucion/mtc/colecciones/281-normas-legales-servicios-postales-dgppc) | Si la empresa necesita **concesión postal** para encomiendas, y qué datos le exige |
| **Indemnización** | Se cita un cuadro de montos (RD 001-2006-MTC/19) en resoluciones de Indecopi; hay casos en los que se ordenó devolver la encomienda o su valor ([vLex](https://vlex.com.pe/vid/637569585)) | Montos vigentes y efecto del valor declarado (F9-Q13) |
| **Entrega a un tercero** | [LP Derecho](https://lpderecho.pe/sancionan-a-empresa-de-transportes-por-entregar-encomienda-a-tercero-que-no-era-destinatario-resolucion-1381-2014-spc-indecopi/) titula que Indecopi sancionó a una empresa por entregar a quien no era el destinatario (Res. 1381-2014/SPC). No se pudo abrir el texto | Leerla. Va en el sentido de F9-Q11 |
| **No recogidas** | [Condiciones de una empresa](https://www.emtrafesa.pe/portal/index.php/terminos-y-condiciones/) citan la RM 572-2008-MTC/03 y 30 días para considerarlas «rezagadas». Es un contrato privado | El plazo legal (F9-Q14) |
| **Guía de remisión** | [RS 108-2026/SUNAT](https://elperuano.pe/noticia/296997-sunat-actualiza-las-reglas-para-el-traslado-de-bienes-conozca-los-cambios) cambió reglas de la guía electrónica. La nota leída **no menciona encomiendas** | Qué guía y qué comprobante lleva una encomienda, con el contador (Fase 11) |

## Pruebas previstas

- **PIN:** ceros iniciales, formato, nunca en respuestas (esquema OpenAPI), registros ni base; 20 intentos en paralelo cuentan todos; bloqueado, ni el correcto entrega; copiar el hash a otra fila no sirve.
- **Concurrencia:** el mismo bulto en dos traslados, la última capacidad de la bodega y dos entregas a la vez.
- **Privacidad:** documentos y teléfonos cifrados; seguimiento público sin datos personales; aislamiento entre empresas.
- **Criterio:** una empresa sin `PASSENGERS`, de la configuración a la entrega; y los pasajes, en verde sin cambios.
- **Regresión completa y mutaciones** en cada etapa.

## Etapa 9.1 · Tarifario: aprobada

Autorizada el 2026-11-30. Solo API: las pantallas llegan en la 9.6.

| Tema | Decisión |
|---|---|
| Módulo | `rates` (`RatesService`, `GoodsCategoriesService`), con el módulo `PARCELS` y el permiso nuevo **`rates.manage`** (plantilla Administrador). Contrato `rates.ts` en `@yebo/contracts`, con el cálculo puro `computeRateQuote`: será el mismo en la recepción y en las pantallas |
| Formas de cobro (F9-Q1) | Peso, volumen, el mayor de los dos, la suma, por bulto o fijo: una por versión del tarifario |
| El mayor de los dos | **Bulto por bulto**, y después se suma: una caja grande y ligera no se compensa con una chica y pesada. Factor volumétrico sin valor por defecto (F9-Q2) |
| Reglas | Para un par origen → destino (con sentido) o para todos; para una categoría o para todas; en un rango `[desde, hasta)`. Gana la más específica: par y categoría, par, categoría, general. Si el par no cubre ese rango, se busca en la siguiente |
| Rangos | Sobre lo que se cobra: m³ al cobrar volumen; kg en lo demás (los volumétricos, con el mayor de los dos) |
| Líneas | Los bultos se agrupan por categoría: cada grupo es una línea con su regla. El monto fijo es **por línea** |
| Mínimos y redondeo | Mínimo por regla (línea) y por versión (envío). La cantidad sube al paso elegido; el total va al múltiplo más cercano, la mitad hacia arriba, y nunca queda gratis por redondeo |
| Exactitud | Enteros (gramos, cm³ y céntimos), sin coma flotante |
| Versiones (ADR-010) | Un borrador por tarifario, que se guarda entero con su **revisión** (si otro lo guardó antes, 409). Publicada, no cambia. Vale la de inicio más reciente ya llegado y, a igual inicio, la de número mayor: un error se corrige el mismo día. Una que aún no empieza se anula. Nada se publica hacia atrás |
| Categorías (F9-Q15) | De cada empresa, con «se recibe» sí o no. Una no aceptada da 409 al cotizar, con su nombre |
| Cotizar | `POST rate-tables/{id}/quote`: con la versión vigente en una fecha o con el borrador, para probarlo. Devuelve el desglose que la 9.2 congelará |
| Base de datos | Migración `20261201010000_fase9_1_rates` (reversión en su cabecera, comprobada en una transacción revertida): 4 tablas con RLS forzado; EXCLUDE de rangos; CHECK; triggers (publicada no cambia, sin reglas o con precios de otra forma de cobro no se publica); privilegios por columna. Aplicada a `yebo_dev` el 2026-11-30 con copia previa |
| Diferencias con el diccionario | Sin `modality` ni `route_id` (la regla es por par), sin `surcharges` ni `priority` (gana lo específico), sin `formula_ast` (F9-Q3). `ARCHIVED` de la versión pasa a `CANCELLED` |

**Pruebas:**
- **Unitarias `rates.spec` (12):** cada forma de cobro con cifras a mano, mínimos, redondeos, especificidad, extremos y validación del borrador.
- **Integración `rates.int-spec` (10), con una empresa solo de encomiendas** (sin `PASSENGERS`): categorías, borrador y revisiones en carrera, vigencias, cotización, reglas de la base, publicar y escribir a la vez, aislamiento, permisos, módulo y estados.
- **Mutaciones detectadas: 20 de 20** (9 de la API, 3 de la base y 8 del cálculo).
- **Matrices actualizadas:** privilegios por tabla y columna, siembra de permisos y modelos de empresa.
- **Regresión completa:** integración 590, E2E 108 (+3 opcionales), unitarias API 163, contratos 90, web 60 y plataforma 18; lint, tipos y formato en verde.
- **Corregido en la revisión final:** un número de versión que no cabe en la base (`…/versions/99999999999`) daba 500; ahora 404, con su prueba. Es posterior a la regresión de integración: después se repitió `rates.int-spec` (10 de 10).

## Etapa 9.2 · Recepción: aprobada

Autorizada el 2026-11-30 (P49). Solo API: las pantallas llegan en la 9.6.

| Tema | Decisión |
|---|---|
| Módulo | `shipments`, con `PARCELS`. Permisos nuevos (plantilla Administrador): **`shipments.receive`**, **`shipments.read`** y **`shipments.configure`**. Ver completos el documento o el teléfono exige además `customers.pii.read` y deja una fila por campo |
| Trayecto | De una sucursal que recibe a otra de recojo, en ubicaciones distintas. Por el mostrador de la sucursal (con el ámbito de la persona) o por una agencia externa. Nunca en línea |
| Precio (F9-Q1) | Lo calcula el servidor con la versión vigente hoy y se **congela** con su desglose. Va el total que vio el remitente: si ya no es el mismo, 409 |
| Cobro (F9-Q4) | En origen: venta con el pago completo, en la misma transacción. En destino, solo si la empresa lo permite (apagado por defecto): queda sin venta y se cobrará al entregar (9.4). Sin descuentos |
| Partes (F9-Q5) | Remitente y destinatario: documento, nombres (o razón social, con RUC) y teléfono, los dos obligatorios. Documento y teléfono cifrados; se busca por documento con índice ciego |
| PIN (§1 de shipments.md) | Regla fijada al recibir. Argon2id sobre HMAC con *pepper* (**`DELIVERY_PIN_PEPPER`**, nueva variable, obligatoria en la API; rotable). `yebo_app` escribe el hash y **todavía no puede leerlo**. Intentos configurables de 3 a 10 |
| Idempotencia | `Idempotency-Key` obligatoria. La huella guardada es un HMAC con el *pepper*: con un SHA-256, la base habría permitido probar los 10 000 PIN |
| Código (F9-Q9) | `YE-XXXXX-XXXXX`: 9 caracteres al azar y un verificador que detecta un carácter cambiado y casi todo intercambio de vecinos. Bulto: `…-01` |
| Declaración (F9-Q15) | Obligatoria, con la versión del texto aceptado. El texto es **provisional** hasta el del asesor (P5) |
| Base de datos | Migración `20261202010000_fase9_2_shipments` (reversión en su cabecera, comprobada en una transacción revertida): 5 tablas con RLS forzado; lo recibido no cambia ni se borra; al cerrar la transacción se comprueba que estén las dos partes, todos los bultos, la cotización con el mismo total, la clave si y solo si la regla la exige y, en origen, su venta. Aplicada a `yebo_dev` el 2026-11-30 con copia previa |
| Cambios en lo anterior | Las reglas del canal de venta pasan a `SalesChannelAccess` (capa de ventas), sin cambios, para pasajes y encomiendas. `sale_lines` admite el envío; su línea es por el total. `personal_data_access_logs` admite una parte de un envío |

**Diferencias con el plan y el diccionario (aprobadas):**
- **Las partes no son clientes (P52).** El plan decía «clientes cifrados», pero un cliente exige sexo y nacionalidad (Fase 8, para el manifiesto), que una encomienda no necesita. Se guarda la copia cifrada en el envío, sin crear clientes: menos datos personales.
- **Anular una recepción equivocada** no está en el plan: se propone en la 9.4, con la devolución (P53).
- `tracking_events` llega en la 9.5 y el estado por bulto en la 9.3. El código del bulto se deriva, no se guarda.

**Pruebas:**
- **Unitarias:** `shipments.spec` (6, contrato) y `delivery-pin-hasher.spec` (5).
- **Integración `shipments.int-spec` (12), con una empresa solo de encomiendas:** cobro en origen y destino, 14 rechazos sin rastro, PIN, 10 recepciones a la vez con la misma clave, búsqueda, revelación, reglas de la base, el PIN ausente de toda respuesta de la OpenAPI, agencia, permisos, módulo y estados.
- **Mutaciones detectadas: 49 de 49** (25 de la API, 3 del hash, 6 del contrato y 15 de la base). Una del verificador sobrevivió al principio: se agregó la prueba de intercambios.
- **Regresión completa:** integración 602, E2E 108 (+3 opcionales), unitarias API 168, contratos 96, web 60 y plataforma 18; lint, tipos y formato en verde.

## Etapa 9.3 · Almacenes y traslados: aprobada

Autorizada el 2026-11-30 (P54). Solo API: las pantallas llegan en la 9.6.

| Tema | Decisión |
|---|---|
| Almacenes (F9-Q7) | Uno por sucursal (`ALM-<código>`), creado, archivado y restaurado con ella; los que ya existían, al migrar. La empresa agrega otros, en una sucursal o en una ubicación. No se archiva un almacén con bultos o traslados abiertos, ni una sucursal con encomiendas pendientes |
| Bulto y envío | Cada bulto dice dónde está: guardado, en camino, faltante o perdido. El estado del envío **lo deriva la base** de sus bultos; nadie lo escribe a mano |
| Traslado (F4) | Borrador (se carga escaneando el bulto o el envío entero) → listo → en camino → recibido, recibido en parte o con pérdida. Sin `DISPATCHED`: al despachar, ya va en camino |
| Con viaje (F9-Q8) | Elige tramo y bodega (zona `HOLD`). Al quedar listo ocupa kg, m³ y unidades en cada tramo, entero o nada. Abrirlo o anularlo suelta la bodega |
| Sin viaje | Con la descripción de en qué va; se despacha a mano |
| Salida del viaje (F9-Q12) | Registrar la salida de la parada **despacha sus traslados listos**. Revertirla los devuelve, salvo que alguno ya se esté recibiendo. Viajes del día, salida, llegada y reversión: con `PASSENGERS` **o** `PARCELS`; embarcar sigue siendo solo de pasajes |
| Recepción | Se escanea cada bulto: bien, dañado (con descripción) o de más. Al cerrar, lo no escaneado queda **faltante**: puede llegar después, aparecer en otro traslado o confirmarse perdido (`transfers.incidents`) |
| Medidas | Si la bodega cuenta m³ y a un bulto le faltan medidas, se anotan una vez. El precio congelado no cambia |
| Incidencias (F9-Q13) | Faltante, dañado, perdido y de más, en el envío. Solo se agregan. Sin indemnizaciones |
| Permisos | `warehouses.manage`, `transfers.manage`, `transfers.receive` y `transfers.incidents` (plantilla Administrador); ver, con `shipments.read`. Con ámbito de sucursal, solo en sus almacenes |
| Empresa suspendida | Se traslada y se recibe (`FULFILL`); no se configuran almacenes |
| Base de datos | Migración `20261203010000_fase9_3_transfers` (reversión en su cabecera, comprobada en una transacción revertida, salvo los permisos): 4 tablas con RLS forzado, un bulto en un solo traslado abierto y triggers diferidos: el bulto está donde dicen sus traslados, y lo listo o en camino ocupa su bodega. Aplicada a `yebo_dev` el 2026-11-30 con copia previa |

**Por confirmar:**
- **Fotos de la incidencia (P57).** F9-Q13 pide evidencia. Se proponen en la 9.4, con las de la entrega: es el mismo mecanismo.
- **Lugar de la parada (P58).** No se exige que la parada del viaje sea la misma ubicación del almacén: una agencia «ciudad» puede cargar en su «puerto».

**Pruebas:**
- **Unitarias `transfers.spec` (4).**
- **Integración `transfers.int-spec` (10), con una empresa solo de encomiendas:** con y sin viaje, escalas, incidencias, salida y reversión, 10 cargas del mismo bulto, 50 traslados por la última capacidad, dos recepciones del mismo envío a la vez, salida contra cierre de carga, reglas de la base, aislamiento, permisos, ámbito y estados. Reconciliación de la bodega tras cada caso.
- **Mutaciones detectadas: 78 de 78** (56 de la API y el contrato y 22 de la base). Tres sobrevivieron al principio: dos eran huecos de prueba, ya cubiertos, y la otra elegía el almacén por azar y se repitió de forma exacta.
- **Regresión completa:** el 2026-11-30 se interrumpió por falta de memoria y el responsable la dejó para después; se corrió el mismo día con la 9.4a (abajo).

## Etapa 9.4a · Entrega: aprobada

La 9.4 se divide, como la 7.3: **9.4a**, entrega, clave y cobro en destino; **9.4b**, entrega excepcional, fotos (P57), devolución, anulación (P53) y no recogidas (F9-Q14). Solo API.

| Tema | Decisión |
|---|---|
| Qué se entrega | Todos los bultos pendientes, si están en la sucursal de destino y fuera de todo traslado. Lo confirmado perdido no lo impide; si aparece después, se entrega aparte |
| Con clave | Cada intento se registra (persona, IP, resultado) y cuenta aunque falle la petición o vayan varios a la vez. Al máximo, 423: ni la correcta entrega. Un documento que no corresponde no gasta intentos |
| Sin clave (F9-Q11) | El documento es el del destinatario o el de alguien que el remitente autorizó antes, con su propio documento (hasta 5; se revocan) |
| Con clave y documento | Por defecto también se exige el del destinatario o de un autorizado (`require_recipient_id_on_delivery`). Si el destinatario es una empresa (RUC), recoge quien tiene la clave o, sin clave, un autorizado |
| Freno por persona | Claves erróneas por hora entre todas las encomiendas: 10 por defecto, de 5 a 50 (429) |
| Reemplazo de la clave | Solo el remitente, con su documento; la anterior deja de valer y los intentos empiezan de cero. Con cuatro ojos (apagado por defecto): otra persona lo aprueba en su sesión, vale 15 minutos y se usa una vez |
| Pago en destino (F9-Q4) | Se cobra completo en el mostrador de origen o de destino, con `Idempotency-Key`. Sin cobrar no se entrega |
| Permisos | `shipments.deliver` y `shipments.pin.reset` (plantilla Administrador). Con ámbito, solo en su sucursal |
| Empresa suspendida | Se cobra, se entrega y se reemplaza la clave |
| Base de datos | Migración `20261204010000_fase9_4a_delivery` (reversión en su cabecera, comprobada en una transacción revertida, salvo los permisos y las funciones de la 9.3): 6 tablas con RLS forzado; registros que solo se agregan; los fallos de una clave son los de sus intentos; una entrega está pagada, con su clave consumida, sus bultos y un receptor válido. Aplicada a `yebo_dev` el 2026-11-30 con copia previa |
| Cambio en la 9.3 | Cargar un bulto bloquea su envío: no se entrega mientras se carga |

**Diferencia con shipments.md:** el aviso al remitente (§1.5) llega con las notificaciones (Fase 12). Varias entregas por envío, en vez de una sola, por el bulto que aparece después.

**Pruebas:**
- **Unitarias `deliveries.spec` (3).**
- **Integración `deliveries.int-spec` (11):** 20 intentos en paralelo, 10 entregas correctas a la vez, freno por persona, cuatro ojos, cobro repetido y simultáneo, bulto perdido y aparecido, reglas de la base, aislamiento, permisos, ámbito y estados.
- **Mutaciones detectadas: 60 de 62** (43 de 45 de la API y 17 de 17 de la base). Las otras dos son equivalentes: el índice del documento ya incluye su tipo, y solo un mostrador tiene sucursal. Una más sobrevivió al principio y se cubrió.
- **En verde:** lint, tipos, formato, unitarias (API 168, contratos 103, web 60, plataforma 18) e integración de tarifario, recepción, traslados, entrega, privilegios y permisos (92).
- **Regresión completa (9.3 y 9.4a, 2026-11-30):** integración 623 y E2E 108 (+3 opcionales), en verde. Un archivo por proceso, para cuidar la memoria.

## Etapa 9.4b · Excepciones de la entrega: aprobada

Autorizada el 2026-11-30 (P63). Solo API: las pantallas llegan en la 9.6.

| Tema | Decisión |
|---|---|
| Entrega excepcional (shipments.md §1.5b) | Sin la clave, **apagada por defecto**. La pide quien entrega, con un motivo del catálogo, su explicación (20 letras o más) y el documento **del destinatario** (ni autorizados ni RUC). La aprueba un supervisor en su sesión (`shipments.deliver.exceptional.approve`); vale 15 minutos y se usa una vez. Entrega la misma persona que la pidió |
| Segunda aprobación | Si el valor declarado alcanza el monto que fija la empresa, otro supervisor más. Sin monto, o sin valor declarado, basta una. Las exigidas se fijan al pedirla |
| Apagarla | Desde ese momento, un pedido ya aprobado tampoco entrega |
| Evidencia (P57) | Documento, foto o firma, hasta 5 por entrega, incidencia o pedido. JPEG privado y sin metadatos; solo se agrega. La empresa dice cuál se exige para una entrega excepcional (ninguna, por defecto) |
| Ver la evidencia | Las fotos, con `shipments.read`. El documento y la firma exigen además `customers.pii.read` y un motivo, y quedan en el registro de accesos |
| Devolución (F9-Q14) | Al remitente **en persona**, con su documento (o a quien representa a la empresa, con su RUC); todos los bultos, juntos en una sucursal cualquiera. **No exige cobrar** lo pendiente ni devuelve lo pagado. Deja sin efecto la clave. Permiso `shipments.return` |
| Anulación (P53) | De una recepción equivocada que **nunca se trasladó**. Anula su venta (los pagos no cambian: el reembolso llega con la caja, Fase 11) y su clave. Permiso `shipments.cancel` |
| No recogidas (F9-Q14) | La empresa fija los días (apagado por defecto). Lista por sucursal, de la que más espera a la que menos. Sin cargos |
| Reporte | Cada entrega excepcional, con su motivo, quién la pidió y quiénes la aprobaron; por fechas (hasta 92 días) y sucursal |
| Empresa suspendida | Se entrega, se devuelve y se anula |
| Base de datos | Migración `20261205010000_fase9_4b_exceptions` (reversión en su cabecera, comprobada con datos vacíos en una transacción revertida, salvo los permisos): 2 tablas con RLS forzado; la clave queda `VOIDED` solo con una entrega excepcional, una devolución o una anulación; la entrega excepcional consume su pedido; lo devuelto o anulado no se cobra ni cambia. Aplicada a `yebo_dev` el 2026-11-30 con copia previa |
| Cambios en lo anterior | El código de la foto de las inspecciones (7.E1) pasa a `common/images`, sin cambios. Aprobar un reemplazo no aprueba una entrega excepcional, ni al revés |

**Diferencias con shipments.md:** el aviso al remitente llega con las notificaciones (Fase 12). Se registra la IP de quien pide y aprueba, no el dispositivo (todavía no existe). La activación queda como ajuste de la empresa, sin registro de quién la cambió: la auditoría de la empresa no existe aún.

**Pruebas:**
- **Unitarias `deliveries.spec` (4).**
- **Integración `exceptions.int-spec` (9), con una empresa solo de encomiendas:** uno y dos supervisores, vencimientos, evidencia y su acceso, devolución y anulación, carreras (entregar contra devolver, cargar contra anular, dos a la vez), no recogidas, reglas de la base, aislamiento, permisos, ámbito y estados.
- **Mutaciones detectadas: 99 de 100** (66 de 67 de la API y 33 de 33 de la base). La otra es equivalente: el reporte ya descarta lo que no tiene pedido. Veintiuna sobrevivieron al principio y se cubrieron con pruebas nuevas.
- **En verde:** lint, tipos, formato y unitarias (API 168, contratos 104, web 60 y plataforma 18).
- **Regresión de integración:** 632 en verde (2026-11-30).
- **E2E:** 108 (+3 opcionales), en verde, ya con su migración en `yebo_dev`.

## Etapa 9.5 · Seguimiento: aprobada

Autorizada el 2026-11-30 (P68). Solo API: la página pública y la consulta del panel llegan en la 9.6.

| Tema | Decisión |
|---|---|
| Historial | `tracking_events`: cada cambio de estado del envío y de cada bulto, con su almacén, ciudad y hora. **Lo escriben los triggers** en la misma transacción del cambio: no hay camino que lo omita, ni forma de escribirlo a mano, cambiarlo o borrarlo |
| Hora | La del registro. Si la salida de un viaje se registra tarde, el evento lleva la hora en que se registró |
| Interno | `GET shipments/{id}/tracking`, con `shipments.read` |
| Público (F9-Q10) | `POST public/tracking`, en el dominio de la empresa, **solo con el código** (va en el cuerpo: no queda en los registros de direcciones). Estado, ciudades, fechas y si lleva clave. La sucursal, su dirección y teléfonos, **solo mientras está lista para recoger** |
| Nunca | Nombres, documentos, teléfonos, contenido, valor, precio ni bultos. Se seleccionan columnas explícitas: no salen de la base |
| Estados públicos | Faltante o pérdida: «en revisión», sin detalle ni ciudad. Llegó una parte: «en almacén». Volver al origen no es otra recepción |
| Código | Como se escriba (mayúsculas, guiones o espacios). Mal escrito, de otra empresa o inexistente: la misma respuesta |
| Freno | Por dirección: 60 consultas por minuto y 60 códigos incorrectos por hora (429) |
| Empresa | Suspendida o en su periodo de cierre, se sigue consultando (multitenancy §5); cerrada, no |
| Base de datos | Migración `20261206010000_fase9_5_tracking` (reversión en su cabecera, comprobada con datos en una transacción revertida): 1 tabla con RLS forzado. Las encomiendas ya recibidas empiezan con su recepción y su estado de hoy. Sin permisos nuevos. Aplicada a `yebo_dev` el 2026-12-01 con copia previa (`~/yebo-backups/yebo_dev-antes-9.5-20261201075542.dump`) |

**Diferencias con el diccionario:** sin `visibility` ni `public_code` (lo público se calcula del estado), sin `internal_note` ni autor (ya están en traslados, incidencias y entregas); la carga (`CARGO_*`) llega en la Fase 10.

**Confirmado (P71):** el ajuste `public_tracking_show_recipient_initials` (encendido desde la Fase 4) permitía mostrar las iniciales del destinatario. F9-Q10, posterior, dice «sin nombres»: **no se muestran** y el ajuste queda sin uso.

**Pruebas:**
- **Unitarias `tracking.spec` (2).**
- **Integración `tracking.int-spec` (6), con una empresa solo de encomiendas:** recorrido con escala, faltante, parcial, devuelta, anulada y de vuelta al origen; respuesta sin datos personales; códigos y frenos; reglas de la base, 6 recepciones a la vez, aislamiento, permisos y estados.
- **Mutaciones detectadas: 27 de 31** (18 de 20 de la API y 9 de 11 de la base). Las otras cuatro no cambian el comportamiento: son una segunda defensa de lo que otra regla ya impide. Una quinta mostró código que sobraba, y se quitó.
- **En verde:** lint, tipos, formato y unitarias (API 168, contratos 106, web 60 y plataforma 18).
- **Regresión de integración:** 638 en verde (2026-12-01).
- **E2E:** 108 (+3 opcionales), en verde (2026-12-01), ya con su migración en `yebo_dev`.

## Etapa 9.4c · Cambiar la sucursal de recojo: aprobada

Autorizada el 2026-12-01 (P86, «aprobado todo, continua»), con P87 (abajo). Solo API: el botón en la ficha llega con la 9.6d.

| Tema | Decisión |
|---|---|
| A dónde (P87) | A otra sucursal **del mismo distrito** (ubigeo de 6 dígitos) o de la misma ubicación, activa, punto de recojo y con su agencia; nunca a la de origen. Si a alguna de las dos le falta el ubigeo, solo vale la misma ubicación |
| Cuándo | Antes de entregar: recibida, en almacén, en camino o ya lista. No si está entregada, devuelta o anulada |
| Precio (P87) | **No cambia**, ni lo cobrado ni lo que falta cobrar en destino. La clave y las autorizaciones siguen |
| Estado | Se vuelve a calcular: lista solo si todos los bultos ya están en la sucursal nueva; si no, «en almacén» hasta trasladarlos. El seguimiento lo registra (y la página pública muestra la sucursal nueva) |
| Quién (P87) | Permiso nuevo `shipments.pickup.change` (plantilla Administrador), con motivo. Con ámbito, quien trabaja en la sucursal de ahora o en la nueva. Empresa suspendida: se puede |
| API | `GET shipments/{id}/pickup-branches` (a cuáles se puede, o por qué ya no) y `POST shipments/{id}/pickup-branch` (devuelve la ficha). La ficha suma `pickupChanges` (de, a, motivo y fecha) |
| Etiquetas | Las impresas muestran la sucursal anterior: la pantalla de la 9.6d avisará que conviene reimprimirlas |
| Base de datos | Migración `20261208010000_fase9_4c_pickup_branch` (reversión en su cabecera, comprobada con datos en una transacción revertida): 1 tabla con RLS forzado que solo se agrega; al insertar, la base revisa todo lo anterior y cambia el destino del envío; el destino no cambia de otra forma (ni repitiendo un cambio viejo). Aplicada a `yebo_dev` el 2026-12-02 con copia previa |

**Pruebas:**
- **Integración `pickup.int-spec` (6), con una empresa solo de encomiendas:** sucursales ofrecidas (mismo distrito, misma ubicación sin ubigeo, sin el origen); antes de salir, en camino, ya lista y entregada, con el seguimiento; rechazos; permisos y ámbito; reglas de la base y aislamiento.
- **Encontrado por las pruebas:** sin ubigeo en la sucursal nueva, la base dejaba pasar el cambio (una comparación con NULL). Corregido.
- **Mutaciones detectadas: 25 de 29** (13 de 16 de la API y 12 de 13 de la base). Las otras cuatro no cambian el comportamiento: archivar una sucursal archiva su agencia (dos en la API y una en la base, cada una cubierta por la otra), y el candado del envío también lo toma la base. Dos sobrevivieron al principio y se cubrieron; otra mostró una revisión que sobraba, y se quitó (quedó solo en la base).
- **En verde:** lint, tipos, formato y unitarias (API 168, contratos 106, web 103 y plataforma 18).
- **Regresión completa (2026-12-02):** integración 647 (52 archivos, uno por proceso) y E2E 136 (+3 opcionales), en verde. La primera pasada mostró dos listas versionadas sin la tabla y el permiso nuevos (tablas por empresa y migraciones que siembran permisos); se actualizaron y la segunda pasada, en el mismo orden, quedó en verde.

**Nota (sin relación con la 9.4c):** `yebo_test` tiene una versión anterior de la migración 4.5 (dos índices de facturación con otro nombre); `yebo_dev` está bien. No afecta las pruebas.

## Etapa 9.6 · Pantallas: maqueta aprobada

Autorizada el 2026-12-01 (P72): solo la maqueta, sin código. En el lienzo de la [maqueta 7.5](https://claude.ai/artifact/M9KUCDqKirchiFHpUs13C5) (privada), una fila nueva «9.6 · Encomiendas» con quince piezas, de una empresa solo de encomiendas:

1. **Recibir** (interactiva): trayecto y bultos, personas, contenido y declaración, clave y cobro, y listo. El resumen con el precio acompaña todo el proceso. La clave la escribe el remitente, oculta y dos veces.
2. **Encomiendas** (interactiva): búsqueda y ficha; autorizar a otra persona, cambiar la clave, devolver y anular.
3. **Entregar** (interactiva): cobro en destino, con clave, clave incorrecta, bloqueada, sin clave y entregada.
4. **Traslado en el celular** (interactiva, 390 × 844): escanear, recibido, de más, dañado con fotos y cerrar con faltantes.
5. **Traslados** (interactiva): carga por bulto con la ocupación de la bodega, listo, recibido en parte y nuevo.
6. **Excepciones** (interactiva): por aprobar, no recogidas y reporte.
7. **Tarifario** (interactiva): tarifarios, versiones, reglas, prueba, publicar y categorías. 8. **Almacenes.** 9. **Ajustes.**
10. **Seguimiento público** en PC y 11. en el celular (interactivas): inicio, en camino, parada en un almacén, llegó a la ciudad, en camino a la agencia, lista, entregada, en revisión, devuelta, sin resultado y muchas consultas.
12. **Etiqueta de 80 mm**, 13. **etiquetas en hoja A4** (6 por hoja), 14. **constancia de 80 mm** y 15. **constancia A4**. Sin clave, documentos ni teléfonos; el QR lleva solo el código (F9-Q9).

**Revisión con Impeccable** (solo `detect`, telemetría apagada) y propia, sobre 47 estados:
- **Detector:** 47 avisos de la fuente de marca (falso positivo conocido) y uno de espaciado uniforme en la constancia térmica, que se acepta como en los boletos. **Corregido** un estado repetido en la ficha.
- **Contraste del texto:** mínimo 5,00:1. Controles de 44 px o más. Sin desbordes en 80 capturas (escritorio y 390 px).
- **Corregidos en la revisión visual:** columnas cortadas en tres listas, pestañas sin marca de la elegida, constancia que no cabía, y devolver o anular ofrecidos cuando no se podía.

**Seguimiento rehecho (2026-12-01, a pedido del responsable):** la línea de tiempo es la protagonista. Las etapas van sobre una ruta que une las ciudades (en el celular, vertical): lo hecho en turquesa, lo actual en lima con un pulso y lo que falta punteado. Muestra etapas, no la posición. El movimiento se apaga con «reducir movimiento». Lista para recoger, la dirección completa va en el mensaje principal y en su etapa (la API ya la da solo en ese estado), con botones para llamar y copiarla. Debajo, con qué recogerla y todos los movimientos plegados. Detector sin avisos nuevos (22 estados) y contraste mínimo de 5,7:1.

**Almacenes en la ciudad de destino (observación del responsable, 2026-12-01):** llegar a la ciudad no es estar lista. La base ya lo distingue: solo está lista con todos los bultos en la sucursal de destino; en otro almacén de la ciudad, sigue «en almacén». La maqueta suma las paradas («Pasó por…»), «Llegó a Iquitos» y «En camino a la agencia». Dos límites:
- **«Llegó a la ciudad» necesita un dato nuevo.** La API da el nombre de la ubicación, y dos puntos de la misma ciudad pueden llamarse distinto («Puerto» y «Centro»). Se compararía el distrito (ubigeo) y, si falta, la ubicación (P75).
- **El lugar de recojo no se puede cambiar.** Queda fijo al recibir: si la encomienda está en otra sucursal, hay que trasladarla a la de destino. Cambiarlo es una función nueva, con migración (P77).

**Lo que las pantallas necesitan de la API y hoy no existe (P75):**
- **Mostrador de entrega:** quien entrega no puede leer las reglas (`delivery-settings` exige `shipments.configure`) ni los canales para cobrar (`shipment-desk` exige `shipments.receive`).
- **Buscar** por sucursal de destino y por estado (las listas para recoger): hoy solo por código, documento y sucursal de origen.
- **Pedidos por aprobar:** quién lo pidió, su sucursal, el valor declarado y quién recoge. **Entrega:** quién entregó. **Seguimiento interno:** el traslado o viaje.
- **Tarifario:** las ubicaciones del par exigen `locations.manage`.
- **Impresos:** razón social y RUC de la empresa.

Son lecturas con los permisos que ya existen; no se esperan migraciones (se confirma al implementarlas).

**División propuesta del código (P76):** **9.6a** tarifario, almacenes y ajustes; **9.6b** recibir, encomiendas, etiqueta y constancia; **9.6c** traslados en escritorio y celular; **9.6d** entregar, excepciones y seguimiento público. Cada una con sus E2E (axe, teclado, modo oscuro y celular) y su revisión. Sin librerías nuevas: `qr` ya está instalada.

### Etapa 9.6a · Tarifario, Almacenes y Ajustes: aprobada

Autorizada el 2026-12-01 (P76). Sin migración y sin librerías nuevas.

| Tema | Decisión |
|---|---|
| Carril | En Configuración: **Tarifario** (`rates.manage`), **Almacenes** (`shipments.read`; crear y archivar, con `warehouses.manage`) y **Ajustes de encomiendas** (`shipments.configure`), con el módulo `PARCELS`. El grupo «Encomiendas» llega con la 9.6b. Los nombres largos del carril ahora pasan a dos líneas |
| Lecturas nuevas de la API (P75) | `GET rate-places` (`rates.manage`): ubicaciones activas para el par de una regla. `GET warehouse-places` (`warehouses.manage`): sucursales y ubicaciones activas. Antes exigían `locations.manage` |
| Contratos | Las respuestas del tarifario, los almacenes y los bultos pasan de tipos a esquemas Zod, sin cambios: el panel valida lo que recibe |
| Tarifario | Tarifarios con sus versiones; borrador que se guarda entero con su revisión (si otro lo guardó antes, se avisa y no se pisa); versión nueva a partir de una anterior; publicar desde hoy o más adelante; anular lo programado; descartar el borrador; archivar, restaurar y renombrar |
| Reglas | Cada una en su diálogo, con sus errores ahí: par incompleto, precio que falta o rango que se cruza. Al cambiar la forma de cobro solo se envían sus precios |
| Probar | Un bulto, con el **borrador guardado** o con lo vigente, calculado por la API: el mismo cálculo de la recepción |
| Cambios sin guardar | Cambiar de vista, de tarifario o de versión pregunta antes; cerrar o recargar la página, también. **No cubre** pasar a otra sección por el carril, como en las demás pantallas |
| Almacenes | Los de sucursal no se archivan aquí. «Ver bultos» muestra los que se pueden cargar (los que ya van en un traslado no aparecen) |
| Ajustes | Son dos en la API (recepción y entrega): se guardan juntos; si falla el segundo, se avisa, se conserva lo escrito y se reintenta |

**Diferencias con la maqueta:** «Ver bultos» va debajo de la lista, «Agregar almacén» y las reglas en diálogos, y no se muestra quién guardó el borrador (la API no lo da).

**Observación:** una empresa solo de encomiendas todavía ve «Tarifas» (de pasajes) y «Programaciones» en Operación; se decide en el cierre (9.7).

**Pruebas:**
- **Unitarias `rate-draft.spec` (6).**
- **Integración:** `rates.int-spec` pasa a 11 (permiso, solo lo activo, aislamiento, módulo y empresa suspendida) y `transfers.int-spec` cubre los lugares de un almacén.
- **E2E `20-tarifario-almacenes` (11), con una empresa sin el módulo de pasajeros:** axe en cada pantalla y diálogo, teclado, otro equipo que guardó antes, un guardado a medias, modo oscuro y 390 px sin desbordar.
- **Mutaciones detectadas:** 6 de 6 de la API. De la pantalla, una mostró código que sobraba, y se quitó; tres eran huecos de prueba, ya cubiertos.
- **Detector de Impeccable (15 capturas):** los avisos ya conocidos (fuente de marca, reglas de impresión leídas como activas, márgenes, animaciones del acceso y del mapa, y el diálogo leído como «tarjeta dentro de tarjeta»).
- **Corregido en la revisión visual:** «Ajustes de encomiendas» se salía del carril.
- **Regresión completa (2026-12-01):** integración 639 y E2E 119 (+3 opcionales), en verde; unitarias API 168, contratos 106, web 66 y plataforma 18; lint, tipos y formato en verde.

### Etapa 9.6b · Recibir, Encomiendas, etiqueta y constancia: aprobada

Autorizada el 2026-12-01 (P79). **Sin migración** y sin librerías nuevas.

| Tema | Decisión |
|---|---|
| Carril | Grupo nuevo **Encomiendas**, entre Venta y Operación: **Recibir** (`shipments.receive`) y **Encomiendas** (`shipments.read`), con el módulo `PARCELS`. «Entregar», «Traslados» y «Excepciones» llegan con la 9.6c y la 9.6d. El Tarifario cambia su icono (la caja pasa a Recibir) |
| Lecturas nuevas de la API (P75) | `GET shipment-options` (`shipments.read`): sucursales para buscar, si el cambio de clave lo aprueba otra persona, y razón social y RUC para los impresos. **Buscar** suma la sucursal de destino y el estado. **Seguimiento interno** suma los traslados (código, estado, viaje o transporte, bultos y fechas), sin los anulados ni los bultos que se quitaron de la carga. **Cotizar** devuelve el factor volumétrico y el paso del redondeo |
| Contratos | Las respuestas de encomiendas, entregas, traslados y seguimiento pasan de tipos a esquemas Zod, sin cambios: el panel valida lo que recibe. `prices` de cada línea es opcional: lo recibido antes no lo guardó |
| Recibir | Cinco pasos con el resumen al lado. El mostrador fija el origen; una agencia lo elige. El precio lo calcula la API mientras se escribe, y cada bulto explica si cuenta su peso o su volumen. «Repetir el último» copia un bulto. Las categorías que no se reciben aparecen deshabilitadas. Con RUC se pide la razón social. La declaración se acepta con su versión. Cobro: pago mixto o en destino (si la empresa lo permite). Si la tarifa cambió antes de recibir, se avisa, se recalcula y no se registra nada; lo escrito se conserva. Cerrar a medias pregunta antes |
| La clave | Oculta, dos veces y solo dígitos. No es un campo de contraseña (el navegador ofrecería guardarla). Se borra al terminar; no queda en la página, el almacenamiento ni la dirección (lo comprueba el E2E) |
| Encomiendas | Buscar por código o etiqueta de un bulto (sirve el lector que escribe y pulsa Enter), documento, sucursal y estado; escanear la etiqueta con la cámara; hasta 50. La ficha: bultos y dónde están, personas enmascaradas, clave (estado e intentos), pago, seguimiento, traslados, incidencias, entregas y anulación |
| Acciones de la ficha | Ver documento o teléfono (queda registrado para qué), autorizar y quitar a quien recoge, cambiar la clave, devolver y anular, cada una con su permiso. Lo que no se puede, no se ofrece, y se dice por qué («va en camino», «falta un bulto», «sus bultos no están juntos»). Con cuatro ojos: se pide la aprobación, se comprueba y solo entonces se escribe la clave nueva |
| Impresos | En otra pestaña, con vista previa. Etiqueta de 80 × 84 mm (una por bulto, o una sola) y 6 por hoja A4; constancia en 80 mm (el rollo mide lo que ocupa) y A4. El formato se recuerda en el equipo. El QR lleva solo el código; sin clave, documentos ni teléfonos. El cobro se explica con el peso que se cobra, el precio y el redondeo |

**Diferencias con la maqueta:**
- Sin el botón «Entregar» en la ficha ni la pantalla para aprobar el cambio de clave: llegan con la 9.6d. Mientras, la aprobación se hace por la API.
- «Sigue tu envío en …/seguimiento» apunta a la página pública, que llega con la 9.6d.
- Los movimientos de cada bulto van plegados bajo el seguimiento.

**Pruebas:**
- **Unitarias web:** `shipment-draft.spec` (12) y `shipment-format.spec` (8).
- **Integración:** `shipments.int-spec` (búsqueda por destino y estado, opciones y respuestas que cumplen su contrato) y `tracking.int-spec` (traslados, anulados y bultos quitados de la carga).
- **E2E `21-recibir-encomiendas` (11), sobre la empresa de la 20:** cada paso con sus errores, pago mixto, RUC y pago en destino, la tarifa que cambia antes de recibir, la clave que no queda, búsquedas, ficha y sus acciones (con y sin cuatro ojos), en camino, devolver y anular, impresos (tamaño y páginas del PDF, nada cortado con textos largos y 13 bultos, nada que no deba ir), el QR impreso leído por la cámara, sin permisos, mostrador incompleto, axe, teclado, modo oscuro y 390 px.
- **Mutaciones:** de la API, 2 de 3 detectadas; la tercera es equivalente (un ítem solo se anula con su traslado, que ya queda fuera). De la pantalla, 13 de 13 (11 de la lógica y 2 en el E2E: no recalcular tras el cambio de tarifa y no enviar la aprobación), tras sumar dos casos que faltaban (el volumen que sube al gramo y el mínimo que no es redondeo).
- **Detector de Impeccable (26 capturas):** los avisos ya conocidos de la 9.6a (fuente de marca, márgenes, animaciones del acceso y del mapa, y los recuadros de cada bulto, que están en la maqueta). El contraste que marca en el paso actual es un falso positivo: axe lo mide en verde.
- **Corregido en la revisión:** el campo de la clave perdía un dígito al pegar con letras; la etiqueta de 80 mm se desbordaba 3 px con textos largos; un monto partido en la constancia térmica; el estado de la lista quedaba fuera en el celular; el estado de un bulto saltaba de línea; el origen fijo se veía deshabilitado; y el texto de la cámara de embarque («Apunta a el QR…»), que el E2E de embarque detectó.
- **Regresión completa (2026-12-01):** integración 640 y E2E 130 (+3 opcionales), en verde; unitarias API 168, contratos 106, web 85 y plataforma 18; lint, tipos y formato en verde. En una primera corrida, `transfers` y `trips` fallaron mientras se recompilaban los contratos en paralelo (causa probable, sin confirmar); solos pasaron tres veces seguidas.

### Etapa 9.6c · Traslados en el escritorio y recibir en el celular: aprobada

Autorizada el 2026-12-01 (P82). **Una migración pequeña** (P83, aprobada) y sin librerías nuevas.

| Tema | Decisión |
|---|---|
| Carril | **Traslados** en el grupo Encomiendas (`shipments.read`, módulo `PARCELS`), con un icono nuevo (camión). Cada acción pide su permiso: cargar, cerrar, despachar y anular (`transfers.manage`); recibir (`transfers.receive`, y además `shipments.read`, porque la API lo pide para leer el traslado); confirmar perdido (`transfers.incidents`) |
| Lecturas nuevas de la API (P75) | La **lista** filtra abiertos o cerrados (`state`) y por almacén, sea de salida o de llegada (`warehouseId`). El **traslado** suma la **bodega del tramo**: su nombre y, por dimensión, la capacidad, lo libre en el tramo más lleno y lo que ocupa él. Cada bulto suma **su incidencia de daño (o «de más») con sus fotos**. El viaje suma la unidad y la salida prevista. Los viajes del día suman la salida prevista de cada parada |
| Contratos | Los traslados pasan de tipos a esquemas Zod (`TransferSchema`, `TransfersResponseSchema`, `TransferDeskTripsResponseSchema`): el panel valida lo que recibe |
| Dañado después de recibido (P83, migración) | En el celular, escanear registra el bulto al instante; si luego se ve el daño, «Este bulto llegó dañado» lo marca. La base de la 9.3 no lo permitía. Ahora un bulto **recibido bien** (o llegado de más) **se marca dañado una sola vez**, mientras el traslado siga en camino o recibido en parte, sin cambiar su llegada ni su cierre; queda su incidencia de daño. Con el código del envío no: hay que escanear el bulto. Migración `20261207010000_fase9_6c_damaged_after_receipt` (reemplaza la función del trigger de los bultos del traslado; la reversión está en su cabecera) |
| Escritorio | La lista (Estado: Abiertos, En borrador, Listos, En camino, Cerrados; y Almacén) y el traslado, según su estado. **Cargando:** el viaje con su tramo y bodega, las barras «quedan X de Y» (en turquesa, este traslado), cargar con el lector o escribiendo (etiqueta o código del envío), «Ver bultos del almacén (n)» para cargar sin escribir, medir y quitar. «Cerrar la carga» explica por qué no se puede (sin bultos, sin medidas o sin espacio). **Listo:** lo que ocupa, abrir la carga, despachar si no va en un viaje. **En camino:** cada bulto y «Recibir con el celular». **Recibido:** cómo llegó cada uno, notas, «Ver fotos (n)» y «Confirmar perdido». Anular, con el motivo |
| Nuevo traslado | Sale de y llega a; en un viaje de la empresa (fecha, viaje, carga en, descarga en y bodega con lo que queda; se proponen las paradas de los almacenes) o en otro vehículo |
| Celular | A pantalla completa, sin carril, como el embarque. Sin traslado elegido, los que están en camino. Escanear con la cámara o escribir la etiqueta: **recibido** (con «Es 1 de 2 de su encomienda»), **ya estaba recibido** (escanear dos veces no es un error), **no está en este traslado** (con su destino; se registra de más solo si se confirma), **dañado** (describir y hasta 5 fotos, que se reducen a 1600 px y se pasan a JPEG en el equipo, sin metadatos; si falla una foto, el daño ya quedó y se reintentan solo las fotos) y **cerrar** (los que faltan quedan faltantes). La misma etiqueta leída por la cámara en 4 segundos se ignora; escrita, no |

**Diferencias con la maqueta:**
- El filtro de almacén empieza en «Todos»: el panel no sabe cuál es el almacén de cada persona.
- En el celular no se muestra el contenido («Ropa»): el traslado no lo trae. Se dice «de su encomienda en este traslado».
- Un bulto sin medidas ofrece «Medir» y también «Quitar».
- Lo que la maqueta no dibuja y la API ya tenía: «Despachar» (sin viaje), el estado «En camino» del traslado, la lista para elegir el traslado en el celular y las vistas previas de las fotos con «Quitar».
- El viaje se nombra «07:00 · PCL-IQT · LANCHA-01», como en la maqueta, aunque su código lleve la fecha.
- «Sale de» y «Llega a» van uno bajo el otro: con nombres de almacén largos, en dos columnas se cortaban.

**Pruebas:**
- **Unitarias web:** `transfer-format.spec` (18): textos, barras de la bodega (cargando, listo, no cabe, el volumen que sube al milésimo), qué se escaneó, paradas para cargar y descargar, lo libre del tramo más lleno, el nombre del viaje y el tamaño de la foto.
- **Integración `transfers.int-spec`:** la lista por estado abierto o cerrado y por almacén; la bodega del tramo mientras se carga, lista y con otro traslado en el tramo siguiente; la incidencia con sus fotos (y la de daño cuando además llegó de más); marcar dañado lo recibido bien y lo de más, una vez, no con el envío, ni ya cerrado; y en la base, que solo cambie eso y solo mientras se recibe. Las respuestas cumplen su contrato.
- **E2E `22-traslados` (6), sobre la empresa de la 20 y lo recibido en la 21:** nuevo sin viaje con su error, cargar (etiqueta mal escrita, envío entero, bultos del almacén), quitar, cerrar sin bultos, cerrar y abrir la carga, despachar, la lista y sus filtros, anular (Esc vuelve); el celular entero a 390 px con la cámara sin permiso (recibido, dañado con foto subida y vista luego en el escritorio, de más tras confirmar, ya recibido, el código del envío, un código que no es, Último, cerrar con un faltante) y confirmar perdido; en un viaje simulado por red (elegir viaje, tramo y bodega y lo que se envía; barras; medir); axe, teclado, modo oscuro y 390 px; sin permisos.
- **Mutaciones:** de la API, 5 de 6 en la lectura nueva (la sexta es equivalente: la incidencia «de más» siempre se crea antes que la de daño) y 3 de 3 en marcar dañado; del trigger, 5 de 5, aplicando cada mutante en la base de pruebas; de la pantalla, 15 de 15, tras cambiar el caso del volumen (con el anterior, redondear o no daba lo mismo).
- **Detector de Impeccable (20 capturas):** solo los avisos ya conocidos (fuente de marca, márgenes, animaciones del acceso y del mapa).
- **Corregido en la revisión:** el aviso de medidas salía dos veces (ahora el botón lleva el foco al aviso), el botón bloqueado se veía activo, el viaje se cortaba en su selector, los almacenes se cortaban, el diálogo de bultos del almacén se cerraba al cargar uno, una tabla ensanchaba la página en el celular (el texto oculto de su cabecera) y la misma etiqueta escrita dos veces se ignoraba.
- **Regresión completa (2026-12-01):** integración 641 (51 archivos, uno por proceso) y E2E 136 (+3 opcionales), en verde; unitarias API 168, contratos 106, web 103 y plataforma 18; lint, tipos y formato en verde (el aviso de siempre en `identidad/`, fuera de git).

### Etapa 9.6d · Entregar, excepciones y seguimiento público: en curso

Autorizada el 2026-12-02 (P90). Antes del código, la ficha de **Encomiendas** de la maqueta suma «Cambiar sucursal de recojo» (9.4c), con dos estados más: el formulario (sucursales del mismo distrito, motivo, aviso de que el precio y la clave no cambian, y de reimprimir las etiquetas) y la ficha ya cambiada (aviso, «Reimprimir etiquetas» e historial de cambios). Revisión: detector de Impeccable solo con el aviso conocido de la fuente de marca; sin desbordes a 1440 y 390 px, controles de 44 px y contraste mínimo de 5,7:1. El resto de la 9.6d (entregar, excepciones y seguimiento público) ya estaba en la maqueta aprobada. Maqueta ampliada aprobada el 2026-12-02 (P97, «aprobado, continúa con la 9.6d»): empieza el código.

**Lo hecho (sin migración):**

| Parte | Qué |
|---|---|
| API (lecturas, P75) | `GET delivery-desk` (`shipments.deliver`): las reglas que aplica quien entrega sin leer los ajustes, los mostradores donde cobra y las sucursales de recojo de su ámbito. Los pedidos por aprobar suman quién lo pidió, si lo pidió o aprobó quien consulta, la sucursal, el valor declarado, la destinataria enmascarada (solo en la entrega sin clave) y su evidencia. Cada entrega de la ficha dice quién la hizo. El reporte y las no recogidas pasan a esquemas validados |
| Entregar (`/panel/entregar`) | Buscar por código, etiqueta (también con la cámara) o documento; las listas para recoger de la sucursal; cobrar el pago en destino; quién recoge y la clave; clave incorrecta con los intentos que quedan; bloqueada, con «Cambiar la clave con el remitente»; sin clave (motivo, la destinataria, la evidencia que pide la empresa con la cámara, pedir y comprobar la aprobación, entregar); entregada, con foto de la entrega y «Entregar otra» |
| Excepciones (`/panel/excepciones`) | Pestañas Por aprobar (aprobar la entrega sin clave o el cambio de clave; nadie aprueba lo que pidió; ver el documento o la firma con permiso), No recogidas (con «Devolver al remitente», que abre la ficha en esa acción) y Entregas excepcionales (rango de hasta 92 días y sucursal) |
| Ficha | «Entregar» cuando está lista; «Cambiar sucursal de recojo» (9.4c) con su historial; quién entregó |
| Seguimiento público (`/seguimiento`, en el dominio de la empresa) | Solo con el código, en el cuerpo de la consulta; estado, ciudades, fechas, si lleva clave y la sucursal cuando está lista; sin nombres ni contenido; avisos de código inexistente y de muchas consultas |
| Carril | Entregar (`shipments.deliver`) y Excepciones (`shipments.read`), con sus iconos |

**Diferencias con la maqueta:** la lista de Entregar no muestra «Espera» (los días desde que llegó): el resumen de la búsqueda no lo trae y agregarlo pedía otra consulta por fila; los días de espera están en «No recogidas». La ficha cambiada muestra el aviso y deja «Reimprimir etiquetas» en su lugar de siempre.

**Verificación:**
- **Integración:** `exceptions.int-spec` suma la prueba de la 9.6d (pedidos con sus datos y sin documentos completos, quién entregó, el mostrador con y sin ámbito, solo sucursales de recojo y el máximo de intentos de la empresa). Regresión completa (2026-12-02): 648 en verde (52 archivos, uno por proceso); E2E completa 147 (+3 opcionales); unitarias API 168, contratos 106, web 103 y plataforma 18; lint, tipos y formato en verde (el aviso de siempre en `identidad/`).
- **Mutaciones de la API:** 11 de 11 detectadas (dos sobrevivían al principio: se agregó una sucursal que no es de recojo y un máximo de intentos distinto del de fábrica).
- **E2E `23-entregar` (10), sobre la empresa de la 20:** otra sucursal en Iquitos y una supervisora registrada desde su invitación; cambiar la sucursal de recojo con su historial; entregar con clave (incorrecta y correcta) y la foto; cobrar el pago en destino y buscar por código; clave bloqueada y cambiarla con el remitente; sin clave con la foto del documento, aprobada por la supervisora en su propia sesión, entregada y en el reporte; no recogidas (sin ajuste y simuladas por red) con teclado en las pestañas; seguimiento público a 1280 y 390 px (sin nombres, no existe, muchas consultas); modo oscuro y 390 px; sin permisos. axe sin hallazgos.
- **Detector de Impeccable (14 capturas):** solo avisos ya conocidos: el carril, las pestañas sobre su línea y el recuadro de acción de la ficha (el mismo de la 9.6b).
- **Corregido en la revisión:** buscar por código no hacía nada (el número de documento era obligatorio en el formulario); las flechas de las pestañas partían de la elegida y no de la que tenía el foco; al abrir la ficha en «Devolver» desde No recogidas, la ficha le quitaba el foco al recuadro; en el seguimiento público, el foco al resultado a veces llegaba antes de que se pintara (fallo intermitente de la regresión); «1 días».

### Etapa 9.8 · Salidas sin pasajeros: aprobada

Autorizada el 2026-12-02 (P100 y P101). En el lienzo de la maqueta, una fila nueva «9.8 · Salidas» con cinco estados, de una empresa solo de encomiendas y una persona del muelle:

- **Carril:** «Salidas» en Operación, con `PARCELS` y el permiso `boarding.manage`, también si la empresa tiene pasajes (muestra la carga, que «Embarque» no muestra). Sin «Tarifas» cuando no hay `PASSENGERS` (P101); «Programaciones» se queda.
- **Viajes del día** por fecha, con su estado y cuántas cargas llevan.
- **El viaje:** paradas con la hora prevista y la real; «Registrar la salida de Pucallpa» con confirmación: dice qué cargas listas salen (bultos y kg) y avisa de las que todavía se cargan, que se quedan en el almacén.
- **En viaje:** «Registrar la llegada a Contamana» y «Deshacer la última», con motivo obligatorio (`boarding.correct`). Si en destino ya se está recibiendo, no se deshace y lo explica.
- **Carga del viaje:** sus traslados con tramo, bultos, peso y estado, la bodega por tramo y las horas registradas.

Usa lo que la API ya da (`boarding/trips`, `trips/:id/boarding`, salida, llegada y reversión, `transfers?tripId` y los viajes de traslados con la bodega); sin migración. Revisión: el detector de Impeccable solo da el aviso conocido de la fuente de marca; sin desbordes a 1440 y 390 px; controles de 44 px; contraste mínimo de 5,7:1.

Maqueta aprobada el 2026-12-02 (P104 y P105, «aprobado»). **Código** (sin migración ni cambios de la API):

- `/panel/salidas` (`DeparturesView`): viajes del día con su estado y cuántas cargas llevan; el viaje elegido va en la dirección (`?viaje=`). Paradas con la hora prevista y la real, «Registrar la salida de…» con confirmación (cargas listas que salen y bultos; las que se cargan se quedan), «Registrar la llegada a…», «Deshacer la última» con motivo (`boarding.correct`; el porqué del rechazo lo da el servidor), carga del viaje con enlace a cada traslado, bodega por tramo en kg y horas registradas. Se pone al día cada 30 s.
- Carril: «Salidas» en Operación con `PARCELS` y `boarding.manage`; «Tarifas» solo con `PASSENGERS`.
- `lib/departure-format.ts` con sus pruebas unitarias; E2E `25-salidas` (proyecto `salidas`, viajes simulados por red, también a 390 px) y el criterio `24` comprueba el carril nuevo.

**Diferencias con la maqueta:** la carga no muestra el peso de cada traslado (el resumen de la lista no lo trae y pedirlo uno por uno no compensa); la confirmación dice los bultos, sin kilos. La bodega por tramo sale de los viajes de traslados del día elegido.

**Verificación:** E2E completa 155 ✅ y 3 opcionales; unitarias de la web 109 ✅; lint y formato ✅. Sin cambios de la API: la integración sigue en 653.

- P106 a P109 resueltas el 2026-12-02 («aprobado todo, el video es solo fluvial»): commit de la 9.8 y push al PR #15, sin merge. Sigue la **9.9**: una prueba de integración del caso terrestre que planteó el responsable. Una empresa con un camión que recoge las encomiendas rotuladas de sus agencias y las lleva a la sede central, de donde un camión más grande hace el traslado final. Se espera que no haga falta código; si aparece un defecto, se reporta antes de tocar nada. Agrupar la recogida sin viaje (un «recorrido») queda para la Fase 10, si las empresas lo piden. El video es solo fluvial.

### Etapa 9.9 · Recogida terrestre en dos camiones: por aprobar

Aprobada el 2026-12-02 (P108). Es el caso que planteó el responsable: un camión recoge de las agencias las encomiendas ya rotuladas y las lleva a la sede central, y de ahí un camión más grande hace el traslado final. **Solo una prueba**, sin código de la aplicación ni migración: [`parcels-land-pickup.int-spec.ts`](../../apps/api/test/integration/parcels-land-pickup.int-spec.ts), con 3 pruebas y una empresa terrestre solo con `PARCELS`.

- **En un viaje de recojo** (Los Olivos → Ate → sede central):
  - cada agencia carga lo suyo en su parada y lo despacha al registrar la salida de esa parada. Ate carga después de que el camión salió de Los Olivos;
  - la caja del camión cuenta por tramo: 10 kg y luego 15 kg;
  - la sede central recibe las dos cargas. Las encomiendas quedan «en almacén», no listas para recoger, y no se pueden entregar ahí;
  - el almacén de la sede muestra los 6 bultos con su destino;
  - el camión grande (sede → Huancayo) se lleva todo; en destino quedan listas y se entregan con la clave;
  - el seguimiento público muestra las dos etapas, con la sede como almacén en el camino, sin nombres.
- **Sin viaje:** cada agencia despacha «en otro vehículo» (una agencia no puede despachar lo de otra: 403). La sede las junta en un traslado al camión grande.
- **Personal:** cada persona trabaja solo en su sucursal. La agencia registra la salida de su parada y el destino, la llegada.

**Resultado:** el caso queda cubierto sin código nuevo y no apareció ningún defecto. Los ajustes fueron de la prueba misma: el plano terrestre es más angosto que el fluvial, y quien registra la llegada necesita `boarding.manage`. Pasó 3 ejecuciones seguidas. Integración completa: 54 archivos y 656 pruebas ✅.

## Estado

- Plan aprobado el 2026-11-30 (commit `50a080a`).
- 9.1 aprobada el 2026-11-30, commit `6649ba6`: P45–P49.
- 9.2 aprobada el 2026-11-30, commit `962555a`: P50 (commit), P51 (migración a `yebo_dev` con copia previa), P52 (copia cifrada, sin crear clientes), P53 (anular una recepción, en la 9.4) y P54 (9.3 autorizada).
- 9.3 aprobada el 2026-11-30 («aprobado, continua»; «deja esas pruebas para despues, continua»): P55 (commit) y P59 (9.4 autorizada). P57 (fotos, en la 9.4) y P58 (sin exigir la misma ubicación), como se recomendaron. Regresión y migración, con la 9.4a.
- 9.4a aprobada el 2026-11-30 («aprobado todo, continua»): P60 (commit), P61 (regresión completa antes de migrar), P56 (migraciones 9.3 y 9.4a aplicadas a `yebo_dev`, con copia previa), P62 (documento además de la clave, por defecto) y P63 (9.4b autorizada).
- 9.4b aprobada el 2026-11-30 («aprobado todo, continua»): P64 (commit), P65 (migración a `yebo_dev` con copia previa y E2E), P66 (se devuelve sin exigir el cobro pendiente), P67 (plazo de las fotos de documentos: consultarlo con el asesor, con P5, antes de producción) y P68 (9.5 autorizada).
- 9.5 aprobada el 2026-12-01 («aprobado todo, continua»): P69 (commit), P70 (migración a `yebo_dev` con copia previa y E2E), P71 (el seguimiento público no muestra iniciales) y P72 (maqueta de la 9.6 autorizada, sin código).
- Maqueta de la 9.6 aprobada el 2026-12-01 («aprobado, continua»): P73 (commit de la documentación), P74 (impresos como están, hasta P40), P75 (lecturas nuevas de la API, con cada parte), P76 (9.6a–9.6d; 9.6a autorizada) y P77 (entregar en otra sucursal de la misma ciudad: etapa 9.4c, antes de la 9.6d).
- 9.6a aprobada el 2026-12-01 («aprobado el commit, guarda el status. Dejemoslo ahi de momento»): P78 (commit, sin migración).
- P79 resuelta el 2026-12-01: la 9.6b antes que la 9.4c.
- 9.6b aprobada el 2026-12-01 («aprobado todo, haz el commit»): P80 (commit, sin migración) y P81 (la 9.6c sigue, como se recomendó). Antes de continuar, el responsable pidió un resumen de lo que falta para terminar la aplicación.
- P82 resuelta el 2026-12-01 («continua con la 9.6c, sigamos»). P83 resuelta el mismo día: migración pequeña para marcar dañado lo ya recibido, como se recomendó.
- 9.6c aprobada el 2026-12-01 («aprobado todo, continua»): P84 (commit, con la migración), P85 (migración a `yebo_dev` con copia previa y E2E) y P86 (la 9.4c sigue, antes de la 9.6d).
- P87 resuelta el 2026-12-01: «misma ciudad» es el mismo distrito («en un mismo distrito puede haber otra sucursal») o la misma ubicación; el precio se mantiene; permiso nuevo, antes de entregar.
- 9.4c aprobada el 2026-12-02 («aprobado todo»): P88 (commit, con la migración), P89 (migración a `yebo_dev` con copia previa y E2E) y P90 (la 9.6d sigue: primero se suma a su maqueta «Cambiar sucursal de recojo» en la ficha).

- P97 resuelta el 2026-12-02 («aprobado, continúa con la 9.6d»): la maqueta ampliada queda aprobada y empieza el código de la 9.6d.

- P98 y P99 resueltas el 2026-12-02 («haz el commit y continúa con lo demás»): la 9.6d va en commit, sin migración; sigue el criterio de cierre de la Fase 9 (E2E de punta a punta con una empresa solo de encomiendas) y después el guion de grabación del video.

### Etapa 9.7 · Cierre: aprobada

Solo pruebas y documentación, sin migración. Criterio por la API (`phase9-criterion.int-spec`, 5 pruebas, 10 de 10 mutantes detectados, 10 ejecuciones estables) y con las pantallas (`24-criterio-fase9`, 5 pruebas). Detalle en [phase-9-results.md](phase-9-results.md).

**Pendientes de decisión:**

| # | Tema | Recomendación | Alternativa |
|---|---|---|---|
| P100 | Una empresa solo de encomiendas no puede registrar desde el panel la salida del viaje que despacha sus traslados: está en «Embarque», que pide `PASSENGERS` (la API ya lo permite) | Una etapa corta antes de la Fase 10 (que también la necesita): «Salidas» en el carril con `PARCELS`, con los viajes del día, salida, llegada y reversión, y sus traslados; sin pasajeros. Maqueta e Impeccable antes del código; sin migración | Dejarlo para la Fase 10 y, mientras, trasladar «en otro vehículo» |
| P101 | El carril de una empresa solo de encomiendas muestra «Tarifas» (de pasajes) y «Programaciones» | Ocultar «Tarifas» sin `PASSENGERS`; dejar «Programaciones», que crea los viajes donde van los traslados. Va con P100 | Dejarlo igual |
| P102 | Cierre de la Fase 9 y commit de la 9.7 (solo pruebas y documentos) | Sí | Ajustar algo antes |
| P103 | Push de `fase-9/plan` y PR apilado sobre #14, sin merge | Sí, como en la Fase 8 | Seguir en local |

- P100 a P103 resueltas el 2026-12-02 («aprobado todo»): la Fase 9 se cierra con la 9.7 en commit, push y PR apilado sobre #14, sin merge. Antes de la Fase 10 va una etapa corta, **9.8 · Salidas sin pasajeros** (P100 y P101): primero la maqueta y la revisión de Impeccable, sin migración.
