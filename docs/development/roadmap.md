# Roadmap

Se trabaja una fase a la vez. No se avanza con errores críticos, decisiones bloqueantes abiertas ni pruebas importantes fallidas.

| Fase | Nombre | Criterio de aceptación | Estado |
|---|---|---|---|
| 0 | Auditoría y descubrimiento | Informe entregado y decisiones identificadas | ✅ Completada |
| 1 | Arquitectura y diseño | Documento de arquitectura, C4, ER, diccionario y ADR revisables | ✅ Aprobada (2026-11-05) |
| 2 | Fundación técnica | El proyecto levanta de forma reproducible y supera las pruebas iniciales | ✅ Aprobada para cierre mediante PR ([resultados](phase-2-results.md)) |
| 3 | Multitenancy y seguridad | Pruebas demuestran aislamiento total entre tenants | 🚧 Implementada (3.1–3.4), PR #4, #6, #7, #8 y #9 sin unir · criterio cumplido ([plan](phase-3-plan.md), [resultados](phase-3-results.md)) |
| 4 | Superadmin SaaS y membresías | Crear empresa, asignar plan, medir usuarios y calcular el importe | 🚧 Implementada (4.1–4.8), PR #10 sin unir · criterio cumplido ([plan](phase-4-plan.md), [resultados](phase-4-results.md)) |
| 5 | White label | Dos portales visualmente distintos sin duplicar apps | 🚧 Implementada (5.1–5.5), PR #11 sin unir · criterio cumplido ([plan](phase-5-plan.md), [resultados](phase-5-results.md)) |
| 6 | Ubicaciones, agencias, flota y capacidades | Embarcación con camarotes, zona libre, bodega y cubierta; bus con asientos y bodega | 🚧 Implementada (6.1–6.6), PR #12 sin unir · criterio cumplido ([plan](phase-6-plan.md), [resultados](phase-6-results.md)) |
| 7 | Rutas, programación y viajes | Ruta multiparada con capacidad correcta por tramo | ✅ Cerrada (7.1–7.7), PR #13 abierto: plan aprobado (F7-Q1–Q9); 7.1 (rutas, paradas y trazas) y 7.2 (tarifas) aprobadas; 7.3a (viajes e inventario materializado) aprobada; 7.3b (programaciones) aprobada; 7.4 (inventario por tramo) aprobada; 7.E1 (equipamiento e inspecciones, API) aprobada; 7.5 (pantallas, con la 7.E2): maqueta aprobada, 7.5a (Rutas y Tarifas) aprobada; 7.5b (Programaciones, Viajes y ficha del viaje) aprobada; 7.5c (equipamiento e inspección, 7.E2) aprobada; 7.6 (mapa) aprobada; 7.7 (cierre) aprobada: **criterio cumplido** ([plan](phase-7-plan.md), [resultados](phase-7-results.md)) |
| 8 | Pasajeros y boletos | Venta multicanal sin doble venta bajo concurrencia | ✅ Cerrada (8.1–8.7), PR #14 abierto: plan aprobado (F8-Q1–Q13); 8.1 (clientes y datos personales) aprobada; 8.2 (reservas y retenciones) aprobada; 8.3 (confirmación con pago y boletos) aprobada; 8.4 (anulación y cambio) aprobada; 8.5 (embarque y manifiesto) aprobada; 8.6 (pantallas): maqueta aprobada, 8.6a (venta y ajustes) aprobada, 8.6b (reservas y boletos) aprobada, 8.6c (embarque y manifiesto) aprobada; 8.7 (cierre) aprobada: **criterio cumplido** ([plan](phase-8-plan.md), [resultados](phase-8-results.md)) |
| 9 | Encomiendas y logística | Tenant solo de encomiendas operativo; PIN de 4 dígitos según la regla de negocio | ✅ Cerrada (9.1–9.9), PR #15 abierto: plan aprobado (F9-Q1–Q15); 9.1 a 9.6d aprobadas; 9.7 (cierre) aprobada: **criterio cumplido**; 9.8 (salidas sin pasajeros) y 9.9 (recogida terrestre en dos camiones) aprobadas ([plan](phase-9-plan.md), [resultados](phase-9-results.md)) |
| 10 | Carga y transporte especial | Vehículo y maquinaria pesada con cotización y validación de capacidad | 🚧 En curso: plan aprobado (F10-Q1–Q15); 10.1, 10.2a y 10.2b (pedidos, cotización, contratación y asignación, API) aprobadas; 10.3 partida en tres: 10.3a (carga, descarga y seguimiento) y 10.3b (entrega, cobro en destino, fotos y seguimiento público) aprobadas; 10.3c (anulación con devolución y manifiesto, API) aprobada; 10.4 (tolva compartida, API) aprobada; 10.5 (pantallas): maqueta aprobada, 10.5a (pedidos, cotización, contratación y venta rápida) aprobada; 10.5b (asignar, aprobar y tolva) aprobada; 10.5c (carga del viaje, celular y manifiesto) aprobada; 10.5d (entrega y seguimiento público) aprobada; 10.5e (precios de carga en el panel y cubierta de vehículos en el editor de planos) aprobada; 10.6 (cierre) en curso; luego 10.6 (cierre) ([plan](phase-10-plan.md)) |
| 11 | Caja, pagos y reportes | Conciliación de ventas, cobros y caja | Pendiente |
| 12 | Mailgun y notificaciones | Envíos de prueba, reintentos y sin duplicados | Pendiente |
| 13 | Portales públicos y UX | Seguimiento y reserva completos desde el móvil | Pendiente |
| 14 | Offline y sincronización | Operaciones pendientes se sincronizan sin duplicar | Pendiente |
| 15 | Pruebas, seguridad y producción | Sin errores críticos ni riesgos de seguridad abiertos | Pendiente |
| 16 | Evolución | — | Pendiente |

> La facturación electrónica (D2: integración con API externa) se implementa en la Fase 11. El adaptador depende del contrato documentado de la API.
